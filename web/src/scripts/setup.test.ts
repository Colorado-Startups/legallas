// SPDX-License-Identifier: Apache-2.0
// Pure-Node regression tests for Formation Packet form hydration, payload preservation, and date template filling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  parseProfileInput,
  profileFieldMap,
  ProfileSaveError,
  readStartupProfile,
  saveStartupProfile,
  type StartupProfileView,
} from '../../worker/startup-profile.ts';
import { testDb } from '../../worker/sqlite-d1.ts';
import { resolveSltTemplatesDir } from '../../scripts/legal-templates-pkg.ts';
import { TEMPLATES } from '../../worker/templates.generated.ts';
import { baselineFromProfile, fillEntry, founderNamesText, founderRowsFromProfile, readFormPayload } from './setup.ts';

const TEMPLATES_DIR = resolveSltTemplatesDir();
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

test('readFormPayload preserves founder attributes on row edit and creates fresh records on Remove + Add or flat replacement (#219)', async () => {
  const { db } = testDb();
  const owner = { email: 'founder@example.test' };
  const initial = await saveStartupProfile(
    db,
    owner,
    {
      companyName: 'Harbor Labs, Inc.',
      details: {
        founders: [
          { name: 'Avry Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO', transferDate: '2026-01-10' },
          { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
        ],
      },
    },
    new Date('2026-01-20T00:00:00.000Z'),
  );

  // Edit first row spelling and append a new row.
  const rows = founderRowsFromProfile(initial);
  assert.match(rows[0]?.metaHint ?? '', /avery@example\.test/);
  assert.match(rows[0]?.metaHint ?? '', /equity 2026-01-10/);
  rows[0]!.name = 'Avery Founder';
  rows.push({ name: 'Sam Founder' });

  const renamePayload = readFormPayload(fd({}), false, initial, undefined, rows);
  assert.deepEqual(renamePayload, {
    founderBaseline: ['Avry Founder', 'Jordan Founder'],
    founderRevision: '1',
    details: {
      founders: [
        { name: 'Avery Founder', previousName: 'Avry Founder', previousIndex: 0 },
        { name: 'Jordan Founder' },
        { name: 'Sam Founder', isNew: true },
      ],
    },
  });

  const parsed = parseProfileInput(renamePayload, '2026-02-01');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error('expected valid payload');
  const saved = await saveStartupProfile(db, owner, parsed.value, new Date('2026-01-21T00:00:00.000Z'));
  assert.deepEqual(saved.details.founders, [
    { name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO', transferDate: '2026-01-10' },
    { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
    { name: 'Sam Founder' },
  ]);

  // Replacing Maya Chen with Mark Chen or Remove + Add same name must never inherit the removed founder's fields.
  for (const [buildPayload, expectedName] of [
    [(b: StartupProfileView) => readFormPayload(fd({}), false, b, undefined, [{ name: 'Mark Chen' }]), 'Mark Chen'],
    [(b: StartupProfileView) => readFormPayload(fd({ founders: 'Mark Chen' }), false, b), 'Mark Chen'],
    [(b: StartupProfileView) => readFormPayload(fd({}), false, b, undefined, [{ name: 'Maya Chen' }]), 'Maya Chen'],
  ] as const) {
    const mayaDb = testDb().db;
    const mayaBase = await saveStartupProfile(
      mayaDb,
      owner,
      { details: { founders: [{ name: 'Maya Chen', email: 'maya@example.test', transferDate: '2026-01-10' }] } },
      new Date('2026-01-22T00:00:00.000Z'),
    );
    const parsedReplace = parseProfileInput(buildPayload(mayaBase), '2026-01-23');
    assert.equal(parsedReplace.ok, true);
    if (!parsedReplace.ok) throw new Error('expected valid replace payload');
    const replaced = await saveStartupProfile(mayaDb, owner, parsedReplace.value, new Date('2026-01-23T00:00:00.000Z'));
    assert.deepEqual(replaced.details.founders, [{ name: expectedName }]);
    assert.equal(replaced.election83bDue, null);
  }

  // Adding a second founder with the same name keeps the original record intact without ambiguous_founders.
  const oneAlex = await saveStartupProfile(
    db,
    owner,
    { details: { founders: [{ name: 'Alex Kim', email: 'alex1@example.test', transferDate: '2026-01-12' }] } },
    new Date('2026-01-24T00:00:00.000Z'),
  );
  const addSame = readFormPayload(fd({}), false, oneAlex, undefined, [...founderRowsFromProfile(oneAlex), { name: 'Alex Kim' }]);
  assert.deepEqual(addSame, {
    founderBaseline: ['Alex Kim'],
    founderRevision: oneAlex.founderRevision,
    details: { founders: [{ name: 'Alex Kim' }, { name: 'Alex Kim', isNew: true }] },
  });
  const parsedAddSame = parseProfileInput(addSame, '2026-01-25');
  assert.equal(parsedAddSame.ok, true);
  if (!parsedAddSame.ok) throw new Error('expected valid second same-name payload');
  const savedTwo = await saveStartupProfile(db, owner, parsedAddSame.value, new Date('2026-01-25T00:00:00.000Z'));
  assert.deepEqual(savedTwo.details.founders, [
    { name: 'Alex Kim', email: 'alex1@example.test', transferDate: '2026-01-12' },
    { name: 'Alex Kim' },
  ]);

  // Add-only isNew save (zero positional hints) emits founderBaseline and returns 409 without erasing an out-of-tab proposal's equity date.
  const singleFounderDb = testDb().db;
  const averyOnly = await saveStartupProfile(
    singleFounderDb,
    owner,
    { details: { founders: [{ name: 'Avery Founder', email: 'avery@example.test' }] } },
    new Date('2026-01-25T00:00:00.000Z'),
  );
  const staleAddOnly = readFormPayload(fd({}), false, averyOnly, undefined, [...founderRowsFromProfile(averyOnly), { name: 'Sam Lee' }]);
  assert.deepEqual(staleAddOnly, {
    founderBaseline: ['Avery Founder'],
    founderRevision: '1',
    details: { founders: [{ name: 'Avery Founder' }, { name: 'Sam Lee', isNew: true }] },
  });
  await saveStartupProfile(
    singleFounderDb,
    owner,
    {
      details: {
        founders: [
          { name: 'Avery Founder', email: 'avery@example.test' },
          { name: 'Sam Lee', transferDate: '2026-01-10' },
        ],
      },
    },
    new Date('2026-01-25T06:00:00.000Z'),
  );
  const parsedStaleSame = parseProfileInput(staleAddOnly, '2026-01-25');
  assert.equal(parsedStaleSame.ok, true);
  if (!parsedStaleSame.ok) throw new Error('expected valid stale add payload');
  await assert.rejects(
    saveStartupProfile(singleFounderDb, owner, parsedStaleSame.value, new Date('2026-01-25T12:00:00.000Z')),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'stale_founders' && err.status === 409,
  );
  const afterStale = await readStartupProfile(singleFounderDb, '2026-01-25');
  assert.equal((afterStale.details.founders?.[1] as Record<string, unknown>)?.transferDate, '2026-01-10');
  assert.equal(afterStale.election83bDue, '2026-02-09');

  // Legacy comma-separated details.founders and details.founderNames normalize cleanly on rename.
  for (const legacy of [
    { founders: 'Avry Founder, Jordan Founder' as unknown as StartupProfileView['details']['founders'] },
    { founderNames: 'Avry Founder, Jordan Founder' },
  ]) {
    const legacyDb = testDb().db;
    const seededLegacy = await saveStartupProfile(legacyDb, owner, { details: legacy }, new Date('2026-01-25T00:00:00.000Z'));
    const legacyRows = founderRowsFromProfile(seededLegacy);
    legacyRows[0]!.name = 'Avery Founder';
    const legacyParsed = parseProfileInput(readFormPayload(fd({}), false, seededLegacy, undefined, legacyRows), '2026-01-26');
    assert.equal(legacyParsed.ok, true);
    if (!legacyParsed.ok) throw new Error('expected valid legacy rename');
    const savedLegacy = await saveStartupProfile(legacyDb, owner, legacyParsed.value, new Date('2026-01-26T00:00:00.000Z'));
    assert.deepEqual(savedLegacy.details.founders, [{ name: 'Avery Founder' }, { name: 'Jordan Founder' }]);
  }

  // Unrelated field saves preserve unnamed hidden founder records instead of marking founders dirty (#218/#219).
  const hiddenFounder = await saveStartupProfile(
    db,
    owner,
    { details: { founders: [{ name: '', transferDate: '2026-01-10' }, { name: 'Jordan Founder' }] } },
    new Date('2026-01-26T00:00:00.000Z'),
  );
  const unrelatedEdit = readFormPayload(fd({ vestingYears: '5' }), false, hiddenFounder, undefined, founderRowsFromProfile(hiddenFounder));
  assert.deepEqual(unrelatedEdit, { details: { vestingYears: 5 } });
  const parsedUnrelated = parseProfileInput(unrelatedEdit, '2026-01-27');
  assert.equal(parsedUnrelated.ok, true);
  if (!parsedUnrelated.ok) throw new Error('expected valid unrelated edit');
  const savedHidden = await saveStartupProfile(db, owner, parsedUnrelated.value, new Date('2026-01-27T00:00:00.000Z'));
  assert.deepEqual(savedHidden.details.founders, [{ name: '', transferDate: '2026-01-10' }, { name: 'Jordan Founder' }]);
  assert.equal(savedHidden.election83bDue, '2026-02-09');

  // Rosters larger than 50 names stay editable when removing a founder while still catching stale baselines.
  const largeDb = testDb().db;
  const largeSeed = await saveStartupProfile(
    largeDb,
    owner,
    { details: { founders: Array.from({ length: 51 }, (_, i) => ({ name: `Founder ${i + 1}`, email: `f${i + 1}@example.test` })) } },
    new Date('2026-01-27T00:00:00.000Z'),
  );
  const trimmedRows = founderRowsFromProfile(largeSeed);
  trimmedRows.pop();
  const trimPayload = readFormPayload(fd({}), false, largeSeed, undefined, trimmedRows);
  assert.equal((trimPayload.founderBaseline as string[]).length, 51);
  const parsedTrim = parseProfileInput(trimPayload, '2026-01-28');
  assert.equal(parsedTrim.ok, true);
  if (!parsedTrim.ok) throw new Error('expected valid >50-name baseline payload');
  const trimmedSaved = await saveStartupProfile(largeDb, owner, parsedTrim.value, new Date('2026-01-28T00:00:00.000Z'));
  assert.equal(trimmedSaved.details.founders?.length, 50);
  assert.equal((trimmedSaved.details.founders?.[49] as Record<string, unknown>)?.email, 'f50@example.test');
  await assert.rejects(
    saveStartupProfile(largeDb, owner, parsedTrim.value, new Date('2026-01-29T00:00:00.000Z')),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'stale_founders' && err.status === 409,
  );
});

test('duplicate founder names keep row identity, reject flat ambiguity and stale concurrent deletes cleanly (#219)', async () => {
  const { db } = testDb();
  const owner = { email: 'founder@example.test' };
  const seeded = await saveStartupProfile(
    db,
    owner,
    {
      details: {
        founders: [
          { name: 'Alex Kim', email: 'alex1@example.test', mailingAddress: '100 Pine St' },
          { name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' },
        ],
      },
    },
    new Date('2026-01-20T00:00:00.000Z'),
  );

  // Flat FormData string with duplicate Alex Kim must emit no positional hints and reject ambiguously.
  const flatPayload = readFormPayload(fd({ founders: 'Sam Lee, Alex A. Kim, Alex Kim' }), false, seeded);
  assert.deepEqual(flatPayload, {
    founderBaseline: ['Alex Kim', 'Alex Kim'],
    founderRevision: '1',
    details: {
      founders: [{ name: 'Sam Lee' }, { name: 'Alex A. Kim' }, { name: 'Alex Kim' }],
    },
  });
  const parsedFlat = parseProfileInput(flatPayload, '2026-01-21');
  assert.equal(parsedFlat.ok, true);
  if (!parsedFlat.ok) throw new Error('expected valid flat payload');
  await assert.rejects(
    saveStartupProfile(db, owner, parsedFlat.value, new Date('2026-01-21T00:00:00.000Z')),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'ambiguous_founders' && err.status === 400,
  );

  // Prepending Sam Lee and renaming only the first Alex Kim via row identity never swaps attributes.
  const rows = founderRowsFromProfile(seeded);
  rows[0]!.name = 'Alex A. Kim';
  const rowPayload = readFormPayload(fd({}), false, seeded, undefined, [{ name: 'Sam Lee' }, ...rows]);
  assert.deepEqual(rowPayload, {
    founderBaseline: ['Alex Kim', 'Alex Kim'],
    founderRevision: '1',
    details: {
      founders: [
        { name: 'Sam Lee', isNew: true },
        { name: 'Alex A. Kim', previousName: 'Alex Kim', previousIndex: 0 },
        { name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 },
      ],
    },
  });
  // Stale concurrent tab adding Sam Lee after another tab deleted the first Alex Kim must reject with 409 stale_founders.
  const staleAddPayload = readFormPayload(fd({}), false, seeded, undefined, [...founderRowsFromProfile(seeded), { name: 'Sam Lee' }]);
  const parsedRows = parseProfileInput(rowPayload, '2026-01-22');
  assert.equal(parsedRows.ok, true);
  if (!parsedRows.ok) throw new Error('expected valid row payload');
  const savedRows = await saveStartupProfile(db, owner, parsedRows.value, new Date('2026-01-22T00:00:00.000Z'));
  assert.deepEqual(savedRows.details.founders, [
    { name: 'Sam Lee' },
    { name: 'Alex A. Kim', email: 'alex1@example.test', mailingAddress: '100 Pine St' },
    { name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' },
  ]);
  await saveStartupProfile(
    db,
    owner,
    { details: { founders: [{ name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' }] } },
    new Date('2026-01-23T00:00:00.000Z'),
  );
  const parsedStale = parseProfileInput(staleAddPayload, '2026-01-24');
  assert.equal(parsedStale.ok, true);
  if (!parsedStale.ok) throw new Error('expected valid stale payload');
  await assert.rejects(
    saveStartupProfile(db, owner, parsedStale.value, new Date('2026-01-24T00:00:00.000Z')),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'stale_founders' && err.status === 409,
  );
});

test('two tabs loading same-name founders reject stale rename after remove + re-add (#228)', async () => {
  const { db } = testDb();
  const owner = { email: 'founder@example.test' };
  const tabA = await saveStartupProfile(db, owner, {
    details: { founders: [{ name: 'Alex Kim', email: 'alex1@example.test', transferDate: '2026-01-10' }, { name: 'Alex Kim', email: 'alex2@example.test', transferDate: '2026-01-20' }] },
  }, new Date('2026-01-20T00:00:00.000Z'));
  const tabB = await readStartupProfile(db, '2026-01-20');

  const tabBRows = founderRowsFromProfile(tabB);
  tabBRows.splice(0, 1);
  tabBRows.push({ name: 'Alex Kim' });
  const parsedB = parseProfileInput(readFormPayload(fd({}), false, tabB, undefined, tabBRows), '2026-01-21');
  if (!parsedB.ok) throw new Error('expected valid Tab B payload');
  const savedB = await saveStartupProfile(db, owner, parsedB.value, new Date('2026-01-21T00:00:00.000Z'));
  assert.notEqual(savedB.founderRevision, tabA.founderRevision);

  const tabARows = founderRowsFromProfile(tabA);
  tabARows[0]!.name = 'Alex A. Kim';
  const parsedA = parseProfileInput(readFormPayload(fd({}), false, tabA, undefined, tabARows), '2026-01-22');
  if (!parsedA.ok) throw new Error('expected valid Tab A payload');
  await assert.rejects(
    saveStartupProfile(db, owner, parsedA.value, new Date('2026-01-22T00:00:00.000Z')),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'stale_founders' && err.status === 409,
  );
  assert.deepEqual((await readStartupProfile(db, '2026-01-22')).details.founders, [
    { name: 'Alex Kim', email: 'alex2@example.test', transferDate: '2026-01-20' },
    { name: 'Alex Kim' },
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

test('Setup equityEventDate input schedules effective83bDue cleanly without using formationDate (#229)', async () => {
  const setupHtml = readFileSync(path.join(import.meta.dirname, '..', 'pages', 'setup', 'index.astro'), 'utf8');
  assert.match(setupHtml, /name="equityEventDate"/);
  assert.match(setupHtml, /id="equityEventDate"/);
  assert.match(setupHtml, /Federal\/D\.C\. legal holidays/);
  assert.match(setupHtml, /26 CFR 301\.7503-1\(b\)/);

  const { db } = testDb();
  const owner = { email: 'founder@example.test' };
  const initial = await saveStartupProfile(db, owner, { formationDate: '2026-10-15' }, new Date('2026-10-20T00:00:00.000Z'));
  assert.equal(initial.election83bDue, null);

  const payload = readFormPayload(fd({ formationDate: '2026-10-15', equityEventDate: '2026-11-01' }), false, initial);
  assert.deepEqual(payload, { details: { equityEventDate: '2026-11-01' } });
  const parsed = parseProfileInput(payload, '2026-11-10');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error('expected valid equityEventDate payload');
  const saved = await saveStartupProfile(db, owner, parsed.value, new Date('2026-11-10T00:00:00.000Z'));
  assert.equal(saved.election83bDue, '2026-12-01');
  assert.equal(saved.emberStatus, 'open');
});

test('Setup updates proposal-supplied transferDate in place without creating a competing key and shifts weekend/holiday 83(b) deadlines', async () => {
  const { db } = testDb();
  const owner = { email: 'founder@example.test' };
  const initial = await saveStartupProfile(
    db,
    owner,
    {
      formationDate: '2026-10-15',
      details: {
        transferDate: '2026-11-02',
        purchaseDate: '2026-11-15',
        founders: [{ name: 'Avery Founder', transferDate: '2026-11-20' }],
      },
    },
    new Date('2026-11-05T00:00:00.000Z'),
  );
  assert.equal(initial.election83bDue, '2026-12-02');
  const base = baselineFromProfile(initial);
  assert.equal(base.equityEventKey, 'transferDate');
  assert.equal(base.details.equityEventDate, '2026-11-02');

  // Correcting the hydrated date from 2026-11-02 -> 2026-11-09 updates details.transferDate in place while preserving purchaseDate and founder dates.
  const correctionPayload = readFormPayload(
    fd({ formationDate: '2026-10-15', equityEventDate: '2026-11-09' }),
    false,
    initial,
    base,
  );
  assert.deepEqual(correctionPayload, { details: { transferDate: '2026-11-09' } });
  const parsedCorrection = parseProfileInput(correctionPayload, '2026-11-10');
  assert.equal(parsedCorrection.ok, true);
  if (!parsedCorrection.ok) throw new Error('expected valid transferDate correction');
  const corrected = await saveStartupProfile(db, owner, parsedCorrection.value, new Date('2026-11-10T00:00:00.000Z'));
  assert.equal(corrected.details.transferDate, '2026-11-09');
  assert.equal(corrected.details.equityEventDate, undefined);
  assert.equal(corrected.details.purchaseDate, '2026-11-15');
  assert.deepEqual(corrected.details.founders, [{ name: 'Avery Founder', transferDate: '2026-11-20' }]);
  assert.equal(corrected.election83bDue, '2026-12-09');

  // Setup saves whose 30th day lands on a weekend (2026-11-26 + 30d = 2026-12-26 Sat -> Mon 2026-12-28) shift under 26 U.S.C. 7503.
  const weekendDb = testDb().db;
  const weekendSeed = await saveStartupProfile(weekendDb, owner, { formationDate: '2026-10-15' }, new Date('2026-11-28T00:00:00.000Z'));
  const weekendParsed = parseProfileInput(
    readFormPayload(fd({ formationDate: '2026-10-15', equityEventDate: '2026-11-26' }), false, weekendSeed),
    '2026-11-28',
  );
  if (!weekendParsed.ok) throw new Error('expected valid weekend equityEventDate');
  const weekendSaved = await saveStartupProfile(weekendDb, owner, weekendParsed.value, new Date('2026-11-28T00:00:00.000Z'));
  assert.equal(weekendSaved.election83bDue, '2026-12-28');

  // Setup save where day 30 is Saturday and Monday is Memorial Day (2026-04-23 + 30d = 2026-05-23 Sat, Mon 2026-05-25 Memorial Day -> Tue 2026-05-26).
  const holidayDb = testDb().db;
  const holidaySeed = await saveStartupProfile(holidayDb, owner, { formationDate: '2026-04-01' }, new Date('2026-04-25T00:00:00.000Z'));
  const holidayParsed = parseProfileInput(
    readFormPayload(fd({ formationDate: '2026-04-01', equityEventDate: '2026-04-23' }), false, holidaySeed),
    '2026-04-25',
  );
  if (!holidayParsed.ok) throw new Error('expected valid holiday equityEventDate');
  const holidaySaved = await saveStartupProfile(holidayDb, owner, holidayParsed.value, new Date('2026-04-25T00:00:00.000Z'));
  assert.equal(holidaySaved.election83bDue, '2026-05-26');
});
