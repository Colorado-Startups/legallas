// SPDX-License-Identifier: Apache-2.0
// Pure-Node tests for template placeholder extraction, option-block choices, profile field defaults, and packet routing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEMPLATES } from '../../worker/templates.generated.ts';
import {
  extractFillableBody,
  extractOptionGroups,
  extractPlaceholders,
  fieldLabel,
  fillTemplateText,
  isCoreFormationTemplate,
  packetEntriesForEntity,
  parseFrontMatterList,
  resolveFieldDefaults,
  targetFolderForTemplate,
} from './template-filler.ts';

const TEMPLATES_DIR = path.join(import.meta.dirname, '..', '..', '..', 'templates');

test('parseFrontMatterList and extractFillableBody handle real Delaware Certificate template', () => {
  const raw = readFileSync(path.join(TEMPLATES_DIR, 'founders', 'delaware-corporation-certificate.md'), 'utf8');
  const fields = parseFrontMatterList(raw, 'fields');
  assert.ok(fields.includes('COMPANY_NAME'));
  assert.ok(fields.includes('AUTHORIZED_COMMON_SHARES'));

  const { text, hasMarkers } = extractFillableBody(raw);
  assert.equal(hasMarkers, true);
  assert.match(text, /CERTIFICATE OF INCORPORATION OF \{\{COMPANY_NAME\}\}/);

  const placeholders = extractPlaceholders(text, fields);
  assert.equal(placeholders[0], 'COMPANY_NAME');
  assert.ok(placeholders.includes('SIGNING_DATE'));
});

test('extractOptionGroups and fillTemplateText substitute chosen options and leave unfilled keys visible', () => {
  const sample = [
    'Name: {{COMPANY_NAME}}',
    '[OPTION A: Standard clause.]',
    'Uses {{GOVERNING_STATE}} law.',
    '[END OPTION A]',
    '[OPTION B: Alternative clause.]',
    'Uses {{ALT_STATE}} law.',
    '[END OPTION B]',
    'Date: {{SIGNING_DATE}}',
  ].join('\n');

  const groups = extractOptionGroups(sample);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.options.length, 2);
  assert.equal(groups[0]!.options[0]!.key, 'A');

  const filled = fillTemplateText(
    sample,
    { COMPANY_NAME: 'Harbor Labs, Inc.', GOVERNING_STATE: 'Delaware' },
    { [groups[0]!.id]: 'A' },
  );
  assert.match(filled.markdown, /Name: Harbor Labs, Inc\./);
  assert.match(filled.markdown, /Uses Delaware law\./);
  assert.doesNotMatch(filled.markdown, /Alternative clause/);
  assert.deepEqual(filled.filledKeys, ['COMPANY_NAME', 'GOVERNING_STATE']);
  assert.deepEqual(filled.remainingKeys, ['SIGNING_DATE']);
  assert.equal(filled.totalKeys, 3);
});

test('resolveFieldDefaults maps profileFieldMap and common template aliases', () => {
  const defaults = resolveFieldDefaults(
    ['COMPANY_NAME', 'COMPANY_ADDRESS', 'STATE_OF_INCORPORATION', 'VALUATION_CAP', 'SIGNING_DATE'],
    {
      COMPANY_NAME: 'Harbor Labs, Inc.',
      PRINCIPAL_OFFICE_STREET_ADDRESS: '200 Market Street, Denver, CO 80202',
      GOVERNING_STATE: 'Delaware',
      VALUATION_CAP_USD: '8000000',
      FORMATION_DATE: '2026-01-15',
    },
  );
  assert.deepEqual(defaults, {
    COMPANY_NAME: 'Harbor Labs, Inc.',
    COMPANY_ADDRESS: '200 Market Street, Denver, CO 80202',
    STATE_OF_INCORPORATION: 'Delaware',
    VALUATION_CAP: '8000000',
    SIGNING_DATE: '2026-01-15',
  });
  assert.equal(fieldLabel('COMPANY_NAME'), 'Company name');
  assert.equal(fieldLabel('TARGET_RAISE_USD'), 'Target raise USD');
});

test('packetEntriesForEntity bridges delaware-c-corporation and assigns starter folders', () => {
  const delaware = packetEntriesForEntity(TEMPLATES, 'delaware-c-corporation');
  const paths = new Set(delaware.map((t) => t.path));
  assert.equal(paths.has('founders/delaware-corporation-certificate.md'), true);
  assert.equal(paths.has('founders/delaware-corporation-bylaws.md'), true);
  assert.equal(paths.has('raise/safe.md'), true);
  assert.equal(paths.has('founders/colorado-llc-articles.md'), false);
  assert.equal(delaware.some((t) => t.path.startsWith('investors/')), false);

  assert.equal(targetFolderForTemplate('founders/delaware-corporation-certificate.md'), '01_Formation');
  assert.equal(targetFolderForTemplate('founders/section-83b-election.md'), '02_Equity_and_Cap_Table');
  assert.equal(targetFolderForTemplate('founders/invention-assignment.md'), '03_IP_and_Inventions');
  assert.equal(targetFolderForTemplate('founders/advisor-agreement.md'), '04_Commercial_and_Hiring');
  assert.equal(targetFolderForTemplate('raise/safe.md'), '05_Fundraising');
  assert.equal(targetFolderForTemplate('founders/delaware-franchise-tax.md'), '06_Disputes_and_Compliance');
  assert.equal(isCoreFormationTemplate('founders/delaware-corporation-certificate.md'), true);
  assert.equal(isCoreFormationTemplate('founders/entity-comparison.md'), false);
});
