import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ATLAS_COLS, ATLAS_ROWS, ATLAS_CELLS, createWordAtlas } from './atlas.js';

const params = new URLSearchParams(window.location.search);
const isHeadless = params.get('headless') === '1';
if (isHeadless) document.body.classList.add('headless');

const scenePath = params.get('scene') || '/scenes/cosmic_journey.json';
const sceneConfig = await fetch(scenePath).then((r) => r.json());

const width = Number(params.get('width')) || sceneConfig.width || window.innerWidth;
const height = Number(params.get('height')) || sceneConfig.height || window.innerHeight;

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: true
});
renderer.setSize(width, height, false);
renderer.setPixelRatio(isHeadless ? 1 : Math.min(window.devicePixelRatio, 1.5));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#020307');
scene.fog = new THREE.FogExp2('#020307', 0.022);

const camera = new THREE.PerspectiveCamera(58, width / height, 0.1, 250);
camera.position.set(0, 0, 14);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(width, height),
  sceneConfig.bloom?.strength ?? 1.05,
  sceneConfig.bloom?.radius ?? 0.42,
  sceneConfig.bloom?.threshold ?? 0.24
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

try {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
} catch {
  /* ignore font readiness errors */
}
const wordAtlas = createWordAtlas(sceneConfig.terms);

function createWordLayer(count, baseScale = [2.2, 1.1]) {
  const geo = new THREE.PlaneGeometry(baseScale[0], baseScale[1]);
  const aCell = new Float32Array(count);
  const aColor = new Float32Array(count * 3);
  const aAlpha = new Float32Array(count);

  geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(aCell, 1));
  geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(aColor, 3));
  geo.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(aAlpha, 1));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uAtlas: { value: wordAtlas },
      uOpacity: { value: 1.0 },
      uCols: { value: ATLAS_COLS },
      uRows: { value: ATLAS_ROWS }
    },
    vertexShader: `
      #ifndef USE_INSTANCING
        attribute mat4 instanceMatrix;
      #endif
      attribute float aCell;
      attribute vec3 aColor;
      attribute float aAlpha;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vDepthFade;
      uniform float uCols;
      uniform float uRows;

      void main() {
        float col = mod(aCell, uCols);
        float row = floor(aCell / uCols);
        float u0 = col / uCols;
        float v0 = 1.0 - (row + 1.0) / uRows;
        vUv = vec2(u0 + uv.x / uCols, v0 + uv.y / uRows);
        vColor = aColor;
        vAlpha = aAlpha;

        vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        float dist = -mvPos.z;
        vDepthFade = smoothstep(0.4, 2.2, dist) * (1.0 - smoothstep(26.0, 56.0, dist));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform sampler2D uAtlas;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vDepthFade;

      void main() {
        vec4 tex = texture2D(uAtlas, vUv);
        float alpha = tex.a * vAlpha * uOpacity * vDepthFade;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(tex.rgb * vColor, alpha);
      }
    `
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;
  return { mesh, geo, aCell, aColor, aAlpha, mat };
}

function markLayerAttrsDirty(layer) {
  layer.geo.attributes.aCell.needsUpdate = true;
  layer.geo.attributes.aColor.needsUpdate = true;
  layer.geo.attributes.aAlpha.needsUpdate = true;
}

