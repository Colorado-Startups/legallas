// SPDX-License-Identifier: Apache-2.0
// Staged MCP sync changesets (migration 0034): an AI stages structured profile, clause, and checklist updates as a
// pending changeset, hands off /proposals/?changeset=<id> via SEP-1036 URL elicitation, and the room owner approves or
// rejects in /proposals/. Off unless PROPOSALS_ENABLED is "1"; with it off nothing reads or writes these tables.
import { canPerform } from './auth.ts';
import { itemExists } from './checklist.ts';
import { BASELINE } from './checklist-baseline.ts';
import type { Member } from './env.ts';
import { holdsPrintedNumber } from './printed-number.ts';
import type { DecisionClient } from './proposal-review.ts';
import {
  cleanText,
  cleanTitle,
  type ProposalClientKind,
  type ProposalStatus,
  type Proposer,
  type RejectReason,
} from './proposals.ts';
import { addressesModel } from './quarantine.ts';
import {
  parseClauseInput,
  parseProfileInput,
  prepareProfileWrite,
  ProfileSaveError,
  type ClauseDecisionInput,
  type PreparedProfileWrite,
  type StartupProfileInput,
} from './startup-profile.ts';

export const CHANGESET_LIMITS = {
  title: 200,
  summary: 2000,
  payloadBytes: 32_768,
  maxClauses: 25,
  maxChecklist: 50,
  pendingPerMember: 20,
  perDay: 50,
  ttlDays: 30,
} as const;

export interface ChecklistPatchItem {
  itemId: string;
  applies: boolean;
}

export interface ChangesetPayload {
  profile?: StartupProfileInput;
  clauses?: ClauseDecisionInput[];
  checklist?: ChecklistPatchItem[];
}

export type ParseChangesetResult =
  | { ok: true; value: ChangesetPayload; serialized: string }
  | {
      ok: false;
      error: 'invalid_request' | 'pii_detected' | 'empty_changeset' | 'checklist_disabled';
      field: string;
    };

export interface ChangesetInput {
  title: string;
  summary: string;
  payload: ChangesetPayload;
  serialized: string;
}

export type StageChangesetResult =
  | { ok: true; id: string; expiresAt: string }
  | { ok: false; error: 'forbidden' | 'pending_limit' | 'daily_limit' };

export type ChangesetViewFilter = 'pending' | 'decided' | 'all';

export interface ChangesetSummary {
  id: string;
  status: ProposalStatus;
  title: string;
  proposed_by: string;
  via: string | null;
  client_kind: ProposalClientKind;
  untrusted: boolean;
  created_at: string;
  expires_at: string;
  decided_by: string | null;
  decided_at: string | null;
  changes_count: number;
}

export interface ChangesetEventView {
  ts: string;
  action: string;
  actor_email: string;
  via: string | null;
  detail_code: string | null;
}

export interface ChangesetDetail extends ChangesetSummary {
  summary: string;
  reject_reason: RejectReason | null;
  payload: ChangesetPayload;
  changes: readonly string[];
  events: ChangesetEventView[];
}

export type DecideChangesetResult =
  | { ok: true; status: 'approved' | 'rejected' }
  | { ok: false; error: 'forbidden' | 'not_found' | 'not_pending' | 'expired' | 'invalid_payload' };

interface ChangesetRow {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  title: string;
  summary: string;
  payload_json: string;
  proposed_by: string;
  via: string | null;
  client_kind: ProposalClientKind;
  untrusted: number;
  created_at: string;
  expires_at: string;
  decided_by: string | null;
  decided_at: string | null;
  reject_reason: RejectReason | null;
}

const DAY_MS = 86_400_000;
export const LIST_LIMIT = 100;

