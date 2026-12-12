// SPDX-License-Identifier: Apache-2.0
// The startup profile behind template filling, and the clause choices made beside it (migration 0033). Profiles and
// decisions are append-only in D1; each read takes the newest row, and each write merges the fields sent onto it. The
// company checklist's three facts stay in sync: atomic profile writes and newer checklist saves.
import { readCompany, type CompanyDb, type CompanyRecord } from './company-settings.ts';
import { holdsPrintedNumber } from './printed-number.ts';

export const STARTUP_ENTITY_TYPES = ['delaware-c-corporation', 'colorado-llc', 'colorado-corporation', 'delaware-llc', 'undecided'] as const;
export const EIN_STATUSES = ['not_applied', 'applied', 'received'] as const;
export const SECTION_83B_DAYS = 30;

export type StartupEntityType = (typeof STARTUP_ENTITY_TYPES)[number];
export type EinStatus = (typeof EIN_STATUSES)[number];
export type EmberStatus = 'filed' | 'unscheduled' | 'urgent' | 'open' | 'overdue';

/** One founder in profile_json. Only the name is needed; the rest stays optional for a template that asks. */
export interface StartupFounder {
  name: string;
  email?: string | null;
  mailingAddress?: string | null;
  transferDate?: string | null;
  purchaseDate?: string | null;
  issuanceDate?: string | null;
  issueDate?: string | null;
  /** Transient matching/baseline hints used during mergeFounders and stripped before saving. */
  previousName?: string;
  previousIndex?: number;
  isNew?: boolean;
  [key: string]: unknown;
}

/** The extensible part of the profile held in profile_json. */
export interface StartupProfileDetails {
  founders?: StartupFounder[];
  incorporatorName?: string | null;
  incorporatorMailingAddress?: string | null;
  filerName?: string | null;
  filerMailingAddress?: string | null;
  consentNoticeDays?: number | string | null;
  vestingYears?: number | string | null;
  cliffMonths?: number | string | null;
  optionPoolPct?: number | string | null;
  targetRaiseUsd?: number | string | null;
  valuationCapUsd?: number | string | null;
  governingState?: string | null;
  liabilityMonths?: number | string | null;
  paymentDays?: number | string | null;
  transferDate?: string | null;
  purchaseDate?: string | null;
  issuanceDate?: string | null;
  issueDate?: string | null;
  [key: string]: unknown;
}

/** The profile as the API serves it, with the 83(b) countdown worked out for `today`. */
export interface StartupProfileView {
  companyName: string | null;
  entityType: StartupEntityType;
  formationDate: string | null;
  reportMonth: number | null;
  registeredAgentName: string | null;
  registeredAgentStreet: string | null;
  registeredAgentMailing: string | null;
  principalStreet: string | null;
  principalMailing: string | null;
  authorizedShares: number | null;
  einStatus: EinStatus;
  /** The stored override when there is one, otherwise 30 calendar days after an explicit equity transfer, purchase, or issuance date (or null when absent). */
  election83bDue: string | null;
  election83bFiled: boolean;
  daysLeft: number | null;
  emberStatus: EmberStatus;
  details: StartupProfileDetails;
  founderRevision?: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** The newest decision for one clause. */
export interface ClauseDecisionView {
  clauseId: string;
  optionKey: string;
  rationale: string | null;
  decidedBy: string;
  decidedAt: string;
}

/** A partial profile write. Undefined means keep the current value; null clears a nullable one. */
export interface StartupProfileInput {
  companyName?: string | null;
  entityType?: StartupEntityType;
  formationDate?: string | null;
  reportMonth?: number | null;
  registeredAgentName?: string | null;
  registeredAgentStreet?: string | null;
  registeredAgentMailing?: string | null;
  principalStreet?: string | null;
  principalMailing?: string | null;
  authorizedShares?: number | null;
  einStatus?: EinStatus;
  election83bDue?: string | null;
  election83bFiled?: boolean;
  founderBaseline?: string[];
  founderRevision?: string;
  details?: StartupProfileDetails;
}

export interface ClauseDecisionInput {
  clauseId: string;
  optionKey: string;
  rationale: string | null;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: 'invalid_request' | 'pii_detected'; field: string };

export class ProfileSaveError extends Error {
  readonly field = 'details';
  readonly code: 'details_too_large' | 'ambiguous_founders' | 'stale_founders';
  readonly status: 400 | 409;
  constructor(code: 'details_too_large' | 'ambiguous_founders' | 'stale_founders', status: 400 | 409) {
    super(code);
    this.name = 'ProfileSaveError';
    this.code = code;
    this.status = status;
  }
}

interface ProfileRow {
  id: number;
  company_name: string | null;
  entity_type: string;
  formation_date: string | null;
  report_month: number | null;
  registered_agent_name: string | null;
  registered_agent_street: string | null;
  registered_agent_mailing: string | null;
  principal_street: string | null;
  principal_mailing: string | null;
  authorized_shares: number | null;
  ein_status: string;
  election_83b_due: string | null;
  election_83b_filed: number;
  profile_json: string;
  updated_by: string;
  updated_at: string;
}

interface ClauseRow {
  clause_id: string;
  option_key: string;
  rationale: string | null;
  decided_by: string;
  decided_at: string;
}

const DAY_MS = 86_400_000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLAUSE_ID = /^[a-z0-9][a-z0-9-]{1,79}$/;
const OPTION_KEY = /^[a-zA-Z0-9_-]{1,40}$/;
const DETAIL_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;
const MAX_DETAILS_CHARS = 16_384;
const FOUNDER_REVISION_KEY = '_founderRevision';
const FOUNDER_REVISION = /^[A-Za-z0-9_-]{1,64}$/;

const ENTITY_LABELS: Readonly<Record<StartupEntityType, string>> = {
  'delaware-c-corporation': 'Delaware C corporation',
  'colorado-llc': 'Colorado LLC',
  'colorado-corporation': 'Colorado corporation',
  'delaware-llc': 'Delaware LLC',
  undecided: 'Undecided',
};

function parseUtcDayMs(day: string): number | null {
  const match = ISO_DAY.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const ms = Date.UTC(year, month - 1, date);
  const check = new Date(ms);
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === date ? ms : null;
}

function isDay(value: unknown): value is string {
  return typeof value === 'string' && parseUtcDayMs(value) !== null;
}

function addCalendarDays(day: string, days: number): string | null {
  const ms = parseUtcDayMs(day);
  return ms === null ? null : new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

function nextDay(day: string): string {
  const ms = parseUtcDayMs(day);
  return ms === null ? day : new Date(ms + DAY_MS).toISOString().slice(0, 10);
}

function daysRemaining(dueDate: string | null, today: string): number | null {
  if (!dueDate) return null;
  const due = parseUtcDayMs(dueDate);
  const now = parseUtcDayMs(today);
  return due === null || now === null ? null : Math.round((due - now) / DAY_MS);
}

function countdownStatus(daysLeft: number | null, filed: boolean): EmberStatus {
  if (filed) return 'filed';
  if (daysLeft === null) return 'unscheduled';
  if (daysLeft < 0) return 'overdue';
  if (daysLeft <= 10) return 'urgent';
  return 'open';
}

const isMissingTable = (error: unknown): boolean => error instanceof Error && error.message.includes('no such table:');

function entityType(value: unknown): StartupEntityType {
  return STARTUP_ENTITY_TYPES.includes(value as StartupEntityType) ? (value as StartupEntityType) : 'undecided';
}

function einStatus(value: unknown): EinStatus {
  return EIN_STATUSES.includes(value as EinStatus) ? (value as EinStatus) : 'not_applied';
}

function detailsFromJson(text: string): StartupProfileDetails {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as StartupProfileDetails) : {};
  } catch {
    return {};
  }
}

