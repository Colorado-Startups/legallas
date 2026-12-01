// SPDX-License-Identifier: Apache-2.0
// D1 personal MCP bearer tokens (tokens.ts, migration 0031_personal_mcp.sql) tested against real SQLite D1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { McpEnv, Props } from './contract.ts';
import { convertedAt, stoppedByConversion } from './conversion.ts';
import { testDb } from '../worker/sqlite-d1.ts';
import {
  authenticateMcpToken,
  extractBearerToken,
  handleBearerMcp,
  isPersonalMcpToken,
  listMcpTokens,
  MCP_TOKEN_PREFIX,
  mintMcpToken,
  revokeMcpToken,
  sha256Hex,
} from './tokens.ts';

const OWNER = 'owner@example.test';
const COUNSEL = 'counsel@example.test';
const T0 = new Date('2026-11-30T12:00:00.000Z');

function setup() {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'owner', 'Owner')").run(OWNER);
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'counsel', 'Counsel')").run(COUNSEL);
  return { db, sqlite };
}

test('mintMcpToken stores only a SHA-256 hash and prefix, authenticates live members, and updates last_used_at', async () => {
  const { db, sqlite } = setup();
  const minted = await mintMcpToken(db, { memberEmail: COUNSEL, label: 'Antigravity', clientName: 'Antigravity' }, T0);
  assert.ok(minted.token.startsWith(MCP_TOKEN_PREFIX));
  assert.equal(isPersonalMcpToken(minted.token), true);
  assert.equal(minted.record.tokenPrefix, minted.token.slice(0, 12));
  assert.equal(minted.record.canPropose, false);

  const stored = sqlite.prepare('SELECT token_hash, token_prefix FROM mcp_tokens WHERE id = ?').get(minted.record.id) as { token_hash: string; token_prefix: string };
  assert.equal(stored.token_hash, await sha256Hex(minted.token));
  assert.notEqual(stored.token_hash, minted.token);
  assert.equal(stored.token_prefix, minted.token.slice(0, 12));

  const t1 = new Date('2026-12-01T12:00:00.000Z');
  const auth = await authenticateMcpToken(db, minted.token, t1);
  assert.ok(auth);
  assert.deepEqual(auth.props, {
    email: COUNSEL,
    role: 'counsel',
    clientId: `token:${minted.record.id}`,
    clientName: 'Antigravity',
    reapprovedAt: T0.toISOString(),
  });
  const rows = await listMcpTokens(db, { memberEmail: COUNSEL });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.lastUsedAt, t1.toISOString());
});

test('expired, revoked, unknown-member, and tampered tokens are refused cleanly', async () => {
  const { db, sqlite } = setup();
  const minted = await mintMcpToken(db, { memberEmail: OWNER, label: 'OpenCode', clientName: 'OpenCode', expiresDays: 7 }, T0);
  assert.equal(await authenticateMcpToken(db, `${minted.token}x`, T0), null);
  assert.equal(await authenticateMcpToken(db, minted.token, new Date('2026-12-07T12:00:00.000Z')), null);
  assert.equal(await revokeMcpToken(db, minted.record.id, { actorEmail: COUNSEL }), false, 'counsel cannot revoke owner token');
  assert.equal(await revokeMcpToken(db, minted.record.id, { actorEmail: OWNER, now: new Date('2026-12-01T00:00:00.000Z') }), true);
  assert.equal(await authenticateMcpToken(db, minted.token, new Date('2026-12-01T01:00:00.000Z')), null);

  const second = await mintMcpToken(db, { memberEmail: COUNSEL, label: 'Zed', clientName: 'Zed', canPropose: true }, T0);
  sqlite.prepare('DELETE FROM mcp_tokens WHERE member_email = ?').run(COUNSEL);
  await assert.rejects(
    mintMcpToken(db, { memberEmail: 'stranger@example.test', label: 'X', clientName: 'X' }, T0),
    /unknown_member/,
  );
  assert.equal(await authenticateMcpToken(db, second.token, T0), null);
});

