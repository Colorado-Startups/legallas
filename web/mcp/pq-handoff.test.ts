// SPDX-License-Identifier: Apache-2.0
// End-to-end tests for the PQ-Auth-3 room-to-MCP ML-DSA-65 handoff:
// legallas-web GET /api/auth/mcp-handoff -> legallas-mcp POST /handoff -> __Host- cookie -> /authorize,
// plus single-use jti replay refusal, instant session revocation, key-format parsing, and return_to guards.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import {
  exportMlDsa65PublicKey,
  generateMlDsa65KeyPair,
} from '@colorado-startups/post-quantum-encrypted-logins/core';
import { handleAuthorize } from './authorize.ts';
import { MCP_ORIGIN, ROOM_ORIGIN } from './contract.ts';
import { route } from './oauth.ts';
import {
  CIMD_CLIENT,
  CLAUDE_REDIRECT,
  COUNSEL,
  STRANGER,
  TEST_PQ_KID,
  fakeOAuth,
  handoffToken,
  testSigningSeed,
  verifyKeys,
  verifyKeysJson,
} from './oauth-fakes.ts';
import { handleHandoff, MCP_AUTH_COOKIE, MCP_HANDOFF_GET_MIN_REMAINING_SECONDS, MCP_HANDOFF_SESSION_TTL_SECONDS, parseMcpVerifyKeys } from './pq-handoff.ts';
import type { Env } from '../worker/env.ts';
import { PQ_SESSION_COOKIE, revokeMemberPqSessions, type SessionMfaMethod } from '../worker/pq-auth.ts';
import { handle as handleWeb } from '../worker/room.ts';
import { testDb } from '../worker/sqlite-d1.ts';

const AUTHORIZE = `/authorize?${new URLSearchParams({ response_type: 'code', client_id: CIMD_CLIENT, redirect_uri: CLAUDE_REDIRECT, state: 's1' })}`;