function splitProfileJson(text: string): { details: StartupProfileDetails; founderRevision: string } {
  const parsed = detailsFromJson(text);
  const rawRev = (parsed as Record<string, unknown>)[FOUNDER_REVISION_KEY];
  const founderRevision = typeof rawRev === 'string' && FOUNDER_REVISION.test(rawRev) ? rawRev : '0';
  if (FOUNDER_REVISION_KEY in parsed) {
    delete (parsed as Record<string, unknown>)[FOUNDER_REVISION_KEY];
  }
  return { details: parsed, founderRevision };
}

function nextFounderRevision(current: string): string {
  const n = /^(?:0|[1-9]\d{0,15})$/.test(current) ? Number(current) : 0;
  return Number.isSafeInteger(n) ? String(n + 1) : '1';
}

const EQUITY_EVENT_DATE_KEYS = [
  'equityEventDate',
  'equity_event_date',
  'equityTransferDate',
  'equity_transfer_date',
  'transferDate',
  'transfer_date',
  'stockPurchaseDate',
  'stock_purchase_date',
  'founderStockPurchaseDate',
  'founder_stock_purchase_date',
  'purchaseDate',
  'purchase_date',
  'equityIssuanceDate',
  'equity_issuance_date',
  'stockIssuanceDate',
  'stock_issuance_date',
  'issuanceDate',
  'issuance_date',
  'issueDate',
  'issue_date',
] as const;

function recordEventDate(record: Record<string, unknown>): string | null {
  let earliest: string | null = null;
  for (const key of EQUITY_EVENT_DATE_KEYS) {
    const value = record[key];
    if (isDay(value) && (earliest === null || value < earliest)) earliest = value;
  }
  return earliest;
}

function equityEventDate(details: StartupProfileDetails): string | null {
  const dates: string[] = [];
  const profileDate = recordEventDate(details as Record<string, unknown>);
  if (profileDate) dates.push(profileDate);
  if (Array.isArray(details.founders)) {
    for (const founder of details.founders) {
      if (typeof founder !== 'object' || founder === null || Array.isArray(founder)) continue;
      const founderDate = recordEventDate(founder as Record<string, unknown>);
      if (founderDate) dates.push(founderDate);
    }
  }
  if (dates.length === 0) return null;
  dates.sort();
  return dates[0]!;
}

function effective83bDue(details: StartupProfileDetails, override: string | null): string | null {
  if (override) return override;
  const eventDate = equityEventDate(details);
  return eventDate ? addCalendarDays(eventDate, SECTION_83B_DAYS) : null;
}

function profileWithCompany(row: ProfileRow, company: CompanyRecord): ProfileRow {
  if (company.setAt === null || company.setAt <= row.updated_at) return row;
  return {
    ...row,
    entity_type: company.entityType ?? 'undecided',
    formation_date: company.formationDate,
    report_month: company.reportMonth,
  };
}

