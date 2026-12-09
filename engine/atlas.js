import * as THREE from 'three';

export const ATLAS_COLS = 8;
export const ATLAS_ROWS = 16;
export const ATLAS_CELLS = ATLAS_COLS * ATLAS_ROWS;

export function createWordAtlas(termsConfig) {
  const arabic = termsConfig?.arabic || ['أفق الحدث', 'ثقب أسود', 'نواة الذرة'];
  const english = termsConfig?.english || ['SINGULARITY', 'EVENT HORIZON', 'QUANTUM'];
  const code = termsConfig?.code || ['const g = G * M / (r * r);', 'vec3 p = ro + rd * t;'];

  const allItems = [];
  for (let i = 0; i < ATLAS_CELLS; i++) {
    const bucket = i % 3;
    if (bucket === 0) {
      allItems.push({ text: arabic[i % arabic.length], kind: 'ar' });
    } else if (bucket === 1) {
      allItems.push({ text: english[i % english.length], kind: 'en' });
    } else {
      allItems.push({ text: code[i % code.length], kind: 'code' });
    }
  }

  const size = 2048;
  const cellW = size / ATLAS_COLS;
  const cellH = size / ATLAS_ROWS;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < ATLAS_CELLS; i++) {
    const col = i % ATLAS_COLS;
    const row = Math.floor(i / ATLAS_COLS);
    const cx = col * cellW + cellW * 0.5;
    const cy = row * cellH + cellH * 0.5;
    const item = allItems[i];

    ctx.save();
    if (item.kind === 'ar') {
      ctx.direction = 'rtl';
      ctx.font = '700 32px "Noto Sans Arabic", "Amiri", "Segoe UI", Tahoma, sans-serif';
    } else if (item.kind === 'code') {
      ctx.direction = 'ltr';
      ctx.font = '600 18px "JetBrains Mono", "Fira Code", monospace';
    } else {
      ctx.direction = 'ltr';
      ctx.font = '700 24px "Inter", "Segoe UI", Arial, sans-serif';
    }

    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(255,255,255,0.65)';
    ctx.shadowBlur = 8;
    ctx.fillText(item.text, cx, cy, cellW - 18);
    ctx.restore();
  }

  let nonZeroPixels = 0;
  try {
    const sample = ctx.getImageData(0, 0, size, size).data;
    for (let p = 3; p < sample.length; p += 64) {
      if (sample[p] > 10) nonZeroPixels++;
    }
  } catch {
    nonZeroPixels = -1;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  texture.userData.nonZeroSamples = nonZeroPixels;

  return texture;
}
