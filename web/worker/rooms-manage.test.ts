// SPDX-License-Identifier: Apache-2.0
// Owner room management (rooms-manage.ts) on real SQLite through sqlite-d1.ts: folder safety, member refusal,
// kind-to-role enforcement, invitation lifecycle, seats, activity counts and the guest inline-Q&A markup contract.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BEA, IVY, OTTO, OWNER, ROOM_A, ROOM_B, roomsDb } from './rooms-fixtures.ts';
import { testDb } from './sqlite-d1.ts';
import {
  FREE_SEATS,
  ManageError,
  addRoomFolder,
  archiveManagedRoom,
  createManagedRoom,
  guestCommentsSection,
  inviteToRoom,
  listManagedRooms,
  normalizeRoomFolder,
  removeRoomFolder,
  revokeRoomInvite,
  setRoomVersions,
} from './rooms-manage.ts';

const NOW = new Date('2026-04-01T12:00:00.000Z');
const later = new Date('2026-04-02T12:00:00.000Z');

test('normalizeRoomFolder matches the CLI safety rules exactly', () => {
  assert.equal(normalizeRoomFolder('  /Deals/Harbor Seed/  '), 'Deals/Harbor Seed');
  assert.equal(normalizeRoomFolder('01_Formation'), '01_Formation');
  for (const bad of ['', '/', 'Deals//Seed', 'Deals/./Seed', 'Deals/../Seed', 'Deals\\Seed', 'Counsel privileged', 'deals/PRIVILEGED/memo', 'from-counsel', 'from-counsel/x']) {
    assert.throws(() => normalizeRoomFolder(bad), ManageError, bad);
  }
  assert.equal((() => { try { normalizeRoomFolder('x privileged'); } catch (e) { return (e as ManageError).code; } })(), 'privileged_folder');
  assert.equal((() => { try { normalizeRoomFolder('from-counsel/x'); } catch (e) { return (e as ManageError).code; } })(), 'counsel_folder');
});

test('listManagedRooms derives rooms, invitation states, activity counts and seats', async () => {
  const { db, sqlite } = roomsDb();
  sqlite.prepare("INSERT INTO audit_log (email, action, document_id, room_id, ts) VALUES (?1, 'view', 'd1', ?2, '2026-03-01T00:00:00.000Z')").run(IVY, ROOM_A);
  sqlite.prepare("INSERT INTO audit_log (email, action, document_id, room_id, ts) VALUES (?1, 'download', 'd1', ?2, '2026-03-02T00:00:00.000Z')").run(IVY, ROOM_A);
  sqlite.prepare("INSERT INTO audit_log (email, action, document_id, room_id, ts) VALUES (?1, 'comment', 'd1', ?2, '2026-03-03T00:00:00.000Z')").run(IVY, ROOM_A);
  const listed = await listManagedRooms(db, NOW);
  assert.equal(listed.rooms.length, 3);
  const room = listed.rooms.find((r) => r.id === ROOM_A)!;
  assert.deepEqual(room.folders, ['Deals/Harbor Seed']);
  assert.deepEqual(room.activity, { views: 1, downloads: 1, comments: 1, lastActivityAt: '2026-03-03T00:00:00.000Z' });
  assert.deepEqual(room.invites.map((i) => [i.email, i.status]), [[IVY, 'active'], [OTTO, 'active']]);
  assert.equal(listed.seats.used, 5, 'two members plus three distinct invited people');
  assert.equal(listed.seats.free, FREE_SEATS);
  assert.equal(listed.seats.warning, false);
  assert.ok(listed.availableFolders.includes('01_Formation'));
  assert.ok(listed.availableFolders.includes('Deals'));
  assert.equal(listed.availableFolders.includes('from-counsel'), false);
});

