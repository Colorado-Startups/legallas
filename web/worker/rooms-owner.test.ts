// SPDX-License-Identifier: Apache-2.0
// What the owner sees of a deal room's guests, through the gate on real SQLite. Data room rows point at these names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDocFactsCache } from './doc-facts-serve.ts';
import { handle } from './index.ts';
import { COUNSEL, DOC, HOST, IVY, OTTO, OWNER, ROOM_A, addRoom, roomsDb, roomsEnv, SAME_ORIGIN } from './rooms-fixtures.ts';

const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
const VIEWER = { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Site': 'same-origin' };

function client(db: D1Database) {
  const as = async (email: string, path: string, init: RequestInit = {}) => {
    resetDocFactsCache();
    return handle(new Request(`${HOST}${path}`, init), roomsEnv(db, email).env, ctx);
  };
  return { as };
}

test('the owner sees which investor opened which document and when', async () => {
  const { db } = roomsDb();
  const { as } = client(db);
  assert.equal((await as(IVY, `/api/rooms/${ROOM_A}/files/${DOC.term.id}`, { headers: VIEWER })).status, 200);
  assert.equal((await as(OTTO, `/api/rooms/${ROOM_A}/files/${DOC.cap.id}`, { headers: VIEWER })).status, 200);
  const res = await as(OWNER, '/api/activity?action=view');
  assert.equal(res.status, 200);
  const { rows } = (await res.json()) as { rows: Record<string, unknown>[] };
  const list = rows.map((r) => [r.email, r.document_name, typeof r.ts === 'string' && !Number.isNaN(Date.parse(r.ts))]);
  assert.deepEqual(list.sort(), [[IVY, 'Term sheet.pdf', true], [OTTO, 'Cap table.csv', true]].sort());
  assert.equal((await as(COUNSEL, '/api/activity')).status, 403, 'only the owner reads it');
});

test('/api/invites enforces owner-only access, role-to-room-kind parity, and revoke (LG-3)', async () => {
  const { db, sqlite } = roomsDb();
  const MATTER_ROOM = 'eeeeeeee-0000-4000-8000-00000000000e';
  addRoom(sqlite, MATTER_ROOM, 'Harbor Dispute', ['Matters/Harbor'], 'matter');
  const { as } = client(db);
  const post = (email: string, path: string, body: unknown) =>
    as(email, path, { method: 'POST', headers: SAME_ORIGIN, body: JSON.stringify(body) });

  assert.equal((await as(COUNSEL, '/api/invites')).status, 403);
  const listed = await as(OWNER, '/api/invites');
  assert.equal(listed.status, 200);
  const listBody = (await listed.json()) as { schema: string; roomsEnabled: boolean; members: unknown[]; rooms: unknown[] };
  assert.equal(listBody.schema, 'colorado-startups.legallas-invites/v1');
  assert.equal(listBody.roomsEnabled, true);
  assert.ok(listBody.members.length >= 1);

  assert.equal((await post(OWNER, '/api/invites', { roomId: ROOM_A, email: 'bad@example.test', role: 'owner' })).status, 400);
  assert.equal((await post(OWNER, '/api/invites', { roomId: ROOM_A, email: 'bad@example.test', role: 'counsel' })).status, 400);
  assert.equal((await post(OWNER, '/api/invites', { roomId: MATTER_ROOM, email: 'bad@example.test', role: 'investor' })).status, 400);

  const dealRes = await post(OWNER, '/api/invites', { roomId: ROOM_A, email: 'newvc@fund.example', role: 'investor', days: 30 });
  assert.equal(dealRes.status, 201);
  const dealBody = (await dealRes.json()) as { role: string; share: { roomUrl: string; connectUrl: string; message: string } };
  assert.equal(dealBody.role, 'investor');
  assert.match(dealBody.share.connectUrl, /\/connect\?for=investor$/);
  assert.ok(dealBody.share.message.length > 0);

  const matterRes = await post(OWNER, '/api/invites', { roomId: MATTER_ROOM, email: 'newcounsel@firm.example', role: 'counsel', days: 30 });
  assert.equal(matterRes.status, 201);
  const matterBody = (await matterRes.json()) as { role: string; share: { connectUrl: string } };
  assert.equal(matterBody.role, 'counsel');
  assert.match(matterBody.share.connectUrl, /\/connect\?for=counsel$/);

  const revoked = await post(OWNER, '/api/invites/revoke', { roomId: ROOM_A, email: 'newvc@fund.example' });
  assert.equal(revoked.status, 200);
  assert.equal(((await revoked.json()) as { revoked: { revoked: number } }).revoked.revoked, 1);
});
