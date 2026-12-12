// SPDX-License-Identifier: Apache-2.0
// Startup profile storage, validation, 83(b) dates, clause decisions and template field mapping over real SQLite.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testDb } from './sqlite-d1.ts';
import { readCompany, saveCompany } from './company-settings.ts';
import {
  ProfileSaveError,
  STARTUP_ENTITY_TYPES,
  parseClauseInput,
  parseProfileInput,
  profileFieldMap,
  readClauseDecisions,
  readStartupProfile,
  saveClauseDecision,
  saveStartupProfile,
  type StartupProfileInput,
} from './startup-profile.ts';
import { isWeekendOrLegalHolidayMs, parseExtraHolidayDays, parseIsoDayMs, section83bDueDate } from './section-83b.ts';

const OWNER = { email: 'founder@example.test' };
const TODAY = '2026-02-01';
const NOW = new Date('2026-02-01T12:00:00.000Z');

function input(raw: Record<string, unknown>): StartupProfileInput {
  const parsed = parseProfileInput(raw, TODAY);
  assert.equal(parsed.ok, true);
  return parsed.ok ? parsed.value : {};
}

test('parseProfileInput accepts every startup entity type, including undecided', () => {
  assert.deepEqual(STARTUP_ENTITY_TYPES, ['delaware-c-corporation', 'colorado-llc', 'colorado-corporation', 'delaware-llc', 'undecided']);
  for (const entityType of STARTUP_ENTITY_TYPES) {
    const parsed = parseProfileInput({ entityType }, TODAY);
    assert.deepEqual(parsed, { ok: true, value: { entityType } });
  }
  assert.equal(parseProfileInput({ entityType: 'de_ccorp' }, TODAY).ok, false);
});

test('saveStartupProfile synchronizes every entity type and maps undecided to unset company facts', async () => {
  for (const entityType of STARTUP_ENTITY_TYPES) {
    const { db, sqlite } = testDb();
    await saveStartupProfile(db, OWNER, { entityType, formationDate: '2026-01-15', reportMonth: 1 }, NOW);
    const row = sqlite.prepare('SELECT entity_type, formation_date, report_month FROM company_settings ORDER BY id DESC LIMIT 1').get() as Record<string, unknown>;
    assert.equal(row.entity_type, entityType === 'undecided' ? null : entityType);
    assert.equal(row.formation_date, '2026-01-15');
    assert.equal(row.report_month, 1);
  }
});

test('readStartupProfile falls back to company_settings before the first profile row', async () => {
  const { db, sqlite } = testDb();
  sqlite
    .prepare("INSERT INTO company_settings (entity_type, formation_date, report_month, set_by, set_at) VALUES ('colorado-corporation', '2026-01-15', 1, 'founder@example.test', '2026-01-20T00:00:00.000Z')")
    .run();
  const profile = await readStartupProfile(db, TODAY);
  assert.equal(profile.entityType, 'colorado-corporation');
  assert.equal(profile.formationDate, '2026-01-15');
  assert.equal(profile.reportMonth, 1);
  assert.equal(profile.election83bDue, null);
  assert.equal(profile.daysLeft, null);
  assert.equal(profile.emberStatus, 'unscheduled');
  assert.equal(profile.updatedBy, 'founder@example.test');
});

test('saveStartupProfile appends, merges partial writes and synchronizes company_settings', async () => {
  const { db, sqlite } = testDb();
  const first = await saveStartupProfile(
    db,
    OWNER,
    input({
      companyName: 'Harbor Labs, Inc.',
      entityType: 'delaware-c-corporation',
      formationDate: '2026-01-15',
      reportMonth: 1,
      registeredAgentName: 'Harbor Registered Agent LLC',
      registeredAgentStreet: '100 Pine Street, Denver, CO 80202',
      registeredAgentMailing: '100 Pine Street, Denver, CO 80202',
      principalStreet: '200 Market Street, Denver, CO 80202',
      principalMailing: 'PO Box 100, Denver, CO 80201',
      authorizedShares: 10_000_000,
      einStatus: 'applied',
      details: {
        incorporatorName: 'Avery Founder',
        incorporatorMailingAddress: '200 Market Street, Denver, CO 80202',
        founders: [{ name: 'Avery Founder' }, { name: 'Jordan Founder' }],
        vestingYears: 4,
        cliffMonths: 12,
      },
    }),
    NOW,
  );
  assert.equal(first.companyName, 'Harbor Labs, Inc.');
  assert.equal(first.election83bDue, null);
  assert.equal(first.updatedBy, OWNER.email);

  const company = sqlite.prepare('SELECT entity_type, formation_date, report_month FROM company_settings ORDER BY id DESC LIMIT 1').get() as Record<string, unknown>;
  assert.equal(company.entity_type, 'delaware-c-corporation');
  assert.equal(company.formation_date, '2026-01-15');
  assert.equal(company.report_month, 1);

  const second = await saveStartupProfile(db, OWNER, input({ entityType: 'colorado-llc', details: { paymentDays: 30 } }), new Date('2026-02-02T12:00:00.000Z'));
  assert.equal(second.entityType, 'colorado-llc');
  assert.equal(second.companyName, 'Harbor Labs, Inc.');
  assert.equal(second.formationDate, '2026-01-15');
  assert.equal(second.details.incorporatorName, 'Avery Founder');
  assert.equal(second.details.paymentDays, 30);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 2);
  assert.equal(sqlite.prepare('SELECT entity_type FROM company_settings ORDER BY id DESC LIMIT 1').get()?.entity_type, 'colorado-llc');
});

