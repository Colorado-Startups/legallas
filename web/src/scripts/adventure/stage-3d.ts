// SPDX-License-Identifier: Apache-2.0
// Living 3D War Room stage for /adventure/:
// - Loads private R2 GLB assets (avatar.glb + table.glb) with clean procedural fallbacks
// - Builds 6 distinct architectural monuments around the Realm Table that physically grow from real company readiness
// - Walks the character avatar between stations (playing Walking clip only while moving, then standing attentively)
// - Projects interactive 3D waypoint label pins over each monument synchronized with Raycaster click & hover
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { StageController, StageWorldState } from './boot.ts';
import type { EmberStatus, TrackVisualState } from './quests-model.ts';

export interface StageOptions {
  paused: boolean;
  nightCitadel: boolean;
  pinLayer?: HTMLElement | null;
  onStatus: (text: string) => void;
  onSelectTrack?: (trackId: string) => void;
}

const DEFAULT_CAMERA = new THREE.Vector3(0.3, 2.74, 4.16);
const DEFAULT_TARGET = new THREE.Vector3(0, 0.56, 0);

interface StationSpec {
  id: string;
  shortLabel: string;
  angle: number;
  radius: number;
  camera: [number, number, number];
  target: [number, number, number];
  pinHeight: number;
}

const STATIONS: readonly StationSpec[] = [
  { id: 'entity-forge', shortLabel: '1. Entity', angle: 0.48, radius: 1.66, camera: [2.55, 1.95, 2.35], target: [0.85, 0.65, 0.42], pinHeight: 0.92 },
  { id: 'dataroom-vault', shortLabel: '2. Data Room', angle: 1.22, radius: 1.66, camera: [1.35, 2.05, 3.45], target: [0.35, 0.72, 0.78], pinHeight: 0.95 },
  { id: 'ip-team', shortLabel: '3. Team & IP', angle: 2.04, radius: 1.66, camera: [-1.45, 2.05, 3.35], target: [-0.42, 0.72, 0.72], pinHeight: 0.92 },
  { id: 'commercial-ops', shortLabel: '4. Ops', angle: 2.86, radius: 1.66, camera: [-2.65, 1.95, 2.1], target: [-0.88, 0.68, 0.2], pinHeight: 0.88 },
  { id: 'fundraising-round', shortLabel: '5. Funding', angle: 3.92, radius: 1.66, camera: [-1.65, 2.25, -2.85], target: [-0.52, 0.72, -0.58], pinHeight: 0.96 },
  { id: 'litigation-shield', shortLabel: '6. Conflict', angle: 5.38, radius: 1.66, camera: [1.95, 2.15, -2.55], target: [0.58, 0.72, -0.52], pinHeight: 1.02 },
];

const REGION_CAMERA: Readonly<Record<string, { pos: [number, number, number]; target: [number, number, number] }>> = Object.fromEntries(
  STATIONS.map((s) => [s.id, { pos: s.camera, target: s.target }]),
);

function shortestAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

async function fetchAssetSlots(): Promise<Record<'avatar' | 'table', boolean>> {
  try {
    const res = await fetch('/api/adventure/assets', { credentials: 'same-origin' });
    if (!res.ok) return { avatar: false, table: false };
    const data = (await res.json()) as { slots?: Partial<Record<'avatar' | 'table', boolean>> };
    return { avatar: Boolean(data.slots?.avatar), table: Boolean(data.slots?.table) };
  } catch {
    return { avatar: false, table: false };
  }
}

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
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.62, 0.12, 8), brass);
  base.position.y = 0.06;
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.64, 8), wood);
  pillar.position.y = 0.42;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.84, 0.78, 0.09, 8), wood);
  top.position.y = 0.76;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.028, 8, 32), brass);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.79;
  const mapPlate = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.04, 0.34), brass);
  mapPlate.position.set(0, 0.82, 0);
  mapPlate.rotation.y = 0.3;
  group.add(base, pillar, top, rim, mapPlate);
  return group;
}

function createProceduralGuide(forest: THREE.MeshStandardMaterial, brass: THREE.MeshStandardMaterial): THREE.Group {
  const group = new THREE.Group();
  const cloak = new THREE.Mesh(new THREE.ConeGeometry(0.3, 1.18, 12), forest);
  cloak.position.y = 0.59;
  const shoulders = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.32, 12), forest);
  shoulders.position.y = 1.14;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), brass);
  head.position.y = 1.44;
  const staff = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.026, 1.58, 8), brass);
  staff.position.set(0.3, 0.79, 0.06);
  const seal = new THREE.Mesh(new THREE.OctahedronGeometry(0.08, 0), forest);
  seal.position.set(0.3, 1.62, 0.06);
  group.add(cloak, shoulders, head, staff, seal);
  return group;
}

interface MonumentRig {
  spec: StationSpec;
  group: THREE.Group;
  ring: THREE.Mesh;
  ringMat: THREE.MeshStandardMaterial;
  coreMat: THREE.MeshStandardMaterial;
  bossGroup: THREE.Group;
  bossMat: THREE.MeshStandardMaterial;
  pct: number;
  state: TrackVisualState;
  pinBtn: HTMLButtonElement | null;
  updateVisual: (world: StageWorldState, dt: number, elapsed: number) => void;
}

interface SparkBurst {
  points: THREE.Points;
  velocities: Float32Array;
  age: number;
  duration: number;
}

interface ArrowStrike {
  group: THREE.Group;
  from: THREE.Vector3;
  to: THREE.Vector3;
  age: number;
  duration: number;
  trackId: string;
  shattered: boolean;
}

function tagTrack(obj: THREE.Object3D, id: string, targets: THREE.Object3D[]): void {
  obj.userData = { trackId: id };
  targets.push(obj);
}

