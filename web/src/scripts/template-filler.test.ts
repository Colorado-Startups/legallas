// SPDX-License-Identifier: Apache-2.0
// Pure-Node tests for template placeholder extraction, option-block choices, profile field defaults, and packet routing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { resolveSltTemplatesDir } from '../../scripts/legal-templates-pkg.ts';
import { TEMPLATES } from '../../worker/templates.generated.ts';
import {
  chunkPacketItems,
  extractFillableBody,
  extractOptionGroups,
  extractPlaceholders,
  fieldLabel,
  fillTemplateText,
  isCoreFormationTemplate,
  MAX_PACKET_CHUNK_BYTES,
  MAX_PACKET_CHUNK_ITEMS,
  packetEntriesForEntity,
  parseFrontMatterList,
  resolveFieldDefaults,
  targetFolderForTemplate,
} from './template-filler.ts';

const TEMPLATES_DIR = resolveSltTemplatesDir();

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

test('resolveFieldDefaults maps profileFieldMap and formation filing alias without stamping event dates (#212)', () => {
  const defaults = resolveFieldDefaults(
    ['COMPANY_NAME', 'COMPANY_ADDRESS', 'STATE_OF_INCORPORATION', 'VALUATION_CAP', 'FILING_DATE', 'TRANSFER_DATE', 'PURCHASE_DATE', 'SIGNING_DATE', 'SIGN_DATE', 'EFFECTIVE_DATE', 'ADOPTION_DATE', 'AGREEMENT_DATE'],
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
    FILING_DATE: '2026-01-15',
  });
  assert.equal(fieldLabel('COMPANY_NAME'), 'Company name');
  assert.equal(fieldLabel('TARGET_RAISE_USD'), 'Target raise USD');
});