async function sharedRoom(overrides: { web?: Record<string, unknown>; mcp?: Record<string, unknown> } = {}) {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'counsel', 'Counsel')").run(COUNSEL);
  const now = new Date();
  const futureIso = new Date(now.getTime() + 86_400_000).toISOString();
  const oauth = fakeOAuth();
  const webEnv = {
    DB: db,
    ASSETS: { fetch: async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`) },
    EMAIL: { send: async () => undefined },
    ALERTS_ENABLED: '0',
    ROOMS_ENABLED: '0',
    REQUIRE_MFA: '0',
    PQ_SIGNING_SEED_V2: testSigningSeed,
    PQ_SIGNING_KID: TEST_PQ_KID,
    ...overrides.web,
  } as unknown as Env;
  const mcpEnv = {
    DB: db,
    PQ_VERIFY_KEYS_V2: verifyKeysJson,
    ALERTS_ENABLED: '0',
    REQUIRE_MFA: '0',
    OAUTH_PROVIDER: oauth.helpers,
    OAUTH_KV: oauth.kv.namespace,
    ...overrides.mcp,
  } as unknown as Parameters<typeof route>[1];
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

  const issueWebSession = async (email: string, mfaMethod: SessionMfaMethod | null = 'passkey') => {
    const nowIso = now.toISOString();
    const memberId = randomUUID();
    sqlite
      .prepare('INSERT OR IGNORE INTO community_members (id, email, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(memberId, email, nowIso, nowIso, nowIso);
    const row = sqlite.prepare('SELECT id FROM community_members WHERE email = ?').get(email) as { id: string };
    const raw = `${randomUUID()}${randomUUID()}`;
    const tokenHash = await sha256Hex(raw);
    sqlite
      .prepare(
        'INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at, session_mfa_method, mfa_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(tokenHash, row.id, nowIso, futureIso, nowIso, mfaMethod, mfaMethod ? nowIso : null);
    return { memberId: row.id, tokenHash, cookie: `${PQ_SESSION_COOKIE}=${raw}` };
  };

  return { db, sqlite, oauth, webEnv, mcpEnv, ctx, now, issueWebSession };
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
};

function extractHidden(html: string, name: string): string {
  const re = new RegExp(`name="${name}" value="([^"]+)"`);
  const match = re.exec(html);
  assert.ok(match, `missing hidden input ${name}`);
  return match[1]!.replace(/&(?:amp|quot|#39|lt|gt);/g, (entity) => HTML_ENTITIES[entity] ?? entity);
}

function extractSetCookie(res: Response, name: string): string | null {
  for (const header of res.headers.getSetCookie()) {
    const first = header.split(';', 1)[0]?.trim() ?? '';
    if (first.startsWith(`${name}=`)) return first;
  }
  return null;
}

test('full cross-worker handoff: web issues ML-DSA-65 form -> mcp POST /handoff -> cookie -> /authorize consent', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { db, oauth, webEnv, mcpEnv, ctx, now, issueWebSession } = await sharedRoom({
    web: { REQUIRE_MFA: '1' },
    mcp: { REQUIRE_MFA: '1' },
  });
  const session = await issueWebSession(COUNSEL, 'passkey');

  // 1. legallas-web GET /api/auth/mcp-handoff issues auto-submitting form with scoped CSP and Referrer-Policy.
  const webRes = await handleWeb(
    new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encodeURIComponent(AUTHORIZE)}`, {
      headers: { cookie: session.cookie },
    }),
    webEnv,
    ctx,
    { now: () => now },
  );
  assert.equal(webRes.status, 200);
  assert.equal(webRes.headers.get('referrer-policy'), 'strict-origin');
  assert.ok((webRes.headers.get('content-security-policy') ?? '').includes(`form-action ${MCP_ORIGIN}`));
  const html = await webRes.text();
  assert.ok(html.includes(`action="${MCP_ORIGIN}/handoff"`));
  const assertion = extractHidden(html, 'assertion');
  const returnTo = extractHidden(html, 'return_to');
  assert.equal(returnTo, AUTHORIZE);

  // 2. legallas-mcp POST /handoff verifies Origin + ML-DSA-65 assertion, sets __Host- cookie, redirects to /authorize.
  const handoffBody = new URLSearchParams({ assertion, return_to: returnTo });
  const handoffRes = await route(
    new Request(`${MCP_ORIGIN}/handoff`, { method: 'POST', headers: { origin: ROOM_ORIGIN }, body: handoffBody }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(handoffRes.status, 303);
  assert.equal(handoffRes.headers.get('location'), AUTHORIZE);
  const mcpCookie = extractSetCookie(handoffRes, MCP_AUTH_COOKIE);
  assert.ok(mcpCookie, 'sets __Host- MCP auth cookie');

  // 3. Replaying the same assertion (jti) is rejected with 403.
  const replayRes = await handleHandoff(
    new Request(`${MCP_ORIGIN}/handoff`, { method: 'POST', headers: { origin: ROOM_ORIGIN }, body: handoffBody }),
    mcpEnv,
    { verifyKeys, now },
  );
  assert.equal(replayRes.status, 403);

  // 3b. Direct X-CS-Verified-Session header on gated routes is ignored/rejected (cannot bypass jti or revocation).
  const directHeaderRes = await handleAuthorize(
    new Request(`${MCP_ORIGIN}${AUTHORIZE}`, { headers: { 'X-CS-Verified-Session': assertion } }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(directHeaderRes.status, 302);
  const directHeaderPost = await handleAuthorize(
    new Request(`${MCP_ORIGIN}/authorize`, {
      method: 'POST',
      headers: { 'X-CS-Verified-Session': assertion },
      body: new URLSearchParams({ handle: 'h1', decision: 'approve' }),
    }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(directHeaderPost.status, 403);

  // 4. Subsequent GET /authorize and POST /authorize succeed with the exchanged cookie.
  const shown = await handleAuthorize(
    new Request(`${MCP_ORIGIN}${AUTHORIZE}`, { headers: { cookie: mcpCookie } }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(shown.status, 200);
  assert.ok(oauth.names().includes('beginConsent'));

  const approved = await handleAuthorize(
    new Request(`${MCP_ORIGIN}/authorize`, {
      method: 'POST',
      headers: { cookie: mcpCookie },
      body: new URLSearchParams({ handle: 'h1', decision: 'approve' }),
    }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(approved.status, 302);
  assert.ok(oauth.names().includes('completeAuthorization'));

  // 5. Instant revocation: revoking D1 member_sessions invalidates the active MCP auth cookie immediately.
  await revokeMemberPqSessions(db, COUNSEL);
  const afterRevokeGet = await handleAuthorize(
    new Request(`${MCP_ORIGIN}${AUTHORIZE}`, { headers: { cookie: mcpCookie } }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(afterRevokeGet.status, 302);
  assert.match(afterRevokeGet.headers.get('set-cookie') ?? '', /Max-Age=0/);

  const afterRevokePost = await handleAuthorize(
    new Request(`${MCP_ORIGIN}/authorize`, {
      method: 'POST',
      headers: { cookie: mcpCookie },
      body: new URLSearchParams({ handle: 'h1', decision: 'approve' }),
    }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(afterRevokePost.status, 403);
  assert.match(afterRevokePost.headers.get('set-cookie') ?? '', /Max-Age=0/);
});

test('GET /api/auth/mcp-handoff enforces auth, invite-only, MFA, and safe return_to', async () => {
  const { webEnv, ctx, now, issueWebSession } = await sharedRoom({ web: { REQUIRE_MFA: '1' } });
  const encoded = encodeURIComponent(AUTHORIZE);

  // Unauthenticated redirects to /login/?next=...
  const unauth = await handleWeb(
    new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encoded}`),
    webEnv,
    ctx,
    { now: () => now },
  );
  assert.equal(unauth.status, 302);
  assert.match(unauth.headers.get('location') ?? '', /^\/login\/\?next=/);

  // Non-invited session gets 403 with same-origin Referrer-Policy for logout form.
  const stranger = await issueWebSession(STRANGER, 'passkey');
  const denied = await handleWeb(
    new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encoded}`, { headers: { cookie: stranger.cookie } }),
    webEnv,
    ctx,
    { now: () => now },
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('referrer-policy'), 'same-origin');

  // Pre-MFA session redirects to /login/?mfa=required&next=...
  const preMfa = await issueWebSession(COUNSEL, null);
  const mfaRedirect = await handleWeb(
    new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encoded}`, { headers: { cookie: preMfa.cookie } }),
    webEnv,
    ctx,
    { now: () => now },
  );
  assert.equal(mfaRedirect.status, 302);
  assert.match(mfaRedirect.headers.get('location') ?? '', /^\/login\/\?mfa=required&next=/);

  // Open-redirect or non-gated return_to is rejected with 400.
  for (const bad of ['https://evil.example/authorize', '//evil.example/authorize', '/mcp', '/connect']) {
    const res = await handleWeb(
      new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encodeURIComponent(bad)}`, {
        headers: { cookie: preMfa.cookie },
      }),
      webEnv,
      ctx,
      { now: () => now },
    );
    assert.equal(res.status, 400, bad);
  }
});

test('POST /handoff rejects missing/wrong Origin, open redirects, non-POST methods, and missing active session', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { mcpEnv, now } = await sharedRoom();

  const getRes = await handleHandoff(new Request(`${MCP_ORIGIN}/handoff`, { method: 'GET' }), mcpEnv, { verifyKeys, now });
  assert.equal(getRes.status, 405);

  const valid = await handoffToken(COUNSEL, { mfaVerified: true, sessionTokenHash: 'a'.repeat(64) });
  for (const origin of [null, 'https://evil.example', MCP_ORIGIN]) {
    const headers: Record<string, string> = origin ? { origin } : {};
    const badOrigin = await handleHandoff(
      new Request(`${MCP_ORIGIN}/handoff`, { method: 'POST', headers, body: new URLSearchParams({ assertion: valid, return_to: '/connections' }) }),
      mcpEnv,
      { verifyKeys, now },
    );
    assert.equal(badOrigin.status, 403, String(origin));
  }

  const badDest = await handleHandoff(
    new Request(`${MCP_ORIGIN}/handoff`, { method: 'POST', headers: { origin: ROOM_ORIGIN }, body: new URLSearchParams({ assertion: valid, return_to: 'https://evil.example/cb' }) }),
    mcpEnv,
    { verifyKeys, now },
  );
  assert.equal(badDest.status, 400);

  // Valid assertion for a member with no active D1 session row fails closed with 403.
  const noSession = await handleHandoff(
    new Request(`${MCP_ORIGIN}/handoff`, { method: 'POST', headers: { origin: ROOM_ORIGIN }, body: new URLSearchParams({ assertion: valid, return_to: '/connections' }) }),
    mcpEnv,
    { verifyKeys, now },
  );
  assert.equal(noSession.status, 403);
});

test('single-device logout revokes only that device MCP cookie even when another session stays active', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { sqlite, webEnv, mcpEnv, ctx, now, issueWebSession } = await sharedRoom({
    web: { REQUIRE_MFA: '1' },
    mcp: { REQUIRE_MFA: '1' },
  });
  const deviceA = await issueWebSession(COUNSEL, 'passkey');
  const deviceB = await issueWebSession(COUNSEL, 'passkey');
  assert.notEqual(deviceA.tokenHash, deviceB.tokenHash);

  const webRes = await handleWeb(
    new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encodeURIComponent(AUTHORIZE)}`, {
      headers: { cookie: deviceA.cookie },
    }),
    webEnv,
    ctx,
    { now: () => now },
  );
  const html = await webRes.text();
  const handoffRes = await handleHandoff(
    new Request(`${MCP_ORIGIN}/handoff`, {
      method: 'POST',
      headers: { origin: ROOM_ORIGIN },
      body: new URLSearchParams({ assertion: extractHidden(html, 'assertion'), return_to: extractHidden(html, 'return_to') }),
    }),
    mcpEnv,
    { verifyKeys, now },
  );
  assert.equal(handoffRes.status, 303);
  const cookieA = extractSetCookie(handoffRes, MCP_AUTH_COOKIE);
  assert.ok(cookieA);

  // Logout device A only; device B remains active.
  sqlite.prepare('DELETE FROM member_sessions WHERE token_hash = ?').run(deviceA.tokenHash);

  const getRes = await handleAuthorize(
    new Request(`${MCP_ORIGIN}${AUTHORIZE}`, { headers: { cookie: cookieA } }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(getRes.status, 302);
  assert.match(getRes.headers.get('set-cookie') ?? '', /Max-Age=0/);

  const postRes = await handleAuthorize(
    new Request(`${MCP_ORIGIN}/authorize`, {
      method: 'POST',
      headers: { cookie: cookieA },
      body: new URLSearchParams({ handle: 'h1', decision: 'approve' }),
    }),
    mcpEnv,
    { verifyKeys, now: () => now },
  );
  assert.equal(postRes.status, 403);
  assert.match(postRes.headers.get('set-cookie') ?? '', /Max-Age=0/);
});

