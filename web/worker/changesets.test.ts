// SPDX-License-Identifier: Apache-2.0
// Staged MCP sync changesets (worker/changesets.ts) over real SQLite: validation, PII guard, per-member caps,
// owner-only listing/detail/approval/rejection, atomic application of profile + company_settings + clauses + checklist,
// and double-decision / expiry guards.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { BASELINE } from './checklist-baseline.ts';
import type { Member } from './env.ts';
import { testDb } from './sqlite-d1.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'jose') {
      return {
        url: 'data:text/javascript,export const createRemoteJWKSet = () => {}; export const jwtVerify = () => {};',
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  approveChangeset,
  CHANGESET_LIMITS,
  cleanChangesetMeta,
  getChangeset,
  listChangesets,
  parseChangesetPayload,
  rejectChangeset,
  stageChangeset,
} = await import('./changesets.ts');
const { readClauseDecisions, readStartupProfile, saveStartupProfile } = await import('./startup-profile.ts');
const { readCompany } = await import('./company-settings.ts');

const OWNER: Member = { email: 'founder@example.test', role: 'owner', name: 'Founder' };
const COUNSEL: Member = { email: 'ada@firm.example', role: 'counsel', name: null };
const TODAY = '2026-04-01';
const NOW = new Date('2026-04-01T12:00:00.000Z');
const CLIENT = { ip: '127.0.0.1', userAgent: 'test-agent' };

function setupDb() {
  const { db, sqlite } = testDb();
  sqlite.exec(`INSERT INTO members (email, role, name) VALUES ('${OWNER.email}', 'owner', 'Founder'), ('${COUNSEL.email}', 'counsel', NULL);`);
  return { db, sqlite };
}

test('parseChangesetPayload validates profile, clauses, and checklist, and blocks PII and empty payloads', () => {
  assert.equal(parseChangesetPayload({}, TODAY).ok, false);
  assert.equal(parseChangesetPayload({ profile: {} }, TODAY).ok, false);

  const pii = parseChangesetPayload({ profile: { companyName: 'Harbor 123-45-6789' } }, TODAY);
  assert.deepEqual(pii, { ok: false, error: 'pii_detected', field: 'profile.companyName' });

  const disabledChecklist = parseChangesetPayload(
    { checklist: [{ itemId: BASELINE.items[0]!.id, applies: false }] },
    TODAY,
    { checklistEnabled: false },
  );
  assert.deepEqual(disabledChecklist, { ok: false, error: 'checklist_disabled', field: 'checklist' });

  const dupClause = parseChangesetPayload(
    {
      clauses: [
        { clauseId: 'vesting', optionKey: 'single' },
        { clauseId: 'vesting', optionKey: 'double' },
      ],
    },
    TODAY,
  );
  assert.equal(dupClause.ok, false);

  const ok = parseChangesetPayload(
    {
      profile: { companyName: 'Harbor Labs, Inc.', entityType: 'delaware-c-corporation', formationDate: '2026-03-15' },
      clauses: [{ clauseId: 'vesting', optionKey: 'double_trigger', rationale: 'Standard founder terms' }],
      checklist: [{ itemId: BASELINE.items[0]!.id, applies: false }],
    },
    TODAY,
    { checklistEnabled: true },
  );
  assert.equal(ok.ok, true);
});

