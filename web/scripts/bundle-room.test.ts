// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  buildRoomDeployContract,
  buildWorkerBundle,
  canonicalJson,
  canonicalSha256,
  collectD1Migrations,
  PLACEHOLDER_D1_ID,
  PLACEHOLDER_KV_ID,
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

test('buildRoomDeployContract is deterministic and matches CK-8 secret least privilege', () => {
  const a = buildRoomDeployContract({ webDir: WEB_DIR, includeBackup: true });
  const b = buildRoomDeployContract({ webDir: WEB_DIR, includeBackup: true });
  assert.equal(a.manifest.schema, LEGALLAS_ROOM_BUNDLE_SCHEMA);
  assert.equal(a.manifest.manifestSha256, b.manifest.manifestSha256);
  assert.equal(JSON.stringify(a), JSON.stringify(b));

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

  const webBindings = (a.bundles['web.bundle.json']?.metadata.bindings ?? []) as { type: string; id?: string }[];
  assert.equal(webBindings.find((entry) => entry.type === 'd1')?.id, PLACEHOLDER_D1_ID);
  assert.doesNotMatch(PLACEHOLDER_D1_ID, /^[0-9a-f-]{36}$/i);
  const mcpBindings = (a.bundles['mcp.bundle.json']?.metadata.bindings ?? []) as { type: string; namespace_id?: string }[];
  assert.equal(mcpBindings.find((entry) => entry.type === 'kv_namespace')?.namespace_id, PLACEHOLDER_KV_ID);

  assert.deepEqual(
    a.manifest.oauthProviders.providers.map((p) => p.provider),
    ['google', 'microsoft', 'apple', 'github', 'linkedin'],
  );
  assert.equal(a.manifest.oauthProviders.sharedSecret, 'OAUTH_STATE_SECRET');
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
