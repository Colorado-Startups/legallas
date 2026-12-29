// SPDX-License-Identifier: Apache-2.0
// Tests for the invite-only post-quantum authentication core (worker/pq-auth.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256Hex } from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import { bytesToBase64Url, generateMlDsa65KeyPair } from '@colorado-startups/post-quantum-encrypted-logins/core';
import {
  checkPqEdgeTls,
  isAuthorizedEmail,
  issueMcpHandoffAssertion,
  MCP_HANDOFF_TTL_SECONDS,
  PQ_SESSION_COOKIE,
  revokeMemberPqSessions,
  verifyMcpHandoffAssertion,
  verifyRoomPqSession,
} from './pq-auth.ts';
import { testDb } from './sqlite-d1.ts';

const NOW = new Date('2026-12-29T00:00:00.000Z');
const FUTURE = new Date('2026-12-30T00:00:00.000Z').toISOString();
const PAST = new Date('2026-12-28T00:00:00.000Z').toISOString();
const ROOM_ISSUER = 'https://room.example.test';
const MCP_AUD = 'https://mcp.room.example.test';

async function seedCommunitySession(
  sqlite: ReturnType<typeof testDb>['sqlite'],
  opts: { id: string; email: string; token: string; expiresAt?: string; verifiedAt?: string | null; passkey?: boolean; totpVerified?: boolean },
): Promise<void> {
  const tokenHash = await sha256Hex(opts.token);
  const nowIso = NOW.toISOString();
  sqlite
    .prepare('INSERT INTO community_members (id, email, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(opts.id, opts.email, opts.verifiedAt === undefined ? nowIso : opts.verifiedAt, nowIso, nowIso);
  sqlite
    .prepare('INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(tokenHash, opts.id, nowIso, opts.expiresAt ?? FUTURE, nowIso);
  if (opts.passkey) {
    sqlite
      .prepare('INSERT INTO member_passkeys (credential_id, member_id, cose_alg, public_key_cose, created_at, updated_at) VALUES (?, ?, -49, ?, ?, ?)')
      .run(`cred-${opts.id}`, opts.id, 'cose-pub', nowIso, nowIso);
  }
  if (opts.totpVerified) {
    sqlite
      .prepare('INSERT INTO member_totp_factors (member_id, encrypted_secret, verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(opts.id, 'pqe1:test', nowIso, nowIso, nowIso);
  }
}

const sessionReq = (token?: string) =>
  new Request(ROOM_ISSUER, { headers: token ? { cookie: `${PQ_SESSION_COOKIE}=${token}` } : {} });

test('isAuthorizedEmail allows members, active guests only when ROOMS_ENABLED="1", and refuses strangers', async () => {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')").run();
  sqlite.prepare("INSERT INTO rooms (id, name, kind, created_by) VALUES ('r1', 'Seed', 'deal', 'owner@firm.example')").run();
  sqlite
    .prepare(
      'INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('g1', 'r1', 'guest@investor.example', 'investor', 'owner@firm.example', PAST, FUTURE, FUTURE, null);
  sqlite
    .prepare(
      'INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('g2', 'r1', 'revoked@investor.example', 'investor', 'owner@firm.example', PAST, FUTURE, FUTURE, NOW.toISOString());

  assert.equal((await isAuthorizedEmail(db, 'Owner@Firm.example', '0', NOW))?.kind, 'member');
  assert.equal(await isAuthorizedEmail(db, 'guest@investor.example', '0', NOW), null);
  assert.equal((await isAuthorizedEmail(db, 'guest@investor.example', '1', NOW))?.kind, 'guest');
  assert.equal(await isAuthorizedEmail(db, 'revoked@investor.example', '1', NOW), null);
  assert.equal(await isAuthorizedEmail(db, 'stranger@outside.example', '1', NOW), null);
});

test('verifyRoomPqSession validates session, invite-only membership, and REQUIRE_MFA strong factors', async () => {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')").run();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('nopass@firm.example', 'counsel')").run();
  await seedCommunitySession(sqlite, { id: 'm1', email: 'owner@firm.example', token: 'tok-valid-strong-1234', passkey: true });
  await seedCommunitySession(sqlite, { id: 'm2', email: 'nopass@firm.example', token: 'tok-valid-weak-123456' });
  await seedCommunitySession(sqlite, { id: 'm3', email: 'stranger@outside.example', token: 'tok-stranger-12345678', totpVerified: true });
  await seedCommunitySession(sqlite, { id: 'm4', email: 'owner@firm.example', token: 'tok-expired-123456789', expiresAt: PAST, passkey: true });

  const env = { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '0' };
  const ok = await verifyRoomPqSession(sessionReq('tok-valid-strong-1234'), env, NOW);
  assert.equal(ok?.email, 'owner@firm.example');
  assert.equal(ok?.hasStrongFactor, true);

  assert.equal(await verifyRoomPqSession(sessionReq('tok-stranger-12345678'), env, NOW), null);
  assert.equal(await verifyRoomPqSession(sessionReq('tok-expired-123456789'), env, NOW), null);
  assert.equal(await verifyRoomPqSession(sessionReq(), env, NOW), null);

  assert.ok(await verifyRoomPqSession(sessionReq('tok-valid-weak-123456'), env, NOW));
  assert.equal(await verifyRoomPqSession(sessionReq('tok-valid-weak-123456'), { ...env, REQUIRE_MFA: '1' }, NOW), null);
  assert.ok(await verifyRoomPqSession(sessionReq('tok-valid-strong-1234'), { ...env, REQUIRE_MFA: '1' }, NOW));
});

test('revokeMemberPqSessions deletes all active sessions and unconsumed tokens immediately', async () => {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')").run();
  await seedCommunitySession(sqlite, { id: 'm1', email: 'owner@firm.example', token: 'tok-revoke-1234567890' });
  sqlite
    .prepare("INSERT INTO member_auth_tokens (token_hash, member_id, purpose, expires_at, created_at) VALUES ('th1', 'm1', 'magic_login', ?, ?)")
    .run(FUTURE, NOW.toISOString());

  const removed = await revokeMemberPqSessions(db, 'Owner@Firm.example');
  assert.deepEqual(removed, { sessionsDeleted: 1, tokensDeleted: 1 });
  assert.equal(await verifyRoomPqSession(sessionReq('tok-revoke-1234567890'), { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '0' }, NOW), null);
});

test('issueMcpHandoffAssertion and verifyMcpHandoffAssertion enforce ML-DSA-65 v2, audience, expiry, and tamper rejection', async () => {
  const keyPair = await generateMlDsa65KeyPair(true);
  const seed = bytesToBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw-seed', keyPair.privateKey)));
  const env = { PQ_SIGNING_SEED_V2: seed, PQ_SIGNING_KID: 'room-test-v2' };
  const nowSeconds = Math.floor(NOW.getTime() / 1000);

  const token = await issueMcpHandoffAssertion(
    { memberId: 'm1', email: 'owner@firm.example', issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds },
    env,
  );
  const verified = await verifyMcpHandoffAssertion(token, env, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds: nowSeconds + 10 });
  assert.equal(verified.ok, true);
  if (verified.ok) {
    assert.equal(verified.algorithm, 'ML-DSA-65');
    assert.equal(verified.claims.email, 'owner@firm.example');
  }

  const wrongAud = await verifyMcpHandoffAssertion(token, env, { issuer: ROOM_ISSUER, audience: 'https://other.example.test', nowSeconds });
  assert.equal(wrongAud.ok, false);

  const expired = await verifyMcpHandoffAssertion(token, env, {
    issuer: ROOM_ISSUER,
    audience: MCP_AUD,
    nowSeconds: nowSeconds + MCP_HANDOFF_TTL_SECONDS + 60,
  });
  assert.equal(expired.ok, false);

  const tampered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
  const badSig = await verifyMcpHandoffAssertion(tampered, env, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds });
  assert.equal(badSig.ok, false);
});

test('checkPqEdgeTls reports PQ key exchange and enforces mode="enforce"', () => {
  const pqReq = { cf: { tlsClientKeyExchangeGroup: 'X25519MLKEM768' } };
  const classicalReq = { cf: { tlsClientKeyExchangeGroup: 'X25519' } };
  assert.equal(checkPqEdgeTls(pqReq, { mode: 'enforce' }).allowed, true);
  assert.equal(checkPqEdgeTls(classicalReq, { mode: 'observe' }).allowed, true);
  const blocked = checkPqEdgeTls(classicalReq, { mode: 'enforce' });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.response?.status, 426);
});
