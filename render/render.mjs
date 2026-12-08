import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { chromium } from 'playwright';

function parseArgs(argv) {
  const args = {
    scene: 'scenes/cosmic_journey.json',
    fps: null,
    width: null,
    height: null,
    shard: 0,
    shards: 1,
    out: 'output.mp4',
    gpu: 'auto'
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

async function main() {
  const opts = parseArgs(process.argv);
  const rootDir = process.cwd();
  const sceneFile = path.resolve(rootDir, opts.scene);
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
  const startFrame = opts.shard * perShard;
  const endFrame = Math.min(totalFrames, startFrame + perShard);

  if (startFrame >= endFrame) {
    console.log(`Shard ${opts.shard} has 0 frames to render. Skipping.`);
    process.exit(0);
  }

  console.log(`Rendering shard ${opts.shard + 1}/${opts.shards}: frames [${startFrame}..${endFrame - 1}] (${width}x${height} @ ${fps}fps)`);

  const { server, url } = await startStaticServer(rootDir);

  const glArgs = ['--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'];
  if (opts.gpu === 'egl') {
    glArgs.push('--use-gl=angle', '--use-angle=egl');
  } else if (opts.gpu === 'swiftshader') {
    glArgs.push('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }

  const browser = await chromium.launch({ headless: true, args: glArgs });
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (err) => console.error('[PAGE ERROR]', err));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[CONSOLE ERROR]', msg.text());
  });

  const targetUrl = `${url}/engine/index.html?headless=1&scene=/${opts.scene}&width=${width}&height=${height}`;
  await page.goto(targetUrl, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof window.__RENDER_FRAME__ === 'function', { timeout: 30000 });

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

  ffmpeg.on('error', (err) => {
    console.error('[FFMPEG SPAWN ERROR]', err);
    process.exit(1);
  });

  const shardCount = endFrame - startFrame;
  for (let f = startFrame; f < endFrame; f++) {
    const t = f / fps;
    await page.evaluate((timeSec) => window.__RENDER_FRAME__(timeSec), t);
    const frameBuf = await page.screenshot({ type: 'jpeg', quality: 95 });
    if (!ffmpeg.stdin.write(frameBuf)) {
      await new Promise((r) => ffmpeg.stdin.once('drain', r));
    }
    const done = f - startFrame + 1;
    if (done % Math.max(1, Math.floor(shardCount / 10)) === 0 || done === shardCount) {
      console.log(`Shard ${opts.shard}: ${done}/${shardCount} frames (${Math.round((done / shardCount) * 100)}%)`);
    }
  }

  ffmpeg.stdin.end();
  await new Promise((resolve, reject) => {
    ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`FFmpeg exited with ${code}`))));
  });

  await browser.close();
  server.close();
  console.log(`Done: ${opts.out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
