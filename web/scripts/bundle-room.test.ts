// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildRoomDeployContract,
  buildWorkerBundle,
  canonicalJson,
  canonicalSha256,
  collectD1Migrations,
  PLACEHOLDER_D1_ID,
  PLACEHOLDER_KV_ID,
  readModulesFromDir,
} from './bundle-room.ts';
import { LEGALLAS_ROOM_BUNDLE_SCHEMA } from '../worker/setup-contract.ts';

const WEB_DIR = path.resolve(import.meta.dirname, '..');

test('canonicalJson sorts nested object keys with no whitespace', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ z: 2, y: 3 }] }), '{"a":[{"y":3,"z":2}],"b":1}');
  assert.equal(canonicalSha256({ b: 1, a: 2 }), canonicalSha256({ a: 2, b: 1 }));
});

test('collectD1Migrations reads all real web/migrations in sorted order with valid sha256', () => {
  const migrations = collectD1Migrations(path.join(WEB_DIR, 'migrations'));
  assert.ok(migrations.length >= 39, `expected >=39 migrations, got ${migrations.length}`);
  assert.equal(migrations[0]?.name, '0001_init.sql');
  assert.equal(migrations[migrations.length - 1]?.name, '0037_mcp_handoff_jti.sql');
  for (const m of migrations) {
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
    assert.ok(m.sql.trim().length > 0);
  }
});

test('buildRoomDeployContract refuses stubs unless allowDryRunStubs is true', () => {
  assert.throws(() => buildRoomDeployContract({ webDir: WEB_DIR }), /Missing built modules/);
});

test('buildRoomDeployContract is deterministic, preserves required bindings, and matches CK-8 secret least privilege', () => {
  const a = buildRoomDeployContract({ webDir: WEB_DIR, includeBackup: true, allowDryRunStubs: true });
  const b = buildRoomDeployContract({ webDir: WEB_DIR, includeBackup: true, allowDryRunStubs: true });
  assert.equal(a.manifest.schema, LEGALLAS_ROOM_BUNDLE_SCHEMA);
  assert.equal(a.manifest.manifestSha256, b.manifest.manifestSha256);
  assert.equal(JSON.stringify(a), JSON.stringify(b));

  const { manifestSha256, ...unsignedManifest } = a.manifest;
  assert.equal(manifestSha256, canonicalSha256(unsignedManifest));
  assert.equal(a.manifest.emailDelivery.secretBinding, 'RESEND_API_KEY');
  assert.equal(a.manifest.emailDelivery.requiredWhenNoOidc, true);

  const byRole = Object.fromEntries(a.manifest.workers.map((w) => [w.role, w]));
  assert.deepEqual(byRole.web?.generatedSecrets, [
    'PQ_SIGNING_SEED_V2',
    'PQ_KEM_PRIVATE_SEED_V1',
    'PASSWORD_PEPPER',
    'PQ_VERIFY_KEYS_V2',
  ]);
  assert.deepEqual(byRole.mcp?.generatedSecrets, ['PQ_VERIFY_KEYS_V2']);
  assert.deepEqual(byRole.backup?.generatedSecrets, []);
  assert.equal(byRole.web?.healthPath, '/health');
  assert.equal(byRole.mcp?.healthPath, '/health');
  assert.equal(byRole.backup?.healthPath, null);

  const namesOf = (file: string) =>
    ((a.bundles[file]?.metadata.bindings ?? []) as { name: string }[]).map((entry) => entry.name);
  for (const required of ['ASSETS', 'DB', 'ASK_LIMIT', 'RESEARCH', 'MCP_GRANTS', 'AI', 'EMAIL']) {
    assert.ok(namesOf('web.bundle.json').includes(required), `web missing ${required}`);
  }
  for (const required of ['OAUTH_KV', 'REGISTER_LIMIT', 'TOKEN_LIMIT', 'PACKAGE_LIMIT', 'TOOL_LIMIT', 'DB', 'EMAIL']) {
    assert.ok(namesOf('mcp.bundle.json').includes(required), `mcp missing ${required}`);
  }
  assert.ok(namesOf('backup.bundle.json').includes('BACKUP_FLOW'), 'backup missing BACKUP_FLOW');

  assert.equal(a.bundles['web.bundle.json']?.main_module, 'entry-pro.js');
  assert.equal(a.bundles['mcp.bundle.json']?.main_module, 'entry-pro.js');
  assert.equal(a.bundles['backup.bundle.json']?.main_module, 'entry.js');
  assert.deepEqual(a.bundles['web.bundle.json']?.metadata.migrations, {
    new_tag: 'v1',
    steps: [{ new_sqlite_classes: ['LegallasResearch'] }],
  });
  assert.deepEqual(a.bundles['web.bundle.json']?.metadata.assets, {
    config: { run_worker_first: true, not_found_handling: '404-page' },
  });

  const webBindings = (a.bundles['web.bundle.json']?.metadata.bindings ?? []) as {
    type: string; id?: string; destination_address?: string; allowed_sender_addresses?: string[];
  }[];
  assert.equal(webBindings.find((entry) => entry.type === 'd1')?.id, PLACEHOLDER_D1_ID);
  assert.doesNotMatch(PLACEHOLDER_D1_ID, /^[0-9a-f-]{36}$/i);
  const webEmail = webBindings.find((entry) => entry.type === 'send_email');
  assert.equal(webEmail?.destination_address, 'owner@example.com');
  assert.deepEqual(webEmail?.allowed_sender_addresses, ['room@example.com']);
  const mcpBindings = (a.bundles['mcp.bundle.json']?.metadata.bindings ?? []) as { type: string; namespace_id?: string }[];
  assert.equal(mcpBindings.find((entry) => entry.type === 'kv_namespace')?.namespace_id, PLACEHOLDER_KV_ID);

  assert.deepEqual(
    a.manifest.oauthProviders.providers.map((p) => p.provider),
    ['google', 'microsoft', 'apple', 'github', 'linkedin'],
  );
  assert.equal(a.manifest.oauthProviders.sharedSecret, 'OAUTH_STATE_SECRET');
});

test('readModulesFromDir loads real modules and rejects missing main_module', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'legallas-bundle-'));
  try {
    assert.throws(() => readModulesFromDir(dir, 'entry-pro.js'), /main_module missing/);
    writeFileSync(path.join(dir, 'entry-pro.js'), 'export default { fetch() { return new Response("ok"); } };\n');
    const mods = readModulesFromDir(dir, 'entry-pro.js');
    assert.equal(mods.length, 1);
    assert.equal(mods[0]?.name, 'entry-pro.js');
    assert.equal(mods[0]?.contentType, 'application/javascript+module');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildWorkerBundle rejects unsafe module names and missing main_module', () => {
  assert.throws(
    () =>
      buildWorkerBundle({
        mainModule: 'index.js',
        modules: [{ name: '../evil.js', contentType: 'application/javascript+module', bytes: Buffer.from('x') }],
        metadata: {},
      }),
    /Unsafe module name/,
  );
  assert.throws(
    () =>
      buildWorkerBundle({
        mainModule: 'index.js',
        modules: [{ name: 'other.js', contentType: 'application/javascript+module', bytes: Buffer.from('x') }],
        metadata: {},
      }),
    /main_module missing/,
  );
});
