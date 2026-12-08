# Cosmic Visual Pipeline

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/ALWAQAD-afk/cosmic-visual-pipeline/blob/main/colab/render_colab.ipynb)

A hybrid, data-driven **Three.js + GLSL** video rendering pipeline designed for pure kinetic visual shows (nebulae, raymarched black holes, wormholes, and quantum atoms) with zero hardcoded stories.

## Architecture
- `engine/` — Three.js + `UnrealBloomPass` + GLSL shaders with deterministic `window.__RENDER_FRAME__(t)` hook and live browser preview HUD.
- `scenes/` — JSON scene timelines (`cosmic_journey.json`).
- `render/render.mjs` — Deterministic Playwright + FFmpeg piped renderer supporting shard splitting (`--shard`, `--shards`).
- `render/render_colab.mjs` — Shadow superset for the Colab GPU lane (GPU gate, per-frame stats, resumable chunks). GitHub Actions does not use it.
- `.github/workflows/render.yml` — Parallel GitHub Actions **Matrix Sharding** workflow (great for triggering from mobile).
- `colab/render_gpu.ipynb` — Google Colab T4 GPU notebook for fast 60fps rendering.

## Quick Usage
1. **Local preview:** `npm install && npm run preview` then open `http://localhost:4173/engine/index.html`.
2. **GitHub Actions:** Push to GitHub → Actions → **Render Cosmic Video (Matrix Sharding)** → Run workflow.
3. **Google Colab:** Open `colab/render_gpu.ipynb` and run all cells on a T4 GPU.
