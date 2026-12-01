// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  NIGHT_CITADEL_THEME,
  THEME_KEY,
  applyTheme,
  prefersReducedMotion,
  readNightTheme,
  writeNightTheme,
} from './boot.ts';

test('Night Citadel theme helper reads, writes, and applies opt-in data-theme safely', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };

  assert.equal(readNightTheme(storage), false);
  writeNightTheme(true, storage);
  assert.equal(store.get(THEME_KEY), NIGHT_CITADEL_THEME);
  assert.equal(readNightTheme(storage), true);

  const doc = { documentElement: { dataset: {} as Record<string, string | undefined> } };
  applyTheme(doc as unknown as Document, true);
  assert.equal(doc.documentElement.dataset.theme, NIGHT_CITADEL_THEME);

  writeNightTheme(false, storage);
  assert.equal(readNightTheme(storage), false);
  applyTheme(doc as unknown as Document, false);
  assert.equal(doc.documentElement.dataset.theme, undefined);
});

test('prefersReducedMotion handles missing or reduced-motion environments cleanly', () => {
  assert.equal(prefersReducedMotion(undefined), false);
  assert.equal(prefersReducedMotion({ matchMedia: () => ({ matches: true }) }), true);
  assert.equal(prefersReducedMotion({ matchMedia: () => ({ matches: false }) }), false);
});
