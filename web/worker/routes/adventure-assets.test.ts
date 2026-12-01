// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testDb } from '../sqlite-d1.ts';
import type { Env } from '../env.ts';
import { handle } from '../room.ts';
import { HOST, roomsEnv, SAME_ORIGIN } from '../rooms-fixtures.ts';

const OWNER = 'owner@example.test';
const STRANGER = 'stranger@example.test';
const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;

function setup(objects: Record<string, { bytes: Uint8Array; etag: string }> = {}) {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'owner', 'Founder')").run(OWNER);
  const files = {
    head: async (key: string) => {
      const hit = objects[key];
      return hit ? { httpEtag: hit.etag } : null;
    },
    get: async (key: string) => {
      const hit = objects[key];
      if (!hit) return null;
      return {
        body: new Response(hit.bytes).body,
        httpEtag: hit.etag,
      };
    },
  } as unknown as R2Bucket;

  const call = (email: string, path: string, headers: Record<string, string> = {}) => {
    const env = { ...roomsEnv(db, email).env, FILES: files } as Env;
    return handle(new Request(`${HOST}${path}`, { headers: { ...SAME_ORIGIN, ...headers } }), env, ctx);
  };
  return { call };
}

test('strangers are refused and unknown or missing R2 slots return 404', async () => {
  const { call } = setup();
  assert.equal((await call(STRANGER, '/api/adventure/assets')).status, 403);
  assert.equal((await call(STRANGER, '/api/adventure/assets/avatar')).status, 403);
  assert.equal((await call(OWNER, '/api/adventure/assets/unknown')).status, 404);
  assert.equal((await call(OWNER, '/api/adventure/assets/avatar')).status, 404);

  const empty = await call(OWNER, '/api/adventure/assets');
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { slots: { avatar: false, table: false } });
});

test('populated avatar and table slots stream GLB bytes with ETag and 304 support', async () => {
  const glbMagic = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const { call } = setup({
    'assets/3d/avatar.glb': { bytes: glbMagic, etag: '"avatar-v1"' },
    'assets/3d/table.glb': { bytes: glbMagic, etag: '"table-v1"' },
  });

  const manifest = await call(OWNER, '/api/adventure/assets');
  assert.equal(manifest.status, 200);
  assert.deepEqual(await manifest.json(), { slots: { avatar: true, table: true } });

  const ok = await call(OWNER, '/api/adventure/assets/avatar');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Content-Type'), 'model/gltf-binary');
  assert.equal(ok.headers.get('ETag'), '"avatar-v1"');
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), glbMagic);

  const cached = await call(OWNER, '/api/adventure/assets/table', { 'If-None-Match': '"table-v1"' });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('ETag'), '"table-v1"');
});
