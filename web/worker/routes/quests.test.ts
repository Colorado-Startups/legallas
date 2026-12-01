// SPDX-License-Identifier: Apache-2.0
// Adventure quests and Entity Forge / Section 83(b) routes (routes/quests.ts, migration 0032_game_quests.sql) over real SQLite.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testDb } from '../sqlite-d1.ts';
import type { Env, Member } from '../env.ts';
import { handle } from '../room.ts';
import { addCalendarDays, countdownStatus, daysRemaining, levelFromXp } from './quests.ts';

const HOST = 'https://legallas.example.test';
const OWNER = 'owner@example.test';
const COUNSEL = 'counsel@example.test';
const STRANGER = 'stranger@example.test';
const SAME_ORIGIN = { Origin: HOST, 'Sec-Fetch-Site': 'same-origin' };
const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;

function room() {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'owner', 'Founder')").run(OWNER);
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'counsel', 'Counsel')").run(COUNSEL);
  const envFor = (email: string) =>
    ({
      DB: db,
      ASSETS: { fetch: async () => new Response('missing', { status: 404 }) } as unknown as Fetcher,
      TEAM_DOMAIN: '',
      ACCESS_AUD: '',
      TIME_ZONE: 'UTC',
      LEGALLAS_DEV_IDENTITY: email,
    }) as unknown as Env;
  const call = (email: string, method: string, path: string, body?: unknown) =>
    handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { ...SAME_ORIGIN, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      envFor(email),
      ctx,
    );
  return { call, sqlite };
}

test('pure 83(b) calendar and XP math handle leap years, deadlines, and levels strictly', () => {
  assert.equal(addCalendarDays('2026-02-01', 30), '2026-03-03');
  assert.equal(addCalendarDays('2024-02-01', 30), '2024-03-02');
  assert.equal(addCalendarDays('2026-02-30', 30), null);
  assert.equal(daysRemaining('2026-12-10', '2026-12-01'), 9);
  assert.equal(countdownStatus(9, false), 'urgent');
  assert.equal(countdownStatus(9, true), 'filed');
  assert.equal(countdownStatus(-1, false), 'overdue');
  assert.equal(levelFromXp(0), 1);
  assert.equal(levelFromXp(250), 2);
});

test('members can record quest progress, append events, and query summaries while strangers are refused', async () => {
  const { call } = room();
  assert.equal((await call(STRANGER, 'GET', '/api/quests')).status, 403);
  const empty = await call(COUNSEL, 'GET', '/api/quests');
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { quests: [], recentEvents: [], totalXp: 0, level: 1, entity: null });

  const start = await call(COUNSEL, 'POST', '/api/quests/charter-forge/progress', {
    act: 'formation',
    region: 'incorporation',
    status: 'active',
    xpDelta: 100,
    detail: 'Opened formation charter quest',
  });
  assert.equal(start.status, 200);

  const finish = await call(OWNER, 'POST', '/api/quests/charter-forge/progress', {
    act: 'formation',
    region: 'incorporation',
    status: 'complete',
    xpDelta: 200,
    detail: 'Completed initial filing pack',
  });
  assert.equal(finish.status, 200);
  const finishJson = (await finish.json()) as { totalXp: number; level: number; quest: { xp: number; status: string; startedAt: string; completedAt: string } };
  assert.equal(finishJson.totalXp, 300);
  assert.equal(finishJson.level, 2);
  assert.equal(finishJson.quest.xp, 300);
  assert.equal(finishJson.quest.status, 'complete');
  assert.ok(finishJson.quest.startedAt && finishJson.quest.completedAt);

  const detail = await call(COUNSEL, 'GET', '/api/quests/charter-forge');
  assert.equal(detail.status, 200);
  const detailJson = (await detail.json()) as { events: { eventType: string; email: string }[] };
  assert.equal(detailJson.events.length, 2);
  assert.equal(detailJson.events[0]?.eventType, 'completed');
});

test('Entity Forge endpoint is owner-only and computes the 30-day 83(b) Ember Clock deadline automatically', async () => {
  const { call } = room();
  const payload = { entityPath: 'de_ccorp', incorporationDate: '2026-11-20', registeredAgent: 'Cogency Global' };
  assert.equal((await call(COUNSEL, 'PUT', '/api/quests/entity', payload)).status, 403);

  const saved = await call(OWNER, 'PUT', '/api/quests/entity', payload);
  assert.equal(saved.status, 200);
  const savedJson = (await saved.json()) as { entity: { entityPath: string; election83bDue: string; election83bFiled: boolean; registeredAgent: string } };
  assert.equal(savedJson.entity.entityPath, 'de_ccorp');
  assert.equal(savedJson.entity.election83bDue, '2026-12-20');
  assert.equal(savedJson.entity.election83bFiled, false);
  assert.equal(savedJson.entity.registeredAgent, 'Cogency Global');

  assert.equal((await call(OWNER, 'PUT', '/api/quests/entity', { entityPath: 'bad_type' })).status, 400);
  assert.equal((await call(OWNER, 'GET', '/api/quests/bad id!')).status, 400);
  assert.equal((await call(OWNER, 'GET', '/api/quests/missing-quest')).status, 404);
});