function toProfile(row: ProfileRow, today: string): StartupProfileView {
  const formationDate = row.formation_date;
  const { details, founderRevision } = splitProfileJson(row.profile_json);
  const due = effective83bDue(details, row.election_83b_due);
  const daysLeft = daysRemaining(due, today);
  return {
    companyName: row.company_name,
    entityType: entityType(row.entity_type),
    formationDate,
    reportMonth: row.report_month,
    registeredAgentName: row.registered_agent_name,
    registeredAgentStreet: row.registered_agent_street,
    registeredAgentMailing: row.registered_agent_mailing,
    principalStreet: row.principal_street,
    principalMailing: row.principal_mailing,
    authorizedShares: row.authorized_shares,
    einStatus: einStatus(row.ein_status),
    election83bDue: due,
    election83bFiled: row.election_83b_filed === 1,
    daysLeft,
    emberStatus: countdownStatus(daysLeft, row.election_83b_filed === 1),
    details,
    founderRevision,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

function fallbackProfile(company: CompanyRecord, today: string): StartupProfileView {
  const due = effective83bDue({}, null);
  const daysLeft = daysRemaining(due, today);
  return {
    companyName: null,
    entityType: entityType(company.entityType),
    formationDate: company.formationDate,
    reportMonth: company.reportMonth,
    registeredAgentName: null,
    registeredAgentStreet: null,
    registeredAgentMailing: null,
    principalStreet: null,
    principalMailing: null,
    authorizedShares: null,
    einStatus: 'not_applied',
    election83bDue: due,
    election83bFiled: false,
    daysLeft,
    emberStatus: countdownStatus(daysLeft, false),
    details: {},
    founderRevision: '0',
    updatedBy: company.setBy,
    updatedAt: company.setAt,
  };
}

function emptyCompany(): CompanyRecord {
  return { entityType: null, formationDate: null, reportMonth: null, setBy: null, setAt: null };
}

export async function readCompanySafe(db: CompanyDb): Promise<CompanyRecord> {
  try {
    return await readCompany(db);
  } catch (error) {
    if (isMissingTable(error)) return emptyCompany();
    throw error;
  }
}

async function latestProfileRow(db: D1Database): Promise<ProfileRow | null> {
  try {
    return await db.prepare('SELECT * FROM startup_profiles ORDER BY id DESC LIMIT 1').first<ProfileRow>();
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

/** The newest startup profile, or the checklist's company facts while no profile row exists. Missing tables read as unset. */
export async function readStartupProfile(db: D1Database, today: string): Promise<StartupProfileView> {
  const [row, company] = await Promise.all([latestProfileRow(db), readCompanySafe(db)]);
  if (row) return toProfile(profileWithCompany(row, company), today);
  return fallbackProfile(company, today);
}

function toClause(row: ClauseRow): ClauseDecisionView {
  return {
    clauseId: row.clause_id,
    optionKey: row.option_key,
    rationale: row.rationale,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
  };
}

/** The newest decision for each clause, in clause id order. Missing tables read as no decisions. */
export async function readClauseDecisions(db: D1Database): Promise<ClauseDecisionView[]> {
  try {
    const rows = await db
      .prepare(
        `SELECT d.clause_id, d.option_key, d.rationale, d.decided_by, d.decided_at
         FROM clause_decisions d
         JOIN (SELECT clause_id, MAX(id) AS id FROM clause_decisions GROUP BY clause_id) latest
           ON latest.clause_id = d.clause_id AND latest.id = d.id
         ORDER BY d.clause_id`,
      )
      .all<ClauseRow>();
    return rows.results.map(toClause);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

function piiIn(value: unknown, path: string): string | null {
  if (typeof value === 'string') return holdsPrintedNumber(value) ? path : null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = piiIn(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      const found = piiIn(child, `${path}.${key}`);
      if (found) return found;
    }
  }
  return null;
}

const invalid = (field: string): { ok: false; error: 'invalid_request'; field: string } => ({ ok: false, error: 'invalid_request', field });
const pii = (field: string): { ok: false; error: 'pii_detected'; field: string } => ({ ok: false, error: 'pii_detected', field });

function textField(raw: unknown, field: string, max: number, min = 1): ParseResult<string | null> {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return invalid(field);
  if (holdsPrintedNumber(raw)) return pii(field);
  const value = raw.trim();
  if (value === '') return { ok: true, value: null };
  return value.length < min || value.length > max ? invalid(field) : { ok: true, value };
}

function jsonValueError(value: unknown, path: string, seen: ReadonlySet<object>): string | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : path;
  if (Array.isArray(value)) {
    if (seen.has(value)) return path;
    const next = new Set(seen);
    next.add(value);
    for (let i = 0; i < value.length; i += 1) {
      const bad = jsonValueError(value[i], `${path}[${i}]`, next);
      if (bad) return bad;
    }
    return null;
  }
  if (typeof value === 'object' && value !== null) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return path;
    if (seen.has(value)) return path;
    const next = new Set(seen);
    next.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (!DETAIL_KEY.test(key)) return `${path}.${key}`;
      const bad = jsonValueError(child, `${path}.${key}`, next);
      if (bad) return bad;
    }
    return null;
  }
  return path;
}

function detailsObject(raw: unknown, field: string): ParseResult<StartupProfileDetails> {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return invalid(field);
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(field);
  const bad = jsonValueError(value, field, new Set());
  if (bad) return invalid(bad);
  const found = piiIn(value, field);
  if (found) return pii(found);
  const copy = JSON.parse(JSON.stringify(value)) as StartupProfileDetails;
  return JSON.stringify(copy).length > MAX_DETAILS_CHARS ? invalid(field) : { ok: true, value: copy };
}

const COLUMN_KEYS = new Set([
  'companyName', 'company_name',
  'entityType', 'entity_type',
  'formationDate', 'formation_date',
  'reportMonth', 'report_month',
  'registeredAgentName', 'registered_agent_name',
  'registeredAgentStreet', 'registered_agent_street',
  'registeredAgentMailing', 'registered_agent_mailing',
  'principalStreet', 'principal_street',
  'principalMailing', 'principal_mailing',
  'authorizedShares', 'authorized_shares',
  'einStatus', 'ein_status',
  'election83bDue', 'election_83b_due',
  'election83bFiled', 'election_83b_filed',
  'founderBaseline', 'founder_baseline',
  'founderRevision', 'founder_revision',
  'details', 'profileJson', 'profile_json',
]);

function sent(raw: Record<string, unknown>, camel: string, snake: string): { present: boolean; value: unknown } {
  if (camel in raw) return { present: true, value: raw[camel] };
  if (snake in raw) return { present: true, value: raw[snake] };
  return { present: false, value: undefined };
}

type ProfileTextKey = 'companyName' | 'registeredAgentName' | 'registeredAgentStreet' | 'registeredAgentMailing' | 'principalStreet' | 'principalMailing';

function assignText(input: StartupProfileInput, key: ProfileTextKey, raw: Record<string, unknown>, camel: string, snake: string, max: number, min = 1): { ok: false; error: 'invalid_request' | 'pii_detected'; field: string } | null {
  const field = sent(raw, camel, snake);
  if (!field.present) return null;
  const parsed = textField(field.value, camel, max, min);
  if (!parsed.ok) return parsed;
  input[key] = parsed.value;
  return null;
}

/**
 * The body of a profile write, checked. Known fields keep their names; a `details` object, `profileJson` object, or an
 * unknown top-level key becomes profile_json. Every string, nested ones included, passes the printed-number guard.
 */
export function parseProfileInput(raw: Record<string, unknown>, today: string): ParseResult<StartupProfileInput> {
  const found = piiIn(raw, '');
  if (found) return pii(found.slice(1));
  const input: StartupProfileInput = {};
  const failure =
    assignText(input, 'companyName', raw, 'companyName', 'company_name', 160) ??
    assignText(input, 'registeredAgentName', raw, 'registeredAgentName', 'registered_agent_name', 160, 0) ??
    assignText(input, 'registeredAgentStreet', raw, 'registeredAgentStreet', 'registered_agent_street', 240, 0) ??
    assignText(input, 'registeredAgentMailing', raw, 'registeredAgentMailing', 'registered_agent_mailing', 240, 0) ??
    assignText(input, 'principalStreet', raw, 'principalStreet', 'principal_street', 240, 0) ??
    assignText(input, 'principalMailing', raw, 'principalMailing', 'principal_mailing', 240, 0);
  if (failure) return failure;

  const entity = sent(raw, 'entityType', 'entity_type');
  if (entity.present) {
    if (entity.value === null || entity.value === '') input.entityType = 'undecided';
    else if (typeof entity.value === 'string' && STARTUP_ENTITY_TYPES.includes(entity.value as StartupEntityType)) input.entityType = entity.value as StartupEntityType;
    else return invalid('entityType');
  }

  const formation = sent(raw, 'formationDate', 'formation_date');
  if (formation.present) {
    if (formation.value === null || formation.value === '') input.formationDate = null;
    else if (isDay(formation.value) && formation.value <= nextDay(today)) input.formationDate = formation.value;
    else return invalid('formationDate');
  }

  const month = sent(raw, 'reportMonth', 'report_month');
  if (month.present) {
    const value = typeof month.value === 'string' && /^\d{1,2}$/.test(month.value) ? Number(month.value) : month.value;
    if (value === null || value === '') input.reportMonth = null;
    else if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 12) input.reportMonth = value;
    else return invalid('reportMonth');
  }

  const shares = sent(raw, 'authorizedShares', 'authorized_shares');
  if (shares.present) {
    const value = typeof shares.value === 'string' && /^\d+$/.test(shares.value) ? Number(shares.value) : shares.value;
    if (value === null || value === '') input.authorizedShares = null;
    else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 10_000_000_000) input.authorizedShares = value;
    else return invalid('authorizedShares');
  }

  const ein = sent(raw, 'einStatus', 'ein_status');
  if (ein.present) {
    if (typeof ein.value === 'string' && EIN_STATUSES.includes(ein.value as EinStatus)) input.einStatus = ein.value as EinStatus;
    else return invalid('einStatus');
  }

  const due = sent(raw, 'election83bDue', 'election_83b_due');
  if (due.present) {
    if (due.value === null || due.value === '') input.election83bDue = null;
    else if (isDay(due.value)) input.election83bDue = due.value;
    else return invalid('election83bDue');
  }

  const filed = sent(raw, 'election83bFiled', 'election_83b_filed');
  if (filed.present) {
    if (typeof filed.value === 'boolean') input.election83bFiled = filed.value;
    else return invalid('election83bFiled');
  }

  const base = sent(raw, 'founderBaseline', 'founder_baseline');
  if (base.present) {
    if (
      !Array.isArray(base.value) ||
      !base.value.every((v) => typeof v === 'string') ||
      JSON.stringify(base.value).length > MAX_DETAILS_CHARS * 2
    ) {
      return invalid('founderBaseline');
    }
    input.founderBaseline = base.value.map((v) => v.trim());
  }

  const rev = sent(raw, 'founderRevision', 'founder_revision');
  if (rev.present) {
    if (typeof rev.value !== 'string') return invalid('founderRevision');
    const trimmed = rev.value.trim();
    if (!FOUNDER_REVISION.test(trimmed)) return invalid('founderRevision');
    input.founderRevision = trimmed;
  }

  const details: StartupProfileDetails = {};
  let detailsTouched = false;
  for (const container of ['profileJson', 'details'] as const) {
    const key = container === 'profileJson' && !(container in raw) && 'profile_json' in raw ? 'profile_json' : container;
    if (!(key in raw)) continue;
    const parsed = detailsObject(raw[key], key === 'profile_json' ? 'profileJson' : key);
    if (!parsed.ok) return parsed;
    Object.assign(details, parsed.value);
    detailsTouched = true;
  }

  for (const [key, value] of Object.entries(raw)) {
    if (COLUMN_KEYS.has(key)) continue;
    if (!DETAIL_KEY.test(key)) return invalid(key);
    const bad = jsonValueError(value, key, new Set());
    if (bad) return invalid(bad);
    const found = piiIn(value, key);
    if (found) return pii(found);
    details[key] = JSON.parse(JSON.stringify(value)) as unknown;
    detailsTouched = true;
  }

  if (detailsTouched) {
    if (JSON.stringify(details).length > MAX_DETAILS_CHARS) return invalid('details');
    input.details = details;
  }
  return { ok: true, value: input };
}

