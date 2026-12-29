// SPDX-License-Identifier: Apache-2.0
// Tests for worker/auth.ts after the PQ-Auth-2 cutover (self-hosted cs_session + scoped sync bearer tokens).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import {
  canPerform,
  findMember,
  hashSyncBearerToken,
  isRole,
  SYNC_TOKEN_PREFIX,
  verifyRoomIdentity,
  verifySyncToken,
  type Action,
} from './auth.ts';
import type { Role } from './env.ts';
import { PQ_SESSION_COOKIE } from './pq-auth.ts';
import { testDb } from './sqlite-d1.ts';

const ROOM = 'https://legallas.example.test/';
const NOW = new Date('2026-12-29T00:00:00.000Z');
const FUTURE = new Date('2026-12-30T00:00:00.000Z').toISOString();
const PAST = new Date('2026-12-28T00:00:00.000Z').toISOString();

async function seedSession(
  sqlite: ReturnType<typeof testDb>['sqlite'],
  opts: { id: string; email: string; token: string; expiresAt?: string; verifiedAt?: string | null; mfaMethod?: string | null; mfaVerifiedAt?: string | null },
) {
  const nowIso = NOW.toISOString();
  sqlite
    .prepare('INSERT INTO community_members (id, email, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(opts.id, opts.email, opts.verifiedAt === undefined ? nowIso : opts.verifiedAt, nowIso, nowIso);
  sqlite
    .prepare(
      'INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at, session_mfa_method, mfa_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      await sha256Hex(opts.token),
      opts.id,
      nowIso,
      opts.expiresAt ?? FUTURE,
      nowIso,
      opts.mfaMethod ?? null,
      opts.mfaVerifiedAt ?? null,
    );
}

const withCookie = (token?: string, url = ROOM) =>
  new Request(url, { headers: token ? { cookie: `${PQ_SESSION_COOKIE}=${token}` } : {} });

test('verifyRoomIdentity returns authenticated for a valid invited session cookie', async () => {
  const { db, sqlite } = testDb();
  sqlite.exec("INSERT INTO members (email, role, name) VALUES ('counsel@firm.example', 'counsel', 'Ada')");
  const token = `${randomUUID()}${randomUUID()}`;
  await seedSession(sqlite, { id: 'm1', email: 'counsel@firm.example', token, mfaMethod: 'passkey', mfaVerifiedAt: NOW.toISOString() });

  const result = await verifyRoomIdentity(withCookie(token), { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '1' }, NOW);
  assert.equal(result.status, 'authenticated');
  if (result.status === 'authenticated') {
    assert.equal(result.identity.email, 'counsel@firm.example');
    assert.equal(result.identity.secondFactor, true);
    assert.equal(result.identity.sessionMfaMethod, 'passkey');
    assert.equal(result.identity.sub, 'm1');
  }
});

test('verifyRoomIdentity fails closed for missing, expired, unverified, and uninvited sessions', async () => {
  const { db, sqlite } = testDb();
  sqlite.exec("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')");

  const expiredToken = `${randomUUID()}${randomUUID()}`;
  await seedSession(sqlite, { id: 'm1', email: 'owner@firm.example', token: expiredToken, expiresAt: PAST });
  const unverifiedToken = `${randomUUID()}${randomUUID()}`;
  await seedSession(sqlite, { id: 'm2', email: 'other@firm.example', token: unverifiedToken, verifiedAt: null });
  const strangerToken = `${randomUUID()}${randomUUID()}`;
  await seedSession(sqlite, { id: 'm3', email: 'stranger@outside.example', token: strangerToken });

  const env = { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '0' };
  assert.equal((await verifyRoomIdentity(withCookie(), env, NOW)).status, 'unauthenticated');
  assert.equal((await verifyRoomIdentity(withCookie('short'), env, NOW)).status, 'unauthenticated');
  assert.equal((await verifyRoomIdentity(withCookie(expiredToken), env, NOW)).status, 'unauthenticated');
  assert.equal((await verifyRoomIdentity(withCookie(unverifiedToken), env, NOW)).status, 'unauthenticated');
  assert.equal((await verifyRoomIdentity(withCookie(strangerToken), env, NOW)).status, 'not_invited');
});

test('verifyRoomIdentity reports mfa_required when REQUIRE_MFA="1" and session lacks strong-factor proof', async () => {
  const { db, sqlite } = testDb();
  sqlite.exec("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')");
  const token = `${randomUUID()}${randomUUID()}`;
  await seedSession(sqlite, { id: 'm1', email: 'owner@firm.example', token });

  const res = await verifyRoomIdentity(withCookie(token), { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '1' }, NOW);
  assert.equal(res.status, 'mfa_required');
});

test('the dev identity works only on localhost with ALLOW_DEV_IDENTITY=1', async () => {
  const { db } = testDb();
  const dev = { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '1', ALLOW_DEV_IDENTITY: '1', DEV_IDENTITY_EMAIL: 'Dev@Example.test' };
  const local = await verifyRoomIdentity(withCookie(undefined, 'http://localhost:8789/'), dev, NOW);
  assert.equal(local.status, 'authenticated');
  if (local.status === 'authenticated') {
    assert.equal(local.identity.email, 'dev@example.test');
    assert.equal(local.identity.secondFactor, null);
  }
  assert.equal((await verifyRoomIdentity(withCookie(undefined, ROOM), dev, NOW)).status, 'unauthenticated');
  assert.equal((await verifyRoomIdentity(withCookie(undefined, 'http://localhost:8789/'), { ...dev, ALLOW_DEV_IDENTITY: 'true' }, NOW)).status, 'unauthenticated');
});

test('verifySyncToken accepts only valid scoped bearer tokens and rejects person cookies', async () => {
  const { db, sqlite } = testDb();
  sqlite.exec("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner'), ('counsel@firm.example', 'counsel')");
  const goodToken = `${SYNC_TOKEN_PREFIX}${'a'.repeat(32)}`;
  const counselToken = `${SYNC_TOKEN_PREFIX}${'b'.repeat(32)}`;
  const revokedToken = `${SYNC_TOKEN_PREFIX}${'c'.repeat(32)}`;
  sqlite.prepare('INSERT INTO sync_tokens (client_id, owner_email, token_hash, scope) VALUES (?, ?, ?, ?)').run('laptop-1', 'owner@firm.example', await hashSyncBearerToken(goodToken), 'sync');
  sqlite.prepare('INSERT INTO sync_tokens (client_id, owner_email, token_hash, scope) VALUES (?, ?, ?, ?)').run('counsel-1', 'counsel@firm.example', await hashSyncBearerToken(counselToken), 'sync');
  sqlite.prepare('INSERT INTO sync_tokens (client_id, owner_email, token_hash, scope, revoked_at) VALUES (?, ?, ?, ?, ?)').run('old-1', 'owner@firm.example', await hashSyncBearerToken(revokedToken), 'sync', NOW.toISOString());

  const req = (headers: Record<string, string>) => new Request(`${ROOM}api/sync/state`, { headers });
  assert.equal(await verifySyncToken(req({ Authorization: `Bearer ${goodToken}` }), { DB: db }), 'laptop-1');
  assert.equal(await verifySyncToken(req({ Authorization: `Bearer ${goodToken}`, cookie: `${PQ_SESSION_COOKIE}=some-person-session-token` }), { DB: db }), null);
  assert.equal(await verifySyncToken(req({ Authorization: `Bearer ${counselToken}` }), { DB: db }), null);
  assert.equal(await verifySyncToken(req({ Authorization: `Bearer ${revokedToken}` }), { DB: db }), null);
  assert.equal(await verifySyncToken(req({ Authorization: 'Bearer not-a-sync-token' }), { DB: db }), null);
  assert.equal(await verifySyncToken(req({}), { DB: db }), null);
});

test('findMember returns the row or null, and null for a role the code does not know', async () => {
  const rows: Record<string, { email: string; role: string; name: string | null }> = {
    'founder@example.test': { email: 'founder@example.test', role: 'owner', name: 'Founder' },
    'ada@firm.example': { email: 'ada@firm.example', role: 'counsel', name: null },
    'kin@mail.example': { email: 'kin@mail.example', role: 'family', name: 'Kin' },
    'proto@example.test': { email: 'proto@example.test', role: 'constructor', name: null },
  };
  let boundSql = '';
  const db = {
    prepare(sql: string) {
      boundSql = sql;
      return { bind: (email: string) => ({ first: async () => rows[email] ?? null }) };
    },
  } as unknown as D1Database;
  assert.deepEqual(await findMember(db, 'founder@example.test'), rows['founder@example.test']);
  assert.deepEqual(await findMember(db, 'ada@firm.example'), rows['ada@firm.example']);
  assert.equal(await findMember(db, 'stranger@example.test'), null);
  assert.equal(await findMember(db, 'kin@mail.example'), null);
  assert.equal(await findMember(db, 'proto@example.test'), null);
  assert.match(boundSql, /WHERE email = \?1/);
});

const MATRIX: Record<Role, Record<Action, boolean>> = {
  owner: {
    view: true, viewPrivileged: true, download: true, readComments: true, comment: true, resolve: true,
    upload: true, ask: true, flag: true, connect: true, viewActivity: true, propose: true, approve: true, setCompany: true,
  },
  counsel: {
    view: true, viewPrivileged: true, download: true, readComments: true, comment: true, resolve: true,
    upload: true, ask: true, flag: true, connect: true, viewActivity: false, propose: true, approve: true, setCompany: false,
  },
};

test('canPerform follows the role matrix', () => {
  for (const [role, actions] of Object.entries(MATRIX) as [Role, Record<Action, boolean>][]) {
    for (const [action, allowed] of Object.entries(actions) as [Action, boolean][]) {
      assert.equal(canPerform(role, action), allowed, `${role} ${action}`);
    }
  }
});

test('canPerform has no family case and fails closed for unknown roles/actions', () => {
  for (const action of Object.keys(MATRIX.owner) as Action[]) {
    assert.equal(canPerform('family' as Role, action), false, action);
  }
  assert.deepEqual(['owner', 'counsel', 'family', 'constructor', '', null].map(isRole), [true, true, false, false, false, false]);
  assert.equal(canPerform('intruder' as Role, 'view'), false);
  assert.equal(canPerform('owner', 'delete-everything' as Action), false);
  assert.equal(canPerform('constructor' as Role, 'view'), false);
  assert.equal(canPerform('owner', 'constructor' as Action), false);
  assert.equal(canPerform('__proto__' as Role, 'toString' as Action), false);
});
