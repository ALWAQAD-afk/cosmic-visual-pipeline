import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const params = new URLSearchParams(window.location.search);
const isHeadless = params.get('headless') === '1';
if (isHeadless) document.body.classList.add('headless');

const scenePath = params.get('scene') || '/scenes/cosmic_journey.json';
const sceneConfig = await fetch(scenePath).then((r) => r.json());

const width = Number(params.get('width')) || sceneConfig.width || window.innerWidth;
const height = Number(params.get('height')) || sceneConfig.height || window.innerHeight;

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(width, height, false);
renderer.setPixelRatio(isHeadless ? 1 : Math.min(window.devicePixelRatio, 1.5));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#020308');

const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 300);
camera.position.set(0, 0, 12);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(width, height),
  sceneConfig.bloom?.strength ?? 1.15,
  sceneConfig.bloom?.radius ?? 0.45,
  sceneConfig.bloom?.threshold ?? 0.22
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

// ---------------- 1. NEBULA PARTICLE FIELD ----------------
const nebulaGroup = new THREE.Group();
const particleCount = 12000;
const positions = new Float32Array(particleCount * 3);
const seeds = new Float32Array(particleCount * 3);

for (let i = 0; i < particleCount; i++) {
  const r = Math.pow(Math.random(), 0.6) * 18;
  const theta = Math.random() * Math.PI * 2;
  const phi = Math.acos(2 * Math.random() - 1);
  positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
  positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.55;
  positions[i * 3 + 2] = r * Math.cos(phi);
  seeds[i * 3] = Math.random();
  seeds[i * 3 + 1] = Math.random();
  seeds[i * 3 + 2] = Math.random();
}

const nebulaGeo = new THREE.BufferGeometry();
nebulaGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
nebulaGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));

const nebulaMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uTime: { value: 0 },
    uOpacity: { value: 1 },
    uColorA: { value: new THREE.Color('#38bdf8') },
    uColorB: { value: new THREE.Color('#a855f7') },
    uColorC: { value: new THREE.Color('#f59e0b') }
  },
  vertexShader: `
    attribute vec3 aSeed;
    uniform float uTime;
    varying vec3 vSeed;
    void main() {
      vSeed = aSeed;
      vec3 p = position;
      float angle = uTime * (0.15 + aSeed.x * 0.25) + length(p.xz) * 0.12;
      float s = sin(angle);
      float c = cos(angle);
      p.xz = mat2(c, -s, s, c) * p.xz;
      p.y += sin(uTime * 1.1 + aSeed.y * 6.2831) * 0.45;
      vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
      gl_PointSize = (28.0 + aSeed.z * 36.0) / max(-mvPos.z, 1.0);
      gl_Position = projectionMatrix * mvPos;
    }
  `,
  fragmentShader: `
    uniform float uOpacity;
    uniform vec3 uColorA;
    uniform vec3 uColorB;
    uniform vec3 uColorC;
    varying vec3 vSeed;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      float glow = pow(1.0 - d * 2.0, 2.2);
      vec3 col = mix(uColorA, uColorB, vSeed.x);
      col = mix(col, uColorC, smoothstep(0.75, 1.0, vSeed.y));
      gl_FragColor = vec4(col * 1.4, glow * uOpacity);
    }
  `
});
nebulaGroup.add(new THREE.Points(nebulaGeo, nebulaMat));
scene.add(nebulaGroup);