test('a newer checklist save overrides company facts without fabricating or shifting the 83(b) clock (#217)', async () => {
  const { db, sqlite } = testDb();
  await saveStartupProfile(db, OWNER, {
    companyName: 'Harbor Labs, Inc.', entityType: 'delaware-c-corporation',
    formationDate: '2026-01-01', reportMonth: 1,
  }, NOW);
  assert.equal((await readStartupProfile(db, TODAY)).emberStatus, 'unscheduled');
  await saveCompany(db, OWNER, {
    entityType: 'colorado-llc', formationDate: '2026-02-01', reportMonth: 3,
  }, new Date('2026-02-03T12:00:00.000Z'));
  const view = await readStartupProfile(db, '2026-02-05');
  assert.deepEqual([view.entityType, view.formationDate, view.reportMonth], ['colorado-llc', '2026-02-01', 3]);
  assert.deepEqual([view.election83bDue, view.daysLeft, view.emberStatus], [null, null, 'unscheduled']);
  assert.equal(view.companyName, 'Harbor Labs, Inc.');

  const saved = await saveStartupProfile(db, OWNER, { details: { vestingYears: 4, transferDate: '2026-01-05' } }, new Date('2026-02-04T12:00:00.000Z'));
  assert.deepEqual([saved.entityType, saved.formationDate, saved.reportMonth], ['colorado-llc', '2026-02-01', 3]);
  assert.equal(saved.election83bDue, '2026-02-04');
  assert.equal((await readCompany(db)).entityType, 'colorado-llc');
  await saveCompany(db, OWNER, { entityType: null, formationDate: null, reportMonth: null }, new Date('2026-02-05T12:00:00.000Z'));
  const cleared = await readStartupProfile(db, '2026-02-06');
  assert.deepEqual([cleared.entityType, cleared.formationDate, cleared.reportMonth], ['undecided', null, null]);
  assert.deepEqual([cleared.election83bDue, cleared.daysLeft, cleared.emberStatus], ['2026-02-04', -2, 'overdue']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 2);
});

test('a checklist edit keeps an explicitly chosen 83(b) due date', async () => {
  const { db } = testDb();
  await saveStartupProfile(db, OWNER, { formationDate: '2026-01-01', election83bDue: '2026-02-20' }, NOW);
  await saveCompany(db, OWNER, { formationDate: '2026-02-01' }, new Date('2026-02-02T12:00:00.000Z'));
  const view = await readStartupProfile(db, '2026-02-05');
  assert.equal(view.formationDate, '2026-02-01');
  assert.equal(view.election83bDue, '2026-02-20');
  assert.equal(view.daysLeft, 15);
});

test('combined details over the limit fail before either table is written', async () => {
  const { db, sqlite } = testDb();
  await saveStartupProfile(db, OWNER, input({ details: { first: 'a'.repeat(10 * 1024) } }), NOW);
  await assert.rejects(
    saveStartupProfile(db, OWNER, input({ entityType: 'colorado-llc', details: { second: 'b'.repeat(10 * 1024) } }), new Date('2026-02-02T12:00:00.000Z')),
    (error: unknown) => error instanceof ProfileSaveError && error.code === 'details_too_large' && error.status === 400,
  );
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM company_settings').get()?.n, 0);
  assert.equal((await readStartupProfile(db, TODAY)).details.second, undefined);
});

