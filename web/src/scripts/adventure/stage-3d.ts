// SPDX-License-Identifier: Apache-2.0
// Lazy Three.js stage for /adventure/. Loads private R2 GLB slots (/api/adventure/assets/avatar and table) when
// present and falls back cleanly to procedural Three.js geometry so Apache-2.0 checkouts render without binaries.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { StageController } from './boot.ts';

export interface StageOptions {
  paused: boolean;
  nightCitadel: boolean;
  onStatus: (text: string) => void;
}

const DEFAULT_CAMERA = new THREE.Vector3(0.4, 1.85, 4.1);
const DEFAULT_TARGET = new THREE.Vector3(0, 0.95, 0);

const REGION_CAMERA: Readonly<Record<string, { pos: [number, number, number]; target: [number, number, number] }>> = {
  'entity-forge': { pos: [1.85, 1.9, 3.1], target: [0.55, 0.85, 0] },
  'equity-83b': { pos: [0.65, 2.05, 2.95], target: [0.45, 0.92, 0.15] },
  'ip-assignment': { pos: [-1.1, 1.8, 3.25], target: [-0.45, 1.05, 0] },
  'governance-cap': { pos: [0.1, 2.3, 3.6], target: [0, 0.9, 0] },
  'filings-compliance': { pos: [-0.25, 1.75, 3.85], target: [0, 0.95, 0] },
};

async function fetchGlb(loader: GLTFLoader, slot: 'avatar' | 'table'): Promise<GLTF | null> {
  try {
    const res = await fetch(`/api/adventure/assets/${slot}`, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const buffer = await res.arrayBuffer();
    return await new Promise<GLTF>((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });
  } catch {
    return null;
  }
}

function fitToFloor(root: THREE.Object3D, targetHeight: number, floorY: number): void {
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  const scale = size.y > 0.001 ? targetHeight / size.y : 1;
  root.scale.multiplyScalar(scale);
  root.updateMatrixWorld(true);
  const scaled = new THREE.Box3().setFromObject(root);
  const center = new THREE.Vector3();
  scaled.getCenter(center);
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y += floorY - scaled.min.y;
}

function createProceduralTable(brass: THREE.MeshStandardMaterial, wood: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.56, 0.12, 8), brass);
  base.position.y = 0.06;
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 0.68, 8), wood);
  pillar.position.y = 0.44;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.7, 0.09, 8), wood);
  top.position.y = 0.81;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.74, 0.025, 8, 24), brass);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.84;
  const ledger = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.05, 0.28), brass);
  ledger.position.set(-0.14, 0.88, 0.08);
  ledger.rotation.y = 0.22;
  group.add(base, pillar, top, rim, ledger);
  return group;
}

function createProceduralCounselor(forest: THREE.MeshStandardMaterial, brass: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  const cloak = new THREE.Mesh(new THREE.ConeGeometry(0.34, 1.28, 12), forest);
  cloak.position.y = 0.64;
  const shoulders = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.34, 12), forest);
  shoulders.position.y = 1.24;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), brass);
  head.position.y = 1.56;
  const staff = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 1.72, 8), brass);
  staff.position.set(0.34, 0.86, 0.08);
  const seal = new THREE.Mesh(new THREE.OctahedronGeometry(0.08, 0), forest);
  seal.position.set(0.34, 1.76, 0.08);
  group.add(cloak, shoulders, head, staff, seal);
  return group;
}

