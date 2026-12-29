// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkSync, runSync, validateProductLock } from './sync-legal-templates.ts';

function makeFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'legallas-slt-sync-'));
  const repoRoot = path.join(root, 'repo');
  const pkgRoot = path.join(root, 'pkg');
  mkdirSync(path.join(repoRoot, 'templates'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'docs', 'checklist'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'docs', 'legal'), { recursive: true });
  mkdirSync(path.join(pkgRoot, 'docs', 'checklist'), { recursive: true });
  mkdirSync(path.join(pkgRoot, 'docs', 'legal'), { recursive: true });

  writeFileSync(path.join(repoRoot, 'templates', 'LICENSE'), 'CC0-1.0');
  writeFileSync(path.join(repoRoot, 'templates', 'README.md'), '# Templates');
  writeFileSync(path.join(repoRoot, 'templates', 'bundled-forms.md'), '# Bundled');
  writeFileSync(path.join(repoRoot, 'docs', 'checklist', 'baseline.toml'), 'schema_version = 1\n');
  writeFileSync(path.join(repoRoot, 'docs', 'legal', 'product-notices.md'), '# Notices\n');

  writeFileSync(path.join(pkgRoot, 'bundled-forms.md'), '# Bundled');
  writeFileSync(path.join(pkgRoot, 'docs', 'checklist', 'baseline.toml'), 'schema_version = 1\n');
  writeFileSync(path.join(pkgRoot, 'docs', 'legal', 'product-notices.md'), '# Notices\n');

  writeFileSync(
    path.join(repoRoot, 'product.lock'),
    JSON.stringify({
      schema: 'colorado-startups.product-lock/v1',
      repo: 'Colorado-Startups/startup-legal-templates',
      ref: 'v0.2.1',
      commit: '3e679c81da922ff680b95a6219d7e2413091c281',
      updated_at: '2026-12-29T20:47:15Z',
    }),
  );
  return { root, repoRoot, pkgRoot };
}

test('repo passes sync-legal-templates check against installed package', () => {
  assert.deepEqual(checkSync(), []);
});

test('validateProductLock rejects unexpected keys, wrong schema, and mismatched ref', () => {
  const { root, repoRoot } = makeFixture();
  try {
    const lockPath = path.join(repoRoot, 'product.lock');
    assert.deepEqual(validateProductLock(lockPath, '0.2.1'), []);
    assert.match(validateProductLock(lockPath, '0.2.2').join('\n'), /does not match installed/);

    writeFileSync(
      lockPath,
      JSON.stringify({
        schema: 'colorado-startups.product-lock/v1',
        repo: 'Colorado-Startups/startup-legal-templates',
        ref: 'v0.2.1',
        commit: 'not-a-sha',
        updated_at: '2026-12-29',
        extra: 'nope',
      }),
    );
    const errors = validateProductLock(lockPath, '0.2.1').join('\n');
    assert.match(errors, /unexpected key "extra"/);
    assert.match(errors, /40-char lowercase hex SHA/);
    assert.match(errors, /valid ISO-8601 UTC timestamp/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('checkSync flags duplicate CC0 folders and SHA drift, and runSync restores parity', () => {
  const { root, repoRoot, pkgRoot } = makeFixture();
  try {
    assert.deepEqual(checkSync({ repoRoot, pkgRoot, pkgVersion: '0.2.1', skipPackageInvariants: true }), []);

    mkdirSync(path.join(repoRoot, 'templates', 'founders'), { recursive: true });
    writeFileSync(path.join(repoRoot, 'templates', 'founders', 'dup.md'), '# Dup');
    const dupErrors = checkSync({ repoRoot, pkgRoot, pkgVersion: '0.2.1', skipPackageInvariants: true }).join('\n');
    assert.match(dupErrors, /unexpected duplicate entry in templates\/: "founders"/);
    rmSync(path.join(repoRoot, 'templates', 'founders'), { recursive: true, force: true });

    writeFileSync(path.join(repoRoot, 'docs', 'checklist', 'baseline.toml'), 'schema_version = 2\n');
    const driftErrors = checkSync({ repoRoot, pkgRoot, pkgVersion: '0.2.1', skipPackageInvariants: true }).join('\n');
    assert.match(driftErrors, /docs\/checklist\/baseline\.toml drifted/);

    runSync(repoRoot, pkgRoot);
    assert.deepEqual(checkSync({ repoRoot, pkgRoot, pkgVersion: '0.2.1', skipPackageInvariants: true }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
