// SPDX-License-Identifier: Apache-2.0
// Tests for the invite-only post-quantum authentication core (worker/pq-auth.ts).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import { exportMlDsa65PrivateSeed, generateMlDsa65KeyPair, PQ_ALGORITHMS } from '@colorado-startups/post-quantum-encrypted-logins/core';
import { issueVerifiedMemberAssertionV1Legacy, issueVerifiedMemberAssertionV2 } from '@colorado-startups/post-quantum-encrypted-logins/federation';
import {
  checkPqEdgeTls,
  isAuthorizedEmail,
  issueMcpHandoffAssertion,
  MCP_HANDOFF_TTL_SECONDS,
  MFA_VERIFIED_SCOPE,
  PQ_SESSION_COOKIE,
  revokeMemberPqSessions,
  sanitizeMcpReturnTo,
  verifyMcpHandoffAssertion,
  verifyRoomPqSession,
  type SessionMfaMethod,
} from './pq-auth.ts';
import { testDb } from './sqlite-d1.ts';

const NOW = new Date('2026-12-29T00:00:00.000Z');
const FUTURE = new Date('2026-12-30T00:00:00.000Z').toISOString();
const PAST = new Date('2026-12-28T00:00:00.000Z').toISOString();
const ROOM_ISSUER = 'https://room.example.test';
const MCP_AUD = 'https://mcp.room.example.test';

const makeCookieValue = () => `${randomUUID()}${randomUUID()}`;

