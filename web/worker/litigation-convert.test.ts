// SPDX-License-Identifier: Apache-2.0
// Fictional Doe v. Harbor Labs, with every migration on real SQLite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifestHash, type ManifestRow } from '../scripts/litigation.ts';
import { addRoom, COUNSEL, DOC, invite, IVY, OTTO, OWNER, ROOM_A, roomsDb } from './rooms-fixtures.ts';
import { CONFIRM_PHRASE, convertToLitigationRoom, decideDirector, LitigationError, manifestHashWeb, nameDirector, readLitigationStatus } from './litigation-convert.ts';
import type { RequestContext, Role } from './env.ts';

const NOW = new Date('2026-11-06T12:00:00.000Z');
const MATTER = 'eeeeeeee-0000-4000-8000-00000000000e';
async function route(db: D1Database, role: Role, path: string, payload?: object, contentType: string | null = 'application/json') {
  const url = new URL(`http://localhost:8789${path}`);
  const request = new Request(url, payload ? { method: 'POST', body: JSON.stringify(payload), headers: contentType ? { 'Content-Type': contentType } : {} } : undefined);
  if (payload && contentType === null) request.headers.delete('Content-Type');
  const c = { env: { DB: db }, member: { email: role === 'owner' ? OWNER : COUNSEL, role, name: null }, url, request } as RequestContext;
  const { routes } = await import('./routes/litigation.ts');
  return routes.find((r) => r.path === path && r.method === (payload ? 'POST' : 'GET'))!.handler(c);
}

test('Web Crypto manifest matches the CLI byte for byte, including removed and null rows', async () => {
  const rows: ManifestRow[] = [
    { id: 'doe-1', control_seq: 1, sha256: null, etag: 'hello', size: 18, source: 'mirror', removed_at: null },
    { id: 'doe-2', control_seq: null, sha256: 'a'.repeat(64), etag: null, size: 0, source: 'counsel', removed_at: NOW.toISOString() },
  ];
  assert.equal(await manifestHashWeb([]), manifestHash([]));
  assert.equal(await manifestHashWeb(rows), manifestHash(rows));
});

test('only counsel decides, once, before conversion on real SQLite', async () => {
  const { db, sqlite } = roomsDb();
  await nameDirector(db, OWNER, IVY.toUpperCase());
  assert.equal((await readLitigationStatus(db)).unresolvedDirectors[0], IVY);
  await assert.rejects(convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW), (e: unknown) => e instanceof LitigationError && e.code === 'unresolved_directors' && e.status === 409 && e.emails?.[0] === IVY);
  await assert.rejects(decideDirector(db, COUNSEL, IVY, 'invalid' as 'keep', NOW), (e: unknown) => e instanceof LitigationError && e.status === 400);
  await assert.rejects(decideDirector(db, COUNSEL, OTTO, 'keep', NOW), (e: unknown) => e instanceof LitigationError && e.status === 409);
  await assert.rejects(decideDirector(db, OWNER, IVY, 'keep', NOW), /only a lawyer/);
  await decideDirector(db, COUNSEL, IVY, 'keep', NOW);
  await assert.rejects(decideDirector(db, COUNSEL, IVY, 'remove', NOW), (e: unknown) => e instanceof LitigationError && e.status === 409);
  assert.throws(() => sqlite.prepare("UPDATE directors SET decision = 'remove' WHERE email = ?1").run(IVY), /recorded once/);
});

