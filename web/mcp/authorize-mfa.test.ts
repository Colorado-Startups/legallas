// SPDX-License-Identifier: Apache-2.0
// REQUIRE_MFA on the AI sign-in (/authorize via exchanged MCP handoff cookie): a session without
// MFA proof gets a 403 page linking to /security/ and /logout, and no consent handle is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAuthorize } from './authorize.ts';
import { MCP_ORIGIN, ROOM_ORIGIN } from './contract.ts';
import { CIMD_CLIENT, CLAUDE_REDIRECT, COUNSEL, STRANGER, fakeEnv, fakeOAuth, signedRequest, verifyKeys } from './oauth-fakes.ts';

const deps = { verifyKeys };
const AUTHORIZE = `/authorize?${new URLSearchParams({ response_type: 'code', client_id: CIMD_CLIENT, redirect_uri: CLAUDE_REDIRECT, state: 's1' })}`;

async function signIn(env: Parameters<typeof handleAuthorize>[1], email: string, mfaVerified = false, method = 'GET'): Promise<Request> {
  return signedRequest(
    AUTHORIZE,
    email,
    {
      method,
      ...(method === 'POST' ? { body: new URLSearchParams({ handle: 'h1', decision: 'approve' }) } : {}),
    },
    env,
    { mfaVerified },
  );
}

test('REQUIRE_MFA "1": a session without MFA proof is refused on GET and POST, before any handle', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const oauth = fakeOAuth();
  const env = fakeEnv(oauth, { REQUIRE_MFA: '1' });
  for (const method of ['GET', 'POST'] as const) {
    const response = await handleAuthorize(await signIn(env, COUNSEL, false, method), env, deps);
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

test('REQUIRE_MFA "1": a session with MFA proof reaches the consent page', async () => {
  const oauth = fakeOAuth();
  const env = fakeEnv(oauth, { REQUIRE_MFA: '1' });
  const response = await handleAuthorize(await signIn(env, COUNSEL, true), env, deps);
  assert.equal(response.status, 200);
  assert.ok(oauth.names().includes('beginConsent'));
});

test('REQUIRE_MFA off: a session without MFA proof reaches the consent page', async () => {
  for (const extra of [{}, { REQUIRE_MFA: '0' }]) {
    const oauth = fakeOAuth();
    const env = fakeEnv(oauth, extra);
    assert.equal((await handleAuthorize(await signIn(env, COUNSEL, false), env, deps)).status, 200);
  }
});

test('REQUIRE_MFA "1" never refuses the localhost dev identity', async () => {
  const oauth = fakeOAuth();
  const env = fakeEnv(oauth, { REQUIRE_MFA: '1', ALLOW_DEV_IDENTITY: '1', DEV_IDENTITY_EMAIL: COUNSEL });
  assert.equal((await handleAuthorize(new Request(`http://localhost:8790${AUTHORIZE}`), env, deps)).status, 200);
});

test('REQUIRE_MFA "1": a stranger with MFA proof is still no member', async () => {
  const oauth = fakeOAuth();
  const env = fakeEnv(oauth, { REQUIRE_MFA: '1' });
  const response = await handleAuthorize(await signIn(env, STRANGER, true), env, deps);
  assert.equal(response.status, 403);
  assert.match(await response.text(), /is not a member of the counsel room/);
  assert.equal((await handleAuthorize(new Request(`${MCP_ORIGIN}${AUTHORIZE}`, { method: 'POST' }), env, deps)).status, 403);
});