async function addCommunityMember(
  sqlite: ReturnType<typeof testDb>['sqlite'],
  id: string,
  email: string,
  verifiedAt: string | null = NOW.toISOString(),
): Promise<void> {
  const nowIso = NOW.toISOString();
  sqlite
    .prepare('INSERT INTO community_members (id, email, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, email, verifiedAt, nowIso, nowIso);
}

async function addSession(
  sqlite: ReturnType<typeof testDb>['sqlite'],
  opts: { memberId: string; value: string; expiresAt?: string; mfaMethod?: SessionMfaMethod | null; mfaVerifiedAt?: string | null },
): Promise<void> {
  const tokenHash = await sha256Hex(opts.value);
  const nowIso = NOW.toISOString();
  sqlite
    .prepare(
      'INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at, session_mfa_method, mfa_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(tokenHash, opts.memberId, nowIso, opts.expiresAt ?? FUTURE, nowIso, opts.mfaMethod ?? null, opts.mfaVerifiedAt ?? null);
}

const sessionReq = (value?: string) =>
  new Request(ROOM_ISSUER, { headers: value ? { cookie: `${PQ_SESSION_COOKIE}=${value}` } : {} });

test('isAuthorizedEmail allows members, active guests only when ROOMS_ENABLED="1", and refuses strangers', async () => {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')").run();
  sqlite.prepare("INSERT INTO rooms (id, name, kind, created_by) VALUES ('0a1b2c3d', 'Seed', 'deal', 'owner@firm.example')").run();
  sqlite
    .prepare(
      'INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('g1', '0a1b2c3d', 'guest@investor.example', 'investor', 'owner@firm.example', PAST, FUTURE, FUTURE, null);
  sqlite
    .prepare(
      'INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('g2', '0a1b2c3d', 'revoked@investor.example', 'investor', 'owner@firm.example', PAST, FUTURE, FUTURE, NOW.toISOString());

  assert.equal((await isAuthorizedEmail(db, 'Owner@Firm.example', '0', NOW))?.kind, 'member');
  assert.equal(await isAuthorizedEmail(db, 'guest@investor.example', '0', NOW), null);
  assert.equal((await isAuthorizedEmail(db, 'guest@investor.example', '1', NOW))?.kind, 'guest');
  assert.equal(await isAuthorizedEmail(db, 'revoked@investor.example', '1', NOW), null);
  assert.equal(await isAuthorizedEmail(db, 'stranger@outside.example', '1', NOW), null);
});

test('verifyRoomPqSession validates session, invite-only membership, email verification, and per-session MFA proof', async () => {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')").run();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('counsel@firm.example', 'counsel')").run();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('unverified@firm.example', 'counsel')").run();
  sqlite.prepare("INSERT INTO rooms (id, name, kind, created_by) VALUES ('0a1b2c3d', 'Seed', 'deal', 'owner@firm.example')").run();
  sqlite
    .prepare(
      'INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('g1', '0a1b2c3d', 'guest@investor.example', 'investor', 'owner@firm.example', PAST, FUTURE, FUTURE, null);

  await addCommunityMember(sqlite, 'm1', 'owner@firm.example');
  await addCommunityMember(sqlite, 'm2', 'counsel@firm.example');
  await addCommunityMember(sqlite, 'm3', 'stranger@outside.example');
  await addCommunityMember(sqlite, 'm4', 'unverified@firm.example', null);
  await addCommunityMember(sqlite, 'm5', 'guest@investor.example');

  // Even if owner has a passkey enrolled, a session without session_mfa_method/mfa_verified_at fails REQUIRE_MFA="1".
  sqlite
    .prepare('INSERT INTO member_passkeys (credential_id, member_id, cose_alg, public_key_cose, created_at, updated_at) VALUES (?, ?, -49, ?, ?, ?)')
    .run('cred-m1', 'm1', 'cose-pub', NOW.toISOString(), NOW.toISOString());

  const strongPasskey = makeCookieValue();
  const strongTotp = makeCookieValue();
  const enrolledButWeak = makeCookieValue();
  const expiredSession = makeCookieValue();
  const strangerSession = makeCookieValue();
  const unverifiedSession = makeCookieValue();
  const guestSession = makeCookieValue();

  await addSession(sqlite, { memberId: 'm1', value: strongPasskey, mfaMethod: 'passkey', mfaVerifiedAt: NOW.toISOString() });
  await addSession(sqlite, { memberId: 'm2', value: strongTotp, mfaMethod: 'totp', mfaVerifiedAt: NOW.toISOString() });
  await addSession(sqlite, { memberId: 'm1', value: enrolledButWeak });
  await addSession(sqlite, { memberId: 'm1', value: expiredSession, expiresAt: PAST, mfaMethod: 'passkey', mfaVerifiedAt: NOW.toISOString() });
  await addSession(sqlite, { memberId: 'm3', value: strangerSession, mfaMethod: 'passkey', mfaVerifiedAt: NOW.toISOString() });
  await addSession(sqlite, { memberId: 'm4', value: unverifiedSession, mfaMethod: 'passkey', mfaVerifiedAt: NOW.toISOString() });
  await addSession(sqlite, { memberId: 'm5', value: guestSession, mfaMethod: 'passkey', mfaVerifiedAt: NOW.toISOString() });

  const env = { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '0' };
  const ok = await verifyRoomPqSession(sessionReq(strongPasskey), env, NOW);
  assert.equal(ok?.email, 'owner@firm.example');
  assert.equal(ok?.sessionMfaMethod, 'passkey');

  assert.equal(await verifyRoomPqSession(sessionReq(strangerSession), env, NOW), null);
  assert.equal(await verifyRoomPqSession(sessionReq(unverifiedSession), env, NOW), null);
  assert.equal(await verifyRoomPqSession(sessionReq(expiredSession), env, NOW), null);
  assert.equal(await verifyRoomPqSession(sessionReq(guestSession), env, NOW), null);
  assert.equal((await verifyRoomPqSession(sessionReq(guestSession), { ...env, ROOMS_ENABLED: '1' }, NOW))?.principal.kind, 'guest');
  assert.equal(await verifyRoomPqSession(sessionReq(), env, NOW), null);

  assert.ok(await verifyRoomPqSession(sessionReq(enrolledButWeak), env, NOW));
  assert.equal(await verifyRoomPqSession(sessionReq(enrolledButWeak), { ...env, REQUIRE_MFA: '1' }, NOW), null);
  assert.ok(await verifyRoomPqSession(sessionReq(strongPasskey), { ...env, REQUIRE_MFA: '1' }, NOW));
  assert.ok(await verifyRoomPqSession(sessionReq(strongTotp), { ...env, REQUIRE_MFA: '1' }, NOW));
});

test('revokeMemberPqSessions deletes active sessions, unconsumed auth items, and unconsumed WebAuthn challenges', async () => {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role) VALUES ('owner@firm.example', 'owner')").run();
  await addCommunityMember(sqlite, 'm1', 'owner@firm.example');
  const cookieValue = makeCookieValue();
  await addSession(sqlite, { memberId: 'm1', value: cookieValue });
  sqlite
    .prepare("INSERT INTO member_auth_tokens (token_hash, member_id, purpose, expires_at, created_at) VALUES ('th1', 'm1', 'magic_login', ?, ?)")
    .run(FUTURE, NOW.toISOString());
  sqlite
    .prepare(
      "INSERT INTO member_webauthn_challenges (challenge_hash, member_id, ceremony, rp_id, expected_origin, expires_at, created_at) VALUES ('ch1', 'm1', 'authentication', 'room.example.test', ?, ?, ?)",
    )
    .run(ROOM_ISSUER, FUTURE, NOW.toISOString());

  const removed = await revokeMemberPqSessions(db, 'Owner@Firm.example');
  assert.deepEqual(removed, { sessionsDeleted: 1, tokensDeleted: 1, challengesDeleted: 1 });
  assert.equal(await verifyRoomPqSession(sessionReq(cookieValue), { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '0' }, NOW), null);
});

test('issueMcpHandoffAssertion and public-key-only verifyMcpHandoffAssertion enforce ML-DSA-65 v2, issuer, audience, scope, TTL, and no v1', async () => {
  const keyPair = await generateMlDsa65KeyPair(true);
  const seed = await exportMlDsa65PrivateSeed(keyPair.privateKey);
  const env = { PQ_SIGNING_SEED_V2: seed, PQ_SIGNING_KID: 'room-test-v2' };
  const publicKeys = [{ kid: 'room-test-v2', publicKey: keyPair.publicKey }];
  const nowSeconds = Math.floor(NOW.getTime() / 1000);

  await assert.rejects(
    issueMcpHandoffAssertion({ memberId: 'm1', email: 'owner@firm.example', issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds }, {}),
    /PQ_SIGNING_SEED_V2/,
  );
  await assert.rejects(
    issueMcpHandoffAssertion(
      { memberId: 'm1', email: 'owner@firm.example', issuer: ROOM_ISSUER, audience: MCP_AUD, ttlSeconds: MCP_HANDOFF_TTL_SECONDS + 1, nowSeconds },
      env,
    ),
    /ttlSeconds/,
  );

  const asserted = await issueMcpHandoffAssertion(
    { memberId: 'm1', email: 'Owner@Firm.example', issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds },
    env,
  );
  const verified = await verifyMcpHandoffAssertion(asserted, publicKeys, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds: nowSeconds + 10 });
  assert.equal(verified.ok, true);
  if (verified.ok) {
    assert.equal(verified.algorithm, 'ML-DSA-65');
    assert.equal(verified.claims.email, 'owner@firm.example');
    assert.deepEqual(verified.claims.scopes, ['mcp:authorize']);
  }

  const mfaAsserted = await issueMcpHandoffAssertion(
    { memberId: 'm1', email: 'owner@firm.example', issuer: ROOM_ISSUER, audience: MCP_AUD, mfaVerified: true, nowSeconds },
    env,
  );
  const mfaVerified = await verifyMcpHandoffAssertion(mfaAsserted, publicKeys, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds });
  assert.equal(mfaVerified.ok, true);
  if (mfaVerified.ok) {
    assert.deepEqual(mfaVerified.claims.scopes, ['mcp:authorize', MFA_VERIFIED_SCOPE]);
  }

  assert.equal((await verifyMcpHandoffAssertion(asserted, [], { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds })).ok, false);
  assert.equal(
    (await verifyMcpHandoffAssertion(asserted, publicKeys, { issuer: 'https://wrong.example.test', audience: MCP_AUD, nowSeconds })).ok,
    false,
  );
  assert.equal(
    (await verifyMcpHandoffAssertion(asserted, publicKeys, { issuer: ROOM_ISSUER, audience: 'https://other.example.test', nowSeconds })).ok,
    false,
  );
  assert.equal(
    (await verifyMcpHandoffAssertion(asserted, publicKeys, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds: nowSeconds + MCP_HANDOFF_TTL_SECONDS + 60 })).ok,
    false,
  );

  const tampered = `${asserted.slice(0, -2)}${asserted.endsWith('AA') ? 'BB' : 'AA'}`;
  assert.equal((await verifyMcpHandoffAssertion(tampered, publicKeys, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds })).ok, false);

  const wrongScope = await issueVerifiedMemberAssertionV2(
    { sub: 'm1', iss: ROOM_ISSUER, aud: MCP_AUD, emailVerified: true, email: 'owner@firm.example', scopes: ['other:read'] },
    { kid: 'room-test-v2', privateKey: keyPair.privateKey },
    { ttlSeconds: 30, nowSeconds },
  );
  assert.equal((await verifyMcpHandoffAssertion(wrongScope, publicKeys, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds })).ok, false);

  const hmacKey = (await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKey;
  const legacyV1 = await issueVerifiedMemberAssertionV1Legacy(
    { sub: 'm1', iss: ROOM_ISSUER, aud: MCP_AUD, emailVerified: true, email: 'owner@firm.example', scopes: ['mcp:authorize'] },
    { kid: 'room-v1', secret: hmacKey },
    { ttlSeconds: 30, nowSeconds },
  );
  assert.equal((await verifyMcpHandoffAssertion(legacyV1, publicKeys, { issuer: ROOM_ISSUER, audience: MCP_AUD, nowSeconds })).ok, false);
});

