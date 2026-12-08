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
let browserRef = null;
let serverRef = null;

async function finalizeFfmpeg() {
  if (!ffmpegProc || ffmpegClosed) return;
  try {
    ffmpegProc.stdin.end();
  } catch {
    /* already closed */
  }
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 15000);
    ffmpegProc.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function shutdown(code, reason, patch) {
  writeStats({ ok: false, reason, ...patch });
  await finalizeFfmpeg();
  if (browserRef) {
    try { await browserRef.close(); } catch { /* ignore */ }
  }
  if (serverRef) {
    try { serverRef.close(); } catch { /* ignore */ }
  }
  process.exit(code);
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
      opts.gpu = 'egl';
      console.log('[GPU GATE] --require-gpu implies --gpu egl');
    }
  }

  Object.assign(state.stats, {
    fps, width, height, totalFrames, startFrame, endFrame, gpuMode: opts.gpu
  });

  console.log(`Rendering frames [${startFrame}..${endFrame - 1}] of ${totalFrames} (${width}x${height} @ ${fps}fps, gpu=${opts.gpu})`);

  const { server, url } = await startStaticServer(rootDir);
  serverRef = server;

  const glArgs = ['--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage'];
  if (opts.gpu === 'egl') {
    glArgs.push('--use-gl=angle', '--use-angle=egl', '--disable-gpu-sandbox');
  } else if (opts.gpu === 'swiftshader') {
    glArgs.push('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }

  const browser = await chromium.launch({ headless: true, args: glArgs });
  browserRef = browser;
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (err) => console.error('[PAGE ERROR]', err));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[CONSOLE ERROR]', msg.text());
  });

  const targetUrl = `${url}/engine/index.html?headless=1&scene=/${opts.scene}&width=${width}&height=${height}`;
  await page.goto(targetUrl, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof window.__RENDER_FRAME__ === 'function', { timeout: 120000 });

  const webgl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { ok: false, vendor: 'none', renderer: 'none', version: 'none' };
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const version = gl.getParameter(gl.VERSION);
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return { ok: true, vendor: String(vendor), renderer: String(renderer), version: String(version) };
  });

  const software = !webgl.ok || SOFTWARE_RENDERER.test(`${webgl.vendor} ${webgl.renderer}`);
  Object.assign(state.stats, { webgl: { ...webgl, software } });

  console.log(`[WEBGL] Vendor: ${webgl.vendor} | Renderer: ${webgl.renderer}`);
  console.log(`[WEBGL] Version: ${webgl.version} | software=${software}`);

  if (opts.requireGpu && software) {
    console.error(`[GPU GATE] refusing to render on a software/absent renderer: ${webgl.renderer}`);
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

  ffmpeg.on('error', (err) => {
    console.error('[FFMPEG SPAWN ERROR]', err);
    ffmpegClosed = true;
    state.stats.error = String(err.message || err);
    writeStats({ ok: false, reason: 'ffmpeg_spawn_error' });
    process.exit(EXIT_FATAL);
  });
  ffmpeg.on('close', () => {
    ffmpegClosed = true;
  });

  const shardCount = endFrame - startFrame;
  const gateEvery = Math.max(1, Math.floor(shardCount / 10));
  const progressEvery = Math.max(1, Math.floor(shardCount / 10));
  const frameTimes = [];
  let firstFrameSec = null;

  for (let f = startFrame; f < endFrame; f++) {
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

    if (opts.maxSecPerFrame != null && frameTimes.length > WARMUP_FRAMES && done % gateEvery === 0) {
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

  await finalizeFfmpeg();
  if (!ffmpegClosed) {
    await new Promise((resolve) => ffmpeg.once('close', resolve));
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

  writeStats({ ok: true, reason: null, ...stats });
  console.log(`Done: ${opts.out}`);
}

main().catch(async (err) => {
  console.error(err);
  state.stats.ok = false;
  state.stats.reason = state.stats.reason && state.stats.reason !== 'not_started' ? state.stats.reason : 'error';
  state.stats.error = String((err && err.message) || err);
  writeStats();
  await finalizeFfmpeg();
  if (browserRef) {
    try { await browserRef.close(); } catch { /* ignore */ }
  }
  if (serverRef) {
    try { serverRef.close(); } catch { /* ignore */ }
  }
  process.exit(EXIT_FATAL);
});