function seeded(i, salt = 1.0) {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const dummy = new THREE.Object3D();
const tmpColor = new THREE.Color();

// ---------------- LAYER 1: COSMIC WORD SPHERE & IRIS (2,400 words) ----------------
const SPHERE_COUNT = 2400;
const sphereLayer = createWordLayer(SPHERE_COUNT, [2.25, 1.12]);
const sphereData = [];
for (let i = 0; i < SPHERE_COUNT; i++) {
  const shell = i % 3;
  const radius = 5.5 + shell * 3.4 + seeded(i, 1) * 1.1;
  const phi = Math.acos(1 - 2 * ((i + 0.5) / SPHERE_COUNT));
  const theta = Math.PI * (1 + Math.sqrt(5)) * i;
  sphereLayer.aCell[i] = i % ATLAS_CELLS;

  if (shell === 0) tmpColor.set('#38bdf8');
  else if (shell === 1) tmpColor.set('#a855f7');
  else tmpColor.set('#fbbf24');
  tmpColor.multiplyScalar(1.35);

  sphereLayer.aColor[i * 3] = tmpColor.r;
  sphereLayer.aColor[i * 3 + 1] = tmpColor.g;
  sphereLayer.aColor[i * 3 + 2] = tmpColor.b;
  sphereLayer.aAlpha[i] = 0.85;

  sphereData.push({ radius, phi, theta, speed: (shell % 2 === 0 ? 1 : -1) * (0.12 + shell * 0.06) });
}
markLayerAttrsDirty(sphereLayer);
scene.add(sphereLayer.mesh);

// ---------------- LAYER 2: HIGH-SPEED CODE TUNNEL (3,000 words) ----------------
const TUNNEL_COUNT = 3000;
const tunnelLayer = createWordLayer(TUNNEL_COUNT, [2.45, 1.22]);
const tunnelData = [];
for (let i = 0; i < TUNNEL_COUNT; i++) {
  const angle = seeded(i, 2) * Math.PI * 2;
  const radius = 2.8 + seeded(i, 3) * 3.4;
  const z = -seeded(i, 4) * 65.0;
  tunnelLayer.aCell[i] = (i * 3 + 2) % ATLAS_CELLS;
  const mixRatio = seeded(i, 5);
  tmpColor.set('#06b6d4').lerp(new THREE.Color('#6366f1'), mixRatio);
  if (mixRatio > 0.86) tmpColor.set('#f472b6');
  tmpColor.multiplyScalar(1.4);

  tunnelLayer.aColor[i * 3] = tmpColor.r;
  tunnelLayer.aColor[i * 3 + 1] = tmpColor.g;
  tunnelLayer.aColor[i * 3 + 2] = tmpColor.b;
  tunnelLayer.aAlpha[i] = 0.9;

  tunnelData.push({ angle, radius, z, speed: 12.0 + seeded(i, 6) * 8.0 });
}
markLayerAttrsDirty(tunnelLayer);
scene.add(tunnelLayer.mesh);

// ---------------- LAYER 3: TYPOGRAPHIC BLACK HOLE (4,500 words + Lensing Halo) ----------------
const bhQuadMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  uniforms: {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uProgress: { value: 0 },
    uResolution: { value: new THREE.Vector2(width, height) }
  },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `
    precision highp float;
    varying vec2 vUv;
    uniform float uTime;
    uniform float uOpacity;
    uniform float uProgress;
    uniform vec2 uResolution;
    void main() {
      if (uOpacity <= 0.001) discard;
      vec2 uv = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
      float scale = mix(1.0, 3.2, smoothstep(0.65, 1.0, uProgress));
      float r = length(uv) / scale;
      float horizon = smoothstep(0.145, 0.135, r);
      float photonRing = exp(-abs(r - 0.155) * 42.0) * 1.8;
      float outerLens = exp(-abs(r - 0.22) * 14.0) * 0.45;
      vec3 glowCol = mix(vec3(1.0, 0.55, 0.1), vec3(0.45, 0.75, 1.0), smoothstep(0.15, 0.26, r));
      vec3 col = glowCol * (photonRing + outerLens) * (1.0 - horizon);
      float alpha = max(horizon, clamp(photonRing + outerLens, 0.0, 1.0)) * uOpacity;
      gl_FragColor = vec4(col, alpha);
    }
  `
});
const bhQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bhQuadMat);
bhQuad.frustumCulled = false;
scene.add(bhQuad);

