// SPDX-License-Identifier: Apache-2.0
// REQUIRE_MFA on the AI sign-in (/authorize via ML-DSA-65 handoff assertions): a handoff without
// `mfa:verified` scope gets a 403 page linking to /security/ and /logout, and no consent handle is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VERIFIED_SESSION_HEADER } from '@colorado-startups/post-quantum-encrypted-logins/federation';
import { handleAuthorize } from './authorize.ts';
import { MCP_ORIGIN, ROOM_ORIGIN } from './contract.ts';
import { CIMD_CLIENT, CLAUDE_REDIRECT, COUNSEL, STRANGER, fakeEnv, fakeOAuth, handoffToken, verifyKeys } from './oauth-fakes.ts';

const deps = { verifyKeys };
const AUTHORIZE = `/authorize?${new URLSearchParams({ response_type: 'code', client_id: CIMD_CLIENT, redirect_uri: CLAUDE_REDIRECT, state: 's1' })}`;

async function signIn(email: string, mfaVerified = false, method = 'GET'): Promise<Request> {
  const token = await handoffToken(email, { mfaVerified });
  return new Request(new URL(AUTHORIZE, MCP_ORIGIN), {
    method,
    headers: { [VERIFIED_SESSION_HEADER]: token },
    ...(method === 'POST' ? { body: new URLSearchParams({ handle: 'h1', decision: 'approve' }) } : {}),
  });
}

test('REQUIRE_MFA "1": a handoff without mfa:verified is refused on GET and POST, before any handle', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const oauth = fakeOAuth();
  const env = fakeEnv(oauth, { REQUIRE_MFA: '1' });
  for (const method of ['GET', 'POST'] as const) {
    const response = await handleAuthorize(await signIn(COUNSEL, false, method), env, deps);
    assert.equal(response.status, 403, method);
    const html = await response.text();
    assert.match(html, /Add a second sign-in step/);
    assert.ok(html.includes(`href="${ROOM_ORIGIN}/security/"`), 'links to self-hosted /security/');
    assert.ok(html.includes(`href="${ROOM_ORIGIN}/logout"`), 'links to self-hosted /logout');
    assert.equal(html.includes('/AddMfaDevice'), false);
    assert.equal(html.includes('/cdn-cgi/access/logout'), false);
  }
  assert.deepEqual(oauth.names(), []);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
    ['mcp_access_refused', 'second_factor'],
    ['mcp_access_refused', 'second_factor'],
  ]);
});

test('REQUIRE_MFA "1": a handoff with mfa:verified reaches the consent page', async () => {
  const oauth = fakeOAuth();
  const response = await handleAuthorize(await signIn(COUNSEL, true), fakeEnv(oauth, { REQUIRE_MFA: '1' }), deps);
  assert.equal(response.status, 200);
  assert.ok(oauth.names().includes('beginConsent'));
});

test('REQUIRE_MFA off: a handoff without mfa:verified reaches the consent page', async () => {
  for (const extra of [{}, { REQUIRE_MFA: '0' }]) {
    const oauth = fakeOAuth();
    assert.equal((await handleAuthorize(await signIn(COUNSEL, false), fakeEnv(oauth, extra), deps)).status, 200);
  }
});

test('REQUIRE_MFA "1" never refuses the localhost dev identity', async () => {
  const oauth = fakeOAuth();
  const env = fakeEnv(oauth, { REQUIRE_MFA: '1', ALLOW_DEV_IDENTITY: '1', DEV_IDENTITY_EMAIL: COUNSEL });
  assert.equal((await handleAuthorize(new Request(`http://localhost:8790${AUTHORIZE}`), env, deps)).status, 200);
});

test('REQUIRE_MFA "1": a stranger with mfa:verified is still no member', async () => {
  const oauth = fakeOAuth();
  const response = await handleAuthorize(await signIn(STRANGER, true), fakeEnv(oauth, { REQUIRE_MFA: '1' }), deps);
  assert.equal(response.status, 403);
  assert.match(await response.text(), /is not a member of the counsel room/);
});