/** The body of a clause decision, checked. `clauseId` comes from the route; `raw` is its JSON object. */
export function parseClauseInput(clauseId: string, raw: Record<string, unknown>): ParseResult<ClauseDecisionInput> {
  if (holdsPrintedNumber(clauseId)) return pii('clauseId');
  const found = piiIn(raw, '');
  if (found) return pii(found.slice(1));
  if (!CLAUSE_ID.test(clauseId)) return invalid('clauseId');
  const option = raw.optionKey ?? raw.option_key;
  if (typeof option !== 'string' || !OPTION_KEY.test(option)) return invalid('optionKey');
  const rationaleRaw = raw.rationale === undefined ? null : raw.rationale;
  const rationale = textField(rationaleRaw, 'rationale', 500, 0);
  if (!rationale.ok) return rationale;
  return { ok: true, value: { clauseId, optionKey: option, rationale: rationale.value } };
}

interface StoredProfile {
  companyName: string | null;
  entityType: StartupEntityType;
  formationDate: string | null;
  reportMonth: number | null;
  registeredAgentName: string | null;
  registeredAgentStreet: string | null;
  registeredAgentMailing: string | null;
  principalStreet: string | null;
  principalMailing: string | null;
  authorizedShares: number | null;
  einStatus: EinStatus;
  election83bDue: string | null;
  election83bFiled: boolean;
  details: StartupProfileDetails;
  founderRevision: string;
}

