// SPDX-License-Identifier: Apache-2.0
// Pure-Node regression tests for Formation Packet form hydration, payload preservation, and date template filling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  parseProfileInput,
  profileFieldMap,
  readStartupProfile,
  saveStartupProfile,
  type StartupProfileView,
} from '../../worker/startup-profile.ts';
import { testDb } from '../../worker/sqlite-d1.ts';
import { TEMPLATES } from '../../worker/templates.generated.ts';
import { baselineFromProfile, fillEntry, founderNamesText, readFormPayload } from './setup.ts';

const TEMPLATES_DIR = path.join(import.meta.dirname, '..', '..', '..', 'templates');
const makeProfile = (details: StartupProfileView['details'] = {}): StartupProfileView => ({
  companyName: 'Harbor Labs, Inc.', entityType: 'delaware-c-corporation', formationDate: '2026-01-15', reportMonth: 1,
  registeredAgentName: 'Harbor Registered Agent LLC', registeredAgentStreet: '100 Pine Street, Denver, CO 80202',
  registeredAgentMailing: null, principalStreet: '200 Market Street, Denver, CO 80202', principalMailing: null,
  authorizedShares: 10_000_000, einStatus: 'not_applied', election83bDue: '2026-02-14', election83bFiled: false,
  daysLeft: 13, emberStatus: 'open', details, updatedBy: 'founder@example.test', updatedAt: '2026-01-20T00:00:00.000Z',
});
const fd = (entries: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(entries)) form.set(k, v);
  return form;
};