test('profile and checklist rows commit atomically; unchanged company facts avoid a second insert', async () => {
  const { db, sqlite } = testDb();
  const block = () => sqlite.exec(`CREATE TRIGGER company_settings_block BEFORE INSERT ON company_settings
    BEGIN SELECT RAISE(ABORT, 'blocked company sync'); END`);
  block();
  await assert.rejects(saveStartupProfile(db, OWNER, {
    companyName: 'Harbor Labs, Inc.', entityType: 'colorado-llc',
  }, NOW), /blocked company sync/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM company_settings').get()?.n, 0);

  sqlite.exec('DROP TRIGGER company_settings_block');
  await saveStartupProfile(db, OWNER, { entityType: 'colorado-llc' }, NOW);
  block();
  await saveStartupProfile(db, OWNER, { entityType: 'colorado-llc', details: { cliffMonths: 12 } }, new Date('2026-02-02T12:00:00.000Z'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 2);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM company_settings').get()?.n, 1);
  await assert.rejects(saveStartupProfile(db, OWNER, { entityType: 'delaware-llc' }, new Date('2026-02-03T12:00:00.000Z')), /blocked company sync/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 2);
  assert.equal((await readCompany(db)).entityType, 'colorado-llc');
});

test('the 83(b) clock derives thirty calendar days from explicit transfer/purchase/issuance dates, ignores formationDate and grants, picks earliest across profile and founders, and respects overrides (#217)', async () => {
  const state = async (
    formationDate: string | null,
    today: string,
    filed = false,
    override: string | null = null,
    details: Record<string, unknown> = {},
  ) => {
    const { db } = testDb();
    const profile = await saveStartupProfile(db, OWNER, { formationDate, election83bDue: override, election83bFiled: filed, details }, new Date(`${today}T12:00:00.000Z`));
    return { due: profile.election83bDue, daysLeft: profile.daysLeft, status: profile.emberStatus };
  };
  assert.deepEqual(await state(null, '2026-02-01'), { due: null, daysLeft: null, status: 'unscheduled' });
  assert.deepEqual(await state('2026-01-01', '2026-01-21'), { due: null, daysLeft: null, status: 'unscheduled' });
  assert.deepEqual(await state('2026-01-01', '2026-01-21', true), { due: null, daysLeft: null, status: 'filed' });
  // Option grants alone never start an 83(b) clock and never mask a later share transfer.
  assert.deepEqual(await state('2025-12-15', '2026-02-05', false, null, { grantDate: '2026-01-01', optionGrantDate: '2026-01-02', equityGrantDate: '2026-01-03' }), { due: null, daysLeft: null, status: 'unscheduled' });
  assert.deepEqual(await state('2025-12-15', '2026-02-20', false, null, { grantDate: '2026-02-01', transferDate: '2026-02-15' }), { due: '2026-03-17', daysLeft: 25, status: 'open' });
  // Weekday 30th day (2026-01-04 + 30d = 2026-02-03 Tue) stays on day 30.
  assert.deepEqual(await state('2025-12-15', '2026-01-24', false, null, { transferDate: '2026-01-04' }), { due: '2026-02-03', daysLeft: 10, status: 'urgent' });
  assert.deepEqual(await state('2025-12-15', '2026-01-23', false, null, { purchaseDate: '2026-01-04' }), { due: '2026-02-03', daysLeft: 11, status: 'open' });
  assert.deepEqual(await state('2025-12-15', '2026-02-04', false, null, { issuanceDate: '2026-01-04' }), { due: '2026-02-03', daysLeft: -1, status: 'overdue' });
  assert.deepEqual(await state('2025-12-15', '2026-02-04', true, null, { issueDate: '2026-01-04' }), { due: '2026-02-03', daysLeft: -1, status: 'filed' });
  // 26 U.S.C. 7503 shifts weekend and legal-holiday deadlines to the next business day, while leaving explicit overrides untouched.
  // 2026-01-01 + 30d = 2026-01-31 (Sat) -> Mon 2026-02-02; 2026-11-26 + 30d = 2026-12-26 (Sat) -> Mon 2026-12-28.
  assert.deepEqual(await state('2025-12-15', '2026-01-21', false, null, { transferDate: '2026-01-01' }), { due: '2026-02-02', daysLeft: 12, status: 'open' });
  assert.deepEqual(await state('2025-12-15', '2026-12-15', false, null, { transferDate: '2026-11-26' }), { due: '2026-12-28', daysLeft: 13, status: 'open' });
  // 2026-04-23 + 30d = 2026-05-23 (Sat), Sun 2026-05-24, Mon 2026-05-25 (Memorial Day) -> Tue 2026-05-26.
  assert.deepEqual(await state('2025-12-15', '2026-05-15', false, null, { transferDate: '2026-04-23' }), { due: '2026-05-26', daysLeft: 11, status: 'open' });
  // 2026-06-03 + 30d = 2026-07-03 (Fri observed Independence Day), Sat Jul 4, Sun Jul 5 -> Mon 2026-07-06.
  assert.deepEqual(await state('2025-12-15', '2026-06-20', false, null, { transferDate: '2026-06-03' }), { due: '2026-07-06', daysLeft: 16, status: 'open' });
  // Explicit election83bDue override is preserved even if it falls on a weekend (2026-02-22 Sun).
  assert.deepEqual(await state('2026-01-01', '2026-02-01', false, '2026-02-22', { transferDate: '2026-01-05' }), { due: '2026-02-22', daysLeft: 21, status: 'open' });
  // Historical holiday effective-year boundaries under 26 U.S.C. 7503 / D.C. Code 28-2701:
  // Juneteenth (eff. 2021): 2019-05-20 + 30d = Wed 2019-06-19 stays 2019-06-19; 2021-05-19 -> observed Fri 2021-06-18 shifts to Mon 2021-06-21; 2024-05-20 -> Thu 2024-06-20.
  assert.deepEqual(await state('2019-05-01', '2019-06-01', false, null, { transferDate: '2019-05-20' }), { due: '2019-06-19', daysLeft: 18, status: 'open' });
  assert.deepEqual(await state('2021-05-01', '2021-06-01', false, null, { transferDate: '2021-05-19' }), { due: '2021-06-21', daysLeft: 20, status: 'open' });
  assert.deepEqual(await state('2024-05-01', '2024-06-01', false, null, { transferDate: '2024-05-20' }), { due: '2024-06-20', daysLeft: 19, status: 'open' });
  // D.C. Emancipation Day (D.C. Law 16-91, eff. Apr 7, 2006): 2005-03-16 (Fri Apr 15) stays unshifted; 2006-03-18 (observed Mon Apr 17), 2007-03-17 (Mon Apr 16), and 2016-03-16 (observed Fri Apr 15) shift.
  assert.deepEqual(await state('2005-03-01', '2005-04-01', false, null, { transferDate: '2005-03-16' }), { due: '2005-04-15', daysLeft: 14, status: 'open' });
  assert.deepEqual(await state('2006-03-01', '2006-04-01', false, null, { transferDate: '2006-03-18' }), { due: '2006-04-18', daysLeft: 17, status: 'open' });
  assert.deepEqual(await state('2007-03-01', '2007-04-01', false, null, { transferDate: '2007-03-17' }), { due: '2007-04-17', daysLeft: 16, status: 'open' });
  assert.deepEqual(await state('2016-03-01', '2016-04-01', false, null, { transferDate: '2016-03-16' }), { due: '2016-04-18', daysLeft: 17, status: 'open' });
  // MLK Jr. Day: unshifted pre-1976 (1975-01-15), Sunday-only rule 1976-1982 (1976-12-15 -> Fri 1977-01-14 stays, 1980-01-15 -> 1980-01-16 shifts, 1982-01-18 stays), Sat->Fri from D.C. Law 4-77 (1982-12-15 -> Fri 1983-01-14 shifts to Mon 1983-01-17), 3rd Mon Jan from 1986 (1986-01-20 -> 1986-01-21); 1985-01-20 Sun Inauguration Day observes Mon 1985-01-21 -> Tue 1985-01-22.
  assert.deepEqual(await state('1974-12-01', '1975-01-01', false, null, { transferDate: '1974-12-16' }), { due: '1975-01-15', daysLeft: 14, status: 'open' });
  assert.deepEqual(await state('1976-12-01', '1977-01-01', false, null, { transferDate: '1976-12-15' }), { due: '1977-01-14', daysLeft: 13, status: 'open' });
  assert.deepEqual(await state('1979-12-01', '1980-01-01', false, null, { transferDate: '1979-12-16' }), { due: '1980-01-16', daysLeft: 15, status: 'open' });
  assert.deepEqual(await state('1981-12-01', '1982-01-01', false, null, { transferDate: '1981-12-19' }), { due: '1982-01-18', daysLeft: 17, status: 'open' });
  assert.deepEqual(await state('1982-12-01', '1983-01-01', false, null, { transferDate: '1982-12-15' }), { due: '1983-01-17', daysLeft: 16, status: 'open' });
  assert.deepEqual(await state('1984-12-01', '1985-01-01', false, null, { transferDate: '1984-12-22' }), { due: '1985-01-22', daysLeft: 21, status: 'open' });
  assert.deepEqual(await state('1985-12-01', '1986-01-01', false, null, { transferDate: '1985-12-21' }), { due: '1986-01-21', daysLeft: 20, status: 'open' });
  // Uniform Monday Holiday Act (1971) & Veterans Day (4th Mon Oct 1971-1977, Nov 11 otherwise) & Inauguration Day (2017-01-20 -> 2017-01-23).
  assert.deepEqual(await state('1970-09-01', '1970-10-01', false, null, { transferDate: '1970-09-12' }), { due: '1970-10-12', daysLeft: 11, status: 'open' });
  assert.deepEqual(await state('1975-09-01', '1975-10-10', false, null, { transferDate: '1975-09-27' }), { due: '1975-10-28', daysLeft: 18, status: 'open' });
  assert.deepEqual(await state('1975-10-01', '1975-10-25', false, null, { transferDate: '1975-10-12' }), { due: '1975-11-11', daysLeft: 17, status: 'open' });
  assert.deepEqual(await state('1978-09-01', '1978-10-10', false, null, { transferDate: '1978-09-23' }), { due: '1978-10-23', daysLeft: 13, status: 'open' });
  assert.deepEqual(await state('2016-12-01', '2017-01-05', false, null, { transferDate: '2016-12-21' }), { due: '2017-01-23', daysLeft: 18, status: 'open' });
  // Earliest date across profile-level details and all founder entries (with option grants ignored).
  assert.deepEqual(
    await state('2025-12-15', '2026-02-05', false, null, {
      transferDate: '2026-02-15',
      founders: [{ name: 'Avery Founder', optionGrantDate: '2026-01-05', purchaseDate: '2026-02-01' }, { name: 'Jordan Founder', transferDate: '2026-02-10' }],
    }),
    { due: '2026-03-03', daysLeft: 26, status: 'open' },
  );
  assert.deepEqual(
    await state('2025-12-15', '2026-02-05', false, null, {
      transferDate: '2026-02-01',
      founders: [{ name: 'Avery Founder', purchaseDate: '2026-02-20' }],
    }),
    { due: '2026-03-03', daysLeft: 26, status: 'open' },
  );
  // When one founder has both purchaseDate and a later transferDate, the earlier key wins regardless of key order.
  assert.deepEqual(
    await state('2025-12-15', '2026-02-05', false, null, {
      founders: [{ name: 'Avery Founder', transferDate: '2026-02-15', purchaseDate: '2026-02-01' }],
    }),
    { due: '2026-03-03', daysLeft: 26, status: 'open' },
  );
  assert.deepEqual(await state('2026-01-01', '2026-02-01', false, '2026-02-20', { transferDate: '2026-01-05' }), { due: '2026-02-20', daysLeft: 19, status: 'open' });
  // Conservative Federal/D.C. baseline without extraHolidays leaves 2026-06-24 + 30d = 2026-07-24 (Fri) unshifted (#231).
  assert.deepEqual(await state('2026-06-01', '2026-07-01', false, null, { transferDate: '2026-06-24' }), { due: '2026-07-24', daysLeft: 23, status: 'open' });
});

test('section83bDueDate keeps Federal/D.C. baseline by default and shifts explicit IRS service-center statewide holidays under 26 CFR 301.7503-1(b) (#231)', () => {
  assert.equal(section83bDueDate('2026-06-24'), '2026-07-24');
  // Ogden UT IRS Service Center statewide holiday (Utah Pioneer Day on Fri 2026-07-24) rolls past Sat/Sun to Mon 2026-07-27.
  assert.equal(section83bDueDate('2026-06-24', { extraHolidays: ['2026-07-24'] }), '2026-07-27');

  const parsed = parseExtraHolidayDays(['2026-07-24', '2026-02-30', 'not-a-date']);
  const pioneerMs = parseIsoDayMs('2026-07-24');
  assert.ok(pioneerMs !== null);
  assert.equal(parsed.size, 1);
  assert.equal(isWeekendOrLegalHolidayMs(pioneerMs), false);
  assert.equal(isWeekendOrLegalHolidayMs(pioneerMs, parsed), true);
  assert.equal(isWeekendOrLegalHolidayMs(pioneerMs, { extraHolidays: ['2026-07-24'] }), true);
});

test('parseProfileInput rejects printed numbers at the top level and inside nested details', () => {
  const top = parseProfileInput({ companyName: 'Harbor Labs 123-45-6789' }, TODAY);
  assert.deepEqual(top, { ok: false, error: 'pii_detected', field: 'companyName' });
  const nested = parseProfileInput({ details: { founders: [{ name: 'Avery 123-45-6789' }] } }, TODAY);
  assert.deepEqual(nested, { ok: false, error: 'pii_detected', field: 'details.founders[0].name' });
  const flat = parseProfileInput({ founderNotes: { taxId: 'SSN 123456789' } }, TODAY);
  assert.equal(flat.ok, false);
  assert.equal(flat.ok ? '' : flat.error, 'pii_detected');
  const jsonText = parseProfileInput({ profile_json: '{"founders":[{"name":"Avery 123-45-6789"}]}' }, TODAY);
  assert.equal(jsonText.ok, false);
  assert.equal(jsonText.ok ? '' : jsonText.error, 'pii_detected');
});

test('profile and clause tables enforce append-only storage', async () => {
  const { db, sqlite } = testDb();
  await saveStartupProfile(db, OWNER, { companyName: 'Harbor Labs, Inc.' }, NOW);
  await saveClauseDecision(db, OWNER, { clauseId: 'vesting', optionKey: 'a', rationale: null }, NOW);
  assert.throws(() => sqlite.prepare('UPDATE startup_profiles SET company_name = ?1').run('Changed Labs, Inc.'), /append-only/);
  assert.throws(() => sqlite.prepare('DELETE FROM startup_profiles').run(), /append-only/);
  assert.throws(() => sqlite.prepare('UPDATE clause_decisions SET option_key = ?1').run('b'), /append-only/);
  assert.throws(() => sqlite.prepare('DELETE FROM clause_decisions').run(), /append-only/);
});

test('clause decisions validate input and the newest row for each clause wins', async () => {
  const { db } = testDb();
  assert.deepEqual(parseClauseInput('Bad-Clause', { optionKey: 'a' }), { ok: false, error: 'invalid_request', field: 'clauseId' });
  assert.deepEqual(parseClauseInput('a_b', { optionKey: 'a' }), { ok: false, error: 'invalid_request', field: 'clauseId' });
  assert.equal(parseClauseInput('a-b', { optionKey: 'a' }).ok, true);
  assert.deepEqual(parseClauseInput('vesting', { optionKey: 'bad key' }), { ok: false, error: 'invalid_request', field: 'optionKey' });
  assert.deepEqual(parseClauseInput('vesting', { optionKey: 'a', rationale: 'SSN 123456789' }), { ok: false, error: 'pii_detected', field: 'rationale' });

  await saveClauseDecision(db, OWNER, { clauseId: 'vesting', optionKey: 'single_trigger', rationale: 'First answer' }, NOW);
  await saveClauseDecision(db, OWNER, { clauseId: 'vesting', optionKey: 'double_trigger', rationale: 'Final answer' }, new Date('2026-02-02T12:00:00.000Z'));
  await saveClauseDecision(db, OWNER, { clauseId: 'forum', optionKey: 'delaware', rationale: null }, NOW);
  const clauses = await readClauseDecisions(db);
  assert.equal(clauses.length, 2);
  assert.equal(clauses.find((clause) => clause.clauseId === 'vesting')?.optionKey, 'double_trigger');
  assert.equal(clauses.find((clause) => clause.clauseId === 'vesting')?.rationale, 'Final answer');
});

test('profileFieldMap fills formation, agent, founder, financing and clause placeholders', async () => {
  const { db } = testDb();
  const profile = await saveStartupProfile(
    db,
    OWNER,
    input({
      companyName: 'Harbor Labs, Inc.',
      entityType: 'delaware-c-corporation',
      formationDate: '2026-01-15',
      registeredAgentName: 'Harbor Registered Agent LLC',
      registeredAgentStreet: '100 Pine Street, Denver, CO 80202',
      registeredAgentMailing: '100 Pine Street, Denver, CO 80202',
      principalStreet: '200 Market Street, Denver, CO 80202',
      principalMailing: 'PO Box 100, Denver, CO 80201',
      authorizedShares: 10_000_000,
      details: {
        incorporatorName: 'Avery Founder',
        incorporatorMailingAddress: '200 Market Street, Denver, CO 80202',
        filerName: 'Avery Founder',
        filerMailingAddress: '200 Market Street, Denver, CO 80202',
        consentNoticeDays: 10,
        founders: [{ name: 'Avery Founder' }, { name: 'Jordan Founder' }],
        vestingYears: 4,
        cliffMonths: 12,
        optionPoolPct: 10,
        targetRaiseUsd: 1_500_000,
        valuationCapUsd: 8_000_000,
        governingState: 'Delaware',
        liabilityMonths: 12,
        paymentDays: 30,
      },
    }),
    NOW,
  );
  const clause = await saveClauseDecision(db, OWNER, { clauseId: 'vesting', optionKey: 'double_trigger', rationale: null }, NOW);
  const map = profileFieldMap(profile, [clause]);
  assert.equal(map.COMPANY_NAME, 'Harbor Labs, Inc.');
  assert.equal(map.AUTHORIZED_COMMON_SHARES, '10000000');
  assert.equal(map.REGISTERED_AGENT_NAME, 'Harbor Registered Agent LLC');
  assert.equal(map.REGISTERED_AGENT_STREET_ADDRESS, '100 Pine Street, Denver, CO 80202');
  assert.equal(map.REGISTERED_AGENT_MAILING_ADDRESS, '100 Pine Street, Denver, CO 80202');
  assert.equal(map.PRINCIPAL_OFFICE_STREET_ADDRESS, '200 Market Street, Denver, CO 80202');
  assert.equal(map.PRINCIPAL_OFFICE_MAILING_ADDRESS, 'PO Box 100, Denver, CO 80201');
  assert.equal(map.INCORPORATOR_NAME, 'Avery Founder');
  assert.equal(map.INCORPORATOR_MAILING_ADDRESS, '200 Market Street, Denver, CO 80202');
  assert.equal(map.FILER_NAME, 'Avery Founder');
  assert.equal(map.FILER_MAILING_ADDRESS, '200 Market Street, Denver, CO 80202');
  assert.equal(map.CONSENT_NOTICE_DAYS, '10');
  assert.equal(map.FORMATION_DATE, '2026-01-15');
  assert.equal(map.ENTITY_TYPE, 'Delaware C corporation');
  assert.equal(map.FOUNDER_NAMES, 'Avery Founder, Jordan Founder');
  assert.equal(map.VESTING_YEARS, '4');
  assert.equal(map.CLIFF_MONTHS, '12');
  assert.equal(map.OPTION_POOL_PCT, '10');
  assert.equal(map.TARGET_RAISE_USD, '1500000');
  assert.equal(map.VALUATION_CAP_USD, '8000000');
  assert.equal(map.GOVERNING_STATE, 'Delaware');
  assert.equal(map.LIABILITY_MONTHS, '12');
  assert.equal(map.PAYMENT_DAYS, '30');
  assert.equal(map.CLAUSE_VESTING, 'double_trigger');
});

test('mergedProfile preserves structured founder attributes on partial or name-only saves (#211)', async () => {
  const { db } = testDb();
  await saveStartupProfile(db, OWNER, input({ companyName: 'Harbor Labs, Inc.', details: { founders: [{ name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' }, { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' }] } }), NOW);

  const nameOnly = await saveStartupProfile(db, OWNER, input({ companyName: 'Harbor Labs, Corp.', details: { founders: [{ name: 'Avery Founder' }, { name: 'Jordan Founder' }] } }), new Date('2026-02-02T12:00:00.000Z'));
  assert.equal(nameOnly.companyName, 'Harbor Labs, Corp.');
  assert.deepEqual(nameOnly.details.founders, [{ name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' }, { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' }]);

  const updated = await saveStartupProfile(db, OWNER, { details: { founders: [{ name: 'Avery Founder', email: 'avery.new@example.test', mailingAddress: null }, { name: 'Jordan Founder' }, { name: 'Sam Founder' }] } }, new Date('2026-02-03T12:00:00.000Z'));
  assert.deepEqual(updated.details.founders, [{ name: 'Avery Founder', email: 'avery.new@example.test', mailingAddress: null, role: 'CEO' }, { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' }, { name: 'Sam Founder' }]);

  const removed = await saveStartupProfile(db, OWNER, input({ details: { founders: [{ name: 'Jordan Founder' }] } }), new Date('2026-02-04T12:00:00.000Z'));
  assert.deepEqual(removed.details.founders, [{ name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' }]);
  assert.deepEqual((await saveStartupProfile(db, OWNER, input({ details: { founders: [] } }), new Date('2026-02-05T12:00:00.000Z'))).details.founders, []);

  await saveStartupProfile(db, OWNER, { details: { founders: ['Avery Founder' as unknown as { name: string }] } }, new Date('2026-02-06T12:00:00.000Z'));
  assert.deepEqual((await saveStartupProfile(db, OWNER, { companyName: 'Harbor Labs LLC' }, new Date('2026-02-07T12:00:00.000Z'))).details.founders, ['Avery Founder']);
  assert.deepEqual((await saveStartupProfile(db, OWNER, { details: { founders: [{ name: 'Avery Founder', email: 'avery@example.test' }] } }, new Date('2026-02-08T12:00:00.000Z'))).details.founders, [{ name: 'Avery Founder', email: 'avery@example.test' }]);

  await saveStartupProfile(db, OWNER, { details: { founders: [{ name: 'Avery Founder', email: null, mailingAddress: '100 Pine St' }] } }, new Date('2026-02-09T12:00:00.000Z'));
  assert.deepEqual((await saveStartupProfile(db, OWNER, { details: { founders: [{ name: 'Avery Founder' }, { name: 'Sam Founder' }] } }, new Date('2026-02-10T12:00:00.000Z'))).details.founders, [{ name: 'Avery Founder', email: null, mailingAddress: '100 Pine St' }, { name: 'Sam Founder' }]);

  await saveStartupProfile(db, OWNER, { details: { founders: [{ name: 'Alex Kim', email: 'alex1@example.test', mailingAddress: '100 Pine St' }, { name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' }] } }, new Date('2026-02-11T12:00:00.000Z'));
  for (const ambiguous of [[{ name: 'Alex Kim' }], [{ name: 'Alex Kim' }, { name: 'Alex Kim' }]]) {
    await assert.rejects(saveStartupProfile(db, OWNER, { details: { founders: ambiguous } }, new Date('2026-02-12T12:00:00.000Z')), (err: unknown) => err instanceof ProfileSaveError && err.code === 'ambiguous_founders' && err.status === 400);
  }
  assert.deepEqual((await saveStartupProfile(db, OWNER, { details: { founders: [{ name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' }] } }, new Date('2026-02-13T12:00:00.000Z'))).details.founders, [{ name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' }]);
});

test('mergeFounders preserves attributes on rename via previousName/previousIndex and strips transient metadata (#219)', async () => {
  const { db } = testDb();
  const initial = await saveStartupProfile(
    db,
    OWNER,
    input({ details: { founders: [{ name: 'Avry Founder', previousName: 'Ignored', previousIndex: 0, email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' }] } }),
    NOW,
  );
  assert.deepEqual(initial.details.founders, [{ name: 'Avry Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' }]);

  await saveStartupProfile(
    db,
    OWNER,
    input({
      details: {
        founders: [
          { name: 'Avry Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' },
          { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
        ],
      },
    }),
    new Date('2026-02-02T12:00:00.000Z'),
  );

  // Concurrent save shifts Avry from index 0 to index 1; previousName still locates Avry without touching Sam.
  await saveStartupProfile(
    db,
    OWNER,
    input({
      details: {
        founders: [
          { name: 'Sam Founder', email: 'sam@example.test' },
          { name: 'Avry Founder' },
          { name: 'Jordan Founder' },
        ],
      },
    }),
    new Date('2026-02-03T12:00:00.000Z'),
  );
  const shiftedRename = await saveStartupProfile(
    db,
    OWNER,
    input({
      details: {
        founders: [
          { name: 'Avery Founder', previousName: 'Avry Founder', previousIndex: 0 },
          { name: 'Jordan Founder' },
        ],
      },
    }),
    new Date('2026-02-04T12:00:00.000Z'),
  );
  assert.deepEqual(shiftedRename.details.founders, [
    { name: 'Avery Founder', email: 'avery@example.test', mailingAddress: '100 Pine St', role: 'CEO' },
    { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
  ]);

  // If the prior founder was replaced in another tab, rename metadata must not steal the new founder's attributes.
  await saveStartupProfile(
    db,
    OWNER,
    input({ details: { founders: [{ name: 'Taylor Founder', email: 'taylor@example.test' }, { name: 'Jordan Founder' }] } }),
    new Date('2026-02-05T12:00:00.000Z'),
  );
  const noSteal = await saveStartupProfile(
    db,
    OWNER,
    input({ details: { founders: [{ name: 'Avery Founder', previousName: 'Avry Founder', previousIndex: 0 }, { name: 'Jordan Founder' }] } }),
    new Date('2026-02-06T12:00:00.000Z'),
  );
  assert.deepEqual(noSteal.details.founders, [
    { name: 'Avery Founder' },
    { name: 'Jordan Founder', email: 'jordan@example.test', mailingAddress: '200 Market St' },
  ]);

  // Duplicate-name disambiguation via previousIndex preserves each founder's attributes.
  await saveStartupProfile(
    db,
    OWNER,
    input({
      details: {
        founders: [
          { name: 'Alex Kim', email: 'alex1@example.test', mailingAddress: '100 Pine St' },
          { name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' },
        ],
      },
    }),
    new Date('2026-02-07T12:00:00.000Z'),
  );
  const disambiguated = await saveStartupProfile(
    db,
    OWNER,
    input({ details: { founders: [{ name: 'Alex A. Kim', previousName: 'Alex Kim', previousIndex: 0 }, { name: 'Alex Kim' }] } }),
    new Date('2026-02-08T12:00:00.000Z'),
  );
  assert.deepEqual(disambiguated.details.founders, [
    { name: 'Alex A. Kim', email: 'alex1@example.test', mailingAddress: '100 Pine St' },
    { name: 'Alex Kim', email: 'alex2@example.test', mailingAddress: '200 Market St' },
  ]);

  // Concurrent prepend makes a stale previousIndex miss its target across duplicate names: reject cleanly instead of picking arbitrarily.
  await saveStartupProfile(
    db,
    OWNER,
    input({
      details: {
        founders: [
          { name: 'Sam Lee', email: 'sam@example.test' },
          { name: 'Alex Kim', email: 'alex1@example.test' },
          { name: 'Alex Kim', email: 'alex2@example.test' },
        ],
      },
    }),
    new Date('2026-02-09T12:00:00.000Z'),
  );
  await assert.rejects(
    saveStartupProfile(
      db,
      OWNER,
      input({ details: { founders: [{ name: 'Alex A. Kim', previousName: 'Alex Kim', previousIndex: 0 }] } }),
      new Date('2026-02-10T12:00:00.000Z'),
    ),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'ambiguous_founders' && err.status === 400,
  );

  // Explicit isNew skips fallback inheritance (even when an unused same-named founder exists) and stale founderBaseline fails closed with 409.
  const addedSameName = await saveStartupProfile(
    db,
    OWNER,
    input({ details: { founders: [{ name: 'Sam Lee' }, { name: 'Alex Kim', isNew: true }, { name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 2 }] } }),
    new Date('2026-02-11T12:00:00.000Z'),
  );
  assert.deepEqual(addedSameName.details.founders, [
    { name: 'Sam Lee', email: 'sam@example.test' },
    { name: 'Alex Kim' },
    { name: 'Alex Kim', email: 'alex2@example.test' },
  ]);
  await assert.rejects(
    saveStartupProfile(
      db,
      OWNER,
      input({
        founderBaseline: ['Alex Kim', 'Alex Kim'],
        details: { founders: [{ name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 0 }, { name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }, { name: 'Sam Lee', isNew: true }] },
      }),
      new Date('2026-02-12T12:00:00.000Z'),
    ),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'stale_founders' && err.status === 409,
  );
});

test('founderRevision rotates on founder mutations, ignores unrelated edits, and rejects stale same-name remove+re-add (#228)', async () => {
  const { db } = testDb();
  const initial = await saveStartupProfile(db, OWNER, input({
    companyName: 'Harbor Labs, Inc.',
    details: { founders: [{ name: 'Alex Kim', email: 'alex1@example.test', transferDate: '2026-01-10' }, { name: 'Alex Kim', email: 'alex2@example.test', transferDate: '2026-01-20' }] },
  }), NOW);
  assert.equal(initial.founderRevision, '1');

  const unrelated = await saveStartupProfile(db, OWNER, input({ companyName: 'Harbor Labs, Corp.', details: { vestingYears: 4 } }), new Date('2026-02-02T00:00:00.000Z'));
  assert.equal(unrelated.founderRevision, '1');
  assert.deepEqual(parseProfileInput({ founderRevision: '' }, TODAY), { ok: false, error: 'invalid_request', field: 'founderRevision' });
  assert.deepEqual(parseProfileInput({ founderRevision: 123 }, TODAY), { ok: false, error: 'invalid_request', field: 'founderRevision' });
  assert.deepEqual(parseProfileInput({ details: { _founderRevision: '99' } }, TODAY), { ok: false, error: 'invalid_request', field: 'details._founderRevision' });

  // Tab B removes first Alex Kim and adds new Alex Kim at end; ordered names stay ['Alex Kim', 'Alex Kim'].
  const replaced = await saveStartupProfile(db, OWNER, input({
    founderBaseline: ['Alex Kim', 'Alex Kim'],
    founderRevision: initial.founderRevision,
    details: { founders: [{ name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }, { name: 'Alex Kim', isNew: true }] },
  }), new Date('2026-02-03T00:00:00.000Z'));
  assert.equal(replaced.founderRevision, '2');
  assert.deepEqual(replaced.details.founders, [{ name: 'Alex Kim', email: 'alex2@example.test', transferDate: '2026-01-20' }, { name: 'Alex Kim' }]);

  // Tab A submits stale rename for original index 0 -> 409 stale_founders despite matching name array.
  await assert.rejects(
    saveStartupProfile(db, OWNER, input({
      founderBaseline: ['Alex Kim', 'Alex Kim'],
      founderRevision: initial.founderRevision,
      details: { founders: [{ name: 'Alex A. Kim', previousName: 'Alex Kim', previousIndex: 0 }, { name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }] },
    }), new Date('2026-02-04T00:00:00.000Z')),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'stale_founders' && err.status === 409,
  );
  assert.deepEqual((await readStartupProfile(db, TODAY)).details.founders, [{ name: 'Alex Kim', email: 'alex2@example.test', transferDate: '2026-01-20' }, { name: 'Alex Kim' }]);

  // Bare same-name entries without extra attributes also rotate founderRevision on single-save remove + re-add.
  const bareDb = testDb().db;
  const bareSeed = await saveStartupProfile(bareDb, OWNER, input({ details: { founders: [{ name: 'Alex Kim' }, { name: 'Alex Kim' }] } }), NOW);
  const bareReplaced = await saveStartupProfile(bareDb, OWNER, input({
    founderBaseline: ['Alex Kim', 'Alex Kim'],
    founderRevision: bareSeed.founderRevision,
    details: { founders: [{ name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }, { name: 'Alex Kim', isNew: true }] },
  }), new Date('2026-02-03T00:00:00.000Z'));
  assert.notEqual(bareReplaced.founderRevision, bareSeed.founderRevision);
  await assert.rejects(
    saveStartupProfile(bareDb, OWNER, input({
      founderBaseline: ['Alex Kim', 'Alex Kim'],
      founderRevision: bareSeed.founderRevision,
      details: { founders: [{ name: 'Alex A. Kim', previousName: 'Alex Kim', previousIndex: 0 }, { name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }] },
    }), new Date('2026-02-04T00:00:00.000Z')),
    (err: unknown) => err instanceof ProfileSaveError && err.code === 'stale_founders' && err.status === 409,
  );
});

test('overlapping concurrent founder saves cannot both succeed or leave orphan company_settings (#228)', async () => {
  const { db, sqlite } = testDb();
  const seed = await saveStartupProfile(db, OWNER, input({
    entityType: 'delaware-c-corporation',
    details: { founders: [{ name: 'Alex Kim', email: 'alex1@example.test' }, { name: 'Alex Kim', email: 'alex2@example.test' }] },
  }), NOW);

  const [resB, resA] = await Promise.allSettled([
    saveStartupProfile(db, OWNER, input({
      entityType: 'colorado-corporation',
      founderBaseline: ['Alex Kim', 'Alex Kim'],
      founderRevision: seed.founderRevision,
      details: { founders: [{ name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }, { name: 'Alex Kim', isNew: true }] },
    }), new Date('2026-02-02T00:00:00.000Z')),
    saveStartupProfile(db, OWNER, input({
      entityType: 'colorado-llc',
      founderBaseline: ['Alex Kim', 'Alex Kim'],
      founderRevision: seed.founderRevision,
      details: { founders: [{ name: 'Alex A. Kim', previousName: 'Alex Kim', previousIndex: 0 }, { name: 'Alex Kim', previousName: 'Alex Kim', previousIndex: 1 }] },
    }), new Date('2026-02-02T00:00:01.000Z')),
  ]);

  const fulfilled = [resB, resA].filter((r) => r.status === 'fulfilled');
  const rejected = [resB, resA].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0]!.reason instanceof ProfileSaveError && rejected[0]!.reason.code === 'stale_founders' && rejected[0]!.reason.status === 409);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 2);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM company_settings').get()?.n, 2);
  assert.equal((await readStartupProfile(db, TODAY)).founderRevision, '2');
});