test('createManagedRoom writes a deal or matter room, folders and access events', async () => {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role) VALUES (?1, 'owner')").run(OWNER);
  const room = await createManagedRoom(db, { name: 'Seed round', kind: 'deal', folders: ['01_Formation', '05_Fundraising', '05_Fundraising'] }, NOW, OWNER);
  assert.match(room.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(room.folders, ['01_Formation', '05_Fundraising']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM room_folders WHERE room_id = ?1').get(room.id)!.n, 2);
  assert.deepEqual(sqlite.prepare('SELECT action, room_id FROM access_events WHERE room_id = ?1 ORDER BY id').all(room.id).map((r) => r.action), ['room_created', 'content_added']);
  await assert.rejects(createManagedRoom(db, { name: 'Bad', kind: 'deal', folders: ['privileged'] }, NOW, OWNER), /privileged folder/);
});

test('folder add and remove validate the room and folder and write content events', async () => {
  const { db, sqlite } = roomsDb();
  assert.deepEqual(await addRoomFolder(db, ROOM_A, '05_Fundraising', OWNER), { folder: '05_Fundraising' });
  await assert.rejects(addRoomFolder(db, ROOM_A, '05_Fundraising', OWNER), (error) => error instanceof ManageError && error.code === 'folder_exists' && error.status === 409);
  assert.deepEqual(await removeRoomFolder(db, ROOM_A, '05_Fundraising', NOW, OWNER), { folder: '05_Fundraising' });
  assert.deepEqual(sqlite.prepare('SELECT action FROM access_events WHERE room_id = ?1 ORDER BY id').all(ROOM_A).map((r) => r.action), ['content_added', 'content_removed']);
  await assert.rejects(removeRoomFolder(db, ROOM_A, '05_Fundraising', NOW, OWNER), (error) => error instanceof ManageError && error.status === 404);
});

test('inviteToRoom refuses members and enforces the one role a room kind serves', async () => {
  const { db, sqlite } = roomsDb();
  await assert.rejects(inviteToRoom(db, ROOM_A, { email: OWNER }, NOW, OWNER), (error) => error instanceof ManageError && error.code === 'already_member' && error.status === 409);
  const investor = await inviteToRoom(db, ROOM_A, { email: 'new@fund.example', name: 'New Investor', days: 30 }, NOW, OWNER);
  assert.equal(investor.role, 'investor');
  assert.match(investor.inviteMessage, /Connect your AI first/);
  assert.match(investor.inviteMessage, /Confidential\. These documents/);
  assert.equal(investor.accessSteps.length, 3);

  const matter = await createManagedRoom(db, { name: 'Dispute review', kind: 'matter', folders: ['08-Court-Pleadings'] }, NOW, OWNER);
  const counsel = await inviteToRoom(db, matter.id, { email: 'outside@firm.example' }, NOW, OWNER);
  assert.equal(counsel.role, 'counsel');
  assert.match(counsel.inviteMessage, /Connect your AI first/);
  assert.match(counsel.inviteMessage, /\/connect\?for=counsel/);
  assert.equal(sqlite.prepare('SELECT role FROM room_members WHERE id = ?1').get(counsel.grantId)!.role, 'counsel');

  const again = await inviteToRoom(db, ROOM_A, { email: 'new@fund.example', days: 60 }, later, OWNER);
  assert.equal(again.grantId, investor.grantId, 'a live invitation is updated, not duplicated');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM access_events WHERE action = 'grant_changed' AND grant_id = ?1").get(investor.grantId)!.n, 1);
});

test('revoke, archive and version history write the same lifecycle as the CLI', async () => {
  const { db, sqlite } = roomsDb();
  const revoked = await revokeRoomInvite(db, ROOM_A, OTTO, NOW, OWNER);
  assert.deepEqual(revoked, { email: OTTO, revoked: 1 });
  assert.equal(sqlite.prepare('SELECT revoked_by FROM room_members WHERE room_id = ?1 AND email = ?2').get(ROOM_A, OTTO)!.revoked_by, OWNER);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM access_events WHERE action = 'grant_revoked' AND subject_email = ?1").get(OTTO)!.n, 1);

  assert.deepEqual(await setRoomVersions(db, ROOM_A, true, NOW, OWNER), { on: true, changed: true });
  assert.deepEqual(await setRoomVersions(db, ROOM_A, true, later, OWNER), { on: true, changed: false });
  assert.equal(sqlite.prepare('SELECT version_history_at FROM rooms WHERE id = ?1').get(ROOM_A)!.version_history_at, NOW.toISOString());
  assert.equal(sqlite.prepare("SELECT detail_code FROM access_events WHERE action = 'room_settings_changed' AND room_id = ?1").get(ROOM_A)!.detail_code, 'version_history_on');

  assert.deepEqual(await archiveManagedRoom(db, ROOM_B, NOW, OWNER), { archived: true });
  assert.equal(sqlite.prepare('SELECT archived_at FROM rooms WHERE id = ?1').get(ROOM_B)!.archived_at, NOW.toISOString());
  assert.equal(sqlite.prepare('SELECT revoked_at FROM room_members WHERE room_id = ?1 AND email = ?2').get(ROOM_B, BEA)!.revoked_at, NOW.toISOString());
  assert.deepEqual(await archiveManagedRoom(db, ROOM_B, later, OWNER), { archived: false });
});

test('the seat counter warns at 45 people who can sign in', async () => {
  const { db, sqlite } = roomsDb();
  for (let n = 0; n < 40; n++) sqlite.prepare("INSERT INTO members (email, role) VALUES (?1, 'counsel')").run(`seat${n}@example.test`);
  const listed = await listManagedRooms(db, NOW);
  assert.equal(listed.seats.used, 45);
  assert.equal(listed.seats.warning, true);
});

test('the guest comments marker carries the encoded API source, permission flag and module script', () => {
  const marker = guestCommentsSection('room id', 'doc/id', true);
  assert.match(marker, /<section id="guest-comments"/);
  assert.match(marker, /data-src="\/api\/rooms\/room%20id\/documents\/doc%2Fid\/comments"/);
  assert.match(marker, /data-can-comment="1"/);
  assert.match(marker, /<script type="module" src="\/guest\/comments\.js"><\/script>/);
  assert.equal(guestCommentsSection('r', 'd', false).includes('data-can-comment="0"'), true);
  const routeSource = readFileSync(join(import.meta.dirname, 'routes', 'rooms.ts'), 'utf8');
  assert.match(routeSource, /'\/guest\/comments\.js'/);
  assert.match(routeSource, /guestCommentsSection\(room\.id, doc\.id/);
});