function dayStart(now: Date): string {
  return `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
}

export function statusOfChangeset(row: Pick<ChangesetRow, 'status' | 'expires_at'>, now: Date): ProposalStatus {
  return row.status === 'pending' && row.expires_at <= now.toISOString() ? 'expired' : row.status;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Validates a raw structured changeset payload against profile, clause, and checklist rules. */
export function parseChangesetPayload(
  raw: { profile?: unknown; clauses?: unknown; checklist?: unknown },
  today: string,
  options: { checklistEnabled: boolean } = { checklistEnabled: true },
): ParseChangesetResult {
  const payload: ChangesetPayload = {};

  if (raw.profile !== undefined) {
    if (!isPlainObject(raw.profile)) return { ok: false, error: 'invalid_request', field: 'profile' };
    const parsed = parseProfileInput(raw.profile, today);
    if (!parsed.ok) return { ok: false, error: parsed.error, field: `profile.${parsed.field}` };
    if (Object.keys(parsed.value).length > 0) payload.profile = parsed.value;
  }

  if (raw.clauses !== undefined) {
    if (!Array.isArray(raw.clauses) || raw.clauses.length > CHANGESET_LIMITS.maxClauses) {
      return { ok: false, error: 'invalid_request', field: 'clauses' };
    }
    const seen = new Set<string>();
    const clauses: ClauseDecisionInput[] = [];
    for (let i = 0; i < raw.clauses.length; i += 1) {
      const entry = raw.clauses[i];
      if (!isPlainObject(entry)) return { ok: false, error: 'invalid_request', field: `clauses[${i}]` };
      const clauseId = entry.clauseId ?? entry.clause_id;
      if (typeof clauseId !== 'string') return { ok: false, error: 'invalid_request', field: `clauses[${i}].clauseId` };
      if (seen.has(clauseId)) return { ok: false, error: 'invalid_request', field: `clauses[${i}].clauseId` };
      const parsed = parseClauseInput(clauseId, entry);
      if (!parsed.ok) return { ok: false, error: parsed.error, field: `clauses[${i}].${parsed.field}` };
      seen.add(clauseId);
      clauses.push(parsed.value);
    }
    if (clauses.length > 0) payload.clauses = clauses;
  }

  if (raw.checklist !== undefined) {
    if (!Array.isArray(raw.checklist) || raw.checklist.length > CHANGESET_LIMITS.maxChecklist) {
      return { ok: false, error: 'invalid_request', field: 'checklist' };
    }
    if (raw.checklist.length > 0 && !options.checklistEnabled) {
      return { ok: false, error: 'checklist_disabled', field: 'checklist' };
    }
    const seen = new Set<string>();
    const checklist: ChecklistPatchItem[] = [];
    for (let i = 0; i < raw.checklist.length; i += 1) {
      const entry = raw.checklist[i];
      if (!isPlainObject(entry)) return { ok: false, error: 'invalid_request', field: `checklist[${i}]` };
      const itemId = entry.itemId ?? entry.item_id;
      if (typeof itemId !== 'string' || !itemExists(itemId) || seen.has(itemId)) {
        return { ok: false, error: 'invalid_request', field: `checklist[${i}].itemId` };
      }
      if (typeof entry.applies !== 'boolean') {
        return { ok: false, error: 'invalid_request', field: `checklist[${i}].applies` };
      }
      seen.add(itemId);
      checklist.push({ itemId, applies: entry.applies });
    }
    if (checklist.length > 0) payload.checklist = checklist;
  }

  if (!payload.profile && !payload.clauses && !payload.checklist) {
    return { ok: false, error: 'empty_changeset', field: 'payload' };
  }

  const serialized = JSON.stringify(payload);
  if (serialized.length > CHANGESET_LIMITS.payloadBytes || holdsPrintedNumber(serialized)) {
    return holdsPrintedNumber(serialized)
      ? { ok: false, error: 'pii_detected', field: 'payload' }
      : { ok: false, error: 'invalid_request', field: 'payload' };
  }
  return { ok: true, value: payload, serialized };
}

/** Counts individual profile keys, clause decisions, and checklist updates in a payload. */
export function countChanges(payload: ChangesetPayload): number {
  const profileFields = payload.profile
    ? Object.keys(payload.profile).filter((k) => k !== 'details').length +
      (payload.profile.details ? Object.keys(payload.profile.details).length : 0)
    : 0;
  return profileFields + (payload.clauses?.length ?? 0) + (payload.checklist?.length ?? 0);
}

function parseStoredPayload(text: string): ChangesetPayload {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? (parsed as ChangesetPayload) : {};
  } catch {
    return {};
  }
}

/** Human-readable lines written by the room describing what approving a changeset applies. */
export function changesetDescriptions(payload: ChangesetPayload): readonly string[] {
  const lines: string[] = [];
  if (payload.profile && Object.keys(payload.profile).length > 0) {
    const keys = Object.keys(payload.profile).filter((k) => k !== 'details');
    if (payload.profile.details) keys.push(...Object.keys(payload.profile.details).map((k) => `details.${k}`));
    lines.push(`Updates ${keys.length} startup profile field${keys.length === 1 ? '' : 's'} (${keys.join(', ')}), and syncs company checklist settings when entity, formation date, or report month changes.`);
  }
  if (payload.clauses && payload.clauses.length > 0) {
    lines.push(`Records ${payload.clauses.length} clause decision${payload.clauses.length === 1 ? '' : 's'} (${payload.clauses.map((c) => `${c.clauseId}: ${c.optionKey}`).join('; ')}).`);
  }
  if (payload.checklist && payload.checklist.length > 0) {
    const labels = payload.checklist.map((item) => {
      const title = BASELINE.items.find((b) => b.id === item.itemId)?.title ?? item.itemId;
      return `${title}: ${item.applies ? 'applies' : 'not applicable'}`;
    });
    lines.push(`Updates ${payload.checklist.length} company checklist item${payload.checklist.length === 1 ? '' : 's'} (${labels.join('; ')}).`);
  }
  lines.push('Only the room owner approves changesets. Nothing changes in the room until approved.');
  return lines;
}

/** Cleans title and summary for staging; returns null when invalid or holding a printed number. */
export function cleanChangesetMeta(rawTitle: unknown, rawSummary: unknown): { title: string; summary: string } | null {
  const title = cleanTitle(rawTitle);
  const summary = cleanText(rawSummary, CHANGESET_LIMITS.summary);
  if (!title || !summary) return null;
  if (holdsPrintedNumber(title) || holdsPrintedNumber(summary)) return null;
  return { title, summary };
}

/** Stages a pending changeset in mcp_changesets with per-member pending and daily caps. */
export async function stageChangeset(
  db: D1Database,
  proposer: Proposer,
  input: ChangesetInput,
  now: Date,
): Promise<StageChangesetResult> {
  const { member } = proposer;
  if (!canPerform(member.role, 'propose')) return { ok: false, error: 'forbidden' };

  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + CHANGESET_LIMITS.ttlDays * DAY_MS).toISOString();
  const untrusted = addressesModel(`${input.title}\n${input.summary}\n${input.serialized}`) ? 1 : 0;
  const written = 'SELECT 1 FROM mcp_changesets WHERE id = ?1';

  await db.batch([
    db
      .prepare(
        'INSERT INTO mcp_changesets (id, title, summary, payload_json, proposed_by, via, client_kind, untrusted, created_at, expires_at) ' +
          'SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 ' +
          "WHERE (SELECT COUNT(*) FROM mcp_changesets WHERE proposed_by = ?5 AND status = 'pending' AND expires_at > ?9) < ?11 " +
          'AND (SELECT COUNT(*) FROM mcp_changesets WHERE proposed_by = ?5 AND created_at >= ?12) < ?13',
      )
      .bind(
        id,
        input.title,
        input.summary,
        input.serialized,
        member.email,
        proposer.via,
        proposer.clientKind,
        untrusted,
        createdAt,
        expiresAt,
        CHANGESET_LIMITS.pendingPerMember,
        dayStart(now),
        CHANGESET_LIMITS.perDay,
      ),
    db
      .prepare(
        `INSERT INTO mcp_changeset_events (ts, changeset_id, action, actor_email, via, detail_code) SELECT ?2, ?1, 'staged', ?3, ?4, 'sync' WHERE EXISTS (${written})`,
      )
      .bind(id, createdAt, member.email, proposer.via),
  ]);

  if (await db.prepare(written).bind(id).first()) return { ok: true, id, expiresAt };
  const pending = await db
    .prepare("SELECT COUNT(*) AS n FROM mcp_changesets WHERE proposed_by = ?1 AND status = 'pending' AND expires_at > ?2")
    .bind(member.email, createdAt)
    .first<{ n: number }>();
  return { ok: false, error: (pending?.n ?? 0) >= CHANGESET_LIMITS.pendingPerMember ? 'pending_limit' : 'daily_limit' };
}

/** Lists changesets for the room owner. Returns empty for non-owners. */
export async function listChangesets(
  db: D1Database,
  viewer: Member,
  view: ChangesetViewFilter,
  now: Date,
): Promise<ChangesetSummary[]> {
  if (!canPerform(viewer.role, 'setCompany')) return [];
  const at = now.toISOString();
  const which =
    view === 'pending'
      ? "WHERE status = 'pending' AND expires_at > ?1"
      : view === 'decided'
        ? "WHERE (status <> 'pending' OR expires_at <= ?1)"
        : 'WHERE ?1 IS NOT NULL';
  const { results } = await db
    .prepare(
      'SELECT id, status, title, payload_json, proposed_by, via, client_kind, untrusted, created_at, expires_at, decided_by, decided_at ' +
        `FROM mcp_changesets ${which} ORDER BY created_at DESC, id LIMIT ${LIST_LIMIT}`,
    )
    .bind(at)
    .all<Omit<ChangesetRow, 'summary' | 'reject_reason'>>();
  return results.map((row) => ({
    id: row.id,
    status: statusOfChangeset(row, now),
    title: row.title,
    proposed_by: row.proposed_by,
    via: row.via,
    client_kind: row.client_kind,
    untrusted: row.untrusted === 1,
    created_at: row.created_at,
    expires_at: row.expires_at,
    decided_by: row.decided_by,
    decided_at: row.decided_at,
    changes_count: countChanges(parseStoredPayload(row.payload_json)),
  }));
}

/** One changeset with its parsed payload, room-authored change summary, and history; owner-only. */
export async function getChangeset(db: D1Database, viewer: Member, id: string, now: Date): Promise<ChangesetDetail | null> {
  if (!canPerform(viewer.role, 'setCompany')) return null;
  const row = await db
    .prepare(
      'SELECT id, status, title, summary, payload_json, proposed_by, via, client_kind, untrusted, created_at, expires_at, decided_by, decided_at, reject_reason ' +
        'FROM mcp_changesets WHERE id = ?1',
    )
    .bind(id)
    .first<ChangesetRow>();
  if (!row) return null;
  const { results: events } = await db
    .prepare('SELECT ts, action, actor_email, via, detail_code FROM mcp_changeset_events WHERE changeset_id = ?1 ORDER BY id')
    .bind(id)
    .all<ChangesetEventView>();
  const payload = parseStoredPayload(row.payload_json);
  return {
    id: row.id,
    status: statusOfChangeset(row, now),
    title: row.title,
    summary: row.summary,
    proposed_by: row.proposed_by,
    via: row.via,
    client_kind: row.client_kind,
    untrusted: row.untrusted === 1,
    created_at: row.created_at,
    expires_at: row.expires_at,
    decided_by: row.decided_by,
    decided_at: row.decided_at,
    reject_reason: row.reject_reason,
    changes_count: countChanges(payload),
    payload,
    changes: changesetDescriptions(payload),
    events,
  };
}

function eventStatement(
  db: D1Database,
  values: { id: string; ts: string; action: string; actor: string; detail: string | null; client: DecisionClient },
  decision?: string,
): D1PreparedStatement {
  const sql =
    'INSERT INTO mcp_changeset_events (ts, changeset_id, action, actor_email, via, detail_code, ip, user_agent) SELECT ?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7' +
    (decision === undefined ? '' : ' WHERE EXISTS (SELECT 1 FROM mcp_changesets WHERE id = ?2 AND decision_id = ?8)');
  const args = [values.ts, values.id, values.action, values.actor, values.detail, values.client.ip, values.client.userAgent];
  return db.prepare(sql).bind(...(decision === undefined ? args : [...args, decision]));
}

async function tookEffect(db: D1Database, id: string, decision: string): Promise<boolean> {
  return (await db.prepare('SELECT 1 FROM mcp_changesets WHERE id = ?1 AND decision_id = ?2').bind(id, decision).first()) !== null;
}

function checklistStatements(
  db: D1Database,
  items: readonly ChecklistPatchItem[],
  approver: string,
  at: string,
  id: string,
  decision: string,
): D1PreparedStatement[] {
  const took = 'EXISTS (SELECT 1 FROM mcp_changesets WHERE id = ?2 AND decision_id = ?3)';
  const out: D1PreparedStatement[] = [];
  for (const item of items) {
    if (item.applies) {
      out.push(
        db
          .prepare(`INSERT INTO checklist_events (ts, email, action, item_id) SELECT ?5, ?4, 'applies', ?1 WHERE ${took} AND EXISTS (SELECT 1 FROM checklist_not_applicable WHERE item_id = ?1)`)
          .bind(item.itemId, id, decision, approver, at),
        db.prepare(`DELETE FROM checklist_not_applicable WHERE item_id = ?1 AND ${took}`).bind(item.itemId, id, decision),
      );
    } else {
      out.push(
        db
          .prepare(`INSERT OR REPLACE INTO checklist_not_applicable (item_id, decided_by, decided_at) SELECT ?1, ?4, ?5 WHERE ${took}`)
          .bind(item.itemId, id, decision, approver, at),
        db
          .prepare(`INSERT INTO checklist_events (ts, email, action, item_id) SELECT ?5, ?4, 'not_applicable', ?1 WHERE ${took}`)
          .bind(item.itemId, id, decision, approver, at),
      );
    }
  }
  return out;
}

/**
 * Approves a pending changeset as the room owner and atomically applies its startup profile, clause decisions, and
 * checklist updates inside the same D1 batch, guarded by `decision_id`.
 */
export async function approveChangeset(
  db: D1Database,
  approver: Member,
  id: string,
  now: Date,
  client: DecisionClient,
  today = now.toISOString().slice(0, 10),
  options: { checklistEnabled: boolean } = { checklistEnabled: true },
): Promise<DecideChangesetResult> {
  if (!canPerform(approver.role, 'setCompany')) return { ok: false, error: 'forbidden' };
  const row = await db
    .prepare('SELECT id, status, expires_at, payload_json FROM mcp_changesets WHERE id = ?1')
    .bind(id)
    .first<Pick<ChangesetRow, 'id' | 'status' | 'expires_at' | 'payload_json'>>();
  if (!row) return { ok: false, error: 'not_found' };
  const at = now.toISOString();
  if (row.status !== 'pending') return { ok: false, error: 'not_pending' };
  if (row.expires_at <= at) return { ok: false, error: 'expired' };

  const rawPayload = parseStoredPayload(row.payload_json);
  const parsed = parseChangesetPayload(rawPayload, today, options);
  if (!parsed.ok) {
    await eventStatement(db, { id, ts: at, action: 'apply_failed', actor: approver.email, detail: 'invalid_payload', client }).run();
    return { ok: false, error: 'invalid_payload' };
  }

  const decision = crypto.randomUUID();
  const guard = (start: number) => ({
    where: `EXISTS (SELECT 1 FROM mcp_changesets WHERE id = ?${start} AND decision_id = ?${start + 1})`,
    binds: [id, decision] as const,
  });

  const clauseStatements = (parsed.value.clauses ?? []).map((clause) =>
    db
      .prepare(
        'INSERT INTO clause_decisions (clause_id, option_key, rationale, decided_by, decided_at) ' +
          'SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM mcp_changesets WHERE id = ?6 AND decision_id = ?7)',
      )
      .bind(clause.clauseId, clause.optionKey, clause.rationale, approver.email, at, id, decision),
  );

  const checkStatements = parsed.value.checklist
    ? checklistStatements(db, parsed.value.checklist, approver.email, at, id, decision)
    : [];

  let initialFounderRevision: string | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let prepared: PreparedProfileWrite | null = null;
    if (parsed.value.profile) {
      try {
        prepared = await prepareProfileWrite(db, approver, parsed.value.profile, now, guard);
        if (initialFounderRevision === null) {
          initialFounderRevision = prepared.currentFounderRevision;
        } else if (
          (parsed.value.profile.details?.founders !== undefined ||
            parsed.value.profile.details?.founderNames !== undefined ||
            parsed.value.profile.founderBaseline !== undefined) &&
          prepared.currentFounderRevision !== initialFounderRevision
        ) {
          throw new ProfileSaveError('stale_founders', 409);
        }
      } catch (error) {
        if (error instanceof ProfileSaveError) {
          await eventStatement(db, { id, ts: at, action: 'apply_failed', actor: approver.email, detail: error.code, client }).run();
          return { ok: false, error: 'invalid_payload' };
        }
        throw error;
      }
    }

    const updateWhere = prepared
      ? "id = ?1 AND status = 'pending' AND expires_at > ?3 AND COALESCE((SELECT MAX(id) FROM startup_profiles), 0) = ?5"
      : "id = ?1 AND status = 'pending' AND expires_at > ?3";
    const updateBinds = prepared ? [id, approver.email, at, decision, prepared.expectedLatestId] : [id, approver.email, at, decision];
    await db.batch([
      db.prepare(`UPDATE mcp_changesets SET status = 'approved', decided_by = ?2, decided_at = ?3, decision_id = ?4 WHERE ${updateWhere}`).bind(...updateBinds),
      eventStatement(db, { id, ts: at, action: 'approved', actor: approver.email, detail: null, client }, decision),
      ...(prepared?.statements ?? []),
      ...clauseStatements,
      ...checkStatements,
    ]);

    if (await tookEffect(db, id, decision)) return { ok: true, status: 'approved' };
    const current = await db.prepare('SELECT status, expires_at FROM mcp_changesets WHERE id = ?1').bind(id).first<Pick<ChangesetRow, 'status' | 'expires_at'>>();
    if (!current || current.status !== 'pending') return { ok: false, error: 'not_pending' };
    if (current.expires_at <= at) return { ok: false, error: 'expired' };
  }
  await eventStatement(db, { id, ts: at, action: 'apply_failed', actor: approver.email, detail: 'stale_founders', client }).run();
  return { ok: false, error: 'invalid_payload' };
}

/** Rejects a pending (or expired pending) changeset as the room owner. */
export async function rejectChangeset(
  db: D1Database,
  approver: Member,
  id: string,
  reason: RejectReason,
  now: Date,
  client: DecisionClient,
): Promise<DecideChangesetResult> {
  if (!canPerform(approver.role, 'setCompany')) return { ok: false, error: 'forbidden' };
  const existing = await db.prepare('SELECT id FROM mcp_changesets WHERE id = ?1').bind(id).first<{ id: string }>();
  if (!existing) return { ok: false, error: 'not_found' };
  const at = now.toISOString();
  const decision = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        "UPDATE mcp_changesets SET status = 'rejected', decided_by = ?2, decided_at = ?3, decision_id = ?5, reject_reason = ?4 " +
          "WHERE id = ?1 AND status = 'pending'",
      )
      .bind(id, approver.email, at, reason, decision),
    eventStatement(db, { id, ts: at, action: 'rejected', actor: approver.email, detail: reason, client }, decision),
  ]);
  return (await tookEffect(db, id, decision)) ? { ok: true, status: 'rejected' } : { ok: false, error: 'not_pending' };
}
