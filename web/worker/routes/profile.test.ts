// SPDX-License-Identifier: Apache-2.0
// Startup profile route handlers over real SQLite without a room gate or npm packages.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { RequestContext } from '../env.ts';
import { matchRoute } from '../router.ts';
import { testDb } from '../sqlite-d1.ts';

// auth.ts needs jose for JWTs; direct handler tests use only its real permission table.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'jose') return {
      url: 'data:text/javascript,export const createRemoteJWKSet = () => {}; export const jwtVerify = () => {};',
      shortCircuit: true,
    };
    return nextResolve(specifier, context);
  },
});
const { routes } = await import('./profile.ts');
const HOST = 'http://localhost:8789';
const OWNER = 'founder@example.test';
const COUNSEL = 'counsel@example.test';

function room() {
  const { db, sqlite } = testDb();
  const call = (email: string, method: string, path: string, body?: unknown) => {
    const url = new URL(path, HOST);
    const match = matchRoute(routes, method, url.pathname);
    assert.equal(match.kind, 'found');
    if (match.kind !== 'found') throw new Error('route missing');
    const request = new Request(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return match.route.handler({
      request, url, env: { DB: db, TIME_ZONE: 'UTC' }, ctx: {},
      member: { email, role: email === OWNER ? 'owner' : 'counsel', name: null }, params: match.params,
    } as RequestContext);
  };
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
    profile: { companyName: string; entityType: string; election83bDue: string | null; details: Record<string, unknown> };
    editable: boolean;
    fieldMap: Record<string, string>;
  };
  assert.equal(body.profile.companyName, 'Harbor Labs, Inc.');
  assert.equal(body.profile.entityType, 'delaware-c-corporation');
  assert.equal(body.profile.election83bDue, null);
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

test('PUT /api/profile derives 83(b) due date from explicit equity date and preserves founder attrs on rename (#217, #219)', async () => {
  const { call } = room();
  await call(OWNER, 'PUT', '/api/profile', {
    formationDate: '2026-01-10',
    details: {
      founders: [
        { name: 'Avry Founder', email: 'avery@example.test', mailingAddress: '100 Pine St' },
        { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
      ],
    },
  });

  const withPurchase = await call(OWNER, 'PUT', '/api/profile', { details: { purchaseDate: '2026-01-20' } });
  assert.equal(withPurchase.status, 200);
  const purchaseBody = (await withPurchase.json()) as { profile: { election83bDue: string | null } };
  assert.equal(purchaseBody.profile.election83bDue, '2026-02-19');

  const withOverride = await call(OWNER, 'PUT', '/api/profile', { election83bDue: '2026-02-25' });
  assert.equal(withOverride.status, 200);
  assert.equal(((await withOverride.json()) as { profile: { election83bDue: string | null } }).profile.election83bDue, '2026-02-25');

  const renamed = await call(OWNER, 'PUT', '/api/profile', {
    details: {
      founders: [
        { name: 'Avery Founder', previousName: 'Avry Founder', previousIndex: 0 },
        { name: 'Jordan Founder' },
      ],
    },
  });
  assert.equal(renamed.status, 200);
  const renamedBody = (await renamed.json()) as { profile: { details: { founders: Array<Record<string, unknown>> } } };
  assert.deepEqual(renamedBody.profile.details.founders, [
    { name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St' },
    { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
  ]);
});

test('PUT /api/profile returns 409 stale_founders when concurrent same-name remove+re-add rotates founderRevision (#228)', async () => {
  const { call } = room();
  await call(OWNER, 'PUT', '/api/profile', {
    details: { founders: [{ name: 'Alex Kim', email: 'alex1@example.test', transferDate: '2026-01-10' }, { name: 'Alex Kim', email: 'alex2@example.test', transferDate: '2026-01-20' }] },
  });
  const tabA = (await (await call(OWNER, 'GET', '/api/profile')).json()) as { profile: { founderRevision: string } };
  const tabBRes = await call(OWNER, 'PUT', '/api/profile', {
    founderBaseline: ['Alex Kim', 'Alex Kim'],
    founderRevision: tabA.profile.founderRevision,
    details: { founders: [{ name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }, { name: 'Alex Kim', isNew: true }] },
  });
  assert.equal(tabBRes.status, 200);
  const tabBBody = (await tabBRes.json()) as { profile: { founderRevision: string } };
  assert.notEqual(tabBBody.profile.founderRevision, tabA.profile.founderRevision);

  const staleRes = await call(OWNER, 'PUT', '/api/profile', {
    founderBaseline: ['Alex Kim', 'Alex Kim'],
    founderRevision: tabA.profile.founderRevision,
    details: { founders: [{ name: 'Alex A. Kim', previousName: 'Alex Kim', previousIndex: 0 }, { name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }] },
  });
  assert.equal(staleRes.status, 409);
  assert.deepEqual(await staleRes.json(), { error: 'stale_founders', field: 'details' });
  const latest = (await (await call(OWNER, 'GET', '/api/profile')).json()) as { profile: { details: { founders: Array<Record<string, unknown>> } } };
  assert.deepEqual(latest.profile.details.founders, [{ name: 'Alex Kim', email: 'alex2@example.test', transferDate: '2026-01-20' }, { name: 'Alex Kim' }]);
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

test('merged profile details over the limit return 400 without writing a second row', async () => {
  const { call, sqlite } = room();
  assert.equal((await call(OWNER, 'PUT', '/api/profile', { details: { first: 'a'.repeat(10 * 1024) } })).status, 200);
  const response = await call(OWNER, 'PUT', '/api/profile', { details: { second: 'b'.repeat(10 * 1024) } });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'details_too_large', field: 'details' });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 1);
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
  const collision = await call(OWNER, 'PUT', '/api/profile/clauses/a_b', { optionKey: 'a' });
  assert.equal(collision.status, 400);
  assert.deepEqual(await collision.json(), { error: 'invalid_request', field: 'clauseId' });
  const hyphen = await call(OWNER, 'PUT', '/api/profile/clauses/a-b', { optionKey: 'a' });
  assert.equal(hyphen.status, 200);
  const hyphenBody = (await hyphen.json()) as { fieldMap: Record<string, string> };
  assert.equal(hyphenBody.fieldMap.CLAUSE_A_B, 'a');
});