const BH_COUNT = 4500;
const bhLayer = createWordLayer(BH_COUNT, [1.85, 0.92]);
const bhData = [];
for (let i = 0; i < BH_COUNT; i++) {
  const tNorm = Math.pow(seeded(i, 7), 0.75);
  const radius = 2.4 + tNorm * 13.5;
  const angle = seeded(i, 8) * Math.PI * 2;
  const yJitter = (seeded(i, 9) - 0.5) * (0.25 + tNorm * 0.85);
  bhLayer.aCell[i] = i % ATLAS_CELLS;

  if (tNorm < 0.25) tmpColor.set('#fef08a');
  else if (tNorm < 0.65) tmpColor.set('#f97316');
  else tmpColor.set('#dc2626');
  tmpColor.multiplyScalar(1.45 - tNorm * 0.4);

  bhLayer.aColor[i * 3] = tmpColor.r;
  bhLayer.aColor[i * 3 + 1] = tmpColor.g;
  bhLayer.aColor[i * 3 + 2] = tmpColor.b;
  bhLayer.aAlpha[i] = 0.92 - tNorm * 0.35;

  const angVel = 2.8 / Math.pow(radius, 0.85);
  bhData.push({ radius, angle, yJitter, angVel });
}
markLayerAttrsDirty(bhLayer);
scene.add(bhLayer.mesh);

// ---------------- LAYER 4: QUANTUM ATOM WORD ORBITALS (2,600 words) ----------------
const ATOM_COUNT = 2600;
const atomLayer = createWordLayer(ATOM_COUNT, [1.65, 0.82]);
const atomData = [];
const numRings = 6;
for (let i = 0; i < ATOM_COUNT; i++) {
  const ringIdx = i % numRings;
  const radius = 3.2 + (ringIdx % 3) * 1.45 + (seeded(i, 10) - 0.5) * 0.45;
  const angle = seeded(i, 11) * Math.PI * 2;
  atomLayer.aCell[i] = i % ATLAS_CELLS;

  const palette = ['#22d3ee', '#38bdf8', '#a855f7', '#f43f5e', '#fde047', '#34d399'];
  tmpColor.set(palette[ringIdx]).multiplyScalar(1.4);
  atomLayer.aColor[i * 3] = tmpColor.r;
  atomLayer.aColor[i * 3 + 1] = tmpColor.g;
  atomLayer.aColor[i * 3 + 2] = tmpColor.b;
  atomLayer.aAlpha[i] = 0.9;

  atomData.push({
    ringIdx,
    radius,
    angle,
    speed: (ringIdx % 2 === 0 ? 1 : -1) * (0.95 + ringIdx * 0.18),
    tiltX: ringIdx * 0.62,
    tiltY: ringIdx * 1.05
  });
}
markLayerAttrsDirty(atomLayer);
scene.add(atomLayer.mesh);

const coreGlowMat = new THREE.MeshBasicMaterial({
  color: '#fde047',
  transparent: true,
  opacity: 0,
  blending: THREE.AdditiveBlending
});
const coreGlow = new THREE.Mesh(new THREE.SphereGeometry(0.85, 32, 32), coreGlowMat);
scene.add(coreGlow);

// ---------------- CONTINUOUS DIVE TIMELINE ----------------
function smoothRange(t, a, b, fade = 1.4) {
  const enter = THREE.MathUtils.smoothstep(t, a, a + fade);
  const exit = 1.0 - THREE.MathUtils.smoothstep(t, b - fade, b);
  return Math.max(0, Math.min(1, enter * exit));
}