test('staging, owner-only review, and atomic approval apply profile, company_settings, clauses, and checklist', async () => {
  const { db, sqlite } = setupDb();
  const meta = cleanChangesetMeta('Sync Delaware formation', 'Captured from counsel intake.');
  assert.ok(meta);
  const parsed = parseChangesetPayload(
    {
      profile: {
        companyName: 'Harbor Labs, Inc.',
        entityType: 'delaware-c-corporation',
        formationDate: '2026-03-15',
        reportMonth: 3,
        authorizedShares: 10_000_000,
      },
      clauses: [{ clauseId: 'vesting-accel', optionKey: 'double_trigger', rationale: 'Matched signed SPA' }],
      checklist: [{ itemId: BASELINE.items[0]!.id, applies: false }],
    },
    TODAY,
  );
  assert.ok(parsed.ok);

  const staged = await stageChangeset(
    db,
    { member: COUNSEL, via: 'Claude', clientKind: 'claude' },
    { ...meta, payload: parsed.value, serialized: parsed.serialized },
    NOW,
  );
  assert.ok(staged.ok);

  // Counsel can stage but cannot list, inspect, approve, or reject changesets.
  assert.deepEqual(await listChangesets(db, COUNSEL, 'pending', NOW), []);
  assert.equal(await getChangeset(db, COUNSEL, staged.id, NOW), null);
  assert.deepEqual(await approveChangeset(db, COUNSEL, staged.id, NOW, CLIENT), { ok: false, error: 'forbidden' });
  assert.deepEqual(await rejectChangeset(db, COUNSEL, staged.id, 'other', NOW, CLIENT), { ok: false, error: 'forbidden' });

  // Owner sees it pending with exact count and changes summary.
  const listed = await listChangesets(db, OWNER, 'pending', NOW);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.changes_count, 7);

  const detail = await getChangeset(db, OWNER, staged.id, NOW);
  assert.ok(detail);
  assert.equal(detail.status, 'pending');
  assert.equal(detail.events.map((e) => e.action).join(','), 'staged');

  // Nothing is applied before approval.
  assert.equal((await readStartupProfile(db, TODAY)).companyName, null);
  assert.equal((await readClauseDecisions(db)).length, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM checklist_not_applicable').get()?.n, 0);

  // Owner approves -> atomically applies all three stores.
  const approved = await approveChangeset(db, OWNER, staged.id, NOW, CLIENT, TODAY);
  assert.deepEqual(approved, { ok: true, status: 'approved' });

  const profile = await readStartupProfile(db, TODAY);
  assert.equal(profile.companyName, 'Harbor Labs, Inc.');
  assert.equal(profile.entityType, 'delaware-c-corporation');
  assert.equal(profile.formationDate, '2026-03-15');
  assert.equal(profile.authorizedShares, 10_000_000);

  const company = await readCompany(db);
  assert.equal(company.entityType, 'delaware-c-corporation');
  assert.equal(company.formationDate, '2026-03-15');
  assert.equal(company.reportMonth, 3);

  const clauses = await readClauseDecisions(db);
  assert.equal(clauses.length, 1);
  assert.equal(clauses[0]?.clauseId, 'vesting-accel');
  assert.equal(clauses[0]?.optionKey, 'double_trigger');

  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM checklist_not_applicable').get()?.n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM checklist_events').get()?.n, 1);

  // Second decision is refused cleanly.
  assert.deepEqual(await approveChangeset(db, OWNER, staged.id, NOW, CLIENT, TODAY), { ok: false, error: 'not_pending' });
  assert.deepEqual(await rejectChangeset(db, OWNER, staged.id, 'duplicate', NOW, CLIENT), { ok: false, error: 'not_pending' });
});

test('expired changesets cannot be approved but can be rejected; pending caps enforce limit', async () => {
  const { db } = setupDb();
  const meta = cleanChangesetMeta('Old sync', 'Staged earlier.');
  assert.ok(meta);
  const parsed = parseChangesetPayload({ profile: { companyName: 'Harbor Labs, Inc.' } }, TODAY);
  assert.ok(parsed.ok);

  const staged = await stageChangeset(
    db,
    { member: OWNER, via: 'Claude', clientKind: 'claude' },
    { ...meta, payload: parsed.value, serialized: parsed.serialized },
    NOW,
  );
  assert.ok(staged.ok);

  const expiredAt = new Date(NOW.getTime() + (CHANGESET_LIMITS.ttlDays + 1) * 86_400_000);
  assert.deepEqual(await approveChangeset(db, OWNER, staged.id, expiredAt, CLIENT), { ok: false, error: 'expired' });
  assert.deepEqual(await rejectChangeset(db, OWNER, staged.id, 'not_needed', expiredAt, CLIENT), { ok: true, status: 'rejected' });

  for (let i = 0; i < CHANGESET_LIMITS.pendingPerMember; i += 1) {
    const r = await stageChangeset(
      db,
      { member: COUNSEL, via: 'Claude', clientKind: 'claude' },
      { title: `Sync ${i}`, summary: 'Batch test.', payload: parsed.value, serialized: parsed.serialized },
      NOW,
    );
    assert.equal(r.ok, true, `item ${i}`);
  }
  const over = await stageChangeset(
    db,
    { member: COUNSEL, via: 'Claude', clientKind: 'claude' },
    { title: 'One too many', summary: 'Over cap.', payload: parsed.value, serialized: parsed.serialized },
    NOW,
  );
  assert.deepEqual(over, { ok: false, error: 'pending_limit' });
});

