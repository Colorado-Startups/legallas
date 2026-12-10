// SPDX-License-Identifier: Apache-2.0
// Pure template placeholder extraction, option-block selection, profile field mapping, and starter folder routing.
// No DOM and no Node imports so node --test and browser chunks share one implementation.
import type { TemplateEntry } from '../../worker/templates.generated.ts';
import { templateMatchesEntity } from './template-page-model.ts';

export interface OptionChoice {
  key: string;
  label: string;
  innerText: string;
}

export interface OptionGroup {
  id: string;
  start: number;
  end: number;
  options: OptionChoice[];
}

export interface FilledTemplateResult {
  markdown: string;
  totalKeys: number;
  filledKeys: string[];
  remainingKeys: string[];
}

const TEMPLATE_START = '<!-- TEMPLATE START -->';
const TEMPLATE_END = '<!-- TEMPLATE END -->';
const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_]+)\}\}/g;

export const MAX_PACKET_CHUNK_ITEMS = 25;
export const MAX_PACKET_CHUNK_BYTES = 350 * 1024;

/** Parses a front-matter list or mapping key (`key: [a, b]`, `- item`, or `  field_name: description`). */
export function parseFrontMatterList(rawText: string, key: string): string[] {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rawText);
  if (!fmMatch) return [];
  const fm = fmMatch[1]!;
  const inline = new RegExp(`^${key}:[ \\t]*\\[(.*)\\][ \\t]*$`, 'm').exec(fm);
  if (inline) {
    return inline[1]!
      .split(',')
      .map((s) => s.trim().replace(/^(['"])(.*)\1$/, '$2'))
      .filter(Boolean);
  }
  const block = new RegExp(`^${key}:[ \\t]*\\r?\\n((?:[ \\t]+\\S.*\\r?\\n?)+)`, 'm').exec(fm);
  if (!block) return [];
  const keys: string[] = [];
  for (const line of block[1]!.split(/\r?\n/)) {
    const bullet = /^[ \t]+-[ \t]+(.+)$/.exec(line);
    if (bullet) {
      const val = bullet[1]!.trim().replace(/^(['"])(.*)\1$/, '$2');
      if (val) keys.push(val);
      continue;
    }
    const mapping = /^[ \t]+([A-Za-z0-9_]+):[ \t]*.*$/.exec(line);
    if (mapping) keys.push(mapping[1]!);
  }
  return keys;
}

/** Extracts the fillable template body between TEMPLATE START / END markers when present, or the full body. */
export function extractFillableBody(body: string): { text: string; hasMarkers: boolean } {
  const startIdx = body.indexOf(TEMPLATE_START);
  const endIdx = body.indexOf(TEMPLATE_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    return {
      text: body.slice(startIdx + TEMPLATE_START.length, endIdx).trim(),
      hasMarkers: true,
    };
  }
  return { text: body.trim(), hasMarkers: false };
}

const SINGLE_OPTION_RE = /^\[OPTION ([A-Z0-9]+):\s*([^\]]+)\][ \t]*\r?\n([\s\S]*?)\r?\n\[END OPTION \1\][ \t]*$/gm;

/** Finds consecutive `[OPTION A: ...] ... [END OPTION A]` blocks and groups them as mutually exclusive choices. */
export function extractOptionGroups(text: string): OptionGroup[] {
  const blocks: Array<{ start: number; end: number; choice: OptionChoice }> = [];
  SINGLE_OPTION_RE.lastIndex = 0;
  for (let m = SINGLE_OPTION_RE.exec(text); m; m = SINGLE_OPTION_RE.exec(text)) {
    blocks.push({
      start: m.index,
      end: m.index + m[0].length,
      choice: {
        key: m[1]!,
        label: m[2]!.trim(),
        innerText: m[3]!.trim(),
      },
    });
  }
  if (blocks.length === 0) return [];

  const groups: OptionGroup[] = [];
  let current: { start: number; end: number; options: OptionChoice[] } | null = null;

  for (const block of blocks) {
    if (current && /^\s*$/.test(text.slice(current.end, block.start))) {
      current.end = block.end;
      current.options.push(block.choice);
    } else {
      if (current && current.options.length > 0) {
        groups.push({ id: `option-${groups.length + 1}`, ...current });
      }
      current = { start: block.start, end: block.end, options: [block.choice] };
    }
  }
  if (current && current.options.length > 0) {
    groups.push({ id: `option-${groups.length + 1}`, ...current });
  }
  return groups;
}

/** Extracts unique `{{FIELD_KEY}}` or `{{snake_case}}` placeholders in order of appearance, plus declared fields. */
export function extractPlaceholders(text: string, declaredFields: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  PLACEHOLDER_RE.lastIndex = 0;
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    const key = match[1]!;
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  }
  for (const raw of declaredFields) {
    const key = raw.trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  }
  return ordered;
}

/** Human-readable sentence-case label for a placeholder key such as `COMPANY_NAME`. */
export function fieldLabel(key: string): string {
  const words = key.toLowerCase().split('_').filter(Boolean);
  if (words.length === 0) return key;
  return words
    .map((word, idx) => {
      if (word === 'usd' || word === 'ein' || word === 'irs' || word === 'ip' || word === 'fmv' || word === 'llc') {
        return word.toUpperCase();
      }
      if (idx === 0) return word.charAt(0).toUpperCase() + word.slice(1);
      return word;
    })
    .join(' ');
}

function firstFounder(foundersText: string | undefined): string | undefined {
  if (!foundersText) return undefined;
  const first = foundersText.split(',')[0]?.trim();
  return first || undefined;
}

function resolveAlias(key: string, fieldMap: Readonly<Record<string, string>>): string | undefined {
  const upperKey = key.toUpperCase();
  const stateAndType =
    fieldMap.GOVERNING_STATE && fieldMap.ENTITY_TYPE ? `${fieldMap.GOVERNING_STATE} ${fieldMap.ENTITY_TYPE}` : undefined;
  const aliases: Record<string, string | undefined> = {
    COMPANY_ADDRESS: fieldMap.PRINCIPAL_OFFICE_STREET_ADDRESS ?? fieldMap.PRINCIPAL_OFFICE_MAILING_ADDRESS,
    PRINCIPAL_OFFICE_ADDRESS: fieldMap.PRINCIPAL_OFFICE_STREET_ADDRESS ?? fieldMap.PRINCIPAL_OFFICE_MAILING_ADDRESS,
    STATE_OF_INCORPORATION: fieldMap.GOVERNING_STATE,
    COMPANY_STATE: fieldMap.GOVERNING_STATE,
    GOVERNING_LAW: fieldMap.GOVERNING_STATE,
    AGENT_NAME: fieldMap.REGISTERED_AGENT_NAME,
    AGENT_ADDRESS: fieldMap.REGISTERED_AGENT_STREET_ADDRESS ?? fieldMap.REGISTERED_AGENT_MAILING_ADDRESS,
    REGISTERED_OFFICE_STREET: fieldMap.REGISTERED_AGENT_STREET_ADDRESS,
    FILING_DATE: fieldMap.FORMATION_DATE,
    TRANSFER_DATE: fieldMap.FORMATION_DATE,
    EFFECTIVE_DATE: fieldMap.FORMATION_DATE,
    PURCHASE_DATE: fieldMap.FORMATION_DATE,
    ADOPTION_DATE: fieldMap.FORMATION_DATE,
    AGREEMENT_DATE: fieldMap.FORMATION_DATE,
    SIGNING_DATE: fieldMap.FORMATION_DATE,
    SIGN_DATE: fieldMap.FORMATION_DATE,
    VALUATION_CAP: fieldMap.VALUATION_CAP_USD,
    EQUITY_POOL_PERCENT: fieldMap.OPTION_POOL_PCT,
    COMPANY_STATE_AND_TYPE: stateAndType,
    COMPANY_ENTITY: stateAndType ?? fieldMap.ENTITY_TYPE,
    ENTITY_FORM: fieldMap.ENTITY_TYPE,
    ENTITY_FORM_AND_JURISDICTION: stateAndType,
    DIRECTOR_NAMES: fieldMap.FOUNDER_NAMES,
    FOUNDER_NAME: firstFounder(fieldMap.FOUNDER_NAMES),
    TAXPAYER_NAME: firstFounder(fieldMap.FOUNDER_NAMES),
  };
  return aliases[upperKey];
}

/** Resolves initial field values from `/api/profile`'s `fieldMap` (case-insensitive) plus clean alias mappings. */
export function resolveFieldDefaults(
  placeholders: readonly string[],
  fieldMap: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of placeholders) {
    const direct = fieldMap[key] ?? fieldMap[key.toUpperCase()];
    const resolved = direct !== undefined && direct.trim() !== '' ? direct : resolveAlias(key, fieldMap);
    if (resolved !== undefined && resolved.trim() !== '') {
      out[key] = resolved.trim();
    }
  }
  return out;
}

/** Applies chosen option keys (`'A'`, `'B'`, etc.) to `[OPTION ...]` groups; `'all'` or omitted keeps all options. */
export function applyOptionChoices(
  text: string,
  groups: readonly OptionGroup[],
  choices: Readonly<Record<string, string>> = {},
): string {
  if (groups.length === 0) return text;
  let result = '';
  let cursor = 0;
  for (const group of groups) {
    result += text.slice(cursor, group.start);
    const chosenKey = choices[group.id];
    const match = chosenKey && chosenKey !== 'all' ? group.options.find((opt) => opt.key === chosenKey) : undefined;
    result += match ? match.innerText : text.slice(group.start, group.end);
    cursor = group.end;
  }
  result += text.slice(cursor);
  return result;
}

/** Fills `{{KEY}}` placeholders and selected option blocks, leaving unfilled placeholders intact. */
export function fillTemplateText(
  text: string,
  values: Readonly<Record<string, string>>,
  optionChoices: Readonly<Record<string, string>> = {},
): FilledTemplateResult {
  const groups = extractOptionGroups(text);
  const withOptions = applyOptionChoices(text, groups, optionChoices);
  const allKeys = extractPlaceholders(withOptions);
  const filledSet = new Set<string>();
  const remainingSet = new Set<string>();

  PLACEHOLDER_RE.lastIndex = 0;
  const markdown = withOptions.replace(PLACEHOLDER_RE, (whole, key: string) => {
    const rawVal = values[key] ?? values[key.toUpperCase()];
    const value = rawVal?.trim() ?? '';
    if (value !== '') {
      filledSet.add(key);
      return value;
    }
    remainingSet.add(key);
    return whole;
  });

  return {
    markdown,
    totalKeys: allKeys.length,
    filledKeys: allKeys.filter((k) => filledSet.has(k)),
    remainingKeys: allKeys.filter((k) => remainingSet.has(k)),
  };
}

const EQUITY_SLUGS = new Set([
  'founders/capitalization-table.md',
  'founders/founder-stock-purchase.md',
  'founders/member-ledger.md',
  'founders/rule-701-record.md',
  'founders/section-83b-election.md',
  'founders/stock-ledger.md',
]);

const IP_SLUGS = new Set([
  'founders/invention-assignment.md',
  'founders/invention-record.md',
  'founders/ip-recordation.md',
  'founders/open-source-inventory.md',
  'founders/trademark-clearance.md',
  'founders/trademark-filing.md',
]);

const COMMERCIAL_SLUGS = new Set(['founders/advisor-agreement.md', 'founders/mutual-nda-record.md']);

const COMPLIANCE_SLUGS = new Set([
  'founders/colorado-periodic-report.md',
  'founders/delaware-franchise-tax.md',
  'founders/delaware-llc-annual-tax.md',
  'founders/foreign-qualification.md',
  'founders/removal-rule-check.md',
  'founders/tax-classification-election.md',
]);

const COMPARISON_SLUGS = new Set(['founders/entity-comparison.md', 'founders/delaware-llc-comparison.md']);

/** Maps a template path to the starter Data Room folder where a filled draft belongs. */
export function targetFolderForTemplate(templatePath: string): string {
  if (templatePath.startsWith('raise/') || templatePath.startsWith('investors/')) return '05_Fundraising';
  if (EQUITY_SLUGS.has(templatePath)) return '02_Equity_and_Cap_Table';
  if (IP_SLUGS.has(templatePath)) return '03_IP_and_Inventions';
  if (COMMERCIAL_SLUGS.has(templatePath)) return '04_Commercial_and_Hiring';
  if (COMPLIANCE_SLUGS.has(templatePath)) return '06_Disputes_and_Compliance';
  return '01_Formation';
}

/** True for actionable formation templates (excludes comparison guides from default batch selection). */
export function isCoreFormationTemplate(templatePath: string): boolean {
  return templatePath.startsWith('founders/') && !COMPARISON_SLUGS.has(templatePath);
}

/** Recommended packet entries for the startup's entity type across founders/ and raise/. */
export function packetEntriesForEntity(
  entries: readonly TemplateEntry[],
  entityType: string | null | undefined,
): TemplateEntry[] {
  const startupEntries = entries.filter((entry) => entry.path.startsWith('founders/') || entry.path.startsWith('raise/'));
  const matched = templateMatchesEntity
    ? startupEntries.filter((entry) => templateMatchesEntity(entry.entity, entityType))
    : startupEntries;
  return [...matched].sort((a, b) => {
    const aFounder = a.path.startsWith('founders/') ? 0 : 1;
    const bFounder = b.path.startsWith('founders/') ? 0 : 1;
    if (aFounder !== bFounder) return aFounder - bFounder;
    return a.path.localeCompare(b.path);
  });
}

/** Splits packet items into chunks obeying both max item count and max serialized JSON byte budget. */
export function chunkPacketItems<T>(
  items: readonly T[],
  maxItems: number = MAX_PACKET_CHUNK_ITEMS,
  maxBytes: number = MAX_PACKET_CHUNK_BYTES,
): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 16; // {"items":[]} envelope overhead
  const encoder = new TextEncoder();

  for (const item of items) {
    const itemBytes = encoder.encode(JSON.stringify(item)).byteLength + 1;
    if (current.length > 0 && (current.length >= maxItems || currentBytes + itemBytes > maxBytes)) {
      chunks.push(current);
      current = [];
      currentBytes = 16;
    }
    current.push(item);
    currentBytes += itemBytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
