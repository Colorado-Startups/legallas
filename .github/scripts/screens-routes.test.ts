// SPDX-License-Identifier: Apache-2.0
// Tests for screens-routes.ts, offline, on a throwaway pages folder. Run with
// `node --test .github/scripts/screens-routes.test.ts` (`checks` in ci.yml runs them when .github/ changes).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { allRoutes, PAGES, routesFor, SCORE_READERS } from './screens-routes.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const ROUTES = ['/', '/alpha/', '/beta/', '/data-room/', '/gallery/', '/gamma/', '/reliability/'];

let pagesDir = '';

beforeEach(() => {
  pagesDir = mkdtempSync(path.join(tmpdir(), 'screens-routes-'));
  for (const page of ['alpha', 'beta', 'gamma', 'data-room', 'reliability']) {
    mkdirSync(path.join(pagesDir, page));
    writeFileSync(path.join(pagesDir, page, 'page.ts'), "import { x } from '../../core/charts/index.ts';\n");
  }
  // gamma imports from beta, so a change to beta renders gamma too.
  writeFileSync(path.join(pagesDir, 'gamma', 'page.ts'), "import { y } from '../beta/list.ts';\n");
  // A test importing alpha changes nothing it renders.
  writeFileSync(path.join(pagesDir, 'beta', 'page.test.ts'), "import { z } from '../alpha/page.ts';\n");
});

afterEach(() => {
  if (pagesDir) rmSync(pagesDir, { recursive: true, force: true });
});

const pick = (changed: readonly string[] | null) => routesFor(changed, ROUTES, pagesDir);

test('unknown shoots everything', () => {
  assert.deepEqual(pick(null), ROUTES);
});

test('one page shoots it, home and score readers', () => {
  assert.deepEqual(
    pick(['quality-speed/pages/alpha/collect.ts', 'quality-speed/pages/alpha/page.ts']),
    ['/', '/alpha/', '/data-room/', '/reliability/'],
  );
});

test('importers follow', () => {
  assert.deepEqual(
    pick(['quality-speed/pages/beta/list.ts']),
    ['/', '/beta/', '/data-room/', '/gamma/', '/reliability/'],
  );
});

test('core or workflow shoots everything', () => {
  assert.deepEqual(pick(['quality-speed/pages/alpha/page.ts', 'quality-speed/core/charts/ring.ts']), ROUTES);
  assert.deepEqual(pick(['.github/workflows/quality-speed-screens.yml']), ROUTES);
});

test('page root file or unknown page shoots everything', () => {
  assert.deepEqual(pick(['quality-speed/pages/README.json']), ROUTES);
  assert.deepEqual(pick(['quality-speed/pages/deleted/page.ts']), ROUTES);
});

test('markdown alone still shoots home and score readers', () => {
  assert.deepEqual(pick(['quality-speed/pages/alpha/PLAN.md']), ['/', '/data-room/', '/reliability/']);
});

test('allRoutes reads index folders', () => {
  const site = mkdtempSync(path.join(tmpdir(), 'screens-site-'));
  try {
    for (const rel of ['index.html', 'alpha/index.html', 'alpha/extra.html', 'gallery/index.html']) {
      const full = path.join(site, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, '');
    }
    assert.deepEqual(allRoutes(site), ['/', '/alpha/', '/gallery/']);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('score readers match the pages', () => {
  const pagesRoot = path.join(ROOT, PAGES);
  const readers = readdirSync(pagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => {
      try {
        return readFileSync(path.join(pagesRoot, name, 'page.ts'), 'utf8').includes('others');
      } catch {
        return false;
      }
    })
    .sort();
  assert.deepEqual(readers, [...SCORE_READERS].sort());
});
