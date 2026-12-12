// SPDX-License-Identifier: Apache-2.0
// Pure Light Ivory & Forest 3D 6-wing Chambers Diorama (/adventure/), lazy-loaded by atelier-ui.ts.
import * as THREE from 'three';
import type { AtelierProgress, TierId } from './atelier-model.ts';
import type { WingId } from './blueprint-svg.ts';

const P = { paper: 0xfaf7f0, panel: 0xf2ede2, surface: 0xfffdf8, rule: 0xd9cfbb, border: 0x8a8272, forest: 0x1f3a2e, forestHover: 0x2e5a45, forestTint: 0xe3ebe5, brass: 0xa98b4f, brassMark: 0x8c7140 } as const;
const WINGS: ReadonlyArray<[WingId, TierId]> = [
  ['wing-entity', 'blueprint'], ['wing-equity', 'chartered'], ['wing-ip', 'founder-locked'],
  ['wing-vault', 'operating-vault'], ['wing-raise', 'investor-ready'], ['wing-shield', 'litigation-armored'],
];

export interface AtelierDioramaOptions { progress: AtelierProgress; selectedWingId: WingId; onSelectWing: (wingId: WingId) => void; onContextLost?: () => void; }
export interface AtelierDioramaHandle { update(progress: AtelierProgress, selectedWingId: WingId): void; dispose(): void; }

