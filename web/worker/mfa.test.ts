// SPDX-License-Identifier: Apache-2.0
// REQUIRE_MFA (mfa.ts) on its own and through the room's real PQ gate (room.ts), with real SQLite.
// The AI sign-in's PQ handoff MFA checks live in mcp/authorize-mfa.test.ts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import { verifyRoomIdentity } from './auth.ts';
import type { Env } from './env.ts';
import { lacksSecondFactor, mfaRequired } from './mfa.ts';
import { PQ_SESSION_COOKIE, type SessionMfaMethod } from './pq-auth.ts';
import { handle } from './room.ts';
import { testDb } from './sqlite-d1.ts';

const ROOM = 'https://legallas.example.test';
const OWNER = 'founder@example.test';
const NOW = new Date('2026-12-29T00:00:00.000Z');
const FUTURE = new Date('2026-12-30T00:00:00.000Z').toISOString();

test('REQUIRE_MFA is on only for exactly "1"; any other value is off and logs once', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(mfaRequired({ REQUIRE_MFA: '1' }), true);
  for (const value of [undefined, '0']) assert.equal(mfaRequired({ REQUIRE_MFA: value }), false, String(value));
  assert.equal(warn.mock.callCount(), 0);
  for (const value of ['', 'true', 'yes', ' 1']) assert.equal(mfaRequired({ REQUIRE_MFA: value }), false, String(value));
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [['mfa_setting_invalid']]);
});

test('off, nobody is refused; on, only a session without a second factor', () => {
  assert.equal(lacksSecondFactor({ secondFactor: false }, {}), false);
  assert.equal(lacksSecondFactor({ secondFactor: false }, { REQUIRE_MFA: '1' }), true);
  assert.equal(lacksSecondFactor({ secondFactor: true }, { REQUIRE_MFA: '1' }), false);
  assert.equal(lacksSecondFactor({ secondFactor: null }, { REQUIRE_MFA: '1' }), false);
});

function room(extra: Partial<Env> = {}) {
  const { db, sqlite } = testDb();
  sqlite.exec(`INSERT INTO members (email, role, name) VALUES ('${OWNER}', 'owner', 'Founder');`);
  const env = {
    ASSETS: { fetch: async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`) },
    DB: db,
    EMAIL: { send: async () => undefined },
    ALERTS_ENABLED: '0',
    ...extra,
  } as unknown as Env;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const issueSession = async (email: string, mfaMethod: SessionMfaMethod | null = null) => {
    const id = randomUUID();
    const token = `${randomUUID()}${randomUUID()}`;
    const nowIso = NOW.toISOString();
    sqlite
      .prepare('INSERT OR IGNORE INTO community_members (id, email, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, email, nowIso, nowIso, nowIso);
    const member = sqlite.prepare('SELECT id FROM community_members WHERE email = ?').get(email) as { id: string };
    sqlite
      .prepare(
        'INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at, session_mfa_method, mfa_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(await sha256Hex(token), member.id, nowIso, FUTURE, nowIso, mfaMethod, mfaMethod ? nowIso : null);
    return token;
  };
  const visit = async (path: string, cookie?: string) => {
    const response = await handle(
      new Request(`${ROOM}${path}`, { headers: cookie ? { cookie: `${PQ_SESSION_COOKIE}=${cookie}` } : {} }),
      env,
      ctx,
      { now: () => NOW },
    );
    await Promise.all(pending);
    return response;
  };
  const signIns = () => (sqlite.prepare('SELECT count(*) AS n FROM sign_ins').get() as { n: number }).n;
  return { db, visit, issueSession, signIns };
}

test('REQUIRE_MFA "1": a magic-link-only session gets the add-a-step page, reaches /security/, and logs 0 sign-ins', async () => {
  const { visit, issueSession, signIns } = room({ REQUIRE_MFA: '1' });
  const cookie = await issueSession(OWNER, null);

  const page = await visit('/', cookie);
  assert.equal(page.status, 403);
  const html = await page.text();
  assert.match(html, /Add a second sign-in step\./);
  assert.ok(html.includes('href="/security/"'));
  assert.ok(html.includes('action="/api/auth/logout"'));
  assert.equal(html.includes('asset:/'), false);

  for (const path of ['/api/me', '/_astro/a.js']) {
    const res = await visit(path, cookie);
    assert.equal(res.status, 403, path);
    assert.deepEqual(await res.json(), { error: 'mfa_required' }, path);
  }
  const sec = await visit('/security/', cookie);
  assert.equal(sec.status, 200);
  assert.equal(await sec.text(), 'asset:/security/');
  assert.equal(signIns(), 0);
});

test('REQUIRE_MFA "1": passkey, totp, and recovery_code sessions pass through', async () => {
  const { visit, issueSession, signIns } = room({ REQUIRE_MFA: '1' });
  for (const method of ['passkey', 'totp', 'recovery_code'] as const) {
    const cookie = await issueSession(OWNER, method);
    assert.notEqual((await visit('/', cookie)).status, 403, method);
  }
  assert.equal(signIns(), 1, 'same created_at second for same member_id logs once');
});

test('REQUIRE_MFA off allows a magic-link-only session and never blocks localhost dev identity', async () => {
  for (const extra of [{}, { REQUIRE_MFA: '0' }]) {
    const { visit, issueSession } = room(extra);
    assert.notEqual((await visit('/', await issueSession(OWNER, null))).status, 403);
  }
  const { db } = room({ REQUIRE_MFA: '1' });
  const dev = await verifyRoomIdentity(
    new Request('http://localhost:8789/'),
    { DB: db, ROOMS_ENABLED: '0', REQUIRE_MFA: '1', ALLOW_DEV_IDENTITY: '1', DEV_IDENTITY_EMAIL: OWNER },
    NOW,
  );
  assert.equal(dev.status, 'authenticated');
});

test('a signed-in stranger is refused as not_invited even with REQUIRE_MFA "1"', async () => {
  const { visit, issueSession } = room({ REQUIRE_MFA: '1' });
  const res = await visit('/', await issueSession('stranger@example.test', null));
  assert.equal(res.status, 403);
  assert.match(await res.text(), /This room is private\./);
});
