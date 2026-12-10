// SPDX-License-Identifier: Apache-2.0
// Startup profile routes (routes/profile.ts) over real SQLite and the room gate.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Env } from '../env.ts';
import { handle } from '../room.ts';
import { HOST, roomsEnv, SAME_ORIGIN } from '../rooms-fixtures.ts';
import { testDb } from '../sqlite-d1.ts';

const OWNER = 'founder@example.test';
const COUNSEL = 'counsel@example.test';
const STRANGER = 'stranger@example.test';
const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;

function room() {
  const { db, sqlite } = testDb();
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'owner', 'Founder')").run(OWNER);
  sqlite.prepare("INSERT INTO members (email, role, name) VALUES (?, 'counsel', 'Counsel')").run(COUNSEL);
  const envFor = (email: string) => ({ ...roomsEnv(db, email).env, TIME_ZONE: 'UTC' }) as Env;
  const call = (email: string, method: string, path: string, body?: unknown) =>
    handle(
      new Request(`${HOST}${path}`, {
        method,
        headers: { ...SAME_ORIGIN, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      envFor(email),
      ctx,
    );
  return { call, sqlite };
}

const PROFILE = {
  companyName: 'Harbor Labs, Inc.',
  entityType: 'delaware-c-corporation',
  formationDate: '2026-01-15',
  reportMonth: 1,
  registeredAgentName: 'Harbor Registered Agent LLC',
  registeredAgentStreet: '100 Pine Street, Denver, CO 80202',
  principalStreet: '200 Market Street, Denver, CO 80202',
  authorizedShares: 10_000_000,
  einStatus: 'applied',
  details: {
    incorporatorName: 'Avery Founder',
    founders: [{ name: 'Avery Founder' }, { name: 'Jordan Founder' }],
    paymentDays: 30,
  },
};

test('GET /api/profile serves members read-only state with editability by role', async () => {
  const { call } = room();
  assert.equal((await call(STRANGER, 'GET', '/api/profile')).status, 403);
  const response = await call(COUNSEL, 'GET', '/api/profile');
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    profile: { entityType: string; emberStatus: string };
    clauses: unknown[];
    editable: boolean;
    entityTypes: { id: string }[];
    fieldMap: Record<string, string>;
  };
  assert.equal(body.profile.entityType, 'undecided');
  assert.equal(body.profile.emberStatus, 'unscheduled');
  assert.deepEqual(body.clauses, []);
  assert.equal(body.editable, false);
  assert.equal(body.entityTypes.length, 4);
  assert.ok(body.entityTypes.some((type) => type.id === 'delaware-c-corporation'));
  assert.deepEqual(body.fieldMap, {});
});

test('PUT /api/profile is owner-only, saves the profile, syncs company_settings and returns the field map', async () => {
  const { call, sqlite } = room();
  assert.equal((await call(COUNSEL, 'PUT', '/api/profile', PROFILE)).status, 403);

  const response = await call(OWNER, 'PUT', '/api/profile', PROFILE);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    profile: { companyName: string; entityType: string; election83bDue: string; details: Record<string, unknown> };
    editable: boolean;
    fieldMap: Record<string, string>;
  };
  assert.equal(body.profile.companyName, 'Harbor Labs, Inc.');
  assert.equal(body.profile.entityType, 'delaware-c-corporation');
  assert.equal(body.profile.election83bDue, '2026-02-14');
  assert.equal(body.profile.details.incorporatorName, 'Avery Founder');
  assert.equal(body.editable, true);
  assert.equal(body.fieldMap.COMPANY_NAME, 'Harbor Labs, Inc.');
  assert.equal(body.fieldMap.AUTHORIZED_COMMON_SHARES, '10000000');
  assert.equal(body.fieldMap.FOUNDER_NAMES, 'Avery Founder, Jordan Founder');

  const company = sqlite.prepare('SELECT entity_type, formation_date, report_month FROM company_settings ORDER BY id DESC LIMIT 1').get() as Record<string, unknown>;
  assert.equal(company.entity_type, 'delaware-c-corporation');
  assert.equal(company.formation_date, '2026-01-15');
  assert.equal(company.report_month, 1);

  const undecided = await call(OWNER, 'PUT', '/api/profile', { entityType: 'undecided' });
  assert.equal(undecided.status, 200);
  assert.equal(sqlite.prepare('SELECT entity_type FROM company_settings ORDER BY id DESC LIMIT 1').get()?.entity_type, null);
});

test('PUT /api/profile rejects printed numbers with 422 and invalid input with 400', async () => {
  const { call, sqlite } = room();
  const top = await call(OWNER, 'PUT', '/api/profile', { companyName: 'Harbor Labs 123-45-6789' });
  assert.equal(top.status, 422);
  assert.deepEqual(await top.json(), { error: 'pii_detected' });

  const nested = await call(OWNER, 'PUT', '/api/profile', { details: { founders: [{ name: 'Avery 123-45-6789' }] } });
  assert.equal(nested.status, 422);
  assert.deepEqual(await nested.json(), { error: 'pii_detected' });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 0);

  const invalid = await call(OWNER, 'PUT', '/api/profile', { entityType: 'de_ccorp' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_request', field: 'entityType' });

  const tooLarge = await call(OWNER, 'PUT', '/api/profile', { details: { note: 'x'.repeat(24 * 1024) } });
  assert.equal(tooLarge.status, 413);
});

test('clause decisions are owner-only, append-only in effect and latest-wins in responses', async () => {
  const { call } = room();
  const first = { optionKey: 'single_trigger', rationale: 'First answer' };
  assert.equal((await call(COUNSEL, 'PUT', '/api/profile/clauses/vesting', first)).status, 403);

  const saved = await call(OWNER, 'PUT', '/api/profile/clauses/vesting', first);
  assert.equal(saved.status, 200);
  const savedBody = (await saved.json()) as { clause: { clauseId: string; optionKey: string }; clauses: { clauseId: string }[]; fieldMap: Record<string, string> };
  assert.equal(savedBody.clause.clauseId, 'vesting');
  assert.equal(savedBody.clause.optionKey, 'single_trigger');
  assert.equal(savedBody.fieldMap.CLAUSE_VESTING, 'single_trigger');

  const updated = await call(OWNER, 'PUT', '/api/profile/clauses/vesting', { optionKey: 'double_trigger', rationale: 'Final answer' });
  assert.equal(updated.status, 200);
  const updatedBody = (await updated.json()) as { clauses: { clauseId: string; optionKey: string; rationale: string | null }[]; fieldMap: Record<string, string> };
  assert.equal(updatedBody.clauses.length, 1);
  assert.equal(updatedBody.clauses[0]?.optionKey, 'double_trigger');
  assert.equal(updatedBody.clauses[0]?.rationale, 'Final answer');
  assert.equal(updatedBody.fieldMap.CLAUSE_VESTING, 'double_trigger');

  const pii = await call(OWNER, 'PUT', '/api/profile/clauses/vesting', { optionKey: 'double_trigger', rationale: 'SSN 123456789' });
  assert.equal(pii.status, 422);
  assert.deepEqual(await pii.json(), { error: 'pii_detected' });
  assert.equal((await call(OWNER, 'PUT', '/api/profile/clauses/Bad-Clause', { optionKey: 'a' })).status, 400);
});