function storedFromRow(row: ProfileRow): StoredProfile {
  const { details, founderRevision } = splitProfileJson(row.profile_json);
  return {
    companyName: row.company_name,
    entityType: entityType(row.entity_type),
    formationDate: row.formation_date,
    reportMonth: row.report_month,
    registeredAgentName: row.registered_agent_name,
    registeredAgentStreet: row.registered_agent_street,
    registeredAgentMailing: row.registered_agent_mailing,
    principalStreet: row.principal_street,
    principalMailing: row.principal_mailing,
    authorizedShares: row.authorized_shares,
    einStatus: einStatus(row.ein_status),
    election83bDue: row.election_83b_due,
    election83bFiled: row.election_83b_filed === 1,
    details,
    founderRevision,
  };
}

function storedFromCompany(company: CompanyRecord): StoredProfile {
  return {
    companyName: null,
    entityType: entityType(company.entityType),
    formationDate: company.formationDate,
    reportMonth: company.reportMonth,
    registeredAgentName: null,
    registeredAgentStreet: null,
    registeredAgentMailing: null,
    principalStreet: null,
    principalMailing: null,
    authorizedShares: null,
    einStatus: 'not_applied',
    election83bDue: null,
    election83bFiled: false,
    details: {},
    founderRevision: '0',
  };
}

function founderMergeKey(entry: unknown): string {
  if (typeof entry === 'string') return entry.trim().toLowerCase();
  if (typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string') {
    return entry.name.trim().toLowerCase();
  }
  return '';
}

function definedEntries(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const isNameOnlyFounder = (entry: unknown): boolean =>
  typeof entry === 'string' ||
  (typeof entry === 'object' && entry !== null && !Array.isArray(entry) && Object.entries(entry).every(([k, v]) => k === 'name' || v === undefined));

const hasFounderAttrs = (entry: unknown): boolean =>
  typeof entry === 'object' && entry !== null && !Array.isArray(entry) && Object.entries(entry).some(([k, v]) => k !== 'name' && v !== undefined && v !== null);

const FOUNDER_MATCH_META_KEYS = new Set(['previousName', 'previousIndex', 'isNew']);

function stripFounderMeta(entry: unknown): unknown {
  if (typeof entry === 'string') return entry;
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (value !== undefined && !FOUNDER_MATCH_META_KEYS.has(key)) out[key] = value;
  }
  return out;
}

function founderMatchMeta(entry: unknown): { previousName: string; previousIndex: number | null; isNew: boolean; hasMeta: boolean } {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return { previousName: '', previousIndex: null, isNew: false, hasMeta: false };
  }
  const record = entry as Record<string, unknown>;
  const previousName = typeof record.previousName === 'string' ? record.previousName.trim().toLowerCase() : '';
  const rawIdx = record.previousIndex;
  const previousIndex = typeof rawIdx === 'number' && Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : null;
  const isNew = record.isNew === true;
  return { previousName, previousIndex, isNew, hasMeta: isNew || previousName !== '' || previousIndex !== null };
}

function founderKeySequenceMatch(existing: readonly unknown[], baseline: readonly string[]): boolean {
  if (existing.length !== baseline.length) return false;
  for (let i = 0; i < existing.length; i += 1) {
    if (founderMergeKey(existing[i]) !== baseline[i]!.trim().toLowerCase()) return false;
  }
  return true;
}

function countFounderKeys(entries: readonly unknown[], skip?: ReadonlySet<number>): { counts: Map<string, number>; attrs: Map<string, boolean> } {
  const counts = new Map<string, number>();
  const attrs = new Map<string, boolean>();
  for (let i = 0; i < entries.length; i += 1) {
    if (skip?.has(i)) continue;
    const entry = entries[i];
    const key = founderMergeKey(entry);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (hasFounderAttrs(entry)) attrs.set(key, true);
  }
  return { counts, attrs };
}

function matchUniqueByKey(
  existing: readonly unknown[],
  used: ReadonlySet<number>,
  existingCounts: ReadonlyMap<string, number>,
  existingAttrs: ReadonlyMap<string, boolean>,
  incomingCounts: ReadonlyMap<string, number>,
  key: string,
  clean: unknown,
): number {
  if (isNameOnlyFounder(clean) && existingAttrs.get(key) && ((existingCounts.get(key) ?? 0) > 1 || (incomingCounts.get(key) ?? 0) > 1)) {
    throw new ProfileSaveError('ambiguous_founders', 400);
  }
  return existing.findIndex((candidate, j) => !used.has(j) && founderMergeKey(candidate) === key);
}

function storedFounderEntries(details: StartupProfileDetails): unknown[] {
  const raw: unknown = details.founders ?? details.founderNames;
  if (typeof raw === 'string') return raw.split(',').map((name) => name.trim()).filter(Boolean);
  return Array.isArray(raw) ? raw : [];
}

