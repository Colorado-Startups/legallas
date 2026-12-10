// SPDX-License-Identifier: Apache-2.0
// Owner-only room management for /rooms/ (worker/routes/rooms-owner.ts). The same rules as scripts/room.ts,
// written through D1 parameter binding for the room's own pages: folders never touch privilege or counsel uploads,
// invitations are dated access rather than a stored status, and every change appends access_events.
import { normalizeEmail } from './email.ts';
import { GUEST_NOTICE } from './guest-notice.ts';
import { GUEST_CONNECTS, inviteMessage, readerOfRole } from './invite.ts';

export const DEFAULT_INVITE_DAYS = 120;
export const MAX_INVITE_DAYS = 730;
export const ACCEPT_DAYS = 14;
export const WARN_DAYS = 14;
export const FREE_SEATS = 50;
export const SEAT_WARN = 45;

const DAY_MS = 86_400_000;
const QUICK_LAUNCH = ['01_Formation', '02_Equity_and_Cap_Table', '03_IP_and_Inventions', '04_Commercial_and_Hiring', '05_Fundraising'];

export class ManageError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 400, message = code) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** A room folder as migration 0012's CHECK requires it, matching scripts/room.ts normalizeFolder exactly. */
export function normalizeRoomFolder(raw: unknown): string {
  const folder = (typeof raw === 'string' ? raw : '').normalize('NFC').trim().replace(/^\/+|\/+$/g, '');
  if (!folder) throw new ManageError('invalid_folder', 400, 'a room folder cannot be the whole record: name a folder inside it');
  if (folder.length > 1024) throw new ManageError('invalid_folder', 400, 'that folder path is too long');
  const segments = folder.split('/');
  if (folder.includes('\\') || segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new ManageError('invalid_folder', 400, 'a room folder is a plain path: no empty, dot or dot-dot parts and no backslash');
  }
  if (/privileged/i.test(folder)) throw new ManageError('privileged_folder', 400, 'a privileged folder can never be in a room');
  if (segments[0] === 'from-counsel') throw new ManageError('counsel_folder', 400, "counsel's upload folder can never be in a room");
  return folder;
}

export type InviteStatus = 'invited' | 'active' | 'lapsed' | 'expired' | 'revoked';
export interface ManagedInvite {
  id: string; email: string; role: string; name: string | null; invitedAt: string; acceptBy: string; joinedAt: string | null;
  expiresAt: string; revokedAt: string | null; status: InviteStatus; endingSoon: boolean;
}
export interface ManagedRoom {
  id: string; name: string; kind: 'deal' | 'matter'; createdAt: string; archivedAt: string | null; versionHistoryAt: string | null;
  folders: string[]; invites: ManagedInvite[]; activity: { views: number; downloads: number; comments: number; lastActivityAt: string | null };
}
export interface ManagedRooms {
  rooms: ManagedRoom[];
  availableFolders: string[];
  seats: { used: number; free: number; warning: boolean };
  warningCount: number;
}

function inviteStatus(row: { revoked_at: string | null; expires_at: string; joined_at: string | null; accept_by: string }, now: string): InviteStatus {
  if (row.revoked_at !== null) return 'revoked';
  if (row.expires_at <= now) return 'expired';
  if (row.joined_at === null) return row.accept_by <= now ? 'lapsed' : 'invited';
  return 'active';
}