function renderAtTime(t) {
  const duration = sceneConfig.duration || 32;
  const time = ((t % duration) + duration) % duration;

  const wSphere = smoothRange(time, 0, 8.6, 1.6);
  const wTunnel = smoothRange(time, 6.4, 16.0, 1.5);
  const wBH = smoothRange(time, 14.0, 25.4, 1.6);
  const wAtom = smoothRange(time, 23.4, 33.5, 1.6);

  const warp1 = Math.exp(-Math.pow((time - 7.5) / 1.1, 2));
  const warp2 = Math.exp(-Math.pow((time - 24.5) / 1.1, 2));
  camera.fov = 56 + (warp1 + warp2) * 26;
  camera.updateProjectionMatrix();

  if (time < 15.0) {
    camera.position.set(Math.sin(time * 0.4) * 0.6, Math.cos(time * 0.35) * 0.4, 14.5 - time * 0.75);
    camera.lookAt(0, 0, -10);
  } else if (time < 24.5) {
    const p = (time - 15.0) / 9.5;
    const dist = THREE.MathUtils.lerp(16.0, 1.8, Math.pow(p, 1.25));
    camera.position.set(Math.sin(p * 1.4) * 1.5, THREE.MathUtils.lerp(3.2, 0.2, p), dist);
    camera.lookAt(0, 0, 0);
  } else {
    const p = (time - 24.5) / 7.5;
    camera.position.set(Math.sin(p * 2.2) * 2.4, Math.cos(p * 1.8) * 1.1, THREE.MathUtils.lerp(11.5, 6.2, p));
    camera.lookAt(0, 0, 0);
  }

  // Cull inactive layers completely to save CPU/GPU work
  sphereLayer.mesh.visible = wSphere > 0.001;
  sphereLayer.mat.uniforms.uOpacity.value = wSphere;
  if (sphereLayer.mesh.visible) {
    for (let i = 0; i < SPHERE_COUNT; i++) {
      const d = sphereData[i];
      const th = d.theta + time * d.speed;
      const r = d.radius;
      const x = r * Math.sin(d.phi) * Math.cos(th);
      const y = r * Math.cos(d.phi);
      const z = r * Math.sin(d.phi) * Math.sin(th);
      dummy.position.set(x, y, z);
      dummy.lookAt(camera.position);
      dummy.scale.setScalar(1.0);
      dummy.updateMatrix();
      sphereLayer.mesh.setMatrixAt(i, dummy.matrix);
    }
    sphereLayer.mesh.instanceMatrix.needsUpdate = true;
  }

  tunnelLayer.mesh.visible = wTunnel > 0.001;
  tunnelLayer.mat.uniforms.uOpacity.value = wTunnel;
  if (tunnelLayer.mesh.visible) {
    for (let i = 0; i < TUNNEL_COUNT; i++) {
      const d = tunnelData[i];
      const zLoop = ((((d.z + time * d.speed) % 65.0) + 65.0) % 65.0) - 55.0;
      const twist = d.angle + time * 0.45 + zLoop * 0.04;
      dummy.position.set(Math.cos(twist) * d.radius, Math.sin(twist) * d.radius, zLoop);
      dummy.lookAt(camera.position.x, camera.position.y, zLoop + 6.0);
      dummy.scale.setScalar(1.0);
      dummy.updateMatrix();
      tunnelLayer.mesh.setMatrixAt(i, dummy.matrix);
    }
    tunnelLayer.mesh.instanceMatrix.needsUpdate = true;
  }

  bhQuad.visible = wBH > 0.001;
  bhLayer.mesh.visible = wBH > 0.001;
  bhQuadMat.uniforms.uTime.value = time;
  bhQuadMat.uniforms.uOpacity.value = wBH;
  bhQuadMat.uniforms.uProgress.value = THREE.MathUtils.clamp((time - 15.0) / 9.5, 0, 1);
  bhLayer.mat.uniforms.uOpacity.value = wBH;
  if (bhLayer.mesh.visible) {
    const tilt = 0.28;
    for (let i = 0; i < BH_COUNT; i++) {
      const d = bhData[i];
      const a = d.angle + time * d.angVel;
      const x = Math.cos(a) * d.radius;
      const z0 = Math.sin(a) * d.radius;
      const y = d.yJitter * Math.cos(tilt) - z0 * Math.sin(tilt);
      const z = d.yJitter * Math.sin(tilt) + z0 * Math.cos(tilt);
      dummy.position.set(x, y, z);
      dummy.lookAt(camera.position);
      const scale = 0.75 + 0.55 * (1.0 - Math.min(1, (d.radius - 2.4) / 13.5));
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      bhLayer.mesh.setMatrixAt(i, dummy.matrix);
    }
    bhLayer.mesh.instanceMatrix.needsUpdate = true;
  }

  atomLayer.mesh.visible = wAtom > 0.001;
  coreGlow.visible = wAtom > 0.001;
  atomLayer.mat.uniforms.uOpacity.value = wAtom;
  coreGlowMat.opacity = wAtom * (0.75 + 0.2 * Math.sin(time * 7.0));
  coreGlow.scale.setScalar(1.0 + 0.12 * Math.sin(time * 7.0));
  if (atomLayer.mesh.visible) {
    const qEuler = new THREE.Euler();
    const posVec = new THREE.Vector3();
    for (let i = 0; i < ATOM_COUNT; i++) {
      const d = atomData[i];
      const a = d.angle + time * d.speed;
      posVec.set(Math.cos(a) * d.radius, Math.sin(a) * d.radius, 0);
      qEuler.set(d.tiltX + time * 0.15, d.tiltY + time * 0.22, 0);
      posVec.applyEuler(qEuler);
      dummy.position.copy(posVec);
      dummy.lookAt(camera.position);
      dummy.scale.setScalar(0.85);
      dummy.updateMatrix();
      atomLayer.mesh.setMatrixAt(i, dummy.matrix);
    }
    atomLayer.mesh.instanceMatrix.needsUpdate = true;
  }

  composer.render();
}

