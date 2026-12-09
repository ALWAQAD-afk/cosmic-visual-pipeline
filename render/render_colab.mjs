#!/usr/bin/env node
/**
 * render_colab.mjs — GPU/Colab-oriented superset of render/render.mjs.
 *
 * GitHub Actions keeps using render/render.mjs, untouched. This file exists so the
 * Colab lane can evolve (GPU gate, per-frame stats, chunked rendering) without any
 * risk to the working drafts lane.
 *
 * Additions over render.mjs:
 *   --frames <N>                render at most N frames
 *   --start-frame <N>           override the first frame (enables resume / chunking)
 *   --require-gpu               fail unless a real (non-software) WebGL renderer is used
 *   --max-sec-per-frame <float> abort once steady seconds/frame exceeds the threshold
 *   --stats-json <path>         write machine-readable stats (also written on failure)
 *
 * Exit codes: 0 ok | 1 fatal | 2 speed gate exceeded | 3 GPU gate failed
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { chromium } from 'playwright';

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render/i;
const WARMUP_FRAMES = 2;
const EXIT_FATAL = 1;
const EXIT_SPEED_GATE = 2;
const EXIT_GPU_GATE = 3;

function parseArgs(argv) {
  const args = {
    scene: 'scenes/cosmic_journey.json',
    fps: null,
    width: null,
    height: null,
    shard: 0,
    shards: 1,
    out: 'output.mp4',
    gpu: 'auto',
    frames: null,
    startFrame: null,
    requireGpu: false,
    maxSecPerFrame: null,
    statsJson: null
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--scene') { args.scene = v; i++; }
    else if (k === '--fps') { args.fps = Number(v); i++; }
    else if (k === '--width') { args.width = Number(v); i++; }
    else if (k === '--height') { args.height = Number(v); i++; }
    else if (k === '--shard') { args.shard = Number(v); i++; }
    else if (k === '--shards') { args.shards = Number(v); i++; }
    else if (k === '--out') { args.out = v; i++; }
    else if (k === '--gpu') { args.gpu = v; i++; }
    else if (k === '--frames') { args.frames = Number(v); i++; }
    else if (k === '--start-frame') { args.startFrame = Number(v); i++; }
    else if (k === '--require-gpu') { args.requireGpu = true; }
    else if (k === '--max-sec-per-frame') { args.maxSecPerFrame = Number(v); i++; }
    else if (k === '--stats-json') { args.statsJson = v; i++; }
  }
  return args;
}

const MIME = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.json': 'application/json',
  '.css': 'text/css'
};

const state = {
  statsPath: null,
  stats: {}
};

function writeStats(patch) {
  if (patch) Object.assign(state.stats, patch);
  state.stats.finishedAt = new Date().toISOString();
  if (!state.statsPath) return;
  try {
    const target = path.resolve(state.statsPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(state.stats, null, 2) + '\n');
  } catch (err) {
    console.error('[STATS] could not write stats json:', err.message);
  }
}

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanPath = decodeURIComponent(req.url.split('?')[0]);
      const rel = cleanPath === '/' ? 'engine/index.html' : cleanPath.replace(/^\/+/, '');
      const full = path.join(rootDir, rel);
      if (!full.startsWith(rootDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(full);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function steadyAverage(times) {
  const sample = times.length > WARMUP_FRAMES ? times.slice(WARMUP_FRAMES) : times;
  return sample.reduce((a, b) => a + b, 0) / sample.length;
}

let ffmpegProc = null;
let ffmpegClosed = false;
let ffmpegExitCode = null;
let ffmpegSignal = null;
let ffmpegStdinError = null;
let browserRef = null;
let serverRef = null;

async function finalizeFfmpeg(forceKill = false) {
  if (!ffmpegProc || ffmpegClosed) return;
  try {
    ffmpegProc.stdin.end();
  } catch {
    /* already closed */
  }
  if (forceKill) {
    try { ffmpegProc.kill('SIGKILL'); } catch { /* ignore */ }
  }
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!ffmpegClosed) {
        try { ffmpegProc.kill('SIGKILL'); } catch { /* ignore */ }
      }
      resolve();
    }, forceKill ? 3000 : 30000);
    ffmpegProc.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function shutdown(code, reason, patch) {
  writeStats({ ok: false, reason, ...patch });
  await finalizeFfmpeg(true);
  if (browserRef) {
    try { await browserRef.close(); } catch { /* ignore */ }
  }
  if (serverRef) {
    try { serverRef.close(); } catch { /* ignore */ }
  }
  process.exit(code);
}