/** The owner-facing room list, with derived invitation states, activity counts and the Zero Trust seat count. */
export async function listManagedRooms(db: D1Database, now: Date): Promise<ManagedRooms> {
  const iso = now.toISOString();
  const [rooms, folders, invites, activity, seats, existing] = await Promise.all([
    db.prepare("SELECT id, name, kind, created_at, archived_at, version_history_at FROM rooms WHERE kind IN ('deal', 'matter') ORDER BY archived_at IS NOT NULL, name, id").all<{
      id: string; name: string; kind: 'deal' | 'matter'; created_at: string; archived_at: string | null; version_history_at: string | null;
    }>(),
    db.prepare("SELECT room_id, folder FROM room_folders WHERE removed_at IS NULL ORDER BY folder").all<{ room_id: string; folder: string }>(),
    db.prepare('SELECT id, room_id, email, role, name, invited_at, accept_by, joined_at, expires_at, revoked_at FROM room_members ORDER BY email, invited_at, id').all<{
      id: string; room_id: string; email: string; role: string; name: string | null; invited_at: string; accept_by: string; joined_at: string | null; expires_at: string; revoked_at: string | null;
    }>(),
    db.prepare("SELECT room_id, SUM(action = 'view') AS views, SUM(action = 'download') AS downloads, SUM(action = 'comment') AS comments, MAX(ts) AS last_activity_at FROM audit_log WHERE room_id IS NOT NULL GROUP BY room_id").all<{
      room_id: string; views: number | null; downloads: number | null; comments: number | null; last_activity_at: string | null;
    }>(),
    db.prepare('SELECT COUNT(*) AS seats FROM (SELECT email FROM members UNION SELECT email FROM room_members WHERE revoked_at IS NULL AND expires_at > ?1 AND (joined_at IS NOT NULL OR accept_by > ?1))').bind(iso).first<{ seats: number }>(),
    db.prepare("SELECT DISTINCT folder FROM documents WHERE removed_at IS NULL AND folder <> '' ORDER BY folder").all<{ folder: string }>(),
  ]);
  const folderRows = new Map<string, string[]>();
  for (const row of folders.results) folderRows.set(row.room_id, [...(folderRows.get(row.room_id) ?? []), row.folder]);
  const inviteRows = new Map<string, ManagedInvite[]>();
  const warnAfter = new Date(now.getTime() + WARN_DAYS * DAY_MS).toISOString();
  let warningCount = 0;
  for (const row of invites.results) {
    const status = inviteStatus(row, iso);
    const endingSoon = (status === 'active' || status === 'invited') && row.expires_at <= warnAfter;
    if (endingSoon) warningCount++;
    const invite: ManagedInvite = {
      id: row.id, email: row.email, role: row.role, name: row.name, invitedAt: row.invited_at, acceptBy: row.accept_by,
      joinedAt: row.joined_at, expiresAt: row.expires_at, revokedAt: row.revoked_at, status, endingSoon,
    };
    inviteRows.set(row.room_id, [...(inviteRows.get(row.room_id) ?? []), invite]);
  }
  const counts = new Map(activity.results.map((row) => [row.room_id, row]));
  const available = new Set(QUICK_LAUNCH);
  for (const row of existing.results) {
    try { available.add(normalizeRoomFolder(row.folder)); } catch { /* unsafe record folders are never offered */ }
  }
  return {
    rooms: rooms.results.map((room) => {
      const count = counts.get(room.id);
      return {
        id: room.id, name: room.name, kind: room.kind, createdAt: room.created_at, archivedAt: room.archived_at,
        versionHistoryAt: room.version_history_at, folders: folderRows.get(room.id) ?? [], invites: inviteRows.get(room.id) ?? [],
        activity: { views: count?.views ?? 0, downloads: count?.downloads ?? 0, comments: count?.comments ?? 0, lastActivityAt: count?.last_activity_at ?? null },
      };
    }),
    availableFolders: [...available].sort(),
    seats: { used: seats?.seats ?? 0, free: FREE_SEATS, warning: (seats?.seats ?? 0) >= SEAT_WARN },
    warningCount,
  };
}

export interface CreateInput { name: unknown; kind: unknown; folders: unknown }
export interface InviteInput { email: unknown; name?: unknown; days?: unknown }