test('Section 83(b) and Founder Stock Purchase leave transfer, purchase, and signing dates as placeholders when only formationDate is set (#212)', () => {
  const fieldMap = {
    COMPANY_NAME: 'Harbor Labs, Inc.',
    GOVERNING_STATE: 'Delaware',
    FOUNDER_NAMES: 'Avery Founder',
    FORMATION_DATE: '2026-01-15',
  };

  for (const rel of ['founders/section-83b-election.md', 'founders/founder-stock-purchase.md']) {
    const raw = readFileSync(path.join(TEMPLATES_DIR, rel), 'utf8');
    const declared = parseFrontMatterList(raw, 'fields');
    const fillable = extractFillableBody(raw);
    const keys = extractPlaceholders(fillable.text, declared);
    const filled = fillTemplateText(fillable.text, resolveFieldDefaults(keys, fieldMap));
    assert.doesNotMatch(filled.markdown, /2026-01-15/, `${rel} must not stamp formationDate`);
    assert.ok(filled.remainingKeys.includes('SIGNING_DATE'), `${rel} keeps SIGNING_DATE`);
    assert.ok(
      filled.remainingKeys.includes(rel.includes('83b') ? 'TRANSFER_DATE' : 'PURCHASE_DATE'),
      `${rel} keeps event date placeholder`,
    );
  }

  const explicit = resolveFieldDefaults(['TRANSFER_DATE', 'PURCHASE_DATE', 'SIGNING_DATE'], {
    ...fieldMap,
    TRANSFER_DATE: '2026-02-01',
    PURCHASE_DATE: '2026-02-01',
    SIGNING_DATE: '2026-02-02',
  });
  assert.deepEqual(explicit, { TRANSFER_DATE: '2026-02-01', PURCHASE_DATE: '2026-02-01', SIGNING_DATE: '2026-02-02' });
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

test('investors/ YAML mapping fields and lowercase snake_case placeholders extract and fill cleanly', () => {
  const raw = readFileSync(path.join(TEMPLATES_DIR, 'investors', 'angels', 'side-letter.md'), 'utf8');
  const fields = parseFrontMatterList(raw, 'fields');
  assert.ok(fields.includes('company_name'));
  assert.ok(fields.includes('company_state'));
  assert.ok(fields.includes('governing_law'));
  assert.ok(fields.includes('investor_name'));

  const fillable = extractFillableBody(raw);
  const placeholders = extractPlaceholders(fillable.text, fields);
  assert.ok(placeholders.includes('company_name'));
  assert.ok(placeholders.includes('company_state'));
  assert.ok(placeholders.includes('governing_law'));

  const defaults = resolveFieldDefaults(placeholders, {
    COMPANY_NAME: 'Harbor Labs, Inc.',
    GOVERNING_STATE: 'Delaware',
  });
  assert.equal(defaults.company_name, 'Harbor Labs, Inc.');
  assert.equal(defaults.company_state, 'Delaware');
  assert.equal(defaults.governing_law, 'Delaware');

  const filled = fillTemplateText(fillable.text, defaults);
  assert.match(filled.markdown, /Harbor Labs, Inc\./);
  assert.match(filled.markdown, /Delaware/);
  assert.equal(filled.filledKeys.includes('company_name'), true);
  assert.equal(filled.filledKeys.includes('company_state'), true);
  assert.equal(filled.filledKeys.includes('governing_law'), true);
  assert.equal(filled.remainingKeys.includes('investor_name'), true);
});

test('all 21 investors/ templates extract every YAML mapping field key without missing snake_case placeholders', () => {
  const investors = TEMPLATES.filter((t) => t.path.startsWith('investors/'));
  assert.equal(investors.length, 21);
  for (const entry of investors) {
    const raw = readFileSync(path.join(TEMPLATES_DIR, entry.path), 'utf8');
    const declared = parseFrontMatterList(raw, 'fields');
    const placeholders = extractPlaceholders(raw, declared);
    assert.ok(declared.length > 0, `${entry.path} parses YAML fields mapping`);
    for (const key of declared) {
      assert.ok(placeholders.includes(key), `${entry.path} includes ${key}`);
    }
  }
});

test('chunkPacketItems splits >25 items (e.g. 36 undecided core templates) and large payloads under 350 KB', () => {
  const undecidedCore = packetEntriesForEntity(TEMPLATES, 'undecided').filter((e) => isCoreFormationTemplate(e.path));
  assert.equal(undecidedCore.length, 36);

  const items36 = undecidedCore.map((entry, i) => ({
    folder: targetFolderForTemplate(entry.path),
    filename: `${i}-${entry.path.slice(entry.path.lastIndexOf('/') + 1)}`,
    title: entry.title,
    templatePath: entry.path,
    markdown: `# ${entry.title}\n\nDraft body.`,
  }));
  const chunksByCount = chunkPacketItems(items36);
  assert.equal(chunksByCount.length, 2);
  assert.equal(chunksByCount[0]!.length, MAX_PACKET_CHUNK_ITEMS);
  assert.equal(chunksByCount[1]!.length, 11);

  const bigItems = Array.from({ length: 6 }, (_, i) => ({
    folder: '01_Formation',
    filename: `doc-${i}.md`,
    title: `Doc ${i}`,
    markdown: 'x'.repeat(90 * 1024),
  }));
  const chunksBySize = chunkPacketItems(bigItems);
  assert.ok(chunksBySize.length >= 2);
  for (const chunk of chunksBySize) {
    assert.ok(chunk.length <= MAX_PACKET_CHUNK_ITEMS);
    assert.ok(Buffer.byteLength(JSON.stringify({ items: chunk }), 'utf8') <= MAX_PACKET_CHUNK_BYTES);
  }
});

test('all three fillable venture debt templates replace every declared {{FIELD}} placeholder cleanly', () => {
  for (const rel of [
    'raise/venture-debt/board-consent-debt-warrant.md',
    'raise/venture-debt/debt-covenant-reporting-calendar.md',
    'raise/venture-debt/term-sheet-comparison.md',
  ]) {
    const raw = readFileSync(path.join(TEMPLATES_DIR, rel), 'utf8');
    const declared = parseFrontMatterList(raw, 'fields');
    assert.ok(declared.length > 0, `${rel} declares fields`);

    const fillable = extractFillableBody(raw);
    assert.equal(fillable.hasMarkers, true, `${rel} has TEMPLATE START/END markers`);

    const placeholders = extractPlaceholders(fillable.text, declared);
    assert.deepEqual([...placeholders].sort(), [...declared].sort(), `${rel} placeholders match front matter`);

    const values = Object.fromEntries(declared.map((key) => [key, `Sample ${key}`]));
    const filled = fillTemplateText(fillable.text, values);
    assert.deepEqual(filled.remainingKeys, [], `${rel} leaves no remaining keys`);
    assert.doesNotMatch(filled.markdown, /\{\{/, `${rel} leaves no unfilled braces`);
    for (const key of declared) {
      assert.ok(filled.markdown.includes(`Sample ${key}`), `${rel} renders sample value for ${key}`);
      assert.ok(!filled.markdown.includes(`\`${key}\``), `${rel} leaves no backticked ${key}`);
    }
  }
});