export async function mountStage(mount: HTMLElement, options: StageOptions): Promise<StageController> {
  const width = Math.max(mount.clientWidth, 320);
  const height = Math.max(mount.clientHeight, 260);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = 'adv-stage__canvas';
  mount.replaceChildren(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 40);
  camera.position.copy(DEFAULT_CAMERA);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(DEFAULT_TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 2.0;
  controls.maxDistance = 8.0;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.update();

  const ambient = new THREE.AmbientLight(0xffffff, 1.15);
  const keyLight = new THREE.DirectionalLight(0xfff4de, 1.9);
  keyLight.position.set(3.2, 5.4, 4.0);
  const rimLight = new THREE.DirectionalLight(0x6dd3a6, 0.75);
  rimLight.position.set(-3.5, 2.8, -2.5);
  scene.add(ambient, keyLight, rimLight);

  const plinthMat = new THREE.MeshStandardMaterial({ color: 0x243b31, roughness: 0.78, metalness: 0.12 });
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xb79652, roughness: 0.42, metalness: 0.65 });
  const forestMat = new THREE.MeshStandardMaterial({ color: 0x26543f, roughness: 0.65, metalness: 0.1 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x4b3626, roughness: 0.72, metalness: 0.08 });

  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.9, 0.12, 32), plinthMat);
  plinth.position.y = 0.06;
  const plinthRing = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.02, 8, 48), ringMat);
  plinthRing.rotation.x = Math.PI / 2;
  plinthRing.position.y = 0.12;
  scene.add(plinth, plinthRing);

  const floorY = 0.12;
  const loader = new GLTFLoader();
  const [avatarGltf, tableGltf] = await Promise.all([fetchGlb(loader, 'avatar'), fetchGlb(loader, 'table')]);

  let mixer: THREE.AnimationMixer | null = null;
  let avatarRoot: THREE.Object3D;
  let tableRoot: THREE.Object3D;

  if (tableGltf) {
    tableRoot = tableGltf.scene;
    fitToFloor(tableRoot, 0.92, floorY);
  } else {
    tableRoot = createProceduralTable(ringMat, woodMat);
    tableRoot.position.y = floorY;
  }
  tableRoot.position.x = 0.62;
  scene.add(tableRoot);

  if (avatarGltf) {
    avatarRoot = avatarGltf.scene;
    fitToFloor(avatarRoot, 1.75, floorY);
    if (avatarGltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(avatarRoot);
      const walk = avatarGltf.animations.find((clip) => /walk/i.test(clip.name));
      const clip = walk ?? avatarGltf.animations[0]!;
      const action = mixer.clipAction(clip);
      action.timeScale = walk ? 0.55 : 0.85;
      action.play();
    }
  } else {
    avatarRoot = createProceduralCounselor(forestMat, ringMat);
    avatarRoot.position.y = floorY;
  }
  avatarRoot.position.x = -0.58;
  avatarRoot.rotation.y = 0.25;
  scene.add(avatarRoot);

  options.onStatus(
    avatarGltf || tableGltf
      ? '3D stage active with room models. Drag to orbit or pause motion at any time.'
      : '3D stage active with procedural models. Drag to orbit or pause motion at any time.',
  );

  let paused = options.paused;
  let disposed = false;
  let rafId = 0;
  let elapsed = 0;
  let lastTs = performance.now();

  const renderOnce = () => {
    if (disposed) return;
    controls.update();
    renderer.render(scene, camera);
  };

  const setTheme = (nightCitadel: boolean) => {
    if (nightCitadel) {
      plinthMat.color.setHex(0x182530);
      ambient.intensity = 1.05;
      rimLight.intensity = 1.0;
    } else {
      plinthMat.color.setHex(0x284337);
      ambient.intensity = 1.2;
      rimLight.intensity = 0.7;
    }
    renderOnce();
  };

  const tick = (now: number) => {
    if (disposed || paused || document.hidden) {
      rafId = 0;
      return;
    }
    const dt = Math.min((now - lastTs) / 1000, 0.05);
    lastTs = now;
    elapsed += dt;
    if (mixer) {
      mixer.update(dt);
    } else {
      avatarRoot.rotation.y = 0.25 + Math.sin(elapsed * 0.9) * 0.08;
    }
    controls.update();
    renderer.render(scene, camera);
    rafId = requestAnimationFrame(tick);
  };

  const ensureLoop = () => {
    if (disposed || paused || document.hidden || rafId !== 0) return;
    lastTs = performance.now();
    rafId = requestAnimationFrame(tick);
  };

  const onControlChange = () => {
    if (paused) renderOnce();
  };
  controls.addEventListener('change', onControlChange);

  const onVisibility = () => {
    if (document.hidden && rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    } else if (!paused) {
      ensureLoop();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  const observer = new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry || disposed) return;
    const w = Math.max(Math.round(entry.contentRect.width), 300);
    const h = Math.max(Math.round(entry.contentRect.height), 240);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    renderOnce();
  });
  observer.observe(mount);

  setTheme(options.nightCitadel);
  if (paused) renderOnce();
  else ensureLoop();

  return {
    setPaused(next: boolean) {
      paused = next;
      if (paused && rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      renderOnce();
      if (!paused) ensureLoop();
    },
    setTheme,
    resetView() {
      camera.position.copy(DEFAULT_CAMERA);
      controls.target.copy(DEFAULT_TARGET);
      controls.update();
      renderOnce();
    },
    focusRegion(regionId: string) {
      const preset = REGION_CAMERA[regionId];
      if (!preset) return;
      camera.position.set(...preset.pos);
      controls.target.set(...preset.target);
      controls.update();
      renderOnce();
    },
    dispose() {
      disposed = true;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      controls.removeEventListener('change', onControlChange);
      controls.dispose();
      renderer.dispose();
    },
  };
}
