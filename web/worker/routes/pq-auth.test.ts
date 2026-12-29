// SPDX-License-Identifier: Apache-2.0
// End-to-end tests for self-hosted post-quantum auth routes (worker/routes/pq-auth.ts) through room.ts:
// unauthenticated redirects, invite-only magic-link, WebAuthn L3 passkey register + authenticate,
// ML-KEM-768 encrypted TOTP + single-use recovery codes + rotation + lockout-guarded disable,
// optional OIDC fail-closed invite-only checks, /security/ access, and CSRF-checked logout.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import {
  bytesToBase64Url,
  exportMlDsa65PrivateSeed,
  exportMlKem768PrivateSeed,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
} from '@colorado-startups/post-quantum-encrypted-logins/core';
import { signHmacStateToken } from '@colorado-startups/post-quantum-encrypted-logins/oauth';
import { base32Decode, base32Encode, generateTotpCode } from '@colorado-startups/post-quantum-encrypted-logins/totp';
import {
  COSE_ALG_ML_DSA_65,
  COSE_KTY_AKP,
  encodeCbor,
  encodeCosePublicKey,
  ML_DSA_WEBCRYPTO_NAMES,
} from '@colorado-startups/post-quantum-encrypted-logins/webauthn';
import type { Env } from '../env.ts';
import { PQ_SESSION_COOKIE } from '../pq-auth.ts';
import { handle } from '../room.ts';
import { testDb } from '../sqlite-d1.ts';

const ORIGIN = 'https://room.example.test';
const OWNER = 'founder@example.test';
const GUEST = 'investor@example.test';
const STRANGER = 'stranger@outside.example';
const ROOM_ID = '0a1b2c3d';
const BASE_TIME = new Date('2026-12-29T12:00:00.000Z');
const FUTURE = new Date('2026-12-30T12:00:00.000Z').toISOString();
const PAST = new Date('2026-12-28T12:00:00.000Z').toISOString();