// ---------------- 2. BLACK HOLE RAYMARCHED SHADER ----------------
const blackHoleMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  uniforms: {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uProgress: { value: 0 },
    uResolution: { value: new THREE.Vector2(width, height) },
    uDiskInner: { value: new THREE.Color('#ffd166') },
    uDiskOuter: { value: new THREE.Color('#ff5400') },
    uPhotonRing: { value: new THREE.Color('#60a5fa') }
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `,
  fragmentShader: `
    precision highp float;
    varying vec2 vUv;
    uniform float uTime;
    uniform float uOpacity;
    uniform float uProgress;
    uniform vec2 uResolution;
    uniform vec3 uDiskInner;
    uniform vec3 uDiskOuter;
    uniform vec3 uPhotonRing;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
        mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float a = 0.5;
      for (int i = 0; i < 5; i++) {
        v += a * noise(p);
        p *= 2.05;
        a *= 0.5;
      }
      return v;
    }

    void main() {
      if (uOpacity <= 0.001) discard;
      vec2 uv = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);

      float camDist = mix(6.8, 1.35, smoothstep(0.0, 1.0, uProgress));
      vec3 ro = vec3(0.0, 0.55 * (1.0 - uProgress * 0.7), camDist);
      vec3 target = vec3(0.0);
      vec3 fwd = normalize(target - ro);
      vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
      vec3 up = cross(right, fwd);
      vec3 rd = normalize(fwd + uv.x * right + uv.y * up);

      vec3 pos = ro;
      vec3 vel = rd;
      vec3 accum = vec3(0.0);
      float bhRadius = 0.92;
      bool swallowed = false;

      for (int i = 0; i < 88; i++) {
        float r = length(pos);
        if (r < bhRadius) {
          swallowed = true;
          break;
        }
        float force = 0.42 / (r * r + 0.05);
        vel = normalize(vel - normalize(pos) * force * 0.14);
        float stepSize = clamp(r * 0.085, 0.04, 0.25);
        vec3 nextPos = pos + vel * stepSize;

        if (pos.y * nextPos.y <= 0.0 || abs(pos.y) < 0.08) {
          float dR = length(pos.xz);
          if (dR > 1.15 && dR < 4.4) {
            float angle = atan(pos.z, pos.x);
            float swirl = fbm(vec2(dR * 3.2 - uTime * 0.6, angle * 2.0 + uTime * 1.1 + dR * 1.5));
            float radialMask = smoothstep(1.15, 1.55, dR) * (1.0 - smoothstep(2.8, 4.4, dR));
            float doppler = 0.75 + 0.45 * (-pos.x / max(dR, 0.001));
            vec3 diskCol = mix(uDiskInner, uDiskOuter, smoothstep(1.3, 3.6, dR));
            accum += diskCol * swirl * radialMask * doppler * 0.16;
          }
        }

        float ringGlow = exp(-abs(r - 1.12) * 14.0) * 0.035;
        accum += mix(uPhotonRing, uDiskInner, 0.5) * ringGlow;

        pos = nextPos;
        if (r > 18.0) break;
      }

      if (!swallowed) {
        float stars = pow(hash(floor((vel.xy + 2.0) * 180.0)), 22.0) * 1.6;
        accum += vec3(0.75, 0.85, 1.0) * stars;
      }

      gl_FragColor = vec4(accum, uOpacity);
    }
  `
});
const blackHoleQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blackHoleMat);
blackHoleQuad.frustumCulled = false;
scene.add(blackHoleQuad);

// ---------------- 3. WORMHOLE / QUANTUM TUNNEL ----------------
const wormholeMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uResolution: { value: new THREE.Vector2(width, height) },
    uColorA: { value: new THREE.Color('#06b6d4') },
    uColorB: { value: new THREE.Color('#ec4899') }
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `,
  fragmentShader: `
    precision highp float;
    varying vec2 vUv;
    uniform float uTime;
    uniform float uOpacity;
    uniform vec2 uResolution;
    uniform vec3 uColorA;
    uniform vec3 uColorB;

    void main() {
      if (uOpacity <= 0.001) discard;
      vec2 uv = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
      float r = length(uv);
      float a = atan(uv.y, uv.x);
      float depth = 0.35 / max(r, 0.02) - uTime * 3.2;
      float rings = sin(depth * 6.0 + sin(a * 6.0 + uTime * 2.0) * 1.5);
      float filaments = pow(abs(sin(a * 12.0 + depth * 1.2)), 6.0);
      float mask = smoothstep(0.01, 0.12, r) * (1.0 - smoothstep(0.55, 1.1, r));
      vec3 col = mix(uColorA, uColorB, 0.5 + 0.5 * sin(depth * 0.5));
      vec3 finalCol = col * (smoothstep(0.3, 0.95, rings) * 0.9 + filaments * 1.1) * mask;
      gl_FragColor = vec4(finalCol, uOpacity);
    }
  `
});
const wormholeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), wormholeMat);
wormholeQuad.frustumCulled = false;
scene.add(wormholeQuad);