test('handleBearerMcp dispatches lgl_ tokens directly to serveMcp, gates propose, and leaves OAuth requests alone', async () => {
  const { db } = setup();
  const minted = await mintMcpToken(db, { memberEmail: OWNER, label: 'Claude Code', clientName: 'Claude Code', canPropose: true }, T0);
  const seen: Props[] = [];
  const fakeServe = async (_req: Request, _env: McpEnv, props: Props) => {
    seen.push(props);
    return Response.json({ ok: true });
  };
  const envBase = { DB: db } as unknown as McpEnv;

  // Non-lgl bearer token falls through (null) to OAuth library.
  assert.equal(await handleBearerMcp(new Request('https://mcp.example.test/mcp', { method: 'POST', headers: { authorization: 'Bearer oauth-jwt' } }), envBase, fakeServe), null);
  assert.equal(await handleBearerMcp(new Request('https://mcp.example.test/connections', { headers: { authorization: `Bearer ${minted.token}` } }), envBase, fakeServe), null);

  // Bad personal token returns 401 with Bearer challenge and never hits OAuth library.
  const bad = await handleBearerMcp(new Request('https://mcp.example.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${MCP_TOKEN_PREFIX}${'0'.repeat(24)}` } }), envBase, fakeServe);
  assert.equal(bad?.status, 401);
  assert.match(bad?.headers.get('www-authenticate') ?? '', /Bearer error="invalid_token"/);

  // Room without proposals keeps propose off; room with PROPOSALS_ENABLED="1" turns propose on.
  const goodReq = () => new Request('https://mcp.example.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${minted.token}` } });
  assert.equal((await handleBearerMcp(goodReq(), envBase, fakeServe, () => T0))?.status, 200);
  assert.equal((await handleBearerMcp(goodReq(), { ...envBase, PROPOSALS_ENABLED: '1' }, fakeServe, () => T0))?.status, 200);
  assert.equal(seen[0]?.propose, undefined);
  assert.equal(seen[1]?.propose, true);
  assert.equal(extractBearerToken(new Request('https://mcp.example.test/mcp', { headers: { authorization: 'bearer  lgl_abc ' } })), null);
  assert.equal(extractBearerToken(new Request('https://mcp.example.test/mcp', { headers: { authorization: 'bearer lgl_abc' } })), 'lgl_abc');
});

test('personal tokens minted before litigation conversion stop when converted, while post-conversion tokens work', async () => {
  const { db, sqlite } = setup();
  const before = await mintMcpToken(db, { memberEmail: OWNER, label: 'Pre-lit', clientName: 'OpenCode' }, new Date('2026-12-01T00:00:00.000Z'));
  sqlite
    .prepare(
      "INSERT INTO conversions (id, actor, started_at, finished_at, manifest_sha256, documents, comments, invitations, events_before) VALUES ('11111111-1111-4111-8111-111111111111', ?, '2026-12-02T00:00:00.000Z', NULL, ?, 0, 0, 0, 0)",
    )
    .run(OWNER, 'a'.repeat(64));
  const after = await mintMcpToken(db, { memberEmail: OWNER, label: 'Post-lit', clientName: 'Antigravity' }, new Date('2026-12-03T00:00:00.000Z'));
  const at = await convertedAt(db);
  const authBefore = await authenticateMcpToken(db, before.token, new Date('2026-12-03T01:00:00.000Z'));
  const authAfter = await authenticateMcpToken(db, after.token, new Date('2026-12-03T01:00:00.000Z'));
  assert.ok(authBefore && authAfter);
  assert.equal(stoppedByConversion(authBefore.props, at), true);
  assert.equal(stoppedByConversion(authAfter.props, at), false);
});

test('removing a member cascades cleanly to mcp_tokens when SQLite foreign_keys enforcement is enabled', async () => {
  const { db, sqlite } = setup();
  sqlite.exec('PRAGMA foreign_keys = ON');
  const minted = await mintMcpToken(db, { memberEmail: COUNSEL, label: 'Zed', clientName: 'Zed' }, T0);
  sqlite.prepare('DELETE FROM members WHERE email = ?').run(COUNSEL);
  const count = sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_tokens WHERE id = ?').get(minted.record.id) as { n: number };
  assert.equal(count.n, 0);
  assert.equal(await authenticateMcpToken(db, minted.token, T0), null);
});
