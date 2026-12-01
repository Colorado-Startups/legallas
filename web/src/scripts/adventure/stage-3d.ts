// SPDX-License-Identifier: Apache-2.0
// Lazy Three.js stage for /adventure/. Loads private R2 GLB slots (/api/adventure/assets/avatar and table) when
// present and falls back cleanly to procedural Three.js geometry so Apache-2.0 checkouts render without binaries.
// Renders 6 clickable Realm Beacons mapped to the Startup Founder Journey processes with Raycaster focus and particle
// celebration bursts.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { StageController, TrackVisualState } from './boot.ts';

export interface StageOptions {
  paused: boolean;
  nightCitadel: boolean;
  onStatus: (text: string) => void;
  onSelectTrack?: (trackId: string) => void;
}

const DEFAULT_CAMERA = new THREE.Vector3(0.45, 2.05, 4.35);
const DEFAULT_TARGET = new THREE.Vector3(0, 0.88, 0);

interface BeaconLayout {
  id: string;
  anchor: [number, number, number];
  camera: [number, number, number];
  target: [number, number, number];
}

const BEACON_LAYOUTS: readonly BeaconLayout[] = [
  { id: 'entity-forge', anchor: [1.32, 0.16, 0.56], camera: [2.25, 1.95, 2.55], target: [0.68, 0.82, 0.24] },
  { id: 'dataroom-vault', anchor: [0.68, 0.16, 1.24], camera: [1.25, 2.05, 3.35], target: [0.35, 0.85, 0.52] },
  { id: 'ip-team', anchor: [-0.88, 0.16, 1.16], camera: [-1.65, 1.95, 3.25], target: [-0.42, 0.92, 0.44] },
  { id: 'commercial-ops', anchor: [-1.42, 0.16, -0.22], camera: [-2.45, 2.05, 2.35], target: [-0.55, 0.88, -0.05] },
  { id: 'fundraising-round', anchor: [-0.52, 0.16, -1.26], camera: [-1.15, 2.25, 2.95], target: [-0.22, 0.9, -0.35] },
  { id: 'litigation-shield', anchor: [1.02, 0.16, -1.04], camera: [1.95, 2.1, 2.75], target: [0.46, 0.88, -0.28] },
];

