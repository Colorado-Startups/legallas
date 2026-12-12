// SPDX-License-Identifier: Apache-2.0
// The company room's folder list never stays on its Loading line when its chunk fails to load (#219).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootCompanyHome, FOLDERS_FAILED } from './company-home-boot.ts';

function page(shape?: string) {
  const status = { textContent: 'Loading the folders.' as string | null };
  const doc = {
    documentElement: { dataset: shape ? { roomShape: shape } : {} },
    querySelector: (selectors: string) => (selectors === '[data-company-status]' ? status : null),
  };
  return { doc, status };
}

test('a chunk that fails to load shows the error line, not Loading', async () => {
  const { doc, status } = page('company');
  await bootCompanyHome(doc, () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
  assert.equal(status.textContent, FOLDERS_FAILED);
});

test('a chunk that loads leaves the line to the folder list', async () => {
  const { doc, status } = page('company');
  let loads = 0;
  await bootCompanyHome(doc, async () => void (loads += 1));
  assert.equal(loads, 1);
  assert.equal(status.textContent, 'Loading the folders.');
});

test('a room with a matter never loads the folder list', async () => {
  for (const shape of [undefined, 'case']) {
    const { doc } = page(shape);
    let loads = 0;
    await bootCompanyHome(doc, async () => void (loads += 1));
    assert.equal(loads, 0, String(shape));
  }
});

test('a page without the status line fails quietly', async () => {
  const doc = { documentElement: { dataset: { roomShape: 'company' } }, querySelector: () => null };
  await bootCompanyHome(doc, () => Promise.reject(new Error('gone')));
});

test('CompanyHome.astro loads the folder list through the boot, never a bare import', async () => {
  const { readFileSync } = await import('node:fs');
  const astro = readFileSync(new URL('../components/CompanyHome.astro', import.meta.url), 'utf8');
  assert.match(astro, /bootCompanyHome\(document, \(\) => import\('\.\.\/scripts\/company-home\.ts'\)\)/);
  assert.doesNotMatch(astro, /void import\(/);
  for (const href of ['/adventure/', '/setup/', '/rooms/', '/litigation/', '/hold/']) {
    assert.ok(astro.includes(`href="${href}"`), `missing workspace link ${href}`);
  }
});

test('hydrateWorkspaceChips updates chips from live APIs and keeps fallbacks when fetches fail', async () => {
  const { hydrateWorkspaceChips } = await import('./company-home.ts');
  const chips: Record<string, { textContent: string | null }> = { formation: { textContent: 'Setup open' }, rooms: { textContent: 'Rooms standby' }, litigation: { textContent: 'Hold standby' } };
  const doc = { querySelector: <T extends Element = HTMLElement>(s: string) => (chips[/\[data-workspace-chip="([^"]+)"\]/.exec(s)?.[1] ?? ''] ?? null) as unknown as T | null };
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/profile') return new Response(JSON.stringify({ profile: { entityType: 'delaware-c-corporation' }, clauses: [{}, {}] }));
    if (url === '/api/rooms/manage') return new Response(JSON.stringify({ rooms: [{ archivedAt: null, invites: [{ status: 'active' }] }] }));
    if (url === '/api/hold') return new Response(JSON.stringify({ hold: { started_at: '2026-12-01' }, custodians: [{}, {}] }));
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  try {
    await hydrateWorkspaceChips(doc);
    assert.equal(chips.formation.textContent, 'Delaware C corporation (2/10 clauses)');
    assert.equal(chips.rooms.textContent, '1 room (1 invite)');
    assert.equal(chips.litigation.textContent, 'Hold active (2 custodians)');
    chips.formation.textContent = 'Setup open'; chips.rooms.textContent = 'Rooms standby'; chips.litigation.textContent = 'Hold standby';
    globalThis.fetch = (async () => Promise.reject(new Error('offline'))) as typeof fetch;
    await hydrateWorkspaceChips(doc);
    assert.deepEqual([chips.formation.textContent, chips.rooms.textContent, chips.litigation.textContent], ['Setup open', 'Rooms standby', 'Hold standby']);
  } finally { globalThis.fetch = prevFetch; }
});
