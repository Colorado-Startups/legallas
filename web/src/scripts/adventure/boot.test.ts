// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ATELIER_FAILED, startAdventure, type AtelierModule } from './boot.ts';

test('startAdventure returns false when [data-atelier-root] is absent', async () => {
  let loaded = false;
  const ok = await startAdventure(
    { querySelector: () => null },
    async () => {
      loaded = true;
      return { mountAtelier: () => {} };
    },
  );
  assert.equal(ok, false);
  assert.equal(loaded, false);
});

test('startAdventure lazy-loads atelier-ui and calls mountAtelier', async () => {
  const root = {};
  let mountedWith: unknown = null;
  const doc = {
    querySelector: (selector: string) => (selector === '[data-atelier-root]' ? root : null),
  } as unknown as Pick<Document, 'querySelector'>;

  const ok = await startAdventure(doc, async (): Promise<AtelierModule> => ({
    mountAtelier: (d) => {
      mountedWith = d;
    },
  }));
  assert.equal(ok, true);
  assert.equal(mountedWith, doc);
});

test('startAdventure reports ATELIER_FAILED when the lazy module fails to load', async () => {
  const root = {};
  const statusEl = { textContent: '' };
  const doc = {
    querySelector: (selector: string) => {
      if (selector === '[data-atelier-root]') return root;
      if (selector === '[data-atelier-status]') return statusEl;
      return null;
    },
  } as unknown as Pick<Document, 'querySelector'>;

  const ok = await startAdventure(doc, async () => {
    throw new Error('network failed');
  });
  assert.equal(ok, false);
  assert.equal(statusEl.textContent, ATELIER_FAILED);
});

test('boot.ts stays under 4 KB and removes all legacy 3D/Night Citadel references', () => {
  const src = readFileSync(join(import.meta.dirname, 'boot.ts'), 'utf8');
  assert.ok(Buffer.byteLength(src, 'utf8') < 4096, 'boot.ts must stay under 4 KB');
  assert.doesNotMatch(src, /night-citadel|stage-3d|quests\.ts|quests-model|three/i);
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|style=/i);
});

test('pure-light 3D diorama loads lazily inside atelier-ui.ts with zero dark-mode or legacy refs', () => {
  const ui = readFileSync(join(import.meta.dirname, 'atelier-ui.ts'), 'utf8');
  const diorama = readFileSync(join(import.meta.dirname, 'atelier-3d.ts'), 'utf8');
  assert.match(ui, /import\('\.\/atelier-3d\.ts'\)/);
  assert.doesNotMatch(ui, /from\s+['"]three['"]/);
  assert.match(diorama, /from\s+['"]three['"]/);
  for (const src of [ui, diorama]) {
    assert.doesNotMatch(src, /night-citadel|stage-3d|prefers-color-scheme|data-theme=['"]?dark/i);
    assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|style=/i);
    assert.doesNotMatch(src, /—|\u2013|\bcounsel\s+room\b/i);
    assert.doesNotMatch(src, /[\p{L}\p{N})'"]!(?![=\w])/u);
  }
});
