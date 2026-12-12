// SPDX-License-Identifier: Apache-2.0
// One D1 batch seals the same manifest and investor grants as scripts/litigation.ts.
import { normalizeEmail } from './email.ts';

export const CONFIRM_PHRASE = 'CONVERT TO LITIGATION ROOM';
export const CONVERSION_CODE = 'litigation_conversion';

export interface ManifestRow {
  id: string;
  control_seq: number | null;
  sha256: string | null;
  etag: string | null;
  size: number;
  source: string;
  removed_at: string | null;
}

const SNAPSHOT_EXPR =
  "(SELECT count(*) || ':' || COALESCE(max(rowid), 0) || ':' || COALESCE(sum(rowid), 0) || ':' || " +
  "COALESCE(sum(COALESCE(control_seq, -1)), 0) || ':' || COALESCE(max(COALESCE(control_seq, -1)), -1) || ':' || " +
  "COALESCE(sum(size), 0) || ':' || count(removed_at) || ':' || COALESCE(max(removed_at), '') || ':' || " +
  "COALESCE(max(updated_at), '') || ':' || count(sha256) || ':' || COALESCE(max(sha256), '') || ':' || " +
  "COALESCE(min(sha256), '') || ':' || count(etag) || ':' || COALESCE(max(etag), '') || ':' || " +
  "COALESCE(sum(length(id) + COALESCE(length(sha256), 0) * 3 + COALESCE(length(etag), 0) * 7 + " +
  'length(source) * 11 + COALESCE(length(removed_at), 0) * 13 + COALESCE(unicode(substr(sha256, 1, 1)), 0) * 17 + ' +
  'COALESCE(unicode(substr(sha256, 32, 1)), 0) * 41 + COALESCE(unicode(substr(sha256, length(sha256), 1)), 0) * 19 + ' +
  'COALESCE(unicode(substr(etag, 1, 1)), 0) * 23 + COALESCE(unicode(substr(source, 1, 1)), 0) * 29 + ' +
  'COALESCE(unicode(substr(id, 1, 1)), 0) * 31 + COALESCE(unicode(substr(id, length(id), 1)), 0) * 37), 0) FROM documents)';
const MANIFEST_SQL = `SELECT id, control_seq, sha256, etag, size, source, removed_at, ${SNAPSHOT_EXPR} AS _snap FROM documents ORDER BY control_seq, id`;
const LIVE = "role = 'investor' AND revoked_at IS NULL AND room_id IN (SELECT id FROM rooms WHERE kind = 'deal') AND email NOT IN (SELECT email FROM directors WHERE decision = 'keep')";
const EVENTS = '(SELECT count(*) FROM access_events) + (SELECT count(*) FROM audit_log)';
const UNRESOLVED = 'EXISTS (SELECT 1 FROM directors WHERE decision IS NULL)';
const ACTIVE_HOLD = 'EXISTS (SELECT 1 FROM legal_holds WHERE released_at IS NULL)';
const FINISHED = 'EXISTS (SELECT 1 FROM conversions WHERE finished_at IS NOT NULL)';

export class LitigationError extends Error {
  readonly code: string;
  readonly status: number;
  readonly emails?: string[];
  constructor(code: string, status: number, emails?: string[]) {
    super(code);
    this.code = code;
    this.status = status;
    this.emails = emails;
  }
}

interface SnapshotRow extends ManifestRow {
  _snap: string;
}

export async function manifestHashWeb(rows: readonly ManifestRow[]): Promise<string> {
  const lines = rows.map((r) => JSON.stringify([r.id, r.control_seq, r.sha256, r.etag, r.size, r.source, r.removed_at]));
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(lines.join('\n')));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface Conversion {
  id: string;
  actor: string;
  started_at: string;
  finished_at: string | null;
  manifest_sha256: string;
  documents: number;
  comments: number;
  invitations: number;
  events_before: number;
  events_after: number | null;
  investors_out: number | null;
}
interface Director {
  email: string;
  named_by: string;
  named_at: string;
  decision: 'keep' | 'remove' | null;
  decided_by: string | null;
  decided_at: string | null;
}