const text = (value: unknown, max: number): string | null => (typeof value === 'string' ? value.trim() : '').length > 0 && (value as string).trim().length <= max ? (value as string).trim() : null;
const cleanName = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120 ? value.trim() : null);
const at = (now: Date, days: number) => new Date(now.getTime() + days * DAY_MS).toISOString();
const event = (db: D1Database, actor: string, action: string, roomId: string, grantId: string | null = null, email: string | null = null, detail: string | null = null) =>
  db.prepare('INSERT INTO access_events (actor, action, room_id, grant_id, subject_email, detail_code) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(actor, action, roomId, grantId, email, detail);

async function liveRoom(db: D1Database, roomId: string): Promise<{ id: string; kind: 'deal' | 'matter'; archived_at: string | null; version_history_at: string | null }> {
  const room = await db.prepare("SELECT id, kind, archived_at, version_history_at FROM rooms WHERE id = ?1 AND kind IN ('deal', 'matter')").bind(roomId).first<{ id: string; kind: 'deal' | 'matter'; archived_at: string | null; version_history_at: string | null }>();
  if (!room || room.archived_at !== null) throw new ManageError('not_found', 404);
  return room;
}

/** Creates a deal or matter room with its initial folders. */
export async function createManagedRoom(db: D1Database, input: CreateInput, now: Date, actor: string): Promise<{ id: string; name: string; kind: 'deal' | 'matter'; folders: string[] }> {
  const name = text(input.name, 120);
  if (!name) throw new ManageError('invalid_name');
  if (input.kind !== 'deal' && input.kind !== 'matter') throw new ManageError('invalid_kind');
  const raw = Array.isArray(input.folders) ? input.folders : [];
  const folders = [...new Set(raw.map(normalizeRoomFolder))];
  if (folders.length === 0) throw new ManageError('invalid_folder');
  const id = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [
    db.prepare('INSERT INTO rooms (id, kind, name, created_by) VALUES (?1, ?2, ?3, ?4)').bind(id, input.kind, name, actor),
    event(db, actor, 'room_created', id),
    ...folders.map((folder) => db.prepare('INSERT INTO room_folders (id, room_id, folder, added_by) VALUES (?1, ?2, ?3, ?4)').bind(crypto.randomUUID(), id, folder, actor)),
    event(db, actor, 'content_added', id),
  ];
  await db.batch(statements);
  return { id, name, kind: input.kind, folders };
}

/** Adds one folder to a live room. */
export async function addRoomFolder(db: D1Database, roomId: string, rawFolder: unknown, actor: string): Promise<{ folder: string }> {
  await liveRoom(db, roomId);
  const folder = normalizeRoomFolder(rawFolder);
  const existing = await db.prepare('SELECT 1 AS ok FROM room_folders WHERE room_id = ?1 AND folder = ?2 AND removed_at IS NULL').bind(roomId, folder).first();
  if (existing) throw new ManageError('folder_exists', 409);
  await db.batch([
    db.prepare('INSERT INTO room_folders (id, room_id, folder, added_by) VALUES (?1, ?2, ?3, ?4)').bind(crypto.randomUUID(), roomId, folder, actor),
    event(db, actor, 'content_added', roomId),
  ]);
  return { folder };
}

/** Removes one folder from a live room. */
export async function removeRoomFolder(db: D1Database, roomId: string, rawFolder: unknown, now: Date, actor: string): Promise<{ folder: string }> {
  await liveRoom(db, roomId);
  const folder = normalizeRoomFolder(rawFolder);
  const found = await db.prepare('SELECT 1 AS ok FROM room_folders WHERE room_id = ?1 AND folder = ?2 AND removed_at IS NULL').bind(roomId, folder).first();
  if (!found) throw new ManageError('not_found', 404);
  await db.batch([
    db.prepare('UPDATE room_folders SET removed_at = ?3, removed_by = ?4 WHERE room_id = ?1 AND folder = ?2 AND removed_at IS NULL').bind(roomId, folder, now.toISOString(), actor),
    event(db, actor, 'content_removed', roomId),
  ]);
  return { folder };
}

/** Invites the one guest role a room kind serves, or updates that person's live invitation. */
export async function inviteToRoom(db: D1Database, roomId: string, input: InviteInput, now: Date, actor: string): Promise<{ grantId: string; email: string; role: 'investor' | 'counsel'; expiresAt: string; inviteMessage: string; accessSteps: string[] }> {
  const room = await liveRoom(db, roomId);
  const role = room.kind === 'deal' ? 'investor' : 'counsel';
  const email = normalizeEmail(input.email);
  if (!email || email.includes(':')) throw new ManageError('invalid_email');
  if (input.days !== undefined && (!Number.isInteger(input.days) || (input.days as number) < 1 || (input.days as number) > MAX_INVITE_DAYS)) throw new ManageError('invalid_days');
  const days = input.days === undefined ? DEFAULT_INVITE_DAYS : (input.days as number);
  const name = input.name === undefined || input.name === null ? null : cleanName(input.name);
  if (input.name !== undefined && input.name !== null && !name) throw new ManageError('invalid_name');
  const member = await db.prepare('SELECT 1 AS ok FROM members WHERE email = ?1').bind(email).first();
  if (member) throw new ManageError('already_member', 409);
  const live = await db.prepare('SELECT id, joined_at FROM room_members WHERE room_id = ?1 AND email = ?2 AND revoked_at IS NULL').bind(roomId, email).first<{ id: string; joined_at: string | null }>();
  const iso = now.toISOString();
  const expiresAt = at(now, days);
  const acceptBy = at(now, ACCEPT_DAYS);
  const grantId = live?.id ?? crypto.randomUUID();
  const statements: D1PreparedStatement[] = [];
  if (live) {
    const resetWindow = live.joined_at === null;
    statements.push(
      db.prepare(`UPDATE room_members SET role = ?2, name = ?3, expires_at = ?4${resetWindow ? ', accept_by = ?5, invited_at = ?6' : ''} WHERE id = ?1 AND revoked_at IS NULL`)
        .bind(...(resetWindow ? [grantId, role, name, expiresAt, acceptBy, iso] : [grantId, role, name, expiresAt])),
      event(db, actor, 'grant_changed', roomId, grantId, email),
    );
  } else {
    statements.push(
      db.prepare('INSERT INTO room_members (id, room_id, email, role, name, invited_by, invited_at, accept_by, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
        .bind(grantId, roomId, email, role, name, actor, iso, acceptBy, expiresAt),
      event(db, actor, 'invite_created', roomId, grantId, email),
    );
  }
  await db.batch(statements);
  return {
    grantId, email, role, expiresAt,
    inviteMessage: inviteMessage(readerOfRole(role), email, { notice: role === 'investor' ? GUEST_NOTICE : undefined, connect: GUEST_CONNECTS[role] }),
    accessSteps: [
      `Add ${email} to the room's Access policy in Cloudflare Zero Trust.`,
      'Send the invitation text yourself.',
      `Remove ${email} from Access when every invitation ends.`,
    ],
  };
}

/** Revokes one person's live invitations in one room. */
export async function revokeRoomInvite(db: D1Database, roomId: string, rawEmail: unknown, now: Date, actor: string): Promise<{ email: string; revoked: number }> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new ManageError('invalid_email');
  await liveRoom(db, roomId);
  const rows = await db.prepare('SELECT id FROM room_members WHERE room_id = ?1 AND email = ?2 AND revoked_at IS NULL').bind(roomId, email).all<{ id: string }>();
  const iso = now.toISOString();
  const statements: D1PreparedStatement[] = [];
  for (const row of rows.results) {
    statements.push(
      db.prepare('UPDATE room_members SET revoked_at = ?2, revoked_by = ?3 WHERE id = ?1 AND revoked_at IS NULL').bind(row.id, iso, actor),
      event(db, actor, 'grant_revoked', roomId, row.id, email),
    );
  }
  if (statements.length > 0) await db.batch(statements);
  return { email, revoked: rows.results.length };
}

/** Archives a live room and revokes its invitations, as scripts/room.ts archive does. */
export async function archiveManagedRoom(db: D1Database, roomId: string, now: Date, actor: string): Promise<{ archived: boolean }> {
  const room = await db.prepare("SELECT archived_at FROM rooms WHERE id = ?1 AND kind IN ('deal', 'matter')").bind(roomId).first<{ archived_at: string | null }>();
  if (!room) throw new ManageError('not_found', 404);
  if (room.archived_at !== null) return { archived: false };
  const iso = now.toISOString();
  await db.batch([
    db.prepare('UPDATE rooms SET archived_at = ?2 WHERE id = ?1 AND archived_at IS NULL').bind(roomId, iso),
    event(db, actor, 'room_archived', roomId),
    db.prepare('UPDATE room_members SET revoked_at = ?2, revoked_by = ?3 WHERE room_id = ?1 AND revoked_at IS NULL').bind(roomId, iso, actor),
  ]);
  return { archived: true };
}

/** Turns version history on or off for a live deal room. */
export async function setRoomVersions(db: D1Database, roomId: string, on: unknown, now: Date, actor: string): Promise<{ on: boolean; changed: boolean }> {
  if (typeof on !== 'boolean') throw new ManageError('invalid_versions');
  const room = await liveRoom(db, roomId);
  if (room.kind !== 'deal') throw new ManageError('not_found', 404);
  const wasOn = room.version_history_at !== null;
  if (wasOn === on) return { on, changed: false };
  await db.batch([
    db.prepare('UPDATE rooms SET version_history_at = ?2 WHERE id = ?1').bind(roomId, on ? now.toISOString() : null),
    event(db, actor, 'room_settings_changed', roomId, null, null, on ? 'version_history_on' : 'version_history_off'),
  ]);
  return { on, changed: true };
}

/** The inline Q&A container a guest document page carries when the role may read its own threads. */
export function guestCommentsSection(roomId: string, documentId: string, canComment: boolean): string {
  const src = `/api/rooms/${encodeURIComponent(roomId)}/documents/${encodeURIComponent(documentId)}/comments`;
  return `<section id="guest-comments" class="guest-comments" data-src="${src}" data-can-comment="${canComment ? '1' : '0'}">` +
    '<h2 class="door-title door-title-small">Questions</h2><p class="door-help">Opening questions.</p></section>' +
    '<script type="module" src="/guest/comments.js"></script>';
}
