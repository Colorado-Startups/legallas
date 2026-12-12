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

test('conversion refuses without an active legal hold, including after a release', async () => {
  for (const released of [false, true]) {
    const { db, sqlite } = roomsDb();
    if (released) {
      sqlite.prepare('INSERT INTO legal_holds (started_at, started_by) VALUES (?1, ?2)').run(NOW.toISOString(), OWNER);
      sqlite.prepare('UPDATE legal_holds SET released_at = ?1, released_by = ?2, release_reason = ?3 WHERE id = 1')
        .run(new Date(NOW.getTime() + 1000).toISOString(), OWNER, 'DOE hold released');
    }
    await assert.rejects(convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW),
      (error: unknown) => error instanceof LitigationError && error.status === 409 && error.code === 'no_active_hold');
    assert.equal((sqlite.prepare('SELECT count(*) AS n FROM conversions').get() as { n: number }).n, 0);
    assert.equal((sqlite.prepare('SELECT count(*) AS n FROM room_members WHERE revoked_at IS NOT NULL').get() as { n: number }).n, 0);
  }
});

test('a hold released between preflight and batch cannot seal or revoke', async () => {
  const { db: original, sqlite } = roomsDb();
  sqlite.prepare('INSERT INTO legal_holds (started_at, started_by) VALUES (?1, ?2)').run(NOW.toISOString(), OWNER);
  const db = {
    prepare: original.prepare.bind(original),
    async batch(statements: D1PreparedStatement[]) {
      sqlite.prepare('UPDATE legal_holds SET released_at = ?1, released_by = ?2, release_reason = ?3 WHERE id = 1')
        .run(new Date(NOW.getTime() + 1000).toISOString(), OWNER, 'DOE hold released');
      return original.batch(statements);
    },
  } as D1Database;
  await assert.rejects(convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW),
    (error: unknown) => error instanceof LitigationError && error.status === 409 && error.code === 'no_active_hold');
  assert.equal((sqlite.prepare('SELECT count(*) AS n FROM conversions').get() as { n: number }).n, 0);
  assert.equal((sqlite.prepare('SELECT count(*) AS n FROM room_members WHERE revoked_at IS NOT NULL').get() as { n: number }).n, 0);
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

  for (const operation of [
    () => nameDirector(db, OWNER, 'late@fund.example'),
    () => decideDirector(db, COUNSEL, IVY, 'remove', NOW),
  ]) {
    await assert.rejects(operation(), (error: unknown) => error instanceof LitigationError && error.status === 409 && error.code === 'already_converted');
  }
  assert.equal((sqlite.prepare("SELECT count(*) AS n FROM directors WHERE email = 'late@fund.example'").get() as { n: number }).n, 0);
  assert.equal((sqlite.prepare('SELECT decision FROM directors WHERE email = ?1').get(IVY) as { decision: string }).decision, 'keep');
  await assert.rejects(convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW), (e: unknown) => e instanceof LitigationError && e.code === 'already_converted');
});

// The route needs the installed Worker dependencies; the SQLite conversion tests above need none.
test('API permissions and structured status', async (t) => {
  try { await import('./routes/litigation.ts'); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND') return t.skip('Worker npm packages run in CI');
    throw error;
  }
  const { db, sqlite } = roomsDb();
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
  const withoutHold = await route(db, 'owner', '/api/litigation/convert', { confirm: CONFIRM_PHRASE });
  assert.equal(withoutHold.status, 409);
  assert.deepEqual(await withoutHold.json(), { error: 'no_active_hold' });
  sqlite.prepare('INSERT INTO legal_holds (started_at, started_by) VALUES (?1, ?2)').run(NOW.toISOString(), OWNER);
  assert.equal((await route(db, 'owner', '/api/litigation/convert', { confirm: CONFIRM_PHRASE })).status, 200);
  for (const [role, path, payload] of [
    ['owner', '/api/litigation/directors', { email: 'late@fund.example' }],
    ['counsel', '/api/litigation/directors/decide', { email: IVY, decision: 'keep' }],
  ] as const) {
    const frozen = await route(db, role, path, payload);
    assert.equal(frozen.status, 409, path);
    assert.deepEqual(await frozen.json(), { error: 'already_converted' }, path);
  }
});