test('sanitizeMcpReturnTo accepts only gated relative MCP paths and strips fragments', () => {
  assert.equal(sanitizeMcpReturnTo('/authorize?client_id=c1&state=s1'), '/authorize?client_id=c1&state=s1');
  assert.equal(sanitizeMcpReturnTo('/connections#tokens'), '/connections');
  assert.equal(sanitizeMcpReturnTo('/admin/clients?list=all'), '/admin/clients?list=all');
  for (const bad of [
    null,
    undefined,
    '',
    'https://evil.example/authorize',
    '//evil.example/authorize',
    '/authorize\\evil',
    '/mcp',
    '/connect',
    '/handoff',
    '/authorize\nX-Injected: 1',
    `/authorize?x=${'a'.repeat(2050)}`,
  ]) {
    assert.equal(sanitizeMcpReturnTo(bad), null, String(bad));
  }
});

test('checkPqEdgeTls reports PQ key exchange and enforces mode="enforce"', () => {
  const pqReq = { cf: { tlsClientKeyExchangeGroup: PQ_ALGORITHMS.tlsKeyExchangeGroup } };
  const classicalReq = { cf: { tlsClientKeyExchangeGroup: 'X25519' } };
  assert.equal(checkPqEdgeTls(pqReq, { mode: 'enforce' }).allowed, true);
  assert.equal(checkPqEdgeTls(classicalReq, { mode: 'observe' }).allowed, true);
  const blocked = checkPqEdgeTls(classicalReq, { mode: 'enforce' });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.response?.status, 426);
});