function findNvidiaLib(prefixes) {
  const dirs = ['/usr/lib64-nvidia', '/usr/lib/x86_64-linux-gnu', '/usr/local/nvidia/lib64', '/usr/lib'];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const prefix of prefixes) {
      const exact = path.join(dir, `${prefix}.0`);
      if (fs.existsSync(exact)) return exact;
      const bare = path.join(dir, prefix);
      if (fs.existsSync(bare)) return bare;
    }
    try {
      const entries = fs.readdirSync(dir);
      for (const prefix of prefixes) {
        const match = entries.find((e) => e.startsWith(prefix));
        if (match) return path.join(dir, match);
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

function writeIcdFile(preferredPath, fallbackPath, content) {
  for (const target of [preferredPath, fallbackPath]) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      return target;
    } catch {
      /* try fallback */
    }
  }
  return null;
}

function prepareNvidiaGraphicsEnv() {
  const env = { ...process.env };
  const eglLib = findNvidiaLib(['libEGL_nvidia.so']);
  const glxLib = findNvidiaLib(['libGLX_nvidia.so', 'libvulkan_nvidia.so']);
  const info = { eglLib, glxLib, eglIcd: null, vkIcd: null };

  const libDirs = new Set();
  if (eglLib) libDirs.add(path.dirname(eglLib));
  if (glxLib) libDirs.add(path.dirname(glxLib));
  if (libDirs.size > 0) {
    const extra = [...libDirs].join(':');
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${extra}:${env.LD_LIBRARY_PATH}` : extra;
  }

  if (eglLib) {
    const eglJson = JSON.stringify(
      { file_format_version: '1.0.0', ICD: { library_path: eglLib } },
      null,
      2
    ) + '\n';
    const eglIcd = writeIcdFile(
      '/usr/share/glvnd/egl_vendor.d/10_nvidia.json',
      '/tmp/10_nvidia.json',
      eglJson
    );
    if (eglIcd) {
      env.__EGL_VENDOR_LIBRARY_FILENAMES = eglIcd;
      info.eglIcd = eglIcd;
    }
  }

  const vkLib = glxLib || eglLib;
  if (vkLib) {
    const existingVk = ['/usr/share/vulkan/icd.d/nvidia_icd.json', '/etc/vulkan/icd.d/nvidia_icd.json']
      .find((p) => fs.existsSync(p));
    let vkIcd = existingVk || null;
    if (!vkIcd) {
      const vkJson = JSON.stringify(
        { file_format_version: '1.0.0', ICD: { library_path: vkLib, api_version: '1.3.0' } },
        null,
        2
      ) + '\n';
      vkIcd = writeIcdFile(
        '/usr/share/vulkan/icd.d/nvidia_icd.json',
        '/tmp/nvidia_icd.json',
        vkJson
      );
    }
    if (vkIcd) {
      env.VK_ICD_FILENAMES = vkIcd;
      env.VK_DRIVER_FILES = vkIcd;
      info.vkIcd = vkIcd;
    }
  }

  return { env, info };
}

function buildGpuCandidates(gpuMode, requireGpu) {
  const base = [
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage'
  ];
  const hwBase = [...base, '--disable-gpu-sandbox', '--disable-software-rasterizer'];
  const catalog = {
    'chromium-vulkan': {
      name: 'chromium-vulkan',
      launch: {
        channel: 'chromium',
        headless: true,
        args: [
          ...hwBase,
          '--use-gl=angle',
          '--use-angle=vulkan',
          '--enable-features=Vulkan',
          '--disable-vulkan-surface'
        ]
      }
    },
    'shell-vulkan': {
      name: 'shell-vulkan',
      launch: {
        headless: true,
        args: [
          ...hwBase,
          '--use-gl=angle',
          '--use-angle=vulkan',
          '--enable-features=Vulkan',
          '--disable-vulkan-surface'
        ]
      }
    },
    'chromium-gl-egl': {
      name: 'chromium-gl-egl',
      launch: {
        channel: 'chromium',
        headless: true,
        args: [...hwBase, '--use-gl=angle', '--use-angle=gl-egl']
      }
    },
    'chromium-gles-egl': {
      name: 'chromium-gles-egl',
      launch: {
        channel: 'chromium',
        headless: true,
        args: [...hwBase, '--use-gl=angle', '--use-angle=gles-egl']
      }
    },
    'chromium-egl': {
      name: 'chromium-egl',
      launch: {
        channel: 'chromium',
        headless: true,
        args: [...hwBase, '--use-gl=egl']
      }
    },
    swiftshader: {
      name: 'swiftshader',
      launch: {
        headless: true,
        args: [...base, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
      }
    },
    auto: {
      name: 'auto',
      launch: { headless: true, args: base }
    }
  };

  if (catalog[gpuMode]) return [catalog[gpuMode]];
  const hwOrder = [
    catalog['chromium-gl-egl'],
    catalog['chromium-gles-egl'],
    catalog['chromium-egl'],
    catalog['chromium-vulkan'],
    catalog['shell-vulkan']
  ];
  if (gpuMode === 'vulkan') {
    return requireGpu ? hwOrder : [catalog['chromium-vulkan'], catalog['shell-vulkan']];
  }
  if (gpuMode === 'gl-egl') {
    return requireGpu
      ? [catalog['chromium-gl-egl'], ...hwOrder.filter((c) => c.name !== 'chromium-gl-egl')]
      : [catalog['chromium-gl-egl']];
  }
  if (gpuMode === 'egl') {
    return requireGpu
      ? [catalog['chromium-gl-egl'], catalog['chromium-gles-egl'], catalog['chromium-egl'], catalog['chromium-vulkan'], catalog['shell-vulkan']]
      : [catalog['chromium-gl-egl'], catalog['chromium-egl']];
  }
  if (gpuMode === 'auto-gpu') {
    return hwOrder;
  }
  return [catalog.auto];
}

async function probeWebGL(page) {
  const webgl = await page.evaluate(() => {
    if (typeof window.__WEBGL_INFO__ === 'function') {
      return window.__WEBGL_INFO__();
    }
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { ok: false, vendor: 'none', renderer: 'none', version: 'none' };
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const version = gl.getParameter(gl.VERSION);
    return { ok: true, vendor: String(vendor), renderer: String(renderer), version: String(version) };
  });
  const software = !webgl.ok || SOFTWARE_RENDERER.test(`${webgl.vendor} ${webgl.renderer}`);
  return { webgl, software };
}

async function launchBrowserWithProbe(opts, targetUrl, width, height) {
  const candidates = buildGpuCandidates(opts.gpu, opts.requireGpu);
  const useNvidiaEnv = opts.gpu !== 'swiftshader';
  const { env: gpuEnv, info: gpuEnvInfo } = useNvidiaEnv
    ? prepareNvidiaGraphicsEnv()
    : { env: { ...process.env }, info: null };
  if (gpuEnvInfo) {
    state.stats.gpuEnv = gpuEnvInfo;
    console.log(`[GPU ENV] eglLib=${gpuEnvInfo.eglLib || 'none'} glxLib=${gpuEnvInfo.glxLib || 'none'} eglIcd=${gpuEnvInfo.eglIcd || 'none'} vkIcd=${gpuEnvInfo.vkIcd || 'none'}`);
  }

  const probeLog = [];
  let lastResult = null;
  let lastError = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const isLast = i === candidates.length - 1;
    let browser = null;
    const consoleErrors = [];
    try {
      if (candidates.length > 1) {
        console.log(`[GPU PROBE] trying backend ${candidate.name} (${i + 1}/${candidates.length})...`);
      }
      browser = await chromium.launch({ ...candidate.launch, env: gpuEnv });
      const page = await browser.newPage({ viewport: { width, height } });
      page.on('pageerror', (err) => {
        const text = String((err && err.message) || err);
        if (consoleErrors.length < 30) consoleErrors.push(`[PAGE] ${text}`);
        console.error('[PAGE ERROR]', err);
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text();
          if (consoleErrors.length < 30) consoleErrors.push(`[CONSOLE] ${text}`);
          console.error('[CONSOLE ERROR]', text);
        }
      });

      await page.goto(targetUrl, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => typeof window.__RENDER_FRAME__ === 'function', { timeout: 120000 });
      const { webgl, software } = await probeWebGL(page);
      let engineDiag = null;
      try {
        engineDiag = await page.evaluate(() => (typeof window.__ENGINE_DIAG__ === 'function' ? window.__ENGINE_DIAG__() : null));
      } catch (diagErr) {
        engineDiag = { error: String((diagErr && diagErr.message) || diagErr) };
      }
      const contextOk = !engineDiag || (!engineDiag.contextLostAfter && engineDiag.glErrorAfter === 0);
      const renderedOk = !engineDiag || (typeof engineDiag.litCenterPixelsAt3s !== 'number' || engineDiag.litCenterPixelsAt3s > 0);
      const healthy = webgl.ok && (!opts.requireGpu || !software) && contextOk && renderedOk;

      probeLog.push({
        backend: candidate.name,
        ok: webgl.ok,
        software,
        contextLost: engineDiag ? Boolean(engineDiag.contextLostAfter) : false,
        litAt3s: engineDiag ? engineDiag.litCenterPixelsAt3s : null,
        renderer: webgl.renderer
      });

      if (healthy || isLast) {
        return { browser, page, webgl, software, backend: candidate.name, probeLog, consoleErrors, engineDiag };
      }

      console.log(
        `[GPU PROBE] ${candidate.name} rejected (software=${software}, contextOk=${contextOk}, renderedOk=${renderedOk}, renderer=${webgl.renderer}); trying next...`
      );
      lastResult = { webgl, software, backend: candidate.name, consoleErrors, engineDiag };
      await browser.close();
      browser = null;
    } catch (err) {
      lastError = err;
      const msg = String((err && err.message) || err).split('\n')[0];
      probeLog.push({ backend: candidate.name, ok: false, software: true, error: msg });
      console.error(`[GPU PROBE] ${candidate.name} failed:`, msg);
      if (browser) {
        try { await browser.close(); } catch { /* ignore */ }
      }
      if (isLast) {
        if (lastResult) {
          return { browser: null, page: null, ...lastResult, probeLog };
        }
        state.stats.probeLog = probeLog;
        throw lastError;
      }
    }
  }
  state.stats.probeLog = probeLog;
  throw lastError || new Error('No Chromium GPU backend succeeded');
}

async function main() {
  const opts = parseArgs(process.argv);
  const rootDir = process.cwd();
  const sceneFile = path.resolve(rootDir, opts.scene);
  state.statsPath = opts.statsJson;
  state.stats = {
    ok: false,
    reason: 'not_started',
    startedAt: new Date().toISOString(),
    scene: opts.scene,
    out: opts.out,
    gpuMode: opts.gpu,
    requireGpu: opts.requireGpu,
    maxSecPerFrame: opts.maxSecPerFrame
  };

  const sceneCfg = JSON.parse(fs.readFileSync(sceneFile, 'utf8'));

  try {
    execSync('ffmpeg -version', { stdio: 'ignore' });
  } catch {
    throw new Error('FFmpeg is not installed or not in PATH. Install ffmpeg before rendering.');
  }

  const fps = opts.fps || sceneCfg.fps || 60;
  const width = opts.width || sceneCfg.width || 1920;
  const height = opts.height || sceneCfg.height || 1080;
  const duration = sceneCfg.duration || 32;

  const totalFrames = Math.round(duration * fps);
  const perShard = Math.ceil(totalFrames / opts.shards);
  const shardStart = opts.shard * perShard;
  const shardEnd = Math.min(totalFrames, shardStart + perShard);

  if (opts.frames != null && (!Number.isFinite(opts.frames) || opts.frames <= 0)) {
    throw new Error(`--frames must be a positive integer, got ${opts.frames}`);
  }
  if (opts.startFrame != null && (!Number.isFinite(opts.startFrame) || opts.startFrame < 0 || opts.startFrame >= totalFrames)) {
    throw new Error(`--start-frame ${opts.startFrame} is outside [0, ${totalFrames - 1}]`);
  }

  const startFrame = opts.startFrame != null ? opts.startFrame : shardStart;
  const span = opts.frames != null ? opts.frames : shardEnd - shardStart;
  const endFrame = Math.min(totalFrames, startFrame + span);

  if (startFrame >= endFrame) {
    console.log(`Shard ${opts.shard} has 0 frames to render. Skipping.`);
    writeStats({ ok: true, reason: 'empty_range', totalFrames, startFrame, endFrame, framesRendered: 0 });
    return;
  }

  if (opts.requireGpu) {
    if (opts.gpu === 'swiftshader') {
      throw new Error('--require-gpu cannot be combined with --gpu swiftshader');
    }
    if (opts.gpu === 'auto') {
      opts.gpu = 'auto-gpu';
      console.log('[GPU GATE] --require-gpu implies --gpu auto-gpu');
    }
  }

  Object.assign(state.stats, {
    fps, width, height, totalFrames, startFrame, endFrame, gpuMode: opts.gpu
  });

  console.log(`Rendering frames [${startFrame}..${endFrame - 1}] of ${totalFrames} (${width}x${height} @ ${fps}fps, gpu=${opts.gpu})`);

  const { server, url } = await startStaticServer(rootDir);
  serverRef = server;

  const targetUrl = `${url}/engine/index.html?headless=1&scene=/${opts.scene}&width=${width}&height=${height}`;
  const launched = await launchBrowserWithProbe(opts, targetUrl, width, height);
  const { browser, page, webgl, software, backend, probeLog, consoleErrors = [], engineDiag = null } = launched;
  browserRef = browser;

  Object.assign(state.stats, { gpuBackend: backend, probeLog, engineDiag, consoleErrors, webgl: { ...webgl, software } });

  console.log(`[WEBGL] Backend: ${backend} | Vendor: ${webgl.vendor} | Renderer: ${webgl.renderer}`);
  console.log(`[WEBGL] Version: ${webgl.version} | software=${software}`);
  if (engineDiag) {
    console.log(`[ENGINE DIAG] ${JSON.stringify(engineDiag)}`);
  }

  if (opts.requireGpu && (software || !webgl.ok || (engineDiag && engineDiag.contextLostAfter))) {
    console.error(`[GPU GATE] refusing to render on software/lost renderer: ${webgl.renderer}`);
    await shutdown(EXIT_GPU_GATE, 'gpu_gate', { framesRendered: 0 });
    return;
  }

  const outDir = path.dirname(path.resolve(rootDir, opts.out));
  fs.mkdirSync(outDir, { recursive: true });

  const ffmpeg = spawn('ffmpeg', [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', String(fps),
    '-i', '-',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-crf', '16',
    '-preset', 'fast',
    opts.out
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  ffmpegProc = ffmpeg;

  ffmpeg.stdin.on('error', (err) => {
    ffmpegStdinError = err;
    console.error('[FFMPEG STDIN ERROR]', err.message || err);
  });
  ffmpeg.on('error', (err) => {
    console.error('[FFMPEG SPAWN ERROR]', err);
    ffmpegClosed = true;
    state.stats.error = String(err.message || err);
    writeStats({ ok: false, reason: 'ffmpeg_spawn_error' });
    process.exit(EXIT_FATAL);
  });
  ffmpeg.on('close', (code, signal) => {
    ffmpegClosed = true;
    ffmpegExitCode = code;
    ffmpegSignal = signal;
  });

  const shardCount = endFrame - startFrame;
  const gateEvery = Math.max(1, Math.floor(shardCount / 10));
  const progressEvery = Math.max(1, Math.floor(shardCount / 10));
  const frameTimes = [];
  let firstFrameSec = null;

  for (let f = startFrame; f < endFrame; f++) {
    if (ffmpegClosed || ffmpegStdinError) {
      throw new Error(
        `FFmpeg terminated early before frame ${f}: code=${ffmpegExitCode} signal=${ffmpegSignal || 'none'} err=${ffmpegStdinError?.message || 'none'}`
      );
    }

    const t = f / fps;
    const started = process.hrtime.bigint();
    await page.evaluate((timeSec) => window.__RENDER_FRAME__(timeSec), t);
    const frameBuf = await page.screenshot({ type: 'jpeg', quality: 95, timeout: 120000 });
    const elapsed = Number(process.hrtime.bigint() - started) / 1e9;

    if (firstFrameSec == null) firstFrameSec = elapsed;
    frameTimes.push(elapsed);

    if (!ffmpeg.stdin.write(frameBuf)) {
      await new Promise((r) => ffmpeg.stdin.once('drain', r));
    }

    const done = f - startFrame + 1;
    if (done % progressEvery === 0 || done === shardCount) {
      const steady = steadyAverage(frameTimes);
      console.log(`Frames: ${done}/${shardCount} (${Math.round((done / shardCount) * 100)}%) — ${steady.toFixed(3)}s/frame`);
    }

    const shouldCheckGate =
      opts.maxSecPerFrame != null &&
      ((frameTimes.length > WARMUP_FRAMES && (done % gateEvery === 0 || done === shardCount)) ||
        (done === shardCount && shardCount <= WARMUP_FRAMES));

    if (shouldCheckGate) {
      const steady = steadyAverage(frameTimes);
      if (steady > opts.maxSecPerFrame) {
        console.error(`[SPEED GATE] ${steady.toFixed(3)}s/frame exceeds --max-sec-per-frame ${opts.maxSecPerFrame} after ${done} frames`);
        await shutdown(EXIT_SPEED_GATE, 'speed_gate', {
          framesRendered: frameTimes.length,
          firstFrameSec,
          secPerFrame: steady,
          estimatedFullMinutes: (steady * totalFrames) / 60
        });
        return;
      }
    }
  }

  await finalizeFfmpeg(false);
  if (ffmpegStdinError) {
    throw new Error(`FFmpeg stdin error: ${ffmpegStdinError.message || ffmpegStdinError}`);
  }
  if (ffmpegExitCode !== 0) {
    throw new Error(`FFmpeg exited with code ${ffmpegExitCode} (signal ${ffmpegSignal || 'none'})`);
  }

  const steady = steadyAverage(frameTimes);
  const estimatedFullMinutes = (steady * totalFrames) / 60;
  const stats = {
    framesRendered: frameTimes.length,
    firstFrameSec,
    secPerFrame: steady,
    estimatedFullMinutes
  };
  Object.assign(state.stats, stats);

  console.log(`[STATS] frames=${frameTimes.length} firstFrame=${firstFrameSec.toFixed(3)}s secPerFrame=${steady.toFixed(3)}s`);
  console.log(`[STATS] totalFrames=${totalFrames} estimatedFull=${estimatedFullMinutes.toFixed(1)}min`);
  console.log(`[STATS] renderer=${webgl.renderer}`);

  await browser.close();
  server.close();

  writeStats({ ok: true, reason: null, consoleErrors, ...stats });
  console.log(`Done: ${opts.out}`);
}

main().catch(async (err) => {
  console.error(err);
  state.stats.ok = false;
  state.stats.reason = state.stats.reason && state.stats.reason !== 'not_started' ? state.stats.reason : 'error';
  state.stats.error = String((err && err.message) || err);
  writeStats();
  await finalizeFfmpeg(true);
  if (browserRef) {
    try { await browserRef.close(); } catch { /* ignore */ }
  }
  if (serverRef) {
    try { serverRef.close(); } catch { /* ignore */ }
  }
  process.exit(EXIT_FATAL);
});