const REGION_CAMERA: Readonly<Record<string, { pos: [number, number, number]; target: [number, number, number] }>> = {
  ...Object.fromEntries(BEACON_LAYOUTS.map((b) => [b.id, { pos: b.camera, target: b.target }])),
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

function createProceduralGuide(forest: THREE.MeshStandardMaterial, brass: THREE.MeshStandardMaterial): THREE.Group {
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

interface BeaconNode {
  id: string;
  group: THREE.Group;
  crystal: THREE.Mesh;
  ring: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  baseY: number;
  state: TrackVisualState;
}

interface SparkBurst {
  points: THREE.Points;
  velocities: Float32Array;
  age: number;
  duration: number;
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
  controls.maxDistance = 8.2;
  controls.minPolarAngle = 0.24;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.update();

  const ambient = new THREE.AmbientLight(0xffffff, 1.15);
  const keyLight = new THREE.DirectionalLight(0xfff4de, 1.9);
  keyLight.position.set(3.2, 5.4, 4.0);
  const rimLight = new THREE.DirectionalLight(0x6dd3a6, 0.78);
  rimLight.position.set(-3.5, 2.8, -2.5);
  scene.add(ambient, keyLight, rimLight);

  const plinthMat = new THREE.MeshStandardMaterial({ color: 0x243b31, roughness: 0.78, metalness: 0.12 });
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xb79652, roughness: 0.42, metalness: 0.65 });
  const forestMat = new THREE.MeshStandardMaterial({ color: 0x26543f, roughness: 0.65, metalness: 0.1 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x4b3626, roughness: 0.72, metalness: 0.08 });

  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 2.0, 0.12, 36), plinthMat);
  plinth.position.y = 0.06;
  const plinthRing = new THREE.Mesh(new THREE.TorusGeometry(1.85, 0.022, 8, 48), ringMat);
  plinthRing.rotation.x = Math.PI / 2;
  plinthRing.position.y = 0.12;
  scene.add(plinth, plinthRing);

  const floorY = 0.12;
  const loader = new GLTFLoader();
  const [avatarGltf, tableGltf] = await Promise.all([fetchGlb(loader, 'avatar'), fetchGlb(loader, 'table')]);

  let mixer: THREE.AnimationMixer | null = null;
  let walkAction: THREE.AnimationAction | null = null;
  let avatarRoot: THREE.Object3D;
  let tableRoot: THREE.Object3D;

  if (tableGltf) {
    tableRoot = tableGltf.scene;
    fitToFloor(tableRoot, 0.92, floorY);
  } else {
    tableRoot = createProceduralTable(ringMat, woodMat);
    tableRoot.position.y = floorY;
  }
  tableRoot.position.x = 0.56;
  scene.add(tableRoot);

  if (avatarGltf) {
    avatarRoot = avatarGltf.scene;
    fitToFloor(avatarRoot, 1.75, floorY);
    if (avatarGltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(avatarRoot);
      const walk = avatarGltf.animations.find((clip) => /walk/i.test(clip.name));
      const clip = walk ?? avatarGltf.animations[0]!;
      walkAction = mixer.clipAction(clip);
      walkAction.timeScale = walk ? 0.55 : 0.85;
      walkAction.play();
    }
  } else {
    avatarRoot = createProceduralGuide(forestMat, ringMat);
    avatarRoot.position.y = floorY;
  }
  avatarRoot.position.x = -0.54;
  avatarRoot.rotation.y = 0.28;
  scene.add(avatarRoot);

  const beaconGeo = new THREE.OctahedronGeometry(0.11, 0);
  const beaconPedestalGeo = new THREE.CylinderGeometry(0.11, 0.14, 0.05, 8);
  const beaconRingGeo = new THREE.TorusGeometry(0.14, 0.015, 6, 20);
  const pickTargets: THREE.Mesh[] = [];
  const beacons = new Map<string, BeaconNode>();

  for (const spec of BEACON_LAYOUTS) {
    const group = new THREE.Group();
    group.position.set(spec.anchor[0], floorY, spec.anchor[2]);
    const pedestal = new THREE.Mesh(beaconPedestalGeo, woodMat);
    pedestal.position.y = 0.025;
    const ring = new THREE.Mesh(beaconRingGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.055;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x4b5d6b,
      emissive: 0x1a2630,
      emissiveIntensity: 0.35,
      roughness: 0.28,
      metalness: 0.55,
    });
    const crystal = new THREE.Mesh(beaconGeo, mat);
    const baseY = 0.26;
    crystal.position.y = baseY;
    crystal.userData = { trackId: spec.id };
    ring.userData = { trackId: spec.id };
    pedestal.userData = { trackId: spec.id };
    group.add(pedestal, ring, crystal);
    scene.add(group);
    pickTargets.push(crystal, pedestal);
    beacons.set(spec.id, { id: spec.id, group, crystal, ring, mat, baseY, state: 'idle' });
  }

  options.onStatus(
    avatarGltf || tableGltf
      ? '3D stage active with room models and 6 clickable process beacons. Drag to orbit.'
      : '3D stage active with procedural models and 6 clickable process beacons. Drag to orbit.',
  );

  let paused = options.paused;
  let disposed = false;
  let rafId = 0;
  let elapsed = 0;
  let lastTs = performance.now();
  let desiredPos: THREE.Vector3 | null = null;
  let desiredTarget: THREE.Vector3 | null = null;
  let activeSpark: SparkBurst | null = null;
  let celebrateBoostUntil = 0;

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pointerDownPos: { x: number; y: number } | null = null;

  const paintBeacon = (node: BeaconNode, state: TrackVisualState) => {
    node.state = state;
    if (state === 'complete') {
      node.mat.color.setHex(0x3b9874);
      node.mat.emissive.setHex(0x286e52);
      node.mat.emissiveIntensity = 0.72;
      node.crystal.scale.setScalar(1.12);
    } else if (state === 'active') {
      node.mat.color.setHex(0xd8ba76);
      node.mat.emissive.setHex(0x9a782f);
      node.mat.emissiveIntensity = 0.85;
      node.crystal.scale.setScalar(1.24);
    } else {
      node.mat.color.setHex(0x4b5d6b);
      node.mat.emissive.setHex(0x1b2833);
      node.mat.emissiveIntensity = 0.25;
      node.crystal.scale.setScalar(0.95);
    }
  };

  const spawnBurst = (trackId?: string) => {
    if (paused) return;
    if (activeSpark) {
      scene.remove(activeSpark.points);
      activeSpark.points.geometry.dispose();
      (activeSpark.points.material as THREE.Material).dispose();
      activeSpark = null;
    }
    const anchor = beacons.get(trackId ?? '')?.group.position ?? new THREE.Vector3(0, floorY, 0);
    const count = 24;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = anchor.x;
      positions[i * 3 + 1] = anchor.y + 0.34;
      positions[i * 3 + 2] = anchor.z;
      const angle = (i / count) * Math.PI * 2;
      const speed = 0.55 + (i % 4) * 0.22;
      velocities[i * 3] = Math.cos(angle) * speed;
      velocities[i * 3 + 1] = 1.05 + (i % 3) * 0.35;
      velocities[i * 3 + 2] = Math.sin(angle) * speed;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ color: 0xe3c888, size: 0.06, transparent: true, opacity: 0.95 });
    const points = new THREE.Points(geo, mat);
    scene.add(points);
    activeSpark = { points, velocities, age: 0, duration: 1.3 };
  };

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

    if (desiredPos && desiredTarget) {
      const alpha = 1 - Math.exp(-6 * dt);
      camera.position.lerp(desiredPos, alpha);
      controls.target.lerp(desiredTarget, alpha);
      if (camera.position.distanceTo(desiredPos) < 0.03) {
        camera.position.copy(desiredPos);
        controls.target.copy(desiredTarget);
        desiredPos = null;
        desiredTarget = null;
      }
    }

    if (walkAction) {
      walkAction.timeScale = now < celebrateBoostUntil ? 1.1 : 0.55;
    }
    if (mixer) {
      mixer.update(dt);
    } else {
      avatarRoot.rotation.y = 0.28 + Math.sin(elapsed * 0.9) * 0.08;
    }

    let bIdx = 0;
    for (const node of beacons.values()) {
      const bobAmp = node.state === 'active' ? 0.045 : 0.02;
      node.crystal.position.y = node.baseY + Math.sin(elapsed * 2.2 + bIdx) * bobAmp;
      node.crystal.rotation.y += dt * (node.state === 'active' ? 1.55 : 0.55);
      bIdx += 1;
    }

    if (activeSpark) {
      activeSpark.age += dt;
      const posAttr = activeSpark.points.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i += 1) {
        posAttr.setXYZ(
          i,
          posAttr.getX(i) + activeSpark.velocities[i * 3]! * dt,
          posAttr.getY(i) + activeSpark.velocities[i * 3 + 1]! * dt,
          posAttr.getZ(i) + activeSpark.velocities[i * 3 + 2]! * dt,
        );
        activeSpark.velocities[i * 3 + 1]! -= 1.85 * dt;
      }
      posAttr.needsUpdate = true;
      (activeSpark.points.material as THREE.PointsMaterial).opacity = Math.max(0, 1 - activeSpark.age / activeSpark.duration);
      if (activeSpark.age >= activeSpark.duration) {
        scene.remove(activeSpark.points);
        activeSpark.points.geometry.dispose();
        (activeSpark.points.material as THREE.Material).dispose();
        activeSpark = null;
      }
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

  const hitTrack = (event: PointerEvent): string | null => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(pickTargets, false);
    const hitId = hits[0]?.object?.userData?.trackId;
    return typeof hitId === 'string' ? hitId : null;
  };

  const onPointerDown = (event: PointerEvent) => {
    pointerDownPos = { x: event.clientX, y: event.clientY };
    desiredPos = null;
    desiredTarget = null;
  };

  const onPointerMove = (event: PointerEvent) => {
    const hit = hitTrack(event);
    renderer.domElement.style.cursor = hit ? 'pointer' : 'grab';
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!pointerDownPos) return;
    const moved = Math.hypot(event.clientX - pointerDownPos.x, event.clientY - pointerDownPos.y);
    pointerDownPos = null;
    if (moved > 6) return;
    const hit = hitTrack(event);
    if (hit) options.onSelectTrack?.(hit);
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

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
      desiredPos = null;
      desiredTarget = null;
      camera.position.copy(DEFAULT_CAMERA);
      controls.target.copy(DEFAULT_TARGET);
      controls.update();
      renderOnce();
    },
    focusRegion(regionId: string) {
      const preset = REGION_CAMERA[regionId];
      if (!preset) return;
      if (paused) {
        camera.position.set(...preset.pos);
        controls.target.set(...preset.target);
        controls.update();
        renderOnce();
      } else {
        desiredPos = new THREE.Vector3(...preset.pos);
        desiredTarget = new THREE.Vector3(...preset.target);
      }
    },
    setTrackStates(states: Readonly<Record<string, TrackVisualState>>) {
      for (const [id, node] of beacons.entries()) {
        paintBeacon(node, states[id] ?? 'idle');
      }
      if (paused) renderOnce();
    },
    celebrate(trackId?: string) {
      celebrateBoostUntil = performance.now() + 1400;
      spawnBurst(trackId);
    },
    dispose() {
      disposed = true;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.removeEventListener('change', onControlChange);
      controls.dispose();
      renderer.dispose();
    },
  };
}