export async function readLitigationStatus(db: D1Database) {
  const conversion = await db.prepare('SELECT * FROM conversions LIMIT 1').first<Conversion>();
  const { results: directors } = await db.prepare('SELECT * FROM directors ORDER BY email').all<Director>();
  const hold = await db.prepare('SELECT id, case_number FROM legal_holds WHERE released_at IS NULL ORDER BY id LIMIT 1').first<{ id: number; case_number: string | null }>();
  const custody = hold ? await db.prepare('SELECT count(*) AS total, count(acknowledged_at) AS acknowledged FROM hold_custodians WHERE hold_id = ?1').bind(hold.id).first<{ total: number; acknowledged: number }>() : null;
  const impact = await db.prepare(`SELECT (SELECT count(*) FROM documents) AS documents, (SELECT count(*) FROM room_members WHERE ${LIVE}) AS investorInvitesToEnd, (SELECT count(*) FROM rooms WHERE kind = 'matter' AND archived_at IS NULL) AS matterRooms`).first<{ documents: number; investorInvitesToEnd: number; matterRooms: number }>();
  return {
    converted: conversion?.finished_at !== null && conversion !== null,
    conversion,
    directors,
    unresolvedDirectors: directors.filter((d) => d.decision === null).map((d) => d.email),
    hold: { active: !!hold, caseNumber: hold?.case_number ?? null, custodians: custody?.total ?? 0, acknowledged: custody?.acknowledged ?? 0 },
    impact: impact!,
  };
}

function email(raw: unknown): string {
  const value = normalizeEmail(raw);
  if (!value || value.includes(':')) throw new LitigationError('invalid_email', 400);
  return value;
}

async function requireUnconverted(db: D1Database): Promise<void> {
  if (await db.prepare('SELECT 1 FROM conversions WHERE finished_at IS NOT NULL LIMIT 1').first()) {
    throw new LitigationError('already_converted', 409);
  }
}

export async function nameDirector(db: D1Database, actorEmail: string, rawEmail: unknown): Promise<string> {
  await requireUnconverted(db);
  const named = email(rawEmail);
  const result = await db.prepare(`INSERT INTO directors (email, named_by) SELECT ?1, ?2 WHERE NOT ${FINISHED} ON CONFLICT DO NOTHING`)
    .bind(named, actorEmail).run();
  if (!result.meta.changes) await requireUnconverted(db);
  return named;
}

export async function decideDirector(db: D1Database, counselEmail: string, rawEmail: unknown, decision: 'keep' | 'remove', now: Date): Promise<string> {
  await requireUnconverted(db);
  if (decision !== 'keep' && decision !== 'remove') throw new LitigationError('invalid_decision', 400);
  const named = email(rawEmail);
  const row = await db.prepare('SELECT decision FROM directors WHERE email = ?1').bind(named).first<{ decision: string | null }>();
  if (!row || row.decision !== null) {
    await requireUnconverted(db);
    throw new LitigationError('director_not_pending', 409);
  }
  const result = await db.prepare(`UPDATE directors SET decision = ?1, decided_by = ?2, decided_at = ?3 WHERE email = ?4 AND decision IS NULL AND NOT ${FINISHED}`)
    .bind(decision, counselEmail, now.toISOString(), named).run();
  if (!result.meta.changes) {
    await requireUnconverted(db);
    throw new LitigationError('director_not_pending', 409);
  }
  return named;
}