function didFoundersChange(existing: readonly unknown[], incoming: unknown, merged: unknown): boolean {
  if (!Array.isArray(merged) || !Array.isArray(incoming)) {
    return JSON.stringify(existing) !== JSON.stringify(merged);
  }
  if (existing.length !== merged.length) return true;
  for (let i = 0; i < incoming.length; i += 1) {
    const meta = founderMatchMeta(incoming[i]);
    if (meta.isNew) return true;
    if (meta.previousIndex !== null && meta.previousIndex !== i) return true;
    if (meta.previousName && meta.previousName !== founderMergeKey(merged[i])) return true;
  }
  return JSON.stringify(existing) !== JSON.stringify(merged);
}

function mergeFounders(
  existing: unknown,
  incoming: unknown,
  founderBaseline?: readonly string[],
  founderRevision?: { expected?: string; current: string },
): unknown {
  const existingList = Array.isArray(existing) ? existing : [];
  if (founderRevision?.expected !== undefined && founderRevision.expected !== founderRevision.current) {
    throw new ProfileSaveError('stale_founders', 409);
  }
  if (founderBaseline !== undefined && !founderKeySequenceMatch(existingList, founderBaseline)) {
    throw new ProfileSaveError('stale_founders', 409);
  }
  if (!Array.isArray(incoming)) return incoming;
  const cleaned = incoming.map(stripFounderMeta);
  const metaList = incoming.map(founderMatchMeta);
  if (existingList.length === 0) return cleaned;

  const { counts: existingCounts, attrs: existingAttrs } = countFounderKeys(existingList);
  const matchedIdx = new Array<number>(incoming.length).fill(-1);
  const used = new Set<number>();

  // Pass 1: resolve entries carrying rename metadata (previousIndex / previousName); skip explicit new rows.
  const unresolvedPrevNameCounts = new Map<string, number>();
  for (let i = 0; i < incoming.length; i += 1) {
    const meta = metaList[i]!;
    if (meta.isNew) continue;
    if (meta.previousIndex !== null && meta.previousIndex < existingList.length && !used.has(meta.previousIndex)) {
      if (!meta.previousName || founderMergeKey(existingList[meta.previousIndex]) === meta.previousName) {
        matchedIdx[i] = meta.previousIndex;
        used.add(meta.previousIndex);
        continue;
      }
      if (existingAttrs.get(meta.previousName) && (existingCounts.get(meta.previousName) ?? 0) > 1 && isNameOnlyFounder(cleaned[i])) {
        throw new ProfileSaveError('ambiguous_founders', 400);
      }
    }
    if (meta.previousName) {
      unresolvedPrevNameCounts.set(meta.previousName, (unresolvedPrevNameCounts.get(meta.previousName) ?? 0) + 1);
    }
  }
  for (let i = 0; i < incoming.length; i += 1) {
    const meta = metaList[i]!;
    if (meta.isNew || matchedIdx[i]! >= 0 || !meta.previousName) continue;
    const idx = matchUniqueByKey(existingList, used, existingCounts, existingAttrs, unresolvedPrevNameCounts, meta.previousName, cleaned[i]);
    if (idx >= 0) {
      matchedIdx[i] = idx;
      used.add(idx);
    }
  }

  // Pass 2: match remaining entries by current name (unrenamed entries first, then rename fallbacks; never match isNew rows).
  const { counts: remExistingCounts, attrs: remExistingAttrs } = countFounderKeys(existingList, used);
  const remIncomingCounts = new Map<string, number>();
  for (let i = 0; i < cleaned.length; i += 1) {
    if (metaList[i]!.isNew || matchedIdx[i]! >= 0) continue;
    const key = founderMergeKey(cleaned[i]);
    if (key) remIncomingCounts.set(key, (remIncomingCounts.get(key) ?? 0) + 1);
  }
  for (const wantMeta of [false, true]) {
    for (let i = 0; i < cleaned.length; i += 1) {
      if (metaList[i]!.isNew || matchedIdx[i]! >= 0 || metaList[i]!.hasMeta !== wantMeta) continue;
      const key = founderMergeKey(cleaned[i]);
      if (!key) continue;
      const idx = matchUniqueByKey(existingList, used, remExistingCounts, remExistingAttrs, remIncomingCounts, key, cleaned[i]);
      if (idx >= 0) {
        matchedIdx[i] = idx;
        used.add(idx);
      }
    }
  }

  return cleaned.map((clean, i) => {
    const idx = matchedIdx[i]!;
    if (idx < 0) return clean;
    const prev = existingList[idx];
    if (typeof prev !== 'object' || prev === null || Array.isArray(prev)) return clean;
    if (typeof clean === 'string') return { ...prev, name: clean.trim() };
    return typeof clean === 'object' && clean !== null && !Array.isArray(clean) ? { ...prev, ...definedEntries(clean as Record<string, unknown>) } : clean;
  });
}

function mergedDetailsAndRevision(
  current: StoredProfile,
  input: StartupProfileInput,
): { details: StartupProfileDetails; founderRevision: string } {
  if (input.founderRevision !== undefined && input.founderRevision !== current.founderRevision) {
    throw new ProfileSaveError('stale_founders', 409);
  }
  const incoming = input.details;
  if (incoming === undefined) return { details: current.details, founderRevision: current.founderRevision };
  const next: StartupProfileDetails = { ...current.details, ...definedEntries(incoming) };
  let foundersMutated = false;
  if (incoming.founders !== undefined) {
    const existingList = storedFounderEntries(current.details);
    const merged = mergeFounders(existingList, incoming.founders, input.founderBaseline, {
      expected: input.founderRevision,
      current: current.founderRevision,
    });
    next.founders = merged as StartupFounder[];
    foundersMutated = didFoundersChange(existingList, incoming.founders, merged);
  } else if (incoming.founderNames !== undefined) {
    foundersMutated = JSON.stringify(storedFounderEntries(current.details)) !== JSON.stringify(storedFounderEntries(next));
  }
  return {
    details: next,
    founderRevision: foundersMutated ? nextFounderRevision(current.founderRevision) : current.founderRevision,
  };
}