test('atomic conversion seals manifest, preserves kept directors and ends only other deal invites', async () => {
  const { db, sqlite } = roomsDb();
  addRoom(sqlite, MATTER, 'Harbor dispute', ['Deals/Harbor Seed'], 'matter');
  const kept = sqlite.prepare('SELECT id FROM room_members WHERE email = ?1 ORDER BY id').all(IVY).map((r) => r.id);
  const ended = sqlite.prepare('SELECT id FROM room_members WHERE email != ?1 ORDER BY id').all(IVY).map((r) => r.id);
  const matter = invite(sqlite, { room: MATTER, email: 'outside@firm.example', role: 'counsel' });
  await nameDirector(db, OWNER, IVY);
  await decideDirector(db, COUNSEL, IVY, 'keep', NOW);
  await nameDirector(db, OWNER, 'remove@fund.example');
  await decideDirector(db, COUNSEL, 'remove@fund.example', 'remove', NOW);
  const remove = invite(sqlite, { room: ROOM_A, email: 'remove@fund.example' });
  sqlite.prepare('INSERT INTO legal_holds (started_at, started_by, case_number) VALUES (?1, ?2, ?3)').run(NOW.toISOString(), OWNER, 'DOE-2026');
  sqlite.prepare('INSERT INTO hold_custodians (hold_id, email, added_by, added_at, acknowledged_at) VALUES (1, ?1, ?2, ?3, ?4)').run(COUNSEL, OWNER, NOW.toISOString(), NOW.toISOString());
  const before = await readLitigationStatus(db);
  assert.deepEqual(before.hold, { active: true, caseNumber: 'DOE-2026', custodians: 1, acknowledged: 1 });
  assert.equal(before.impact.investorInvitesToEnd, 3);
  assert.equal(before.impact.matterRooms, 1);
  await assert.rejects(convertToLitigationRoom(db, OWNER, 'wrong', NOW), (e: unknown) => e instanceof LitigationError && e.status === 400);
  const done = await convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW);
  assert.equal(done.converted, true);
  assert.equal(done.conversion!.investors_out, 3);
  assert.ok(done.conversion!.events_after! >= done.conversion!.events_before + 3);
  assert.equal(done.impact.investorInvitesToEnd, 0);
  assert.equal(done.conversion!.documents, Object.keys(DOC).length);
  const manifest = sqlite.prepare('SELECT id, control_seq, sha256, etag, size, source, removed_at FROM documents ORDER BY control_seq, id').all() as unknown as ManifestRow[];
  assert.equal(done.conversion!.manifest_sha256, manifestHash(manifest));
  assert.deepEqual(sqlite.prepare('SELECT id FROM room_members WHERE revoked_at IS NOT NULL ORDER BY id').all().map((r) => r.id), [...ended, remove].sort());
  assert.deepEqual(sqlite.prepare('SELECT id FROM room_members WHERE revoked_at IS NULL ORDER BY id').all().map((r) => r.id), [...kept, matter].sort());
  assert.deepEqual(sqlite.prepare('SELECT actor, action, grant_id, detail_code FROM access_events ORDER BY grant_id').all().map((r) => ({ ...r })),
    [...ended, remove].sort().map((id) => ({ actor: OWNER, action: 'grant_revoked', grant_id: id, detail_code: 'litigation_conversion' })));

  await assert.rejects(convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW), (e: unknown) => e instanceof LitigationError && e.code === 'already_converted');
});

// The route needs the installed Worker dependencies; the SQLite conversion tests above need none.
test('API permissions and structured status', async (t) => {
  try { await import('./routes/litigation.ts'); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND') return t.skip('Worker npm packages run in CI');
    throw error;
  }
  const { db } = roomsDb();
  for (const [role, path, payload] of [
    ['owner', '/api/litigation/directors', { email: IVY }],
    ['counsel', '/api/litigation/directors/decide', { email: IVY, decision: 'keep' }],
    ['owner', '/api/litigation/convert', { confirm: CONFIRM_PHRASE }],
  ] as const) {
    const missing = await route(db, role, path, payload, null);
    assert.equal(missing.status, 415, path);
    assert.deepEqual(await missing.json(), { error: 'unsupported_media_type' }, path);
  }
  assert.equal((await route(db, 'counsel', '/api/litigation/directors', { email: IVY })).status, 403);
  assert.equal((await route(db, 'owner', '/api/litigation/directors/decide', { email: IVY, decision: 'keep' })).status, 403);
  assert.deepEqual(await (await route(db, 'owner', '/api/litigation/directors', { email: IVY.toUpperCase() })).json(), { email: IVY });
  assert.equal((await route(db, 'counsel', '/api/litigation/directors/decide', { email: IVY, decision: 'invalid' })).status, 400);
  assert.equal((await route(db, 'counsel', '/api/litigation/convert', { confirm: CONFIRM_PHRASE })).status, 403);
  assert.equal((await route(db, 'owner', '/api/litigation/convert', { confirm: CONFIRM_PHRASE })).status, 409);
  assert.equal((await route(db, 'counsel', '/api/litigation/directors/decide', { email: IVY, decision: 'remove' })).status, 200);
  assert.deepEqual((await (await route(db, 'counsel', '/api/litigation/status')).json() as { can: object }).can,
    { nameDirector: false, decideDirector: true, convert: false });
});