const sameOrigin = { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' };

function extractCookieValue(res: Response, name = PQ_SESSION_COOKIE): string | null {
  const setCookies = res.headers.getSetCookie();
  const prefix = `${name}=`;
  for (const header of setCookies) {
    const first = header.split(';', 1)[0]?.trim() ?? '';
    if (first.startsWith(prefix)) {
      const value = first.slice(prefix.length);
      return value || null;
    }
  }
  return null;
}

async function makeEnv(overrides: Partial<Env> = {}) {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'owner', 'Founder')").run(OWNER);
  sqlite.prepare("INSERT INTO rooms (id, name, kind, created_by) VALUES (?, 'Seed', 'deal', ?)").run(ROOM_ID, OWNER);
  sqlite
    .prepare(
      'INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('g1', ROOM_ID, GUEST, 'investor', OWNER, PAST, FUTURE, FUTURE, null);

  const dsa = await generateMlDsa65KeyPair(true);
  const kem = await generateMlKem768KeyPair(true);
  const env = {
    DB: db,
    ASSETS: { fetch: async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`) },
    EMAIL: { send: async () => undefined },
    ALERTS_ENABLED: '0',
    ROOMS_ENABLED: '1',
    PQ_SIGNING_SEED_V2: await exportMlDsa65PrivateSeed(dsa.privateKey),
    PQ_KEM_PRIVATE_SEED_V1: await exportMlKem768PrivateSeed(kem.privateKey),
    PASSWORD_PEPPER: 'p'.repeat(32),
    ...overrides,
  } as unknown as Env;
  const sentEmails: { email: string; loginUrl: string; token: string }[] = [];
  let now = BASE_TIME;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const call = async (path: string, init: RequestInit = {}, fetchImpl?: typeof fetch) => {
    const res = await handle(new Request(`${ORIGIN}${path}`, init), env, ctx, {
      now: () => now,
      onSendAuthEmail: (dispatch, loginUrl) => {
        sentEmails.push({ email: dispatch.email, loginUrl, token: dispatch.token });
      },
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    await Promise.all(pending);
    return res;
  };
  const setNow = (next: Date) => { now = next; };
  const seedSession = async (email: string, mfaMethod: 'passkey' | 'totp' | 'recovery_code' | null = null) => {
    const nowIso = now.toISOString();
    sqlite
      .prepare('INSERT OR IGNORE INTO community_members (id, email, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), email, nowIso, nowIso, nowIso);
    const row = sqlite.prepare('SELECT id FROM community_members WHERE email = ?').get(email) as { id: string };
    const value = `${randomUUID()}${randomUUID()}`;
    sqlite
      .prepare(
        'INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at, session_mfa_method, mfa_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(await sha256Hex(value), row.id, nowIso, FUTURE, nowIso, mfaMethod, mfaMethod ? nowIso : null);
    return value;
  };
  return { env, db, sqlite, sentEmails, call, setNow, seedSession };
}

test('unauthenticated page requests redirect to /login/?next=... while APIs return 401 and public login assets serve', async () => {
  const { call } = await makeEnv();
  const root = await call('/');
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('Location'), `${ORIGIN}/login/`);

  const doc = await call('/documents/?q=cap');
  assert.equal(doc.status, 302);
  assert.equal(doc.headers.get('Location'), `${ORIGIN}/login/?next=%2Fdocuments%2F%3Fq%3Dcap`);

  const sec = await call('/security/');
  assert.equal(sec.status, 302);
  assert.equal(sec.headers.get('Location'), `${ORIGIN}/login/?next=%2Fsecurity%2F`);

  assert.equal((await call('/api/me')).status, 401);
  assert.equal((await call('/_astro/app.js')).status, 401);
  assert.equal((await call('/login/')).status, 200);
  assert.equal((await call('/login/login.js')).status, 200);
  assert.equal((await call('/security/security.js')).status, 200);
  assert.equal((await call('/api/auth/join', { method: 'POST', headers: sameOrigin, body: '{}' })).status, 404);
});

test('invite-only magic-link: neutral 202 for strangers with zero writes/emails, works for member and active guest, blocks removed member', async () => {
  const { call, sqlite, sentEmails } = await makeEnv({ REQUIRE_MFA: '0' });

  const strangerRes = await call('/api/auth/magic-link/request', {
    method: 'POST',
    headers: { ...sameOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: STRANGER }),
  });
  assert.equal(strangerRes.status, 202);
  assert.equal(sentEmails.length, 0);
  assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM community_members').get() as { n: number }).n, 0);

  const memberRes = await call('/api/auth/magic-link/request', {
    method: 'POST',
    headers: { ...sameOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: OWNER.toUpperCase(), next: '/documents/?q=cap' }),
  });
  assert.equal(memberRes.status, 202);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0]!.email, OWNER);
  assert.ok(sentEmails[0]!.loginUrl.startsWith(`${ORIGIN}/login/?token=`));
  assert.ok(sentEmails[0]!.loginUrl.includes('&next=%2Fdocuments%2F%3Fq%3Dcap'));

  const guestRes = await call('/api/auth/magic-link/request', {
    method: 'POST',
    headers: { ...sameOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: GUEST }),
  });
  assert.equal(guestRes.status, 202);
  assert.equal(sentEmails.length, 2);

  // Verify member magic link -> host-only cs_session cookie (no Domain=).
  const verifyRes = await call('/api/auth/magic-link/verify', {
    method: 'POST',
    headers: { ...sameOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: sentEmails[0]!.token }),
  });
  assert.equal(verifyRes.status, 200);
  const setCookie = verifyRes.headers.getSetCookie().find((c) => c.startsWith(`${PQ_SESSION_COOKIE}=`)) ?? '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Secure/i);
  assert.equal(/Domain=/i.test(setCookie), false);

  const cookie = extractCookieValue(verifyRes)!;
  assert.equal((await call('/api/me', { headers: { cookie: `${PQ_SESSION_COOKIE}=${cookie}` } })).status, 200);

  // Remove guest before they consume their token -> 403 not_invited and session immediately revoked.
  sqlite.prepare('UPDATE room_members SET revoked_at = ? WHERE email = ?').run(BASE_TIME.toISOString(), GUEST);
  const guestVerify = await call('/api/auth/magic-link/verify', {
    method: 'POST',
    headers: { ...sameOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: sentEmails[1]!.token }),
  });
  assert.equal(guestVerify.status, 403);
  assert.deepEqual(await guestVerify.json(), { error: 'not_invited' });
});

test('ML-KEM-768 TOTP enroll -> confirm -> verify (TOTP & recovery code) -> rotate -> lockout-guarded disable satisfies REQUIRE_MFA="1"', async () => {
  const { call, sqlite, seedSession } = await makeEnv({ REQUIRE_MFA: '1' });
  const preMfaCookie = await seedSession(OWNER, null);
  const headers = { ...sameOrigin, 'Content-Type': 'application/json', cookie: `${PQ_SESSION_COOKIE}=${preMfaCookie}` };

  // Pre-MFA session cannot reach /api/me, CAN reach /security/.
  assert.equal((await call('/api/me', { headers })).status, 403);
  assert.equal((await call('/security/', { headers: { cookie: `${PQ_SESSION_COOKIE}=${preMfaCookie}` } })).status, 200);

  // Enroll TOTP -> secret encrypted at rest with pqe1 envelope.
  const enrollRes = await call('/api/auth/totp/enroll', { method: 'POST', headers, body: '{}' });
  assert.equal(enrollRes.status, 201);
  const enrolled = (await enrollRes.json()) as { secret: string; otpauth_uri: string };
  assert.match(enrolled.otpauth_uri, /^otpauth:\/\/totp\//);
  const stored = sqlite.prepare('SELECT encrypted_secret FROM member_totp_factors').get() as { encrypted_secret: string };
  assert.ok(stored.encrypted_secret.startsWith('pqe1.'), 'TOTP secret must be ML-KEM-768 pqe1-encrypted');

  const secretBytes = base32Decode(enrolled.secret);
  assert.ok(secretBytes);
  assert.equal(base32Encode(secretBytes), enrolled.secret);
  const nowSec = Math.floor(BASE_TIME.getTime() / 1000);
  const { code } = await generateTotpCode(secretBytes, { timestampSeconds: nowSec });

  const confirmRes = await call('/api/auth/totp/confirm', { method: 'POST', headers, body: JSON.stringify({ code }) });
  assert.equal(confirmRes.status, 200);
  const confirmed = (await confirmRes.json()) as { recovery_codes: string[] };
  assert.equal(confirmed.recovery_codes.length, 10);

  // Confirming alone MUST NOT satisfy per-session MFA.
  assert.equal((await call('/api/me', { headers })).status, 403);

  // Once a strong factor is enrolled, pre-MFA sessions cannot register passkeys, re-enroll, rotate, delete, or unlink.
  assert.equal((await call('/api/auth/passkey/register/options', { method: 'POST', headers, body: '{}' })).status, 403);
  assert.equal((await call('/api/auth/totp/enroll', { method: 'POST', headers, body: '{}' })).status, 403);
  assert.equal((await call('/api/auth/totp/recovery-codes/rotate', { method: 'POST', headers, body: '{}' })).status, 403);
  assert.equal((await call('/api/auth/totp', { method: 'DELETE', headers })).status, 403);
  assert.equal((await call('/api/auth/oauth/unlink', { method: 'POST', headers, body: JSON.stringify({ identity_id: 'x' }) })).status, 403);

  // Verify with a recovery code -> satisfies per-session MFA and returns step_up_token.
  const verifyRes = await call('/api/auth/totp/verify', {
    method: 'POST',
    headers,
    body: JSON.stringify({ recovery_code: confirmed.recovery_codes[0] }),
  });
  assert.equal(verifyRes.status, 200);
  const verified = (await verifyRes.json()) as { method: string; mfa_satisfied: boolean; step_up_token?: string };
  assert.equal(verified.method, 'recovery_code');
  assert.equal(verified.mfa_satisfied, true);
  assert.ok(verified.step_up_token);

  // Replay of the same recovery code fails.
  const replay = await call('/api/auth/totp/verify', {
    method: 'POST',
    headers,
    body: JSON.stringify({ recovery_code: confirmed.recovery_codes[0] }),
  });
  assert.equal(replay.status, 401);

  // Now /api/me opens for this session!
  assert.equal((await call('/api/me', { headers })).status, 200);

  // Rotate recovery codes with step-up token.
  const stepHeaders = { ...headers, 'X-CS-Step-Up': verified.step_up_token! };
  const rotateRes = await call('/api/auth/totp/recovery-codes/rotate', { method: 'POST', headers: stepHeaders, body: '{}' });
  assert.equal(rotateRes.status, 200);
  assert.equal(((await rotateRes.json()) as { recovery_codes: string[] }).recovery_codes.length, 10);

  // Disable TOTP is refused by last-factor lockout guard when REQUIRE_MFA="1" and no passkey exists.
  const disableRes = await call('/api/auth/totp', { method: 'DELETE', headers: stepHeaders });
  assert.equal(disableRes.status, 409);
});

test('optional OIDC: returns [] unconfigured, authenticates invited member, refuses stranger with zero DB writes', async () => {
  const { call: unconf } = await makeEnv();
  assert.deepEqual(await (await unconf('/api/auth/oauth/providers')).json(), { providers: [] });

  const stateSecret = 's'.repeat(32);
  const { call, sqlite } = await makeEnv({
    OAUTH_STATE_SECRET: stateSecret,
    GITHUB_OAUTH_CLIENT_ID: 'gh-client-id',
    GITHUB_OAUTH_CLIENT_SECRET: 'gh-client-secret',
    REQUIRE_MFA: '0',
  });
  assert.deepEqual(await (await call('/api/auth/oauth/providers')).json(), { providers: ['github'] });

  const nowSec = Math.floor(BASE_TIME.getTime() / 1000);
  const makeState = (stateVal: string) =>
    signHmacStateToken(stateSecret, {
      v: 1,
      provider: 'github',
      state: stateVal,
      codeVerifier: 'verifier-0123456789012345678901234567890123',
      nonce: 'nonce-1234567890',
      intent: 'login',
      aiClient: null,
      linkMemberId: null,
      next: '/documents/',
      exp: nowSec + 300,
    });

  // Stranger callback -> redirected with not_invited and zero DB rows created.
  const strangerCookie = await makeState('state-stranger');
  const strangerCb = await call(
    '/api/auth/oauth/github/callback?code=c1&state=state-stranger',
    { headers: { cookie: `cs_oauth_state=${strangerCookie}` } },
    async (input) => {
      const url = String(input);
      if (url.includes('access_token')) return Response.json({ access_token: 'tok' });
      if (url.endsWith('/user')) return Response.json({ id: 99, login: 'stranger', name: 'Stranger', email: STRANGER });
      return Response.json([{ email: STRANGER, verified: true, primary: true }]);
    },
  );
  assert.equal(strangerCb.status, 303);
  assert.match(strangerCb.headers.get('Location') ?? '', /oauth_error=not_invited/);
  assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM community_members').get() as { n: number }).n, 0);

  // Invited owner callback -> sets session cookie and redirects to safe next target.
  const ownerCookie = await makeState('state-owner');
  const ownerCb = await call(
    '/api/auth/oauth/github/callback?code=c2&state=state-owner',
    { headers: { cookie: `cs_oauth_state=${ownerCookie}` } },
    async (input) => {
      const url = String(input);
      if (url.includes('access_token')) return Response.json({ access_token: 'tok' });
      if (url.endsWith('/user')) return Response.json({ id: 42, login: 'founder', name: 'Founder', email: OWNER });
      return Response.json([{ email: OWNER, verified: true, primary: true }]);
    },
  );
  assert.equal(ownerCb.status, 303);
  assert.equal(ownerCb.headers.get('Location'), '/documents/');
  const ownerSession = extractCookieValue(ownerCb);
  assert.ok(ownerSession);

  // Cross-account link attempt: owner session trying to link guest's email is refused with already_linked.
  const ownerRow = sqlite.prepare('SELECT id FROM community_members WHERE email = ?').get(OWNER) as { id: string };
  const linkCookie = await signHmacStateToken(stateSecret, {
    v: 1,
    provider: 'github',
    state: 'state-link-mismatch',
    codeVerifier: 'verifier-0123456789012345678901234567890123',
    nonce: 'nonce-1234567890',
    intent: 'link',
    aiClient: null,
    linkMemberId: ownerRow.id,
    next: null,
    exp: nowSec + 300,
  });
  const mismatchCb = await call(
    '/api/auth/oauth/github/callback?code=c3&state=state-link-mismatch',
    { headers: { cookie: `${PQ_SESSION_COOKIE}=${ownerSession}; cs_oauth_state=${linkCookie}` } },
    async (input) => {
      const url = String(input);
      if (url.includes('access_token')) return Response.json({ access_token: 'tok' });
      if (url.endsWith('/user')) return Response.json({ id: 77, login: 'investor', name: 'Investor', email: GUEST });
      return Response.json([{ email: GUEST, verified: true, primary: true }]);
    },
  );
  assert.equal(mismatchCb.status, 303);
  assert.match(mismatchCb.headers.get('Location') ?? '', /oauth_error=already_linked/);
});

test('pending magic-link does not block verified OIDC login for an invited email', async () => {
  const stateSecret = 's'.repeat(32);
  const { call, sqlite, sentEmails } = await makeEnv({
    OAUTH_STATE_SECRET: stateSecret,
    GITHUB_OAUTH_CLIENT_ID: 'gh-client-id',
    GITHUB_OAUTH_CLIENT_SECRET: 'gh-client-secret',
    REQUIRE_MFA: '0',
  });
  const reqRes = await call('/api/auth/magic-link/request', {
    method: 'POST',
    headers: { ...sameOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: OWNER }),
  });
  assert.equal(reqRes.status, 202);
  assert.equal(sentEmails.length, 1);
  const before = sqlite.prepare('SELECT email_verified_at FROM community_members WHERE email = ?').get(OWNER) as { email_verified_at: string | null };
  assert.equal(before.email_verified_at, null);

  const nowSec = Math.floor(BASE_TIME.getTime() / 1000);
  const stateCookie = await signHmacStateToken(stateSecret, {
    v: 1,
    provider: 'github',
    state: 'state-after-magic',
    codeVerifier: 'verifier-0123456789012345678901234567890123',
    nonce: 'nonce-1234567890',
    intent: 'login',
    aiClient: null,
    linkMemberId: null,
    next: '/documents/',
    exp: nowSec + 300,
  });
  const cb = await call(
    '/api/auth/oauth/github/callback?code=c4&state=state-after-magic',
    { headers: { cookie: `cs_oauth_state=${stateCookie}` } },
    async (input) => {
      const url = String(input);
      if (url.includes('access_token')) return Response.json({ access_token: 'tok' });
      if (url.endsWith('/user')) return Response.json({ id: 55, login: 'founder', name: 'Founder', email: OWNER });
      return Response.json([{ email: OWNER, verified: true, primary: true }]);
    },
  );
  assert.equal(cb.status, 303);
  assert.equal(cb.headers.get('Location'), '/documents/');
  assert.ok(extractCookieValue(cb));
  const pendingTokens = sqlite.prepare('SELECT COUNT(*) AS n FROM member_auth_tokens WHERE consumed_at IS NULL').get() as { n: number };
  assert.equal(pendingTokens.n, 0);
});

test('logout: GET /logout serves confirmation form without revoking, POST /api/auth/logout enforces CSRF and revokes D1 session', async () => {
  const { call, seedSession } = await makeEnv({ REQUIRE_MFA: '0' });
  const cookie = await seedSession(OWNER, null);

  const confirm = await call('/logout', { headers: { cookie: `${PQ_SESSION_COOKIE}=${cookie}` } });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.headers.get('Referrer-Policy'), 'same-origin');
  assert.match(await confirm.text(), /action="\/api\/auth\/logout"/);

  // Cross-origin POST is rejected.
  const cross = await call('/api/auth/logout', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', cookie: `${PQ_SESSION_COOKIE}=${cookie}` },
  });
  assert.equal(cross.status, 403);
  assert.equal((await call('/api/me', { headers: { cookie: `${PQ_SESSION_COOKIE}=${cookie}` } })).status, 200);

  // Same-origin JSON logout revokes the session immediately.
  const out = await call('/api/auth/logout', {
    method: 'POST',
    headers: { ...sameOrigin, Accept: 'application/json', cookie: `${PQ_SESSION_COOKIE}=${cookie}` },
  });
  assert.equal(out.status, 200);
  assert.equal((await call('/api/me', { headers: { cookie: `${PQ_SESSION_COOKIE}=${cookie}` } })).status, 401);
});

test('WebAuthn L3 ML-DSA-65 passkey: register -> list -> authenticate satisfies REQUIRE_MFA="1", guards delete, blocks removed member', async () => {
  const { call, sqlite, seedSession } = await makeEnv({ REQUIRE_MFA: '1' });
  const preMfaCookie = await seedSession(OWNER, null);
  const authHeaders = { ...sameOrigin, 'Content-Type': 'application/json', cookie: `${PQ_SESSION_COOKIE}=${preMfaCookie}` };

  // 1. Register options
  const regOptRes = await call('/api/auth/passkey/register/options', { method: 'POST', headers: authHeaders, body: '{}' });
  assert.equal(regOptRes.status, 200);
  const { options: regOpts } = (await regOptRes.json()) as { options: { challenge: string; rp: { id: string } } };
  assert.equal(regOpts.rp.id, 'room.example.test');

  // Build a real ML-DSA-65 (COSE -49) WebAuthn L3 attestation object.
  const encoder = new TextEncoder();
  const webAlg = ML_DSA_WEBCRYPTO_NAMES[COSE_ALG_ML_DSA_65];
  const kp = (await crypto.subtle.generateKey(webAlg as never, true, ['sign', 'verify'])) as CryptoKeyPair;
  const rawPub = new Uint8Array((await crypto.subtle.exportKey('raw-public' as never, kp.publicKey)) as ArrayBuffer);
  const coseBytes = encodeCosePublicKey({ kty: COSE_KTY_AKP, alg: COSE_ALG_ML_DSA_65, pub: rawPub });
  const credIdBytes = crypto.getRandomValues(new Uint8Array(24));
  const credentialId = bytesToBase64Url(credIdBytes);
  const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('room.example.test')));
  const regAuthData = new Uint8Array(32 + 1 + 4 + 16 + 2 + credIdBytes.byteLength + coseBytes.byteLength);
  regAuthData.set(rpIdHash, 0);
  regAuthData[32] = 0x45; // UP + UV + AT
  new DataView(regAuthData.buffer).setUint32(33, 1, false);
  new DataView(regAuthData.buffer).setUint16(53, credIdBytes.byteLength, false);
  regAuthData.set(credIdBytes, 55);
  regAuthData.set(coseBytes, 55 + credIdBytes.byteLength);
  const attestationObject = bytesToBase64Url(
    encodeCbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', regAuthData]]) as Map<never, never>),
  );
  const regClientData = bytesToBase64Url(
    encoder.encode(JSON.stringify({ type: 'webauthn.create', challenge: regOpts.challenge, origin: ORIGIN })),
  );

  // 2. Register verify
  const regVerify = await call('/api/auth/passkey/register/verify', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      challenge: regOpts.challenge,
      nickname: 'YubiKey PQ',
      response: {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        response: { clientDataJSON: regClientData, attestationObject },
      },
    }),
  });
  assert.equal(regVerify.status, 201);
  assert.deepEqual(await regVerify.json(), {
    ok: true,
    credential_id: credentialId,
    cose_alg: COSE_ALG_ML_DSA_65,
    post_quantum: true,
  });

  // 3. List passkeys
  const listRes = await call('/api/auth/passkey/list', { headers: { cookie: `${PQ_SESSION_COOKIE}=${preMfaCookie}` } });
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { passkeys: { credential_id: string; nickname: string }[] };
  assert.equal(listed.passkeys.length, 1);
  assert.equal(listed.passkeys[0]!.credential_id, credentialId);

  // Helper to run an authentication ceremony.
  async function authenticate(signCount: number) {
    const optRes = await call('/api/auth/passkey/authenticate/options', {
      method: 'POST',
      headers: { ...sameOrigin, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(optRes.status, 200);
    const { options: authOpts } = (await optRes.json()) as { options: { challenge: string } };
    const clientDataBytes = encoder.encode(
      JSON.stringify({ type: 'webauthn.get', challenge: authOpts.challenge, origin: ORIGIN }),
    );
    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    const authData = new Uint8Array(32 + 1 + 4);
    authData.set(rpIdHash, 0);
    authData[32] = 0x05; // UP + UV
    new DataView(authData.buffer).setUint32(33, signCount, false);
    const signedInput = new Uint8Array(authData.byteLength + clientDataHash.byteLength);
    signedInput.set(authData, 0);
    signedInput.set(clientDataHash, authData.byteLength);
    const signature = new Uint8Array(
      await crypto.subtle.sign(webAlg as never, kp.privateKey, signedInput),
    );
    return call('/api/auth/passkey/authenticate/verify', {
      method: 'POST',
      headers: { ...sameOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challenge: authOpts.challenge,
        response: {
          id: credentialId,
          rawId: credentialId,
          type: 'public-key',
          response: {
            clientDataJSON: bytesToBase64Url(clientDataBytes),
            authenticatorData: bytesToBase64Url(authData),
            signature: bytesToBase64Url(signature),
          },
        },
      }),
    });
  }

  // 4. Authenticate verify -> sets host-only cs_session with session_mfa_method = 'passkey'
  const authRes = await authenticate(2);
  assert.equal(authRes.status, 200);
  const authBody = (await authRes.json()) as {
    mfa_satisfied: boolean;
    session_mfa_method: string;
    step_up_token?: string;
  };
  assert.equal(authBody.mfa_satisfied, true);
  assert.equal(authBody.session_mfa_method, 'passkey');
  assert.ok(authBody.step_up_token);
  const setCookie = authRes.headers.getSetCookie().find((c) => c.startsWith(`${PQ_SESSION_COOKIE}=`)) ?? '';
  assert.match(setCookie, /HttpOnly/i);
  assert.equal(/Domain=/i.test(setCookie), false);
  const mfaCookie = extractCookieValue(authRes)!;

  // 5. Resulting session passes GET /api/me under REQUIRE_MFA="1".
  assert.equal((await call('/api/me', { headers: { cookie: `${PQ_SESSION_COOKIE}=${mfaCookie}` } })).status, 200);

  // 6. Lockout guard blocks deleting the last strong factor when REQUIRE_MFA="1".
  const delRes = await call(`/api/auth/passkey/${encodeURIComponent(credentialId)}`, {
    method: 'DELETE',
    headers: {
      ...sameOrigin,
      cookie: `${PQ_SESSION_COOKIE}=${mfaCookie}`,
      'X-CS-Step-Up': authBody.step_up_token!,
    },
  });
  assert.equal(delRes.status, 409);

  // 7. Removing member revokes invite -> authenticate returns 403 not_invited and clears session cookie.
  sqlite.prepare('DELETE FROM members WHERE email = ?').run(OWNER);
  const removedRes = await authenticate(3);
  assert.equal(removedRes.status, 403);
  assert.deepEqual(await removedRes.json(), { error: 'not_invited' });
  assert.equal(extractCookieValue(removedRes), null);
});