function mergedProfile(current: StoredProfile, input: StartupProfileInput): StoredProfile {
  const { details, founderRevision } = mergedDetailsAndRevision(current, input);
  return {
    companyName: input.companyName !== undefined ? input.companyName : current.companyName,
    entityType: input.entityType !== undefined ? input.entityType : current.entityType,
    formationDate: input.formationDate !== undefined ? input.formationDate : current.formationDate,
    reportMonth: input.reportMonth !== undefined ? input.reportMonth : current.reportMonth,
    registeredAgentName: input.registeredAgentName !== undefined ? input.registeredAgentName : current.registeredAgentName,
    registeredAgentStreet: input.registeredAgentStreet !== undefined ? input.registeredAgentStreet : current.registeredAgentStreet,
    registeredAgentMailing: input.registeredAgentMailing !== undefined ? input.registeredAgentMailing : current.registeredAgentMailing,
    principalStreet: input.principalStreet !== undefined ? input.principalStreet : current.principalStreet,
    principalMailing: input.principalMailing !== undefined ? input.principalMailing : current.principalMailing,
    authorizedShares: input.authorizedShares !== undefined ? input.authorizedShares : current.authorizedShares,
    einStatus: input.einStatus !== undefined ? input.einStatus : current.einStatus,
    election83bDue: input.election83bDue !== undefined ? input.election83bDue : current.election83bDue,
    election83bFiled: input.election83bFiled !== undefined ? input.election83bFiled : current.election83bFiled,
    details,
    founderRevision,
  };
}

/** Optional SQL WHERE clause factory appended to profile/company writes (e.g. changeset decision guard). */
export type ProfileWriteGuard = (paramStart: number) => { where: string; binds: readonly unknown[] };

export interface PreparedProfileWrite {
  statements: D1PreparedStatement[];
  profileIndex: number;
  expectedLatestId: number;
  currentFounderRevision: string;
}

/**
 * Prepares the conditional append-only INSERT statements for a merged startup profile (guarded on the latest
 * startup_profiles row id) and, when entityType, formationDate or reportMonth changes, the matching company_settings row.
 */
export async function prepareProfileWrite(
  db: D1Database,
  member: { email: string },
  input: StartupProfileInput,
  now: Date,
  guard?: ProfileWriteGuard,
): Promise<PreparedProfileWrite> {
  const [row, currentCompany] = await Promise.all([latestProfileRow(db), readCompanySafe(db)]);
  const expectedLatestId = row?.id ?? 0;
  const current = row ? storedFromRow(profileWithCompany(row, currentCompany)) : storedFromCompany(currentCompany);
  const syncCompany = input.entityType !== undefined || input.formationDate !== undefined || input.reportMonth !== undefined;
  const company = {
    entityType: input.entityType === undefined ? currentCompany.entityType : input.entityType === 'undecided' ? null : input.entityType,
    formationDate: input.formationDate === undefined ? currentCompany.formationDate : input.formationDate,
    reportMonth: input.reportMonth === undefined ? currentCompany.reportMonth : input.reportMonth,
  };
  const merged = mergedProfile(current, input);
  const next = syncCompany ? {
    ...merged,
    entityType: entityType(company.entityType),
    formationDate: company.formationDate,
    reportMonth: company.reportMonth,
  } : merged;
  const at = now.toISOString();
  const storedDetails = next.founderRevision !== '0'
    ? { ...(next.details ?? {}), [FOUNDER_REVISION_KEY]: next.founderRevision }
    : (next.details ?? {});
  const detailsJson = JSON.stringify(storedDetails);
  if (detailsJson.length > MAX_DETAILS_CHARS) throw new ProfileSaveError('details_too_large', 400);
  const latestPredicate = 'COALESCE((SELECT MAX(id) FROM startup_profiles), 0)';
  const statements: D1PreparedStatement[] = [];
  if (syncCompany && (currentCompany.setBy === null ||
    company.entityType !== currentCompany.entityType ||
    company.formationDate !== currentCompany.formationDate ||
    company.reportMonth !== currentCompany.reportMonth)) {
    const companyArgs: unknown[] = [company.entityType, company.formationDate, company.reportMonth, member.email, at];
    const companyGuard = guard?.(7);
    const where = `${latestPredicate} = ?6${companyGuard ? ` AND (${companyGuard.where})` : ''}`;
    statements.push(db
      .prepare(`INSERT INTO company_settings (entity_type, formation_date, report_month, set_by, set_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${where}`)
      .bind(...companyArgs, expectedLatestId, ...(companyGuard?.binds ?? [])));
  }
  const profileArgs: unknown[] = [
    next.companyName,
    next.entityType,
    next.formationDate,
    next.reportMonth,
    next.registeredAgentName,
    next.registeredAgentStreet,
    next.registeredAgentMailing,
    next.principalStreet,
    next.principalMailing,
    next.authorizedShares,
    next.einStatus,
    next.election83bDue,
    next.election83bFiled ? 1 : 0,
    detailsJson,
    member.email,
    at,
  ];
  const profileCols =
    'company_name, entity_type, formation_date, report_month, ' +
    'registered_agent_name, registered_agent_street, registered_agent_mailing, ' +
    'principal_street, principal_mailing, authorized_shares, ein_status, ' +
    'election_83b_due, election_83b_filed, profile_json, updated_by, updated_at';
  const profileGuard = guard?.(18);
  const profileWhere = `${latestPredicate} = ?17${profileGuard ? ` AND (${profileGuard.where})` : ''}`;
  const profileIndex = statements.length;
  statements.push(db
    .prepare(`INSERT INTO startup_profiles (${profileCols}) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16 WHERE ${profileWhere}`)
    .bind(...profileArgs, expectedLatestId, ...(profileGuard?.binds ?? [])));
  return { statements, profileIndex, expectedLatestId, currentFounderRevision: current.founderRevision };
}