test('concurrent document write between manifest read and batch commit cannot commit mismatched count or hash (#213)', async () => {
  for (const mode of ['insert', 'update', 'swap', 'empty-insert'] as const) {
    const { db: original, sqlite } = roomsDb();
    if (mode === 'empty-insert') sqlite.exec('DELETE FROM comments; DELETE FROM documents;');
    if (mode === 'swap') {
      sqlite.prepare('UPDATE documents SET sha256 = ?1 WHERE id = ?2').run('a'.repeat(64), DOC.term.id);
      sqlite.prepare('UPDATE documents SET sha256 = ?1 WHERE id = ?2').run('b'.repeat(64), DOC.cap.id);
    }
    sqlite.prepare('INSERT INTO legal_holds (started_at, started_by) VALUES (?1, ?2)').run(NOW.toISOString(), OWNER);
    let injected = false;
    let snapRows: Array<{ _snap: string }> = [];
    const db = {
      prepare: (sql: string) => {
        const stmt = original.prepare(sql);
        if (!sql.includes('AS _snap')) return stmt;
        return { ...stmt, bind: (...a: unknown[]) => stmt.bind(...a), async all<T>() { const r = await stmt.all<T>(); snapRows = r.results as unknown as Array<{ _snap: string }>; return r; } } as unknown as D1PreparedStatement;
      },
      async batch(statements: D1PreparedStatement[]) {
        if (!injected) {
          injected = true;
          if (mode === 'update') sqlite.prepare('UPDATE documents SET sha256 = ?1 WHERE id = ?2').run('c'.repeat(64), DOC.term.id);
          else if (mode === 'swap') {
            sqlite.prepare('UPDATE documents SET sha256 = ?1 WHERE id = ?2').run('b'.repeat(64), DOC.term.id);
            sqlite.prepare('UPDATE documents SET sha256 = ?1 WHERE id = ?2').run('a'.repeat(64), DOC.cap.id);
          } else sqlite.prepare("INSERT INTO documents (id, path, folder, name, kind, content_type, size, sha256, pages, r2_key, source, uploaded_by, updated_at, control_seq) VALUES (?1, ?2, '01_Formation', ?3, 'markdown', 'text/markdown; charset=utf-8', 18, ?4, NULL, ?5, 'mirror', ?6, ?7, (SELECT COALESCE(MAX(control_seq), 0) + 1 FROM documents))").run('doe-concurrent', '01_Formation/doe-concurrent.md', 'doe-concurrent.md', 'b'.repeat(64), 'r2-concurrent', OWNER, NOW.toISOString());
        }
        return original.batch(statements);
      },
    } as D1Database;

    await assert.rejects(convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW), (e: unknown) => e instanceof LitigationError && e.status === 409 && e.code === 'manifest_changed');
    assert.equal((sqlite.prepare('SELECT count(*) AS n FROM conversions').get() as { n: number }).n, 0, mode);
    assert.equal((sqlite.prepare('SELECT count(*) AS n FROM room_members WHERE revoked_at IS NOT NULL').get() as { n: number }).n, 0, mode);

    const retried = await convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW);
    assert.ok(snapRows.length === 0 || (snapRows[0]!._snap.length > 0 && snapRows.slice(1).every((r) => r._snap === '')), mode);
    const manifest = sqlite.prepare('SELECT id, control_seq, sha256, etag, size, source, removed_at FROM documents ORDER BY control_seq, id').all() as unknown as ManifestRow[];
    assert.equal(retried.converted, true);
    assert.equal(retried.conversion!.documents, manifest.length);
    assert.equal(retried.conversion!.manifest_sha256, manifestHash(manifest));
  }
});

test('concurrent storeRoomMarkdown between manifest read and batch commit is rejected cleanly (#213)', async (t) => {
  let storeRoomMarkdown: typeof import('./routes/dataroom.ts').storeRoomMarkdown;
  try {
    ({ storeRoomMarkdown } = await import('./routes/dataroom.ts'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND') return t.skip('Worker npm packages run in CI');
    throw error;
  }
  const { db: original, sqlite } = roomsDb();
  sqlite.prepare('INSERT INTO legal_holds (started_at, started_by) VALUES (?1, ?2)').run(NOW.toISOString(), OWNER);
  const FILES = { put: async () => ({ etag: 'e1' }), delete: async () => {} } as unknown as R2Bucket;
  let injected = false;
  const db = {
    prepare: original.prepare.bind(original),
    async batch(statements: D1PreparedStatement[]) {
      if (!injected) {
        injected = true;
        await storeRoomMarkdown({ DB: original, FILES }, { folder: '01_Formation', name: 'doe-note.md', markdown: '# DOE Note', uploadedBy: OWNER, now: NOW });
      }
      return original.batch(statements);
    },
  } as D1Database;

  await assert.rejects(convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW), (e: unknown) => e instanceof LitigationError && e.status === 409 && e.code === 'manifest_changed');
  assert.equal((sqlite.prepare('SELECT count(*) AS n FROM conversions').get() as { n: number }).n, 0);
  const done = await convertToLitigationRoom(db, OWNER, CONFIRM_PHRASE, NOW);
  const manifest = sqlite.prepare('SELECT id, control_seq, sha256, etag, size, source, removed_at FROM documents ORDER BY control_seq, id').all() as unknown as ManifestRow[];
  assert.equal(done.conversion!.documents, manifest.length);
  assert.equal(done.conversion!.manifest_sha256, manifestHash(manifest));
});
