// SPDX-License-Identifier: Apache-2.0
// The sync endpoints' scoped bearer token check through the real gate in room.ts: a scoped sync token reaches
// /api/sync/* and nothing else, a person session cookie never reaches /api/sync/*, and with SYNC_ENDPOINTS off
// the room behaves as before.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import { verifyRoomIdentity, verifySyncToken } from './auth.ts';
import type { Env } from './env.ts';
import { PQ_SESSION_COOKIE } from './pq-auth.ts';
import { handle } from './room.ts';
import { CLIENT, ORIGIN, OWNER, SYNC_TOKEN, syncRoom } from './sync-fixtures.ts';

const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
const NOW = new Date('2026-12-29T00:00:00.000Z');
const FUTURE = new Date('2026-12-30T00:00:00.000Z').toISOString();

async function seedPersonCookie(sqlite: ReturnType<typeof syncRoom>['sqlite'], email = OWNER): Promise<string> {
  const token = `${randomUUID()}${randomUUID()}`;
  const nowIso = NOW.toISOString();
  sqlite
    .prepare('INSERT OR IGNORE INTO community_members (id, email, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(randomUUID(), email, nowIso, nowIso, nowIso);
  const member = sqlite.prepare('SELECT id FROM community_members WHERE email = ?').get(email) as { id: string };
  sqlite
    .prepare('INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(await sha256Hex(token), member.id, nowIso, FUTURE, nowIso);
  return token;
}

function request(path: string, opts: { bearer?: string; cookie?: string; init?: RequestInit; origin?: string } = {}) {
  const headers = new Headers(opts.init?.headers);
  if (opts.bearer) headers.set('Authorization', `Bearer ${opts.bearer}`);
  if (opts.cookie) headers.set('cookie', `${PQ_SESSION_COOKIE}=${opts.cookie}`);
  return new Request(`${opts.origin ?? ORIGIN}${path}`, { ...opts.init, headers });
}

const send = (env: Env, path: string, opts: { bearer?: string; cookie?: string; init?: RequestInit } = {}) =>
  handle(request(path, opts), env, ctx, { now: () => NOW });

test('a valid scoped sync bearer token mapping to the owner reaches /api/sync/state', async () => {
  const { env } = syncRoom();
  const response = await send(env, '/api/sync/state', { bearer: SYNC_TOKEN });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { rows: [], pending: [], index: {} });
  assert.ok(response.headers.get('X-Content-Type-Options'));
});

test('missing, malformed, unknown, revoked, counsel-owned, or cookie-carrying requests are refused on /api/sync/*', async () => {
  const { env, sqlite } = syncRoom();
  const personCookie = await seedPersonCookie(sqlite);
  const counselToken = `lgsync_${'c'.repeat(32)}`;
  const revokedToken = `lgsync_${'r'.repeat(32)}`;
  sqlite
    .prepare('INSERT INTO sync_tokens (client_id, owner_email, token_hash, scope) VALUES (?, ?, ?, ?)')
    .run('counsel.sync', 'counsel@example.test', createHash('sha256').update(counselToken).digest('hex'), 'sync');
  sqlite
    .prepare('INSERT INTO sync_tokens (client_id, owner_email, token_hash, scope, revoked_at) VALUES (?, ?, ?, ?, ?)')
    .run('revoked.sync', OWNER, createHash('sha256').update(revokedToken).digest('hex'), 'sync', NOW.toISOString());

  const refused: [string, { bearer?: string; cookie?: string }][] = [
    ['no token', {}],
    ['short token', { bearer: 'lgsync_short' }],
    ['wrong prefix', { bearer: `other_${'a'.repeat(32)}` }],
    ['unknown token', { bearer: `lgsync_${'x'.repeat(32)}` }],
    ['revoked token', { bearer: revokedToken }],
    ['counsel-owned token', { bearer: counselToken }],
    ['person cookie alone', { cookie: personCookie }],
    ['valid bearer PLUS person cookie', { bearer: SYNC_TOKEN, cookie: personCookie }],
  ];
  for (const [label, opts] of refused) {
    assert.equal((await send(env, '/api/sync/state', opts)).status, 403, label);
  }
});

test('a scoped sync bearer token reaches nothing outside /api/sync/*', async () => {
  const { env } = syncRoom();
  for (const [method, path] of [
    ['GET', '/api/documents'],
    ['GET', '/api/me'],
    ['GET', '/api/activity'],
    ['GET', '/files/some-id'],
    ['GET', '/api/sync'],
  ] as const) {
    const response = await send(env, path, { bearer: SYNC_TOKEN, init: { method } });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
  const upper = await send(env, '/API/SYNC/state', { bearer: SYNC_TOKEN });
  assert.equal(upper.status, 302);
  assert.equal(upper.headers.get('Location'), `${ORIGIN}/login/?next=%2FAPI%2FSYNC%2Fstate`);
  const page = await send(env, '/', { bearer: SYNC_TOKEN });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('Location'), `${ORIGIN}/login/`);
  assert.equal((await verifyRoomIdentity(request('/', { bearer: SYNC_TOKEN }), env, NOW)).status, 'unauthenticated');
});

test('with SYNC_ENDPOINTS off, sync paths behave like normal room paths', async () => {
  for (const setting of [{ SYNC_ENDPOINTS: undefined }, { SYNC_ENDPOINTS: '0' }, { SYNC_ENDPOINTS: 'true' }]) {
    const { env, sqlite } = syncRoom({ ...setting, ALERTS_ENABLED: '0' });
    const personCookie = await seedPersonCookie(sqlite);
    const asToken = await send(env, '/api/sync/state', { bearer: SYNC_TOKEN });
    assert.equal(asToken.status, 401);
    const asOwner = await send(env, '/api/sync/state', { cookie: personCookie });
    assert.equal(asOwner.status, 404);
    assert.deepEqual(await asOwner.json(), { error: 'not_found' });
  }
});

test('turning sync endpoints on leaves normal owner sessions working', async () => {
  const { env, sqlite } = syncRoom({ ALERTS_ENABLED: '0' });
  const personCookie = await seedPersonCookie(sqlite);
  assert.equal((await send(env, '/api/documents', { cookie: personCookie })).status, 200);
});

test('a browser request carrying Origin or Sec-Fetch-Site is refused', async () => {
  const { env } = syncRoom();
  const headers = { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await send(env, '/api/sync/state', { bearer: SYNC_TOKEN, init: { headers } })).status, 403);
});

test('the local development sync identity works on localhost only', async () => {
  const { env } = syncRoom();
  const dev = { DB: env.DB, ALLOW_DEV_IDENTITY: '1', DEV_SYNC_CLIENT_ID: CLIENT };
  assert.equal(await verifySyncToken(request('/api/sync/state', { origin: 'http://localhost:8789' }), dev), CLIENT);
  assert.equal(await verifySyncToken(request('/api/sync/state'), dev), null);
  assert.equal(await verifySyncToken(request('/api/sync/state', { origin: 'http://localhost:8789' }), { ...dev, ALLOW_DEV_IDENTITY: '0' }), null);
  assert.equal(await verifySyncToken(request('/api/sync/state', { origin: 'http://localhost:8789' }), { ...dev, DEV_SYNC_CLIENT_ID: undefined }), null);
});
