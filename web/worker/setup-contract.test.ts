// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMcpHealthPayload,
  buildWebHealthPayload,
  hasValidVerifyKeys,
  healthResponse,
  LEGALLAS_SETUP_SCHEMA,
  OAUTH_ENV_CONTRACT,
  PQ_SECRET_SCHEMA,
} from './setup-contract.ts';
import { handle } from './room.ts';
import type { Env } from './env.ts';

const HOST = 'https://room.example.com';
const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;

test('buildWebHealthPayload reports readiness booleans without leaking secret values', () => {
  const payload = buildWebHealthPayload({
    PQ_SIGNING_SEED_V2: 'secret-sign-value',
    PQ_KEM_PRIVATE_SEED_V1: 'secret-kem-value',
    PASSWORD_PEPPER: 'secret-pepper-value',
    PQ_VERIFY_KEYS_V2: '{"keys":[{"kid":"k1","x":"abc"}]}',
    RESEND_API_KEY: 're_secret_value',
    REQUIRE_MFA: '1',
    ROOMS_ENABLED: '1',
    OAUTH_STATE_SECRET: 'state-secret-value',
    GOOGLE_OAUTH_CLIENT_ID: 'google-id',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-secret',
    GITHUB_OAUTH_CLIENT_ID: 'incomplete-github',
  });
  const text = JSON.stringify(payload);
  assert.equal(payload.schema, LEGALLAS_SETUP_SCHEMA);
  assert.equal(payload.auth.signing_ready, true);
  assert.equal(payload.auth.kem_ready, true);
  assert.equal(payload.auth.pepper_ready, true);
  assert.equal(payload.auth.verify_keys_ready, true);
  assert.equal(payload.auth.magic_link_ready, true);
  assert.equal(payload.auth.mfa_required, true);
  assert.deepEqual(payload.auth.oauth_providers, ['google']);
  assert.equal(payload.rooms_enabled, true);
  for (const leaked of ['secret-sign-value', 'secret-kem-value', 'secret-pepper-value', 're_secret_value', 'state-secret-value', 'google-secret']) {
    assert.equal(text.includes(leaked), false, leaked);
  }
});

test('hasValidVerifyKeys rejects empty or malformed keyrings and accepts usable JWKS/compact keys', () => {
  for (const bad of [undefined, '', '   ', '{"keys":[]}', '{bad', 'k1:', ':abc', 'k1:abc:def']) {
    assert.equal(hasValidVerifyKeys(bad), false, String(bad));
  }
  assert.equal(hasValidVerifyKeys('{"keys":[{"kid":"k1","x":"abc"}]}'), true);
  assert.equal(hasValidVerifyKeys('k1:abc_def-1'), true);
  assert.equal(buildMcpHealthPayload({ PQ_VERIFY_KEYS_V2: '{"keys":[]}' }).auth.verify_keys_ready, false);
});

test('buildMcpHealthPayload reports verify key readiness only', () => {
  const payload = buildMcpHealthPayload({ PQ_VERIFY_KEYS_V2: '{"keys":[{"kid":"k1","x":"abc"}]}', REQUIRE_MFA: '0' });
  assert.deepEqual(payload, {
    ok: true,
    service: 'legallas-mcp',
    schema: LEGALLAS_SETUP_SCHEMA,
    auth: { mode: 'pq-handoff', verify_keys_ready: true, mfa_required: false },
  });
});

test('GET and HEAD /health bypass auth on room.ts with security headers; POST returns 405', async () => {
  const env = {
    PQ_SIGNING_SEED_V2: 'seed',
    REQUIRE_MFA: '1',
    ROOMS_ENABLED: '1',
    ASSETS: { fetch: async () => new Response('nope', { status: 404 }) },
  } as unknown as Env;

  const getRes = await handle(new Request(`${HOST}/health`), env, ctx);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(getRes.headers.get('X-Content-Type-Options'), 'nosniff');
  const body = (await getRes.json()) as { ok: boolean; service: string; auth: { signing_ready: boolean; mfa_required: boolean } };
  assert.equal(body.ok, true);
  assert.equal(body.service, 'legallas-web');
  assert.equal(body.auth.signing_ready, true);
  assert.equal(body.auth.mfa_required, true);

  const headRes = await handle(new Request(`${HOST}/health`, { method: 'HEAD' }), env, ctx);
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');

  const postRes = await handle(new Request(`${HOST}/health`, { method: 'POST' }), env, ctx);
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('Allow'), 'GET, HEAD');

  const direct = healthResponse(new Request(`${HOST}/health`, { method: 'DELETE' }), buildMcpHealthPayload({}));
  assert.equal(direct.status, 405);
});

test('PQ_SECRET_SCHEMA and OAUTH_ENV_CONTRACT match CK-8 least-privilege contract', () => {
  assert.deepEqual(PQ_SECRET_SCHEMA.map((s) => s.name), [
    'PQ_SIGNING_SEED_V2',
    'PQ_KEM_PRIVATE_SEED_V1',
    'PASSWORD_PEPPER',
    'PQ_VERIFY_KEYS_V2',
  ]);
  assert.deepEqual(OAUTH_ENV_CONTRACT.providers.map((p) => p.provider), [
    'google',
    'microsoft',
    'apple',
    'github',
    'linkedin',
  ]);
});