export async function mountStage(mount: HTMLElement, options: StageOptions): Promise<StageController> {
  const width = Math.max(mount.clientWidth, 320);
  const height = Math.max(mount.clientHeight, 320);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = 'adv-stage__canvas';
  mount.replaceChildren(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(39, width / height, 0.1, 45);
  camera.position.copy(DEFAULT_CAMERA);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(DEFAULT_TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 2.2;
  controls.maxDistance = 8.6;
  controls.minPolarAngle = 0.24;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.update();

  // Warm War-Table lighting + architectural rim fill
  const ambient = new THREE.AmbientLight(0xffffff, 1.05);
  const keyLight = new THREE.DirectionalLight(0xfff1d6, 1.85);
  keyLight.position.set(3.5, 5.8, 4.2);
  const tableLantern = new THREE.PointLight(0xffcb78, 2.2, 5.5, 1.4);
  tableLantern.position.set(0, 1.55, 0);
  const rimLight = new THREE.DirectionalLight(0x6ad9ab, 0.85);
  rimLight.position.set(-4.0, 3.0, -3.2);
  scene.add(ambient, keyLight, tableLantern, rimLight);

  const floorY = 0.14;
  const plinthMat = new THREE.MeshStandardMaterial({ color: 0x20352c, roughness: 0.78, metalness: 0.14 });
  const terraceMat = new THREE.MeshStandardMaterial({ color: 0xd9d1bf, roughness: 0.9, metalness: 0.04 });
  const compassMat = new THREE.MeshStandardMaterial({ color: 0xc29f57, roughness: 0.36, metalness: 0.72 });
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x35444e, roughness: 0.75, metalness: 0.18 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x4b3626, roughness: 0.72, metalness: 0.08 });
  const forestMat = new THREE.MeshStandardMaterial({ color: 0x26543f, roughness: 0.62, metalness: 0.12 });

  const terrace = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.6, 0.06, 48), terraceMat);
  terrace.position.y = -0.025;
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.38, 2.55, floorY, 48), plinthMat);
  plinth.position.y = floorY / 2;
  const outerRim = new THREE.Mesh(new THREE.TorusGeometry(2.38, 0.026, 8, 64), compassMat);
  outerRim.rotation.x = Math.PI / 2;
  outerRim.position.y = floorY + 0.01;
  const innerCircle = new THREE.Mesh(new THREE.TorusGeometry(1.66, 0.014, 6, 64), compassMat);
  innerCircle.rotation.x = Math.PI / 2;
  innerCircle.position.y = floorY + 0.008;
  scene.add(terrace, plinth, outerRim, innerCircle);

  // Subtle brass ambient motes
  const moteCount = 64;
  const motePos = new Float32Array(moteCount * 3);
  for (let i = 0; i < moteCount; i += 1) {
    const a = (i / moteCount) * Math.PI * 2;
    const r = 0.5 + ((i * 37) % 100) * 0.018;
    motePos[i * 3] = Math.cos(a) * r;
    motePos[i * 3 + 1] = 0.35 + ((i * 19) % 100) * 0.016;
    motePos[i * 3 + 2] = Math.sin(a) * r;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({ color: 0xe4c786, size: 0.032, transparent: true, opacity: 0.45 });
  const motes = new THREE.Points(moteGeo, moteMat);
  scene.add(motes);

  // Check optional R2 GLB slots first so procedural rooms never trigger avoidable 404 requests.
  const loader = new GLTFLoader();
  const slots = await fetchAssetSlots();
  const [avatarGltf, tableGltf] = await Promise.all([
    slots.avatar ? fetchGlb(loader, 'avatar') : Promise.resolve(null),
    slots.table ? fetchGlb(loader, 'table') : Promise.resolve(null),
  ]);

  let tableRoot: THREE.Object3D;
  if (tableGltf) {
    tableRoot = tableGltf.scene;
    fitToFloor(tableRoot, 0.88, floorY);
  } else {
    tableRoot = createProceduralTable(compassMat, woodMat);
    tableRoot.position.y = floorY;
  }
  scene.add(tableRoot);

  let mixer: THREE.AnimationMixer | null = null;
  let walkAction: THREE.AnimationAction | null = null;
  let idleAction: THREE.AnimationAction | null = null;
  let avatarRoot: THREE.Object3D;
  let idleBlend = 1;

  if (avatarGltf) {
    avatarRoot = avatarGltf.scene;
    fitToFloor(avatarRoot, 1.56, floorY);
    if (avatarGltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(avatarRoot);
      const walkClip = avatarGltf.animations.find((clip) => /walk/i.test(clip.name));
      // Ignore static 1-frame A-pose export clips (< 0.25s) so standing arms relax naturally
      const realIdleClip = avatarGltf.animations.find((clip) => clip !== walkClip && clip.duration > 0.25);
      if (walkClip) {
        walkAction = mixer.clipAction(walkClip);
        walkAction.play();
        walkAction.paused = true;
        walkAction.setEffectiveWeight(0);
      }
      if (realIdleClip) {
        idleAction = mixer.clipAction(realIdleClip);
        idleAction.timeScale = 0.45;
        idleAction.play();
      }
    }
  } else {
    avatarRoot = createProceduralGuide(forestMat, compassMat);
    avatarRoot.position.y = floorY;
  }

  const leftArmBone = avatarRoot.getObjectByName('LeftArm');
  const rightArmBone = avatarRoot.getObjectByName('RightArm');
  const leftForeArmBone = avatarRoot.getObjectByName('LeftForeArm');
  const rightForeArmBone = avatarRoot.getObjectByName('RightForeArm');
  const leftUpLegBone = avatarRoot.getObjectByName('LeftUpLeg');
  const rightUpLegBone = avatarRoot.getObjectByName('RightUpLeg');
  const spine02Bone = avatarRoot.getObjectByName('Spine02');
  const headBone = avatarRoot.getObjectByName('Head');

  const restLeftUpLeg = leftUpLegBone?.quaternion.clone() ?? null;
  const restRightUpLeg = rightUpLegBone?.quaternion.clone() ?? null;
  const restSpine = spine02Bone?.quaternion.clone() ?? null;
  const restHead = headBone?.quaternion.clone() ?? null;

  const idleLeftArm = new THREE.Quaternion(-0.3362, 0.6098, -0.5572, 0.4525).normalize();
  const idleRightArm = new THREE.Quaternion(-0.3334, -0.6112, 0.5593, 0.45).normalize();
  const idleLeftForeArm = new THREE.Quaternion(0.08, 0.21, 0.05, 0.97).normalize();
  const idleRightForeArm = new THREE.Quaternion(0.18, -0.2, -0.1, 0.96).normalize();
  const xAxis = new THREE.Vector3(1, 0, 0);
  const yAxis = new THREE.Vector3(0, 1, 0);
  const breathQuat = new THREE.Quaternion();
  const lookQuat = new THREE.Quaternion();
  const poseTmpQuat = new THREE.Quaternion();

  const applyIdlePosture = (blend: number, tSec: number) => {
    if (blend <= 0.001 || idleAction || !avatarGltf) return;
    leftArmBone?.quaternion.slerp(idleLeftArm, blend);
    rightArmBone?.quaternion.slerp(idleRightArm, blend);
    leftForeArmBone?.quaternion.slerp(idleLeftForeArm, blend);
    rightForeArmBone?.quaternion.slerp(idleRightForeArm, blend);
    if (leftUpLegBone && restLeftUpLeg) leftUpLegBone.quaternion.slerp(restLeftUpLeg, blend);
    if (rightUpLegBone && restRightUpLeg) rightUpLegBone.quaternion.slerp(restRightUpLeg, blend);
    if (spine02Bone && restSpine) {
      breathQuat.setFromAxisAngle(xAxis, Math.sin(tSec * 1.8) * 0.024);
      poseTmpQuat.copy(restSpine).multiply(breathQuat);
      spine02Bone.quaternion.slerp(poseTmpQuat, blend);
    }
    if (headBone && restHead) {
      lookQuat.setFromAxisAngle(yAxis, Math.sin(tSec * 0.75) * 0.065);
      poseTmpQuat.copy(restHead).multiply(lookQuat);
      headBone.quaternion.slerp(poseTmpQuat, blend);
    }
  };

  let currentAvatarAngle = STATIONS[0]!.angle - 0.34;
  let targetAvatarAngle = currentAvatarAngle;
  const avatarOrbitRadius = 1.06;
  avatarRoot.position.x = Math.cos(currentAvatarAngle) * avatarOrbitRadius;
  avatarRoot.position.z = Math.sin(currentAvatarAngle) * avatarOrbitRadius;
  avatarRoot.lookAt(new THREE.Vector3(Math.cos(STATIONS[0]!.angle) * 1.66, avatarRoot.position.y, Math.sin(STATIONS[0]!.angle) * 1.66));
  applyIdlePosture(1, 0);
  scene.add(avatarRoot);

  // Z-Target lock-on reticle floating over active station + 6 miniature 3D Table Relics
  const reticleMat = new THREE.MeshStandardMaterial({
    color: 0xe3c888,
    emissive: 0x3b9874,
    emissiveIntensity: 1.15,
    roughness: 0.25,
    metalness: 0.7,
  });
  const reticleGroup = new THREE.Group();
  const reticleRing = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.015, 6, 28), reticleMat);
  reticleRing.rotation.x = Math.PI / 2;
  const reticleDiamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.065, 0), reticleMat);
  reticleDiamond.position.y = 0.16;
  reticleGroup.add(reticleRing, reticleDiamond);
  scene.add(reticleGroup);

  const tableRelics = new Map<string, THREE.Mesh>();
  const relicGroup = new THREE.Group();
  const relicMat = new THREE.MeshStandardMaterial({
    color: 0xe3c888,
    emissive: 0x6f5319,
    emissiveIntensity: 0.7,
    roughness: 0.28,
    metalness: 0.8,
  });
  for (let i = 0; i < STATIONS.length; i += 1) {
    const spec = STATIONS[i]!;
    const a = (i / STATIONS.length) * Math.PI * 2 + 0.35;
    const relicGeo =
      i % 3 === 0
        ? new THREE.CylinderGeometry(0.055, 0.06, 0.05, 8)
        : i % 3 === 1
          ? new THREE.OctahedronGeometry(0.055, 0)
          : new THREE.TorusGeometry(0.048, 0.016, 6, 16);
    const relic = new THREE.Mesh(relicGeo, relicMat);
    relic.position.set(Math.cos(a) * 0.42, floorY + 0.87, Math.sin(a) * 0.42);
    relic.visible = false;
    relicGroup.add(relic);
    tableRelics.set(spec.id, relic);
  }
  scene.add(relicGroup);

  // Build 6 distinct architectural monuments + projected 3D waypoint pins
  const pickTargets: THREE.Object3D[] = [];
  const monuments = new Map<string, MonumentRig>();
  const pinElements: HTMLButtonElement[] = [];

  if (options.pinLayer) options.pinLayer.replaceChildren();

  for (const spec of STATIONS) {
    const group = new THREE.Group();
    const x = Math.cos(spec.angle) * spec.radius;
    const z = Math.sin(spec.angle) * spec.radius;
    group.position.set(x, floorY, z);

    // Pedestal base + active ring + radial brass line to center table
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.31, 0.09, 8), stoneMat);
    base.position.y = 0.045;
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x9c8248,
      emissive: 0x3a2f15,
      emissiveIntensity: 0.35,
      roughness: 0.35,
      metalness: 0.65,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.29, 0.018, 6, 28), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.095;
    tagTrack(base, spec.id, pickTargets);
    group.add(base, ring);

    // Spokes on floor linking center table to each monument
    const spokeGeo = new THREE.BoxGeometry(spec.radius - 0.65, 0.008, 0.016);
    const spoke = new THREE.Mesh(spokeGeo, compassMat);
    spoke.position.set(Math.cos(spec.angle) * (spec.radius * 0.52), floorY + 0.006, Math.sin(spec.angle) * (spec.radius * 0.52));
    spoke.rotation.y = -spec.angle;
    scene.add(spoke);

    const coreMat = new THREE.MeshStandardMaterial({
      color: 0x4b5d6b,
      emissive: 0x1a2630,
      emissiveIntensity: 0.4,
      roughness: 0.28,
      metalness: 0.5,
    });

    // Hovering Shadow Threat boss above incomplete stations (disappears at 0 HP)
    const bossMat = new THREE.MeshStandardMaterial({
      color: 0x6b1e23,
      emissive: 0x9b2229,
      emissiveIntensity: 0.95,
      roughness: 0.32,
      metalness: 0.45,
    });
    const bossGroup = new THREE.Group();
    bossGroup.position.set(0, 0.74, 0);
    const bossBody = new THREE.Mesh(new THREE.IcosahedronGeometry(0.125, 0), bossMat);
    const bossHalo = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.012, 6, 20), bossMat);
    bossHalo.rotation.x = 1.05;
    bossGroup.add(bossBody, bossHalo);
    tagTrack(bossBody, spec.id, pickTargets);
    group.add(bossGroup);

    let updateVisual: MonumentRig['updateVisual'] = () => {};

    if (spec.id === 'entity-forge') {
      const anvil = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.16), stoneMat);
      anvil.position.y = 0.16;
      const flame = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), coreMat);
      flame.position.y = 0.42;
      tagTrack(anvil, spec.id, pickTargets);
      tagTrack(flame, spec.id, pickTargets);
      group.add(anvil, flame);
      updateVisual = (world, dt, elapsed) => {
        const st: EmberStatus = world.emberStatus;
        if (st === 'filed') {
          coreMat.color.setHex(0x3b9874);
          coreMat.emissive.setHex(0x286e52);
          coreMat.emissiveIntensity = 0.9;
        } else if (st === 'urgent' || st === 'overdue') {
          coreMat.color.setHex(0xd0585e);
          coreMat.emissive.setHex(0x8e242b);
          coreMat.emissiveIntensity = 0.9 + Math.sin(elapsed * 5) * 0.35;
        } else if (st === 'open') {
          coreMat.color.setHex(0xd8ba76);
          coreMat.emissive.setHex(0xa37c2d);
          coreMat.emissiveIntensity = 0.85;
        } else {
          coreMat.color.setHex(0x4b5d6b);
          coreMat.emissive.setHex(0x1f2d38);
          coreMat.emissiveIntensity = 0.3;
        }
        flame.rotation.y += dt * 1.1;
        flame.position.y = 0.4 + Math.sin(elapsed * 2.5) * 0.03;
      };
    } else if (spec.id === 'dataroom-vault') {
      const pillars: { pillar: THREE.Mesh; cap: THREE.Mesh; mat: THREE.MeshStandardMaterial }[] = [];
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        const pMat = new THREE.MeshStandardMaterial({
          color: 0x3b4d5a,
          emissive: 0x16222b,
          emissiveIntensity: 0.3,
          roughness: 0.38,
          metalness: 0.45,
        });
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, 0.45, 6), pMat);
        pillar.position.set(Math.cos(a) * 0.13, 0.09 + 0.225, Math.sin(a) * 0.13);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.03, 0.055), compassMat);
        cap.visible = false;
        tagTrack(pillar, spec.id, pickTargets);
        group.add(pillar, cap);
        pillars.push({ pillar, cap, mat: pMat });
      }
      updateVisual = (world) => {
        const pct = (world.trackPcts['dataroom-vault'] ?? 0) / 100;
        const counts = world.folderFileCounts;
        for (let i = 0; i < pillars.length; i += 1) {
          const item = pillars[i]!;
          const files = counts[i] ?? 0;
          const active = pct >= (i + 1) / 12 || files > 0 || (world.trackPcts['dataroom-vault'] ?? 0) >= 50;
          const scaleY = active ? Math.min(1.25, 0.65 + Math.min(files, 3) * 0.18) : 0.28;
          item.pillar.scale.y = scaleY;
          item.pillar.position.y = 0.09 + 0.225 * scaleY;
          item.mat.color.setHex(files > 0 ? 0x3b9874 : active ? 0xc8a862 : 0x3b4d5a);
          item.mat.emissive.setHex(files > 0 ? 0x266a4e : active ? 0x7a5c1d : 0x16222b);
          item.cap.visible = files > 0;
          item.cap.position.set(item.pillar.position.x, 0.11 + 0.45 * scaleY, item.pillar.position.z);
        }
      };
    } else if (spec.id === 'ip-team') {
      const shield = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.04, 0.28, 6), coreMat);
      shield.position.y = 0.34;
      const frame = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.015, 6, 6), compassMat);
      frame.position.y = 0.34;
      tagTrack(shield, spec.id, pickTargets);
      group.add(shield, frame);
      updateVisual = (world, dt) => {
        const pct = (world.trackPcts['ip-team'] ?? 0) / 100;
        shield.position.y = 0.28 + pct * 0.18;
        frame.position.y = shield.position.y;
        shield.rotation.y += dt * (0.4 + pct * 0.9);
        frame.rotation.y = shield.rotation.y;
        coreMat.color.setHex(pct >= 0.7 ? 0x3b9874 : pct > 0.1 ? 0x62a98b : 0x4b5d6b);
        coreMat.emissiveIntensity = 0.35 + pct * 0.65;
      };
    } else if (spec.id === 'commercial-ops') {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.03, 0.46, 8), compassMat);
      mast.position.y = 0.31;
      const beam = new THREE.Group();
      beam.position.y = 0.5;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.02, 0.02), compassMat);
      const panL = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.04, 0.03, 8), coreMat);
      panL.position.set(-0.14, -0.07, 0);
      const panR = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.04, 0.03, 8), coreMat);
      panR.position.set(0.14, -0.07, 0);
      beam.add(bar, panL, panR);
      tagTrack(mast, spec.id, pickTargets);
      tagTrack(bar, spec.id, pickTargets);
      group.add(mast, beam);
      updateVisual = (world, dt) => {
        const pct = (world.trackPcts['commercial-ops'] ?? 0) / 100;
        beam.rotation.z = (1 - pct) * 0.22;
        beam.rotation.y += dt * 0.35;
        coreMat.color.setHex(pct >= 0.6 ? 0xd8ba76 : pct > 0.15 ? 0x6ca289 : 0x4b5d6b);
        coreMat.emissiveIntensity = 0.35 + pct * 0.65;
      };
    } else if (spec.id === 'fundraising-round') {
      const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), coreMat);
      core.position.y = 0.42;
      const outer = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.014, 8, 28), compassMat);
      outer.position.y = 0.42;
      outer.rotation.x = 0.55;
      const inner = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.012, 8, 24), compassMat);
      inner.position.y = 0.42;
      inner.rotation.z = 0.7;
      tagTrack(core, spec.id, pickTargets);
      tagTrack(outer, spec.id, pickTargets);
      group.add(core, outer, inner);
      updateVisual = (world, dt) => {
        const pct = (world.trackPcts['fundraising-round'] ?? 0) / 100;
        const speed = 0.45 + pct * 1.4;
        outer.rotation.y += dt * speed;
        inner.rotation.x -= dt * speed * 1.25;
        core.rotation.y += dt * speed;
        coreMat.color.setHex(pct >= 0.7 ? 0xd8ba76 : pct >= 0.2 ? 0x4da885 : 0x4b5d6b);
        coreMat.emissive.setHex(pct >= 0.7 ? 0x997423 : 0x1e4033);
        coreMat.emissiveIntensity = 0.4 + pct * 0.85;
      };
    } else {
      // litigation-shield: Watchtower + Hold Beacon
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.4, 8), stoneMat);
      tower.position.y = 0.29;
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.12, 0.08, 8), compassMat);
      crown.position.y = 0.51;
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 10), coreMat);
      beacon.position.y = 0.64;
      tagTrack(tower, spec.id, pickTargets);
      tagTrack(beacon, spec.id, pickTargets);
      group.add(tower, crown, beacon);
      updateVisual = (world, _dt, elapsed) => {
        if (world.holdActive) {
          coreMat.color.setHex(0xd0585e);
          coreMat.emissive.setHex(0x9b2229);
          coreMat.emissiveIntensity = 1.0 + Math.sin(elapsed * 6) * 0.45;
        } else {
          const pct = (world.trackPcts['litigation-shield'] ?? 0) / 100;
          coreMat.color.setHex(pct >= 0.5 ? 0x3b9874 : 0x5c7280);
          coreMat.emissive.setHex(pct >= 0.5 ? 0x22664a : 0x1b2730);
          coreMat.emissiveIntensity = 0.55;
        }
      };
    }

    scene.add(group);

    let pinBtn: HTMLButtonElement | null = null;
    if (options.pinLayer) {
      pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'adv-pin';
      pinBtn.dataset.pinTrack = spec.id;
      pinBtn.textContent = spec.shortLabel;
      pinBtn.addEventListener('click', () => {
        options.onSelectTrack?.(spec.id);
      });
      options.pinLayer.appendChild(pinBtn);
      pinElements.push(pinBtn);
    }

    monuments.set(spec.id, {
      spec,
      group,
      ring,
      ringMat,
      coreMat,
      bossGroup,
      bossMat,
      pct: 0,
      state: 'idle',
      pinBtn,
      updateVisual,
    });
  }

  options.onStatus('War Room ready. Move with WASD/Arrows or click any 3D monument or Z-target to act.');

  let paused = options.paused;
  let disposed = false;
  let rafId = 0;
  let elapsed = 0;
  let lastTs = performance.now();
  let desiredPos: THREE.Vector3 | null = null;
  let desiredTarget: THREE.Vector3 | null = null;
  let activeSpark: SparkBurst | null = null;
  let activeArrow: ArrowStrike | null = null;
  let keyControlled = false;
  let lastProximityTrack = '';
  const pressedKeys = new Set<string>();
  const moveForward = new THREE.Vector3();
  const moveRight = new THREE.Vector3();
  const moveDelta = new THREE.Vector3();
  let worldState: StageWorldState = {
    activeTrackId: 'entity-forge',
    trackStates: { 'entity-forge': 'active' },
    trackPcts: {},
    trackBadges: {},
    folderFileCounts: [0, 0, 0, 0, 0, 0],
    emberStatus: 'unscheduled',
    holdActive: null,
    defeatedTracks: [],
    bossHpByTrack: {},
    lockedTrackId: 'entity-forge',
  };

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const projVec = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();
  let pointerDownPos: { x: number; y: number } | null = null;

  const paintMonuments = () => {
    const defeatedSet = new Set(worldState.defeatedTracks ?? []);
    const lockId = worldState.lockedTrackId ?? worldState.activeTrackId;
    for (const [id, rig] of monuments.entries()) {
      const state = worldState.trackStates[id] ?? (id === worldState.activeTrackId ? 'active' : 'idle');
      const inMission = !worldState.missionTracks || worldState.missionTracks.length === 0 || worldState.missionTracks.includes(id);
      const dimmed = !inMission && id !== worldState.activeTrackId;
      rig.state = state;
      rig.pct = worldState.trackPcts[id] ?? 0;

      const bossHp = worldState.bossHpByTrack?.[id] ?? (defeatedSet.has(id) ? 0 : Math.max(10, 100 - rig.pct));
      const alive = bossHp > 0 && !defeatedSet.has(id);
      rig.bossGroup.visible = alive;
      if (alive) {
        const s = 0.58 + 0.42 * (bossHp / 100);
        rig.bossGroup.scale.setScalar(s);
        rig.bossMat.emissiveIntensity = id === lockId ? 1.15 : 0.7;
      }

      const relic = tableRelics.get(id);
      if (relic) relic.visible = defeatedSet.has(id);

      if (id === lockId) {
        reticleGroup.visible = true;
        reticleGroup.position.set(rig.group.position.x, floorY + 0.94, rig.group.position.z);
      }

      if (state === 'complete') {
        rig.ringMat.color.setHex(0x3b9874);
        rig.ringMat.emissive.setHex(0x286e52);
        rig.ringMat.emissiveIntensity = dimmed ? 0.08 : 0.85;
        rig.ring.scale.setScalar(1.06);
      } else if (state === 'active') {
        rig.ringMat.color.setHex(0xe3c888);
        rig.ringMat.emissive.setHex(0xa8822e);
        rig.ringMat.emissiveIntensity = dimmed ? 0.08 : 1.05;
        rig.ring.scale.setScalar(1.12);
      } else {
        rig.ringMat.color.setHex(0x7c7462);
        rig.ringMat.emissive.setHex(0x24292e);
        rig.ringMat.emissiveIntensity = dimmed ? 0.08 : 0.25;
        rig.ring.scale.setScalar(1.0);
      }
      if (rig.pinBtn) {
        const badge = worldState.trackBadges[id] ?? `${rig.pct}%`;
        rig.pinBtn.textContent = `${rig.spec.shortLabel} · ${badge}`;
        rig.pinBtn.dataset.pinState = state;
        if (dimmed) rig.pinBtn.dataset.pinDim = 'true';
        else delete rig.pinBtn.dataset.pinDim;
        rig.pinBtn.setAttribute('aria-pressed', String(id === worldState.activeTrackId));
      }
      rig.updateVisual(worldState, 0, elapsed);
    }
  };

  const projectPins = () => {
    const viewW = mount.clientWidth;
    const viewH = mount.clientHeight;
    if (!viewW || !viewH) return;
    for (const rig of monuments.values()) {
      if (!rig.pinBtn) continue;
      projVec.set(
        rig.group.position.x,
        floorY + rig.spec.pinHeight,
        rig.group.position.z,
      );
      projVec.project(camera);
      if (projVec.z > 1) {
        rig.pinBtn.hidden = true;
        continue;
      }
      rig.pinBtn.hidden = false;
      const halfW = Math.max((rig.pinBtn.offsetWidth || 126) / 2, 56);
      const pinH = Math.max(rig.pinBtn.offsetHeight || 26, 26);
      const rawX = (projVec.x * 0.5 + 0.5) * viewW;
      const rawY = (-projVec.y * 0.5 + 0.5) * viewH;
      const sx = Math.round(Math.max(halfW + 10, Math.min(viewW - halfW - 10, rawX)));
      const sy = Math.round(Math.max(pinH + 10, Math.min(viewH - 124, rawY)));
      rig.pinBtn.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -100%)`;
    }
  };

  const clearSpark = () => {
    if (!activeSpark) return;
    scene.remove(activeSpark.points);
    activeSpark.points.geometry.dispose();
    (activeSpark.points.material as THREE.Material).dispose();
    activeSpark = null;
  };

  const clearArrow = () => {
    if (!activeArrow) return;
    scene.remove(activeArrow.group);
    activeArrow.group.traverse((obj) => {
      if ('geometry' in obj && obj.geometry instanceof THREE.BufferGeometry) obj.geometry.dispose();
      if ('material' in obj && obj.material instanceof THREE.Material) obj.material.dispose();
    });
    activeArrow = null;
  };

  const spawnArrowStrike = (trackId: string, shattered = false) => {
    const rig = monuments.get(trackId);
    if (!rig || paused) {
      spawnBurst(trackId);
      return;
    }
    clearArrow();
    const arrowGroup = new THREE.Group();
    const arrowMat = new THREE.MeshStandardMaterial({
      color: 0xf2cf72,
      emissive: 0xe3b84c,
      emissiveIntensity: 1.4,
      roughness: 0.2,
      metalness: 0.85,
    });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.38, 6), arrowMat);
    shaft.rotation.x = Math.PI / 2;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.036, 0.1, 6), arrowMat);
    tip.rotation.x = Math.PI / 2;
    tip.position.z = 0.22;
    arrowGroup.add(shaft, tip);

    const from = new THREE.Vector3(avatarRoot.position.x, floorY + 1.05, avatarRoot.position.z);
    const to = new THREE.Vector3(rig.group.position.x, floorY + 0.74, rig.group.position.z);
    arrowGroup.position.copy(from);
    arrowGroup.lookAt(to);
    scene.add(arrowGroup);
    activeArrow = { group: arrowGroup, from, to, age: 0, duration: 0.36, trackId, shattered };
  };

  const spawnBurst = (trackId?: string) => {
    if (paused) return;
    clearSpark();
    const anchor = monuments.get(trackId ?? '')?.group.position ?? new THREE.Vector3(0, floorY, 0);
    const count = 28;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = anchor.x;
      positions[i * 3 + 1] = anchor.y + 0.42;
      positions[i * 3 + 2] = anchor.z;
      const a = (i / count) * Math.PI * 2;
      const speed = 0.65 + (i % 4) * 0.24;
      velocities[i * 3] = Math.cos(a) * speed;
      velocities[i * 3 + 1] = 1.2 + (i % 3) * 0.35;
      velocities[i * 3 + 2] = Math.sin(a) * speed;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ color: 0xe3c888, size: 0.065, transparent: true, opacity: 0.95 });
    const points = new THREE.Points(geo, mat);
    scene.add(points);
    activeSpark = { points, velocities, age: 0, duration: 1.4 };
  };

  const placeAvatarImmediate = (angle: number) => {
    currentAvatarAngle = angle;
    avatarRoot.position.x = Math.cos(angle) * avatarOrbitRadius;
    avatarRoot.position.z = Math.sin(angle) * avatarOrbitRadius;
    const st = STATIONS.find((s) => s.id === worldState.activeTrackId);
    if (st) {
      lookTarget.set(Math.cos(st.angle) * st.radius, avatarRoot.position.y, Math.sin(st.angle) * st.radius);
      avatarRoot.lookAt(lookTarget);
    }
    idleBlend = 1;
    if (walkAction) {
      walkAction.paused = true;
      walkAction.setEffectiveWeight(0);
    }
    if (idleAction) {
      idleAction.paused = false;
      idleAction.setEffectiveWeight(1);
    }
    mixer?.update(0);
    applyIdlePosture(1, elapsed);
  };

  const renderOnce = () => {
    if (disposed) return;
    controls.update();
    renderer.render(scene, camera);
    projectPins();
  };

  const setTheme = (nightCitadel: boolean) => {
    if (nightCitadel) {
      plinthMat.color.setHex(0x16222c);
      terraceMat.color.setHex(0x1e2c36);
      scene.fog = new THREE.FogExp2(0x14222b, 0.055);
      ambient.intensity = 1.0;
      tableLantern.intensity = 2.6;
      rimLight.intensity = 1.1;
    } else {
      plinthMat.color.setHex(0x233b30);
      terraceMat.color.setHex(0xd8cfbc);
      scene.fog = new THREE.FogExp2(0xebe3d0, 0.045);
      ambient.intensity = 1.18;
      tableLantern.intensity = 1.9;
      rimLight.intensity = 0.78;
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
      const alpha = 1 - Math.exp(-5.5 * dt);
      camera.position.lerp(desiredPos, alpha);
      controls.target.lerp(desiredTarget, alpha);
      if (camera.position.distanceTo(desiredPos) < 0.04) {
        camera.position.copy(desiredPos);
        controls.target.copy(desiredTarget);
        desiredPos = null;
        desiredTarget = null;
      }
    }

    // Move avatar via WASD/Arrow keys (camera-relative on plinth ring) OR glide toward selected station
    const keyForward = (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp') ? 1 : 0) - (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown') ? 1 : 0);
    const keyStrafe = (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight') ? 1 : 0) - (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft') ? 1 : 0);
    let isWalking = false;

    if (keyForward !== 0 || keyStrafe !== 0) {
      keyControlled = true;
      isWalking = true;
      camera.getWorldDirection(moveForward);
      moveForward.y = 0;
      if (moveForward.lengthSq() > 0.0001) moveForward.normalize();
      moveRight.set(-moveForward.z, 0, moveForward.x);
      moveDelta
        .set(0, 0, 0)
        .addScaledVector(moveForward, keyForward)
        .addScaledVector(moveRight, keyStrafe)
        .normalize()
        .multiplyScalar(dt * 1.85);
      let nx = avatarRoot.position.x + moveDelta.x;
      let nz = avatarRoot.position.z + moveDelta.z;
      const dist = Math.hypot(nx, nz);
      if (dist > 2.15) {
        nx = (nx / dist) * 2.15;
        nz = (nz / dist) * 2.15;
      } else if (dist < 0.88 && dist > 0.001) {
        nx = (nx / dist) * 0.88;
        nz = (nz / dist) * 0.88;
      }
      lookTarget.set(nx, avatarRoot.position.y, nz);
      avatarRoot.lookAt(lookTarget);
      avatarRoot.position.x = nx;
      avatarRoot.position.z = nz;
      currentAvatarAngle = Math.atan2(nz, nx);
      targetAvatarAngle = currentAvatarAngle;

      // Auto-select station if the user runs close to a different monument
      for (const st of STATIONS) {
        const sx = Math.cos(st.angle) * st.radius;
        const sz = Math.sin(st.angle) * st.radius;
        if (Math.hypot(nx - sx, nz - sz) < 0.78) {
          if (st.id !== worldState.activeTrackId && lastProximityTrack !== st.id) {
            lastProximityTrack = st.id;
            options.onSelectTrack?.(st.id);
          }
          break;
        }
      }
    } else if (!keyControlled) {
      const angleDiff = shortestAngleDiff(currentAvatarAngle, targetAvatarAngle);
      isWalking = Math.abs(angleDiff) > 0.035;
      if (isWalking) {
        const step = Math.sign(angleDiff) * Math.min(Math.abs(angleDiff), dt * 2.1);
        const nextAngle = currentAvatarAngle + step;
        const nextX = Math.cos(nextAngle) * avatarOrbitRadius;
        const nextZ = Math.sin(nextAngle) * avatarOrbitRadius;
        lookTarget.set(nextX, avatarRoot.position.y, nextZ);
        avatarRoot.lookAt(lookTarget);
        avatarRoot.position.x = nextX;
        avatarRoot.position.z = nextZ;
        currentAvatarAngle = nextAngle;
      } else {
        const activeSt = STATIONS.find((s) => s.id === worldState.activeTrackId);
        if (activeSt) {
          lookTarget.set(Math.cos(activeSt.angle) * activeSt.radius, avatarRoot.position.y, Math.sin(activeSt.angle) * activeSt.radius);
          avatarRoot.lookAt(lookTarget);
        }
      }
    }

    if (isWalking) {
      idleBlend = Math.max(0, idleBlend - dt * 6);
      if (walkAction) {
        walkAction.paused = false;
        walkAction.timeScale = 1.05;
        walkAction.setEffectiveWeight(1 - idleBlend);
      }
      if (idleAction) {
        idleAction.paused = true;
        idleAction.setEffectiveWeight(idleBlend);
      }
    } else {
      idleBlend = Math.min(1, idleBlend + dt * 6);
      if (walkAction) {
        walkAction.setEffectiveWeight(1 - idleBlend);
        if (idleBlend >= 0.99) walkAction.paused = true;
      }
      if (idleAction) {
        idleAction.paused = false;
        idleAction.setEffectiveWeight(idleBlend);
      }
    }

    if (mixer) mixer.update(dt);
    applyIdlePosture(idleBlend, elapsed);
    motes.rotation.y += dt * 0.06;

    // Animate Z-Target reticle, Shadow Threat bosses, and unlocked Table Relics
    reticleGroup.rotation.y += dt * 1.9;
    reticleGroup.position.y = floorY + 0.94 + Math.sin(elapsed * 3.4) * 0.04;
    for (const rig of monuments.values()) {
      rig.updateVisual(worldState, dt, elapsed);
      if (rig.bossGroup.visible) {
        rig.bossGroup.rotation.y += dt * 1.4;
        rig.bossGroup.position.y = 0.74 + Math.sin(elapsed * 2.8 + rig.spec.angle) * 0.05;
      }
    }
    for (const relic of tableRelics.values()) {
      if (relic.visible) relic.rotation.y += dt * 0.8;
    }

    if (activeArrow) {
      activeArrow.age += dt;
      const t = Math.min(1, activeArrow.age / activeArrow.duration);
      activeArrow.group.position.lerpVectors(activeArrow.from, activeArrow.to, t);
      if (t >= 1) {
        const hitTrackId = activeArrow.trackId;
        clearArrow();
        spawnBurst(hitTrackId);
      }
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
        activeSpark.velocities[i * 3 + 1]! -= 2.1 * dt;
      }
      posAttr.needsUpdate = true;
      (activeSpark.points.material as THREE.PointsMaterial).opacity = Math.max(0, 1 - activeSpark.age / activeSpark.duration);
      if (activeSpark.age >= activeSpark.duration) {
        clearSpark();
      }
    }

    controls.update();
    renderer.render(scene, camera);
    projectPins();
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
    projectPins();
    if (paused) renderer.render(scene, camera);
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

  const isEditableTarget = (el: EventTarget | null): boolean => {
    if (!(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
    if (event.code === 'KeyZ') {
      const idx = STATIONS.findIndex((s) => s.id === (worldState.lockedTrackId ?? worldState.activeTrackId));
      const next = STATIONS[(idx + 1) % STATIONS.length]!;
      options.onSelectTrack?.(next.id);
      return;
    }
    if (/^(?:KeyW|KeyA|KeyS|KeyD|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/.test(event.code)) {
      if (event.code.startsWith('Arrow')) event.preventDefault();
      pressedKeys.add(event.code);
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    pressedKeys.delete(event.code);
  };

  const onWindowBlur = () => {
    pressedKeys.clear();
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);

  const observer = new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry || disposed) return;
    const w = Math.max(Math.round(entry.contentRect.width), 300);
    const h = Math.max(Math.round(entry.contentRect.height), 260);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    renderOnce();
  });
  observer.observe(mount);

  paintMonuments();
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
      if (paused) {
        placeAvatarImmediate(targetAvatarAngle);
        renderOnce();
      } else {
        ensureLoop();
      }
    },
    setTheme,
    resetView() {
      desiredPos = null;
      desiredTarget = null;
      keyControlled = false;
      camera.position.copy(DEFAULT_CAMERA);
      controls.target.copy(DEFAULT_TARGET);
      controls.update();
      renderOnce();
    },
    focusRegion(regionId: string) {
      const st = STATIONS.find((s) => s.id === regionId);
      const preset = REGION_CAMERA[regionId];
      if (!st || !preset) return;
      keyControlled = false;
      targetAvatarAngle = st.angle - 0.34;
      if (paused) {
        placeAvatarImmediate(targetAvatarAngle);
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
      worldState = { ...worldState, trackStates: states };
      paintMonuments();
      if (paused) renderOnce();
    },
    setWorldState(nextWorld: StageWorldState) {
      worldState = nextWorld;
      paintMonuments();
      if (paused) renderOnce();
    },
    celebrate(trackId?: string) {
      spawnBurst(trackId);
    },
    fireStrike(trackId: string, shattered = false) {
      spawnArrowStrike(trackId, shattered);
    },
    setZTarget(trackId: string | null) {
      worldState = { ...worldState, lockedTrackId: trackId };
      paintMonuments();
      if (paused) renderOnce();
    },
    dispose() {
      disposed = true;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.removeEventListener('change', onControlChange);
      for (const el of pinElements) el.remove();
      clearSpark();
      clearArrow();
      mixer?.stopAllAction();
      scene.traverse((obj) => {
        if ('geometry' in obj && obj.geometry instanceof THREE.BufferGeometry) obj.geometry.dispose();
        if ('material' in obj && obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            for (const val of Object.values(mat as unknown as Record<string, unknown>)) {
              if (val && typeof val === 'object' && 'isTexture' in val && typeof (val as THREE.Texture).dispose === 'function') {
                (val as THREE.Texture).dispose();
              }
            }
            (mat as THREE.Material).dispose();
          }
        }
      });
      scene.fog = null;
      scene.clear();
      controls.dispose();
      renderer.dispose();
    },
  };
}