/**
 * Builds the append-only INSERT statements for a merged startup profile and, when entityType, formationDate or
 * reportMonth changes, the matching company_settings row so /checklist/ keeps one answer.
 */
export async function buildProfileWriteStatements(
  db: D1Database,
  member: { email: string },
  input: StartupProfileInput,
  now: Date,
  guard?: ProfileWriteGuard,
): Promise<D1PreparedStatement[]> {
  return (await prepareProfileWrite(db, member, input, now, guard)).statements;
}

/**
 * Appends the merged profile as a new row. When the write sends entityType, formationDate or reportMonth, the same
 * facts go to company_settings too, so /checklist/ keeps one answer. `entityType: undecided` is stored there as unset.
 */
export async function saveStartupProfile(db: D1Database, member: { email: string }, input: StartupProfileInput, now: Date): Promise<StartupProfileView> {
  let initialFounderRevision: string | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const prepared = await prepareProfileWrite(db, member, input, now);
    if (initialFounderRevision === null) {
      initialFounderRevision = prepared.currentFounderRevision;
    } else if (
      (input.details?.founders !== undefined || input.details?.founderNames !== undefined || input.founderBaseline !== undefined) &&
      prepared.currentFounderRevision !== initialFounderRevision
    ) {
      throw new ProfileSaveError('stale_founders', 409);
    }
    const results = await db.batch(prepared.statements);
    if ((results[prepared.profileIndex]?.meta?.changes ?? 0) > 0) {
      const saved = await latestProfileRow(db);
      if (!saved) throw new Error('startup_profile_write_missing');
      return toProfile(saved, now.toISOString().slice(0, 10));
    }
  }
  throw new ProfileSaveError('stale_founders', 409);
}

/** Appends one clause decision and answers it. Newer rows for the same clause win on read. */
export async function saveClauseDecision(db: D1Database, member: { email: string }, input: ClauseDecisionInput, now: Date): Promise<ClauseDecisionView> {
  const at = now.toISOString();
  await db
    .prepare('INSERT INTO clause_decisions (clause_id, option_key, rationale, decided_by, decided_at) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(input.clauseId, input.optionKey, input.rationale, member.email, at)
    .run();
  return { ...input, decidedBy: member.email, decidedAt: at };
}

function fieldText(value: unknown): string | null {
  if (typeof value === 'string') {
    const text = value.trim();
    return text === '' ? null : text;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function put(fields: Record<string, string>, key: string, value: unknown): void {
  const text = fieldText(value);
  if (text !== null) fields[key] = text;
}

function founderNames(founders: unknown): string | null {
  if (typeof founders === 'string') return fieldText(founders);
  if (!Array.isArray(founders)) return null;
  const names = founders
    .map((founder) => {
      if (typeof founder === 'string') return founder.trim();
      if (typeof founder === 'object' && founder !== null && 'name' in founder) return typeof founder.name === 'string' ? founder.name.trim() : '';
      return '';
    })
    .filter((name) => name !== '');
  return names.length === 0 ? null : names.join(', ');
}

function governingState(profile: StartupProfileView): string | null {
  const explicit = fieldText(profile.details.governingState);
  if (explicit) return explicit;
  if (profile.entityType.startsWith('delaware-')) return 'Delaware';
  if (profile.entityType.startsWith('colorado-')) return 'Colorado';
  return null;
}

function clauseKey(clauseId: string): string {
  return `CLAUSE_${clauseId.toUpperCase().replaceAll('-', '_')}`;
}

/** Template placeholder values known so far. Empty, null and undefined answers are left out. */
export function profileFieldMap(profile: StartupProfileView, clauses: readonly ClauseDecisionView[]): Record<string, string> {
  const fields: Record<string, string> = {};
  const details = profile.details ?? {};
  put(fields, 'COMPANY_NAME', profile.companyName);
  put(fields, 'AUTHORIZED_COMMON_SHARES', profile.authorizedShares);
  put(fields, 'REGISTERED_AGENT_NAME', profile.registeredAgentName);
  put(fields, 'REGISTERED_AGENT_STREET_ADDRESS', profile.registeredAgentStreet);
  put(fields, 'REGISTERED_AGENT_MAILING_ADDRESS', profile.registeredAgentMailing);
  put(fields, 'PRINCIPAL_OFFICE_STREET_ADDRESS', profile.principalStreet);
  put(fields, 'PRINCIPAL_OFFICE_MAILING_ADDRESS', profile.principalMailing);
  put(fields, 'INCORPORATOR_NAME', details.incorporatorName);
  put(fields, 'INCORPORATOR_MAILING_ADDRESS', details.incorporatorMailingAddress);
  put(fields, 'FILER_NAME', details.filerName);
  put(fields, 'FILER_MAILING_ADDRESS', details.filerMailingAddress);
  put(fields, 'CONSENT_NOTICE_DAYS', details.consentNoticeDays);
  put(fields, 'FORMATION_DATE', profile.formationDate);
  put(fields, 'ENTITY_TYPE', profile.entityType === 'undecided' ? null : ENTITY_LABELS[profile.entityType]);
  put(fields, 'FOUNDER_NAMES', founderNames(details.founders ?? details.founderNames));
  put(fields, 'VESTING_YEARS', details.vestingYears);
  put(fields, 'CLIFF_MONTHS', details.cliffMonths);
  put(fields, 'OPTION_POOL_PCT', details.optionPoolPct);
  put(fields, 'TARGET_RAISE_USD', details.targetRaiseUsd);
  put(fields, 'VALUATION_CAP_USD', details.valuationCapUsd);
  put(fields, 'GOVERNING_STATE', governingState(profile));
  put(fields, 'LIABILITY_MONTHS', details.liabilityMonths);
  put(fields, 'PAYMENT_DAYS', details.paymentDays);
  for (const clause of clauses) put(fields, clauseKey(clause.clauseId), clause.optionKey);
  return fields;
}