test('approveChangeset checks status and expiry before payload rules when checklist is disabled', async () => {
  const { db, sqlite } = setupDb();
  const meta = cleanChangesetMeta('Checklist sync', 'Marks baseline item not applicable.');
  assert.ok(meta);
  const parsed = parseChangesetPayload({ checklist: [{ itemId: BASELINE.items[0]!.id, applies: false }] }, TODAY);
  assert.ok(parsed.ok);

  const approvedThenDisabled = await stageChangeset(
    db,
    { member: COUNSEL, via: 'Claude', clientKind: 'claude' },
    { ...meta, payload: parsed.value, serialized: parsed.serialized },
    NOW,
  );
  assert.ok(approvedThenDisabled.ok);
  assert.deepEqual(await approveChangeset(db, OWNER, approvedThenDisabled.id, NOW, CLIENT, TODAY), { ok: true, status: 'approved' });
  assert.deepEqual(
    await approveChangeset(db, OWNER, approvedThenDisabled.id, NOW, CLIENT, TODAY, { checklistEnabled: false }),
    { ok: false, error: 'not_pending' },
  );

  const expiredThenDisabled = await stageChangeset(
    db,
    { member: OWNER, via: 'Claude', clientKind: 'claude' },
    { ...meta, payload: parsed.value, serialized: parsed.serialized },
    NOW,
  );
  assert.ok(expiredThenDisabled.ok);
  const expiredAt = new Date(NOW.getTime() + (CHANGESET_LIMITS.ttlDays + 1) * 86_400_000);
  assert.deepEqual(
    await approveChangeset(db, OWNER, expiredThenDisabled.id, expiredAt, CLIENT, TODAY, { checklistEnabled: false }),
    { ok: false, error: 'expired' },
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mcp_changeset_events WHERE action = 'apply_failed'").get()?.n, 0);

  const pendingDisabled = await stageChangeset(
    db,
    { member: OWNER, via: 'Claude', clientKind: 'claude' },
    { ...meta, payload: parsed.value, serialized: parsed.serialized },
    NOW,
  );
  assert.ok(pendingDisabled.ok);
  assert.deepEqual(
    await approveChangeset(db, OWNER, pendingDisabled.id, NOW, CLIENT, TODAY, { checklistEnabled: false }),
    { ok: false, error: 'invalid_payload' },
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mcp_changeset_events WHERE action = 'apply_failed'").get()?.n, 1);
});

test('approved changeset transferDate drives 83(b) deadline and survives partial dirty saves and founder renames (#217, #218, #219)', async () => {
  const { db } = setupDb();
  const meta = cleanChangesetMeta('Sync equity transfer', 'Recorded SPA transfer date and founder contact.');
  assert.ok(meta);
  const parsed = parseChangesetPayload(
    {
      profile: {
        companyName: 'Harbor Labs, Inc.',
        entityType: 'delaware-c-corporation',
        formationDate: '2026-03-01',
        authorizedShares: 10_000_000,
        details: {
          transferDate: '2026-03-20',
          founders: [{ name: 'Avry Founder', email: 'avery@example.test', mailingAddress: '100 Pine St' }],
        },
      },
    },
    TODAY,
  );
  assert.ok(parsed.ok);
  const staged = await stageChangeset(
    db,
    { member: COUNSEL, via: 'Claude', clientKind: 'claude' },
    { ...meta, payload: parsed.value, serialized: parsed.serialized },
    NOW,
  );
  assert.ok(staged.ok);
  assert.deepEqual(await approveChangeset(db, OWNER, staged.id, NOW, CLIENT, TODAY), { ok: true, status: 'approved' });

  const approved = await readStartupProfile(db, TODAY);
  // 2026-03-20 + 30d = 2026-04-19 (Sun) -> shifts to Mon 2026-04-20 under 26 U.S.C. 7503.
  assert.equal(approved.election83bDue, '2026-04-20');

  const partial = await saveStartupProfile(
    db,
    OWNER,
    { details: { founders: [{ name: 'Avery Founder', previousName: 'Avry Founder', previousIndex: 0 }] } },
    new Date('2026-04-02T12:00:00.000Z'),
  );
  assert.equal(partial.entityType, 'delaware-c-corporation');
  assert.equal(partial.formationDate, '2026-03-01');
  assert.equal(partial.authorizedShares, 10_000_000);
  assert.equal(partial.election83bDue, '2026-04-20');
  assert.deepEqual(partial.details.founders, [
    { name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St' },
  ]);

  // Overlapping approveChangeset vs saveStartupProfile stays atomic when founderRevision conflicts.
  const latest = await readStartupProfile(db, TODAY);
  const conflictParsed = parseChangesetPayload({
    profile: {
      founderBaseline: ['Avery Founder'],
      founderRevision: latest.founderRevision,
      details: { founders: [{ name: 'Avery Founder', previousName: 'Avery Founder', previousIndex: 0 }, { name: 'Sam Founder', isNew: true }] },
    },
  }, TODAY);
  assert.ok(conflictParsed.ok);
  const conflictStaged = await stageChangeset(db, { member: COUNSEL, via: 'Claude', clientKind: 'claude' }, { title: 'Add Sam', summary: 'Founder add.', payload: conflictParsed.value, serialized: conflictParsed.serialized }, NOW);
  assert.ok(conflictStaged.ok);
  const [csRes, directRes] = await Promise.allSettled([
    approveChangeset(db, OWNER, conflictStaged.id, new Date('2026-04-03T12:00:00.000Z'), CLIENT, TODAY),
    saveStartupProfile(db, OWNER, { founderBaseline: ['Avery Founder'], founderRevision: latest.founderRevision, details: { founders: [{ name: 'Jordan Founder', isNew: true }] } }, new Date('2026-04-03T12:00:01.000Z')),
  ]);
  if (directRes.status === 'fulfilled') {
    assert.deepEqual(csRes, { status: 'fulfilled', value: { ok: false, error: 'invalid_payload' } });
    assert.equal((await getChangeset(db, OWNER, conflictStaged.id, NOW))?.status, 'pending');
  } else {
    assert.deepEqual(csRes, { status: 'fulfilled', value: { ok: true, status: 'approved' } });
    assert.equal((await getChangeset(db, OWNER, conflictStaged.id, NOW))?.status, 'approved');
  }
});