export function mountAtelierDiorama(host: HTMLElement, options: AtelierDioramaOptions): AtelierDioramaHandle | null {
  if (typeof WebGLRenderingContext === 'undefined') return null;
  const canvas = host.ownerDocument.createElement('canvas');
  canvas.className = 'atelier-blueprint';
  canvas.width = 960;
  canvas.height = 540;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Interactive 3D six-wing Chambers diorama. Drag to orbit and click a wing to inspect.');

  let renderer: THREE.WebGLRenderer;
  try {
    if (!(canvas.getContext('webgl2', { antialias: true }) ?? canvas.getContext('webgl', { antialias: true }))) return null;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  } catch { return null; }

  host.replaceChildren(canvas);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(P.paper);
  const camera = new THREE.PerspectiveCamera(36, 960 / 540, 0.1, 60);
  camera.position.set(0, 6.8, 9.6);
  camera.lookAt(0, 0.3, 0);

  const key = new THREE.DirectionalLight(P.surface, 1.1);
  key.position.set(6, 10, 7);
  const fill = new THREE.DirectionalLight(P.forestTint, 0.45);
  fill.position.set(-6, 5, -5);
  scene.add(new THREE.HemisphereLight(P.surface, P.rule, 1.35), key, fill);

  const root = new THREE.Group();
  scene.add(root);
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(x: T): T => (disposables.push(x), x);
  const mat = (color: number, roughness = 0.7, metalness = 0) => track(new THREE.MeshStandardMaterial({ color, roughness, metalness }));
  const place = (geo: THREE.BufferGeometry, m: THREE.Material, y: number, z = 0, rx = 0) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(0, y, z);
    if (rx) mesh.rotation.x = rx;
    return mesh;
  };

  const brassMat = mat(P.brass, 0.45, 0.35);
  const coreCol = place(track(new THREE.CylinderGeometry(0.4, 0.46, 1, 24)), mat(P.forest, 0.55), 0.5);
  root.add(
    place(track(new THREE.CylinderGeometry(4.4, 4.65, 0.26, 8)), mat(P.panel, 0.85), -0.14),
    place(track(new THREE.TorusGeometry(4.42, 0.035, 8, 48)), brassMat, 0, 0, Math.PI / 2),
    place(track(new THREE.CylinderGeometry(0.95, 1.05, 0.3, 24)), mat(P.surface), 0.14),
    coreCol,
    place(track(new THREE.TorusGeometry(1.02, 0.03, 8, 48)), brassMat, 0.28, 0, Math.PI / 2),
  );

  const bridgeGeo = track(new THREE.BoxGeometry(0.22, 0.06, 1.35));
  const baseGeo = track(new THREE.BoxGeometry(1.12, 0.16, 1.12));
  const towerGeo = track(new THREE.BoxGeometry(0.76, 1, 0.76));
  const crownGeo = track(new THREE.CylinderGeometry(0.26, 0.44, 0.22, 6));
  const wireGeo = track(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.78, 1.02, 0.78)));
  const wireMat = track(new THREE.LineBasicMaterial({ color: P.border }));
  const ringGeo = track(new THREE.TorusGeometry(0.8, 0.04, 8, 32));
  const ringMat = mat(P.brassMark, 0.4, 0.4);

  const pickables: THREE.Object3D[] = [];
  const wings = WINGS.map(([id, tierId], idx) => {
    const pivot = new THREE.Group();
    pivot.rotation.y = (idx * Math.PI) / 3;
    const [bridgeMat, baseMat, towerMat, crownMat] = [mat(P.rule), mat(P.panel, 0.8), mat(P.surface, 0.65), mat(P.brass, 0.5, 0.3)];
    const bridge = place(bridgeGeo, bridgeMat, 0.04, -1.62);
    const base = place(baseGeo, baseMat, 0.08, -2.85);
    const tower = place(towerGeo, towerMat, 0.5, -2.85);
    const crown = place(crownGeo, crownMat, 1.0, -2.85);
    const wire = new THREE.LineSegments(wireGeo, wireMat);
    wire.position.set(0, 0.5, -2.85);
    const ring = place(ringGeo, ringMat, 0.04, -2.85, Math.PI / 2);
    for (const hit of [base, tower, crown]) { hit.userData.wingId = id; pickables.push(hit); }
    pivot.add(bridge, base, tower, crown, wire, ring);
    root.add(pivot);
    return { id, tierId, pivot, bridgeMat, baseMat, tower, towerMat, crown, crownMat, wire, ring };
  });

  const update = (progress: AtelierProgress, selectedWingId: WingId) => {
    const coreH = 0.25 + (progress.progressPct / 100) * 1.15;
    coreCol.scale.y = coreH;
    coreCol.position.y = 0.24 + coreH / 2;
    for (const w of wings) {
      const tier = progress.tiers.find((t) => t.id === w.tierId);
      const status = tier?.status ?? 'locked';
      const selected = w.id === selectedWingId;
      const h = status === 'complete' ? 1.05 : status === 'active' ? 0.35 + ((tier?.pct ?? 0) / 100) * 0.65 : 0.24;
      w.tower.scale.y = h;
      w.tower.position.y = 0.16 + h / 2;
      w.crown.position.y = 0.16 + h + 0.11;
      w.crown.visible = status !== 'locked';
      w.wire.scale.y = h;
      w.wire.position.y = 0.16 + h / 2;
      w.wire.visible = status === 'locked';
      w.ring.visible = selected;
      w.pivot.position.y = selected ? 0.1 : 0;
      const [bc, sc, tc, cc] = status === 'complete' ? [P.forest, P.forestTint, P.forest, P.brass] : status === 'active' ? [P.brass, P.surface, P.forestHover, P.brass] : [P.rule, P.panel, P.panel, P.rule];
      w.bridgeMat.color.setHex(bc); w.baseMat.color.setHex(sc); w.towerMat.color.setHex(tc); w.crownMat.color.setHex(cc);
    }
  };
  update(options.progress, options.selectedWingId);

  const syncSize = () => {
    const width = Math.max(320, host.clientWidth || 960), height = Math.round((width * 540) / 960);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  syncSize();
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncSize) : null;
  ro?.observe(host);

  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let dragging = false, moved = 0, lastX = 0, lastY = 0;
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragging = true; moved = 0; lastX = e.clientX; lastY = e.clientY;
  };
  const onMove = (e: PointerEvent) => {
    if (!dragging) return;
    const [dx, dy] = [e.clientX - lastX, e.clientY - lastY];
    moved += Math.hypot(dx, dy); lastX = e.clientX; lastY = e.clientY;
    root.rotation.y += dx * 0.008;
    root.rotation.x = Math.max(-0.22, Math.min(0.32, root.rotation.x + dy * 0.005));
  };
  const onUp = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    if (moved >= 6) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const wingId = raycaster.intersectObjects(pickables, false)[0]?.object.userData.wingId as WingId | undefined;
    if (wingId) options.onSelectWing(wingId);
  };
  const onCancel = () => { dragging = false; };
  const onLost = (e: Event) => { e.preventDefault(); options.onContextLost?.(); };
  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointercancel', onCancel);
  window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
  window.addEventListener('blur', onCancel); canvas.addEventListener('webglcontextlost', onLost);

  const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let rafId = 0;
  const tick = () => {
    if (!dragging && !reduceMotion) root.rotation.y += 0.0016;
    if (!host.hidden) renderer.render(scene, camera);
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
  return {
    update,
    dispose() {
      cancelAnimationFrame(rafId); ro?.disconnect();
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
      window.removeEventListener('blur', onCancel); canvas.removeEventListener('webglcontextlost', onLost);
      for (const item of disposables) item.dispose();
      renderer.dispose();
    },
  };
}