// ---------------- 4. QUANTUM ATOM + ORBITALS ----------------
const atomGroup = new THREE.Group();
const coreGeo = new THREE.IcosahedronGeometry(0.95, 3);
const coreMat = new THREE.MeshBasicMaterial({ color: '#fde047', wireframe: true, transparent: true, opacity: 0 });
const coreMesh = new THREE.Mesh(coreGeo, coreMat);
atomGroup.add(coreMesh);

const innerGlowMesh = new THREE.Mesh(
  new THREE.SphereGeometry(0.65, 32, 32),
  new THREE.MeshBasicMaterial({ color: '#22d3ee', transparent: true, opacity: 0 })
);
atomGroup.add(innerGlowMesh);

const orbitals = [];
const orbitalColors = ['#22d3ee', '#f43f5e', '#38bdf8', '#a855f7'];
for (let i = 0; i < 4; i++) {
  const ringPivot = new THREE.Group();
  ringPivot.rotation.set(i * 0.78, i * 1.1, i * 0.45);
  const ringMat = new THREE.MeshBasicMaterial({
    color: orbitalColors[i],
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3.2 + i * 0.45, 0.035, 16, 120), ringMat);
  const electronMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0 });
  const electron = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 16), electronMat);
  ringPivot.add(ring);
  ringPivot.add(electron);
  atomGroup.add(ringPivot);
  orbitals.push({ pivot: ringPivot, ringMat, electron, electronMat, radius: 3.2 + i * 0.45, speed: 2.2 + i * 0.45 });
}
scene.add(atomGroup);

// ---------------- DETERMINISTIC TIMELINE ----------------
function smoothRange(t, a, b, fade = 1.2) {
  const enter = THREE.MathUtils.smoothstep(t, a, a + fade);
  const exit = 1.0 - THREE.MathUtils.smoothstep(t, b - fade, b);
  return Math.max(0, Math.min(1, enter * exit));
}

function renderAtTime(t) {
  const duration = sceneConfig.duration || 30;
  const time = ((t % duration) + duration) % duration;

  const wNebula = smoothRange(time, 0, 8.5, 1.5);
  const wBlackHole = smoothRange(time, 6.2, 19.0, 1.8);
  const wWormhole = smoothRange(time, 17.2, 25.0, 1.4);
  const wAtom = smoothRange(time, 23.2, 31.5, 1.5);

  nebulaMat.uniforms.uTime.value = time;
  nebulaMat.uniforms.uOpacity.value = wNebula;
  camera.position.z = 12 - Math.sin(time * 0.25) * 2.5;

  blackHoleMat.uniforms.uTime.value = time;
  blackHoleMat.uniforms.uOpacity.value = wBlackHole;
  blackHoleMat.uniforms.uProgress.value = THREE.MathUtils.clamp((time - 7.0) / 11.0, 0, 1);

  wormholeMat.uniforms.uTime.value = time;
  wormholeMat.uniforms.uOpacity.value = wWormhole;

  coreMesh.rotation.y = time * 1.1;
  coreMesh.rotation.x = time * 0.7;
  coreMat.opacity = wAtom * 0.9;
  innerGlowMesh.material.opacity = wAtom * 0.75;
  const pulse = 1 + Math.sin(time * 6.0) * 0.08;
  innerGlowMesh.scale.setScalar(pulse);

  for (let i = 0; i < orbitals.length; i++) {
    const o = orbitals[i];
    o.pivot.rotation.z = time * (0.35 + i * 0.12);
    o.ringMat.opacity = wAtom * 0.85;
    o.electronMat.opacity = wAtom;
    const angle = time * o.speed + i * 1.7;
    o.electron.position.set(Math.cos(angle) * o.radius, Math.sin(angle) * o.radius, 0);
  }

  composer.render();
}

window.__RENDER_FRAME__ = (timeSec) => {
  renderAtTime(timeSec);
};

if (!isHeadless) {
  let playing = true;
  let simTime = 0;
  let lastNow = performance.now();
  const duration = sceneConfig.duration || 30;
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