window.__RENDER_FRAME__ = (timeSec) => {
  renderAtTime(timeSec);
};

window.__WEBGL_INFO__ = () => {
  const gl = renderer.getContext();
  if (!gl || gl.isContextLost()) {
    return { ok: false, vendor: 'lost', renderer: 'context_lost', version: 'none' };
  }
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const vendor = debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
  const rend = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const version = gl.getParameter(gl.VERSION);
  if (!rend || String(rend) === 'null') {
    return { ok: false, vendor: String(vendor), renderer: String(rend), version: String(version) };
  }
  return { ok: true, vendor: String(vendor), renderer: String(rend), version: String(version) };
};

window.__ENGINE_DIAG__ = () => {
  const gl = renderer.getContext();
  const contextLostBefore = gl.isContextLost();
  const glErrorBefore = contextLostBefore ? 37442 : gl.getError();
  renderAtTime(3.0);
  const contextLostAfter = gl.isContextLost();
  const glErrorAfter = contextLostAfter ? 37442 : gl.getError();
  const px = new Uint8Array(4 * 64 * 64);
  const cx = Math.max(0, Math.floor(width / 2) - 32);
  const cy = Math.max(0, Math.floor(height / 2) - 32);
  let litCenterPixels = 0;
  try {
    if (!contextLostAfter) {
      gl.readPixels(cx, cy, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, px);
      for (let i = 0; i < px.length; i += 4) {
        if (px[i] > 12 || px[i + 1] > 12 || px[i + 2] > 12) litCenterPixels++;
      }
    }
  } catch {
    litCenterPixels = -1;
  }
  return {
    atlasNonZeroSamples: wordAtlas.userData.nonZeroSamples ?? -1,
    contextLostBefore,
    contextLostAfter,
    glErrorBefore,
    glErrorAfter,
    litCenterPixelsAt3s: litCenterPixels,
    sphereVisibleAt3s: sphereLayer.mesh.visible,
    sphereOpacityAt3s: sphereLayer.mat.uniforms.uOpacity.value
  };
};

if (!isHeadless) {
  let playing = true;
  let simTime = 0;
  let lastNow = performance.now();
  const duration = sceneConfig.duration || 32;
  const toggleBtn = document.getElementById('toggleBtn');
  const scrubber = document.getElementById('scrubber');
  const timeLabel = document.getElementById('timeLabel');
  scrubber.max = String(duration);

  toggleBtn.addEventListener('click', () => {
    playing = !playing;
    toggleBtn.textContent = playing ? 'Pause' : 'Play';
    lastNow = performance.now();
  });

  scrubber.addEventListener('input', (e) => {
    simTime = Number(e.target.value);
    renderAtTime(simTime);
    timeLabel.textContent = `${simTime.toFixed(2)}s`;
  });

  function loop(now) {
    const dt = (now - lastNow) / 1000;
    lastNow = now;
    if (playing) {
      simTime = (simTime + dt) % duration;
      scrubber.value = String(simTime);
      timeLabel.textContent = `${simTime.toFixed(2)}s`;
      renderAtTime(simTime);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
} else {
  renderAtTime(0);
}
