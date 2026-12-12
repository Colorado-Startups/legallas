// SPDX-License-Identifier: Apache-2.0
// Pure-Node regression tests for Formation Packet form hydration, payload preservation, and date template filling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { profileFieldMap, type StartupProfileView } from '../../worker/startup-profile.ts';
import { TEMPLATES } from '../../worker/templates.generated.ts';
import { fillEntry, founderNamesText, readFormPayload } from './setup.ts';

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
  assert.equal(unrelated.companyName, 'Harbor Labs, Corp.');
  assert.equal('founders' in (unrelated.details as Record<string, unknown>), false);

  const added = readFormPayload(fd({ ...base, founders: 'Avery Founder, Jordan Founder, Sam Founder' }), false, current);
  assert.deepEqual((added.details as Record<string, unknown>).founders, [{ name: 'Avery Founder' }, { name: 'Jordan Founder' }, { name: 'Sam Founder' }]);
  assert.deepEqual((readFormPayload(fd({ ...base, founders: '' }), false, current).details as Record<string, unknown>).founders, []);

  const cases: Array<[StartupProfileView['details']['founders'], string]> = [
    [[{ name: 'Alex Kim,Jr.', email: 'alex@example.test' }], 'Alex Kim,Jr.'],
    ['Avery Founder,Jordan Founder' as unknown as [], 'Avery Founder,Jordan Founder'],
  ];
  for (const [founders, val] of cases) {
    assert.equal('founders' in (readFormPayload(fd({ ...base, companyName: 'Harbor Labs, Corp.', founders: val }), false, makeProfile({ founders })).details as Record<string, unknown>), false);
  }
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