export async function convertToLitigationRoom(db: D1Database, actorEmail: string, confirm: unknown, now: Date) {
  if (confirm !== CONFIRM_PHRASE) throw new LitigationError('invalid_confirmation', 400);
  const status = await readLitigationStatus(db);
  if (status.converted) throw new LitigationError('already_converted', 409);
  if (status.unresolvedDirectors.length) throw new LitigationError('unresolved_directors', 409, status.unresolvedDirectors);
  if (!status.hold.active) throw new LitigationError('no_active_hold', 409);
  const id = status.conversion?.id ?? crypto.randomUUID();
  const actor = status.conversion?.actor ?? actorEmail;
  const at = now.toISOString();
  const { results: manifest } = await db.prepare(MANIFEST_SQL).all<SnapshotRow>();
  const hash = await manifestHashWeb(manifest);
  const snapshot = manifest[0]?._snap ?? null;
  const snapshotMatches = snapshot === null ? '(SELECT count(*) FROM documents) = 0' : `(SELECT count(*) FROM documents) = ?5 AND ${SNAPSHOT_EXPR} = ?6`;
  const open = 'EXISTS (SELECT 1 FROM conversions WHERE id = ?1 AND finished_at IS NULL)';
  const endedNoEvent = "role = 'investor' AND room_id IN (SELECT id FROM rooms WHERE kind = 'deal') AND revoked_by = ?2 AND revoked_at >= (SELECT started_at FROM conversions WHERE id = ?1) AND NOT EXISTS (SELECT 1 FROM access_events e WHERE e.grant_id = room_members.id AND e.action = 'grant_revoked')";
  const insertStmt = db.prepare(`INSERT INTO conversions (id, actor, started_at, manifest_sha256, documents, comments, invitations, events_before) SELECT ?1, ?2, ?3, ?4, ?5, (SELECT count(*) FROM comments), (SELECT count(*) FROM room_members), ${EVENTS} WHERE NOT EXISTS (SELECT 1 FROM conversions) AND NOT ${UNRESOLVED} AND ${ACTIVE_HOLD} AND ${snapshotMatches}`);
  const [insert] = await db.batch([
    snapshot === null ? insertStmt.bind(id, actor, at, hash, 0) : insertStmt.bind(id, actor, at, hash, manifest.length, snapshot),
    db.prepare(`UPDATE room_members SET revoked_at = ?3, revoked_by = ?2 WHERE ${LIVE} AND ${open} AND NOT ${UNRESOLVED} AND ${ACTIVE_HOLD}`).bind(id, actor, at),
    db.prepare(`INSERT INTO access_events (actor, action, room_id, grant_id, subject_email, detail_code) SELECT ?2, 'grant_revoked', room_id, id, email, '${CONVERSION_CODE}' FROM room_members WHERE ${endedNoEvent} AND ${open} AND ${ACTIVE_HOLD}`).bind(id, actor),
    db.prepare(`UPDATE conversions SET finished_at = ?3, events_after = ${EVENTS}, investors_out = (SELECT count(*) FROM access_events WHERE action = 'grant_revoked' AND detail_code = '${CONVERSION_CODE}') WHERE id = ?1 AND finished_at IS NULL AND NOT ${UNRESOLVED} AND ${ACTIVE_HOLD} AND NOT EXISTS (SELECT 1 FROM room_members WHERE ${LIVE}) AND NOT EXISTS (SELECT 1 FROM room_members WHERE ${endedNoEvent})`).bind(id, actor, at),
  ]);
  const done = await readLitigationStatus(db);
  // A hold released or document write after preflight makes every statement a no-op; never claim the act completed.
  if (!status.conversion && !insert?.meta.changes) {
    if (!done.hold.active) throw new LitigationError('no_active_hold', 409);
    if (done.unresolvedDirectors.length) throw new LitigationError('unresolved_directors', 409, done.unresolvedDirectors);
    if (done.conversion) throw new LitigationError(done.converted ? 'already_converted' : 'conversion_incomplete', 409);
    throw new LitigationError('manifest_changed', 409);
  }
  if (done.unresolvedDirectors.length) throw new LitigationError('unresolved_directors', 409, done.unresolvedDirectors);
  if (!done.converted && !done.hold.active) throw new LitigationError('no_active_hold', 409);
  if (!done.converted || done.conversion?.id !== id) throw new LitigationError('conversion_incomplete', 409);
  return done;
}
