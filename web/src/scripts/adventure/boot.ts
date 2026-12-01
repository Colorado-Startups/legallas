// SPDX-License-Identifier: Apache-2.0
// Tiny eager entry for /adventure/: wires Night Citadel theme toggle, Pause motion control, WebGL probe, and
// lazy dynamic import of the Three.js War Room stage + Action Console so bundle budgets stay well below 60 KB.
import { readQuiet, writeQuiet } from '../companion-quiet.ts';
import type { EmberStatus, TrackVisualState } from './quests-model.ts';

declare const ROOM_STORED_NAME: string | undefined;

export const THEME_KEY = `${typeof ROOM_STORED_NAME === 'string' ? ROOM_STORED_NAME : 'legallas'}-adventure-theme`;
export const MISSION_STORAGE_KEY = `${typeof ROOM_STORED_NAME === 'string' ? ROOM_STORED_NAME : 'legallas'}-adventure-mission`;
export const NIGHT_CITADEL_THEME = 'night-citadel';

export interface StageWorldState {
  activeTrackId: string;
  trackStates: Readonly<Record<string, TrackVisualState>>;
  trackPcts: Readonly<Record<string, number>>;
  trackBadges: Readonly<Record<string, string>>;
  folderFileCounts: readonly number[];
  emberStatus: EmberStatus;
  holdActive: boolean | null;
  missionTracks?: readonly string[];
  defeatedTracks?: readonly string[];
  bossHpByTrack?: Readonly<Record<string, number>>;
  lockedTrackId?: string | null;
}

export interface StageController {
  setPaused(paused: boolean): void;
  setTheme(nightCitadel: boolean): void;
  resetView(): void;
  focusRegion?(regionId: string): void;
  setTrackStates?(states: Readonly<Record<string, TrackVisualState>>): void;
  setWorldState?(world: StageWorldState): void;
  celebrate?(trackId?: string): void;
  fireStrike?(trackId: string, shattered?: boolean): void;
  setZTarget?(trackId: string | null): void;
  dispose(): void;
}

export function readNightTheme(storage: Pick<Storage, 'getItem'> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(THEME_KEY) === NIGHT_CITADEL_THEME;
  } catch {
    return false;
  }
}

export function writeNightTheme(on: boolean, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()): void {
  try {
    if (!storage) return;
    if (on) storage.setItem(THEME_KEY, NIGHT_CITADEL_THEME);
    else storage.removeItem(THEME_KEY);
  } catch {
    // Storage blocked: keep theme for this session only.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function applyTheme(doc: Pick<Document, 'documentElement'>, nightCitadel: boolean): void {
  if (nightCitadel) doc.documentElement.dataset.theme = NIGHT_CITADEL_THEME;
  else delete doc.documentElement.dataset.theme;
}

export function prefersReducedMotion(win: { matchMedia?: (q: string) => { matches: boolean } } | undefined): boolean {
  try {
    return win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

export function supportsWebGL(doc: Pick<Document, 'createElement'>): boolean {
  try {
    const canvas = doc.createElement('canvas') as HTMLCanvasElement;
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'));
  } catch {
    return false;
  }
}

export async function startAdventure(
  doc: Document = document,
  loadStage: () => Promise<{
    mountStage: (
      mount: HTMLElement,
      options: {
        paused: boolean;
        nightCitadel: boolean;
        pinLayer?: HTMLElement | null;
        onStatus: (text: string) => void;
        onSelectTrack?: (trackId: string) => void;
      },
    ) => Promise<StageController>;
  }> = () => import('./stage-3d.ts'),
): Promise<StageController | null> {
  const mount = doc.querySelector<HTMLElement>('[data-adventure-stage]');
  if (!mount) return null;

  const pinLayer = doc.querySelector<HTMLElement>('[data-stage-pins]');
  const fallback = doc.querySelector<HTMLElement>('[data-stage-fallback]');
  const statusEl = doc.querySelector<HTMLElement>('[data-stage-status]');
  const themeBtn = doc.querySelector<HTMLButtonElement>('[data-theme-toggle]');
  const pauseBtn = doc.querySelector<HTMLButtonElement>('[data-stage-pause]');
  const resetBtn = doc.querySelector<HTMLButtonElement>('[data-stage-reset]');

  let controller: StageController | null = null;
  let nightCitadel = readNightTheme();
  let paused = readQuiet() || prefersReducedMotion(typeof window !== 'undefined' ? window : undefined);

  const setStatus = (text: string) => {
    if (statusEl) statusEl.textContent = text;
  };

  const syncThemeUi = () => {
    applyTheme(doc, nightCitadel);
    themeBtn?.setAttribute('aria-pressed', String(nightCitadel));
    if (themeBtn) themeBtn.textContent = nightCitadel ? 'Daylight theme' : 'Night Citadel';
    controller?.setTheme(nightCitadel);
  };

  const syncPauseUi = () => {
    pauseBtn?.setAttribute('aria-pressed', String(paused));
    if (pauseBtn) pauseBtn.textContent = paused ? 'Resume motion' : 'Pause motion';
    controller?.setPaused(paused);
  };

  syncThemeUi();
  syncPauseUi();

  themeBtn?.addEventListener('click', () => {
    nightCitadel = !nightCitadel;
    writeNightTheme(nightCitadel);
    syncThemeUi();
  });

  pauseBtn?.addEventListener('click', () => {
    paused = !paused;
    writeQuiet(paused);
    syncPauseUi();
  });

  resetBtn?.addEventListener('click', () => {
    controller?.resetView();
  });

  if (!supportsWebGL(doc)) {
    if (fallback) fallback.hidden = false;
    setStatus('WebGL is unavailable in this browser; showing the static stage view.');
    void import('./quests.ts').then((m) => m.mountFormationHud(doc, null));
    return null;
  }

  try {
    setStatus('Loading 3D War Room.');
    let hudApi: Awaited<typeof import('./quests.ts')> | null = null;
    const [mod, hud] = await Promise.all([loadStage(), import('./quests.ts')]);
    hudApi = hud;
    controller = await mod.mountStage(mount, {
      paused,
      nightCitadel,
      pinLayer,
      onStatus: setStatus,
      onSelectTrack: (trackId) => hudApi?.selectTrackFromStage(doc, controller, trackId),
    });
    if (fallback) fallback.hidden = true;
    controller.setTheme(nightCitadel);
    controller.setPaused(paused);
    void hud.mountFormationHud(doc, controller);
    return controller;
  } catch {
    if (fallback) fallback.hidden = false;
    setStatus('Could not start the 3D stage; showing the static stage view.');
    void import('./quests.ts').then((m) => m.mountFormationHud(doc, null));
    return null;
  }
}

if (typeof document !== 'undefined') {
  void startAdventure();
}
