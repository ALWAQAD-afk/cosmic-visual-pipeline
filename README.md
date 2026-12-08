# Cosmic Visual Pipeline

A hybrid, data-driven **Three.js + GLSL** video rendering pipeline designed for pure kinetic visual shows (nebulae, raymarched black holes, wormholes, and quantum atoms) with zero hardcoded stories.

## Architecture
- `engine/` — Three.js + `UnrealBloomPass` + GLSL shaders with deterministic `window.__RENDER_FRAME__(t)` hook and live browser preview HUD.
- `scenes/` — JSON scene timelines (`cosmic_journey.json`).
- `render/render.mjs` — Deterministic Playwright + FFmpeg piped renderer supporting shard splitting (`--shard`, `--shards`).
- `.github/workflows/render.yml` — Parallel GitHub Actions **Matrix Sharding** workflow (great for triggering from mobile).
- `colab/render_gpu.ipynb` — Google Colab T4 GPU notebook for fast 60fps rendering.

## Quick Usage
1. **Local preview:** `npm install && npm run preview` then open `http://localhost:4173/engine/index.html`.
2. **GitHub Actions:** Push to GitHub → Actions → **Render Cosmic Video (Matrix Sharding)** → Run workflow.
3. **Google Colab:** Open `colab/render_gpu.ipynb` and run all cells on a T4 GPU.