test('founderNamesText handles structured founders and plain string entries (#211)', () => {
  const mixed = makeProfile({ founders: ['Avery Founder' as unknown as { name: string }, { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' }] });
  assert.equal(founderNamesText(mixed), 'Avery Founder, Jordan Founder');
  assert.equal(founderNamesText(makeProfile({ founders: 'Avery Founder, Jordan Founder' as unknown as never })), 'Avery Founder, Jordan Founder');
});

test('readFormPayload omits unchanged founders (even with unspaced commas) and sends name-only entries on edits (#211)', () => {
  const current = makeProfile({ founders: [{ name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St' }, { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' }] });
  const base = { companyName: 'Harbor Labs, Inc.', entityType: 'delaware-c-corporation', formationDate: '2026-01-15', founders: founderNamesText(current) };

  const unrelated = readFormPayload(fd({ ...base, companyName: 'Harbor Labs, Corp.' }), false, current);
  assert.deepEqual(unrelated, { companyName: 'Harbor Labs, Corp.' });
  assert.equal('details' in unrelated, false);

  const added = readFormPayload(fd({ ...base, founders: 'Avery Founder, Jordan Founder, Sam Founder' }), false, current);
  assert.deepEqual((added.details as Record<string, unknown>).founders, [{ name: 'Avery Founder' }, { name: 'Jordan Founder' }, { name: 'Sam Founder' }]);
  assert.deepEqual((readFormPayload(fd({ ...base, founders: '' }), false, current).details as Record<string, unknown>).founders, []);

  const cases: Array<[StartupProfileView['details']['founders'], string]> = [
    [[{ name: 'Alex Kim,Jr.', email: 'alex@example.test' }], 'Alex Kim,Jr.'],
    ['Avery Founder,Jordan Founder' as unknown as [], 'Avery Founder,Jordan Founder'],
  ];
  for (const [founders, val] of cases) {
    const res = readFormPayload(fd({ ...base, companyName: 'Harbor Labs, Corp.', founders: val }), false, makeProfile({ founders }));
    assert.deepEqual(res, { companyName: 'Harbor Labs, Corp.' });
  }
});

test('readFormPayload sends only dirty fields so concurrent saves are not overwritten (#218)', async () => {
  const { db } = testDb();
  const owner = { email: 'founder@example.test' };
  const t0 = new Date('2026-01-20T00:00:00.000Z');
  const initial = await saveStartupProfile(
    db,
    owner,
    {
      companyName: 'Harbor Labs, Inc.',
      entityType: 'undecided',
      formationDate: null,
      authorizedShares: 1_000_000,
      registeredAgentName: 'Harbor Agent',
      registeredAgentStreet: '100 Pine St',
      principalStreet: '200 Market St',
      principalMailing: null,
      election83bFiled: false,
      details: {
        incorporatorName: 'Avery Founder',
        governingState: null,
        founders: [{ name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St' }],
        vestingYears: 4,
        cliffMonths: 12,
        optionPoolPct: 10,
        targetRaiseUsd: null,
        valuationCapUsd: null,
      },
    },
    t0,
  );

  const rendered = {
    companyName: initial.companyName ?? '',
    entityType: initial.entityType,
    formationDate: initial.formationDate ?? '',
    authorizedShares: String(initial.authorizedShares ?? ''),
    registeredAgentName: initial.registeredAgentName ?? '',
    registeredAgentStreet: initial.registeredAgentStreet ?? '',
    principalStreet: initial.principalStreet ?? '',
    principalMailing: initial.principalMailing ?? '',
    incorporatorName: String(initial.details.incorporatorName ?? ''),
    governingState: String(initial.details.governingState ?? ''),
    founders: founderNamesText(initial),
    vestingYears: String(initial.details.vestingYears ?? ''),
    cliffMonths: String(initial.details.cliffMonths ?? ''),
    optionPoolPct: String(initial.details.optionPoolPct ?? ''),
    targetRaiseUsd: String(initial.details.targetRaiseUsd ?? ''),
    valuationCapUsd: String(initial.details.valuationCapUsd ?? ''),
  };

  assert.deepEqual(readFormPayload(fd(rendered), false, initial), {});
  assert.deepEqual(readFormPayload(fd({ ...rendered, vestingYears: '5' }), false, initial), { details: { vestingYears: 5 } });
  assert.deepEqual(readFormPayload(fd(rendered), true, initial), { election83bFiled: true });
  assert.deepEqual(readFormPayload(fd({ ...rendered, registeredAgentName: '' }), false, initial), { registeredAgentName: null });

  // Concurrent approval in another tab updates entityType, formationDate, shares, raise, and founder email.
  await saveStartupProfile(
    db,
    owner,
    {
      entityType: 'delaware-c-corporation',
      formationDate: '2026-02-01',
      authorizedShares: 10_000_000,
      election83bFiled: true,
      details: {
        targetRaiseUsd: 1_500_000,
        valuationCapUsd: 8_000_000,
        governingState: 'Delaware',
        founders: [{ name: 'Avery Founder', email: 'avery.updated@example.test', mailingAddress: '100 Pine St' }],
      },
    },
    new Date('2026-01-21T00:00:00.000Z'),
  );

  // Stale tab edits only companyName and submits against its T0 baseline.
  const staleBaseline = baselineFromProfile(initial);
  const delta = readFormPayload(fd({ ...rendered, companyName: 'Harbor Labs, Corp.' }), false, initial, staleBaseline);
  assert.deepEqual(delta, { companyName: 'Harbor Labs, Corp.' });
  const parsed = parseProfileInput(delta, '2026-02-01');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error('expected valid payload');
  await saveStartupProfile(db, owner, parsed.value, new Date('2026-01-22T00:00:00.000Z'));

  const latest = await readStartupProfile(db, '2026-02-01');
  assert.equal(latest.companyName, 'Harbor Labs, Corp.');
  assert.equal(latest.entityType, 'delaware-c-corporation');
  assert.equal(latest.formationDate, '2026-02-01');
  assert.equal(latest.authorizedShares, 10_000_000);
  assert.equal(latest.election83bFiled, true);
  assert.equal(latest.details.targetRaiseUsd, 1_500_000);
  assert.equal(latest.details.valuationCapUsd, 8_000_000);
  assert.equal(latest.details.governingState, 'Delaware');
  assert.deepEqual(latest.details.founders, [{ name: 'Avery Founder', email: 'avery.updated@example.test', mailingAddress: '100 Pine St' }]);
});

test('readFormPayload carries rename metadata for founder spelling fixes and preserves attributes in SQLite (#219)', async () => {
  const { db } = testDb();
  const owner = { email: 'founder@example.test' };
  const initial = await saveStartupProfile(
    db,
    owner,
    {
      companyName: 'Harbor Labs, Inc.',
      details: {
        founders: [
          { name: 'Avry Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' },
          { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
        ],
      },
    },
    new Date('2026-01-20T00:00:00.000Z'),
  );

  // Correct spelling of first founder while adding a third founder.
  const renamePayload = readFormPayload(
    fd({ founders: 'Avery Founder, Jordan Founder, Sam Founder' }),
    false,
    initial,
  );
  assert.deepEqual(renamePayload, {
    details: {
      founders: [
        { name: 'Avery Founder', previousName: 'Avry Founder', previousIndex: 0 },
        { name: 'Jordan Founder' },
        { name: 'Sam Founder' },
      ],
    },
  });

  const parsed = parseProfileInput(renamePayload, '2026-02-01');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error('expected valid payload');
  const saved = await saveStartupProfile(db, owner, parsed.value, new Date('2026-01-21T00:00:00.000Z'));
  assert.deepEqual(saved.details.founders, [
    { name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' },
    { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
    { name: 'Sam Founder' },
  ]);

  // Accent fix, initial expansion, and reorder preserve saved attributes; replacing with a different person does not.
  const accentBase = makeProfile({
    founders: [
      { name: 'Jose Garcia', email: 'jose@example.test' },
      { name: 'J. Doe', email: 'jane@example.test' },
    ],
  });
  const accentEdit = readFormPayload(fd({ founders: 'Jane Doe, José García' }), false, accentBase);
  assert.deepEqual((accentEdit.details as Record<string, unknown>).founders, [
    { name: 'Jane Doe', previousName: 'J. Doe', previousIndex: 1 },
    { name: 'José García', previousName: 'Jose Garcia', previousIndex: 0 },
  ]);

  const replaced = readFormPayload(fd({ founders: 'Sam Founder, Jordan Founder' }), false, saved);
  assert.deepEqual((replaced.details as Record<string, unknown>).founders, [
    { name: 'Sam Founder' },
    { name: 'Jordan Founder' },
  ]);
});

test('fillEntry leaves Section 83(b) and Founder Stock Purchase event dates unfilled when only formationDate is set (#212)', () => {
  const fieldMap = profileFieldMap(makeProfile({ founders: [{ name: 'Avery Founder' }] }), []);
  for (const slug of ['founders/section-83b-election.md', 'founders/founder-stock-purchase.md']) {
    const filled = fillEntry(TEMPLATES.find((t) => t.path === slug)!, readFileSync(path.join(TEMPLATES_DIR, slug), 'utf8'), fieldMap);
    assert.doesNotMatch(filled.markdown, /2026-01-15/, `${slug} must not fill event dates with formationDate`);
    assert.ok(filled.remainingKeys.includes('SIGNING_DATE'));
    assert.ok(filled.remainingKeys.includes(slug.includes('83b') ? 'TRANSFER_DATE' : 'PURCHASE_DATE'));
  }
});
