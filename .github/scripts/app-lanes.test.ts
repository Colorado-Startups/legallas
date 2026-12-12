// SPDX-License-Identifier: Apache-2.0
// Tests for app-lanes.ts. Run with `node --test .github/scripts/app-lanes.test.ts` (`checks` in ci.yml runs them
// when anything under .github/ changes).
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { APP_PAGES, split } from './app-lanes.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const row = (slug: string, runner: string) => ({ slug, lane: 'x', runner, install: false, admin: false });

const SETTINGS = row('settings', 'ubuntu-latest');
const PROJECTS = row('projects', 'ubuntu-latest');
const APP = row('github-app', 'choose-runner');
const OTHER_B = row('issues', 'choose-runner');
const OTHER_H = row('agents', 'ubuntu-latest');
const TEXT = [
  `matrix=${JSON.stringify({ include: [SETTINGS, PROJECTS, APP, OTHER_B, OTHER_H] })}`,
  `blacksmith=${JSON.stringify({ include: [APP, OTHER_B] })}`,
  `hosted=${JSON.stringify({ include: [SETTINGS, PROJECTS, OTHER_H] })}`,
].join('\n') + '\n';

test('on main, app pages move to app and leave blacksmith and hosted', () => {
  const out = split(TEXT, true);
  assert.deepEqual(out.blacksmith.include, [OTHER_B]);
  assert.deepEqual(out.hosted.include, [OTHER_H]);
  assert.deepEqual(out.app.include, [APP, SETTINGS, PROJECTS]);
});

test('matrix never changes', () => {
  for (const onMain of [true, false]) {
    assert.equal(split(TEXT, onMain).matrix.include.length, 5);
  }
});

test('off main, nothing moves', () => {
  const out = split(TEXT, false);
  assert.deepEqual(out.blacksmith.include, [APP, OTHER_B]);
  assert.deepEqual(out.hosted.include, [SETTINGS, PROJECTS, OTHER_H]);
  assert.deepEqual(out.app, { include: [] });
});

test('unknown or missing lines throw', () => {
  assert.throws(() => split(`${TEXT}extra={}\n`, true));
  assert.throws(() => split(TEXT.slice(TEXT.indexOf('\n') + 1), true));
});

test('app pages exist in quality-speed/pages', () => {
  for (const page of APP_PAGES) {
    assert.ok(statSync(path.join(ROOT, 'quality-speed/pages', page, 'lanes.json')).isFile(), page);
  }
});

test('workflow mints a token for each app page and only in collect-app', async () => {
  const text = await readFile(path.join(ROOT, '.github/workflows/quality-speed.yml'), 'utf8');
  const jobsSection = text.split('\njobs:\n')[1] ?? '';
  const parts = jobsSection.split(/^  ([A-Za-z0-9_-]+):[^\n]*\n/m);
  const blocks = new Map<string, string>();
  for (let i = 1; i < parts.length; i += 2) blocks.set(parts[i]!, parts[i + 1] ?? '');
  for (const [name, block] of blocks) {
    if (name !== 'collect-app') assert.doesNotMatch(block, /CS_APP_PRIVATE_KEY/, name);
  }
  const app = blocks.get('collect-app') ?? '';
  assert.match(app, /environment: settings/);
  assert.match(app, /runs-on: ubuntu-latest/);
  for (const page of APP_PAGES) {
    assert.ok(app.includes(`matrix.slug == '${page}'`), page);
  }
});