test('concurrent POST /handoff replay allows at most one exchange atomically via D1', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { webEnv, mcpEnv, ctx, now, issueWebSession } = await sharedRoom();
  const session = await issueWebSession(COUNSEL, 'passkey');
  const webRes = await handleWeb(
    new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encodeURIComponent(AUTHORIZE)}`, {
      headers: { cookie: session.cookie },
    }),
    webEnv,
    ctx,
    { now: () => now },
  );
  const html = await webRes.text();
  const body = new URLSearchParams({ assertion: extractHidden(html, 'assertion'), return_to: extractHidden(html, 'return_to') });
  const makeReq = () =>
    new Request(`${MCP_ORIGIN}/handoff`, { method: 'POST', headers: { origin: ROOM_ORIGIN }, body });

  const [r1, r2] = await Promise.all([
    handleHandoff(makeReq(), mcpEnv, { verifyKeys, now }),
    handleHandoff(makeReq(), mcpEnv, { verifyKeys, now }),
  ]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [303, 403]);
});

test('near-expiry MCP cookie refreshes on GET while remaining valid for POST until expiry', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { webEnv, mcpEnv, ctx, now, issueWebSession } = await sharedRoom();
  const session = await issueWebSession(COUNSEL, 'passkey');
  const webRes = await handleWeb(
    new Request(`${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encodeURIComponent(AUTHORIZE)}`, {
      headers: { cookie: session.cookie },
    }),
    webEnv,
    ctx,
    { now: () => now },
  );
  const html = await webRes.text();
  const handoffRes = await handleHandoff(
    new Request(`${MCP_ORIGIN}/handoff`, {
      method: 'POST',
      headers: { origin: ROOM_ORIGIN },
      body: new URLSearchParams({ assertion: extractHidden(html, 'assertion'), return_to: extractHidden(html, 'return_to') }),
    }),
    mcpEnv,
    { verifyKeys, now },
  );
  const mcpCookie = extractSetCookie(handoffRes, MCP_AUTH_COOKIE)!;

  // Advance clock so less than MCP_HANDOFF_GET_MIN_REMAINING_SECONDS remains.
  const nearExpiry = new Date(now.getTime() + (MCP_HANDOFF_SESSION_TTL_SECONDS - MCP_HANDOFF_GET_MIN_REMAINING_SECONDS + 10) * 1000);
  const getNearExpiry = await handleAuthorize(
    new Request(`${MCP_ORIGIN}${AUTHORIZE}`, { headers: { cookie: mcpCookie } }),
    mcpEnv,
    { verifyKeys, now: () => nearExpiry },
  );
  assert.equal(getNearExpiry.status, 302);
  assert.match(getNearExpiry.headers.get('set-cookie') ?? '', /Max-Age=0/);

  // POST still succeeds while the cookie itself is unexpired.
  const postNearExpiry = await handleAuthorize(
    new Request(`${MCP_ORIGIN}/authorize`, {
      method: 'POST',
      headers: { cookie: mcpCookie },
      body: new URLSearchParams({ handle: 'h1', decision: 'deny' }),
    }),
    mcpEnv,
    { verifyKeys, now: () => nearExpiry },
  );
  assert.equal(postNearExpiry.status, 400); // passed auth gate, handle missing (not 403)

  // Past expiry, POST fails closed with 403.
  const expired = new Date(now.getTime() + (MCP_HANDOFF_SESSION_TTL_SECONDS + 5) * 1000);
  const postExpired = await handleAuthorize(
    new Request(`${MCP_ORIGIN}/authorize`, {
      method: 'POST',
      headers: { cookie: mcpCookie },
      body: new URLSearchParams({ handle: 'h1', decision: 'approve' }),
    }),
    mcpEnv,
    { verifyKeys, now: () => expired },
  );
  assert.equal(postExpired.status, 403);
});

test('parseMcpVerifyKeys supports JWKS JSON and kid:base64url rotation format, fails closed otherwise', async () => {
  const fromJwks = await parseMcpVerifyKeys(verifyKeysJson);
  assert.equal(fromJwks.length, 1);
  assert.equal(fromJwks[0]?.kid, TEST_PQ_KID);

  const second = await generateMlDsa65KeyPair(true);
  const pub1 = await exportMlDsa65PublicKey(verifyKeys[0]!.publicKey);
  const pub2 = await exportMlDsa65PublicKey(second.publicKey);
  const fromList = await parseMcpVerifyKeys(`${TEST_PQ_KID}:${pub1},rotated-v2:${pub2}`);
  assert.deepEqual(fromList.map((k) => k.kid), [TEST_PQ_KID, 'rotated-v2']);

  for (const bad of [undefined, '', '   ', '{bad', '{"keys":[]}', 'bad-entry', 'bad kid:abc', `${TEST_PQ_KID}:not-a-valid-key`]) {
    assert.deepEqual(await parseMcpVerifyKeys(bad), [], String(bad));
  }
});
