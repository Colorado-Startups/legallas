// SPDX-License-Identifier: Apache-2.0
// Gamified quest progression, Entity Forge, and Section 83(b) Ember Clock API routes (migration 0032_game_quests.sql).
// room.ts has already verified Access, loaded the member row, and enforced same-origin headers on writes.
//
//   GET  /api/quests               all recorded quest progress rows, total XP/level, recent events, and Entity Forge state
//   GET  /api/quests/:id           single quest row and event log
//   POST /api/quests/:id/progress  upsert quest progress and append a quest_events audit entry (flag permission)
//   PUT  /api/quests/entity        append Entity Forge decision and compute the 30-day 83(b) calendar deadline (setCompany permission)
import { canPerform } from '../auth.ts';
import { readLimited } from '../comments.ts';
import type { RequestContext } from '../env.ts';
import { errorJson, json } from '../http.ts';
import type { Route } from '../router.ts';
import { roomToday } from './checklist.ts';

export const QUEST_ACTS = ['formation', 'fundraising', 'litigation'] as const;
export const QUEST_STATUSES = ['locked', 'available', 'active', 'complete'] as const;
export const QUEST_EVENT_TYPES = ['unlocked', 'started', 'completed', 'rune_earned', 'note'] as const;
export const ENTITY_PATHS = ['de_ccorp', 'co_pbc', 'wy_llc', 'undecided'] as const;
export const SECTION_83B_DAYS = 30;
export const XP_PER_LEVEL = 250;

export type QuestAct = (typeof QUEST_ACTS)[number];
export type QuestStatus = (typeof QUEST_STATUSES)[number];
export type QuestEventType = (typeof QUEST_EVENT_TYPES)[number];
export type EntityPath = (typeof ENTITY_PATHS)[number];
export type EmberStatus = 'filed' | 'unscheduled' | 'urgent' | 'open' | 'overdue';

const MAX_BODY_BYTES = 4096;
const MAX_XP_DELTA = 5000;
const QUEST_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/;
const REGION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,59}$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export interface QuestProgressRow {
  id: string;
  act: QuestAct;
  region: string;
  status: QuestStatus;
  xp: number;
  startedAt: string | null;
  completedAt: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface QuestEventRow {
  id: number;
  ts: string;
  questId: string;
  email: string;
  eventType: QuestEventType;
  xpDelta: number;
  detail: string | null;
}

export interface EntityDecisionView {
  entityPath: EntityPath;
  incorporationDate: string | null;
  election83bDue: string | null;
  election83bFiled: boolean;
  daysLeft: number | null;
  emberStatus: EmberStatus;
  registeredAgent: string | null;
  decidedBy: string;
  decidedAt: string;
}

interface RawQuestRow {
  id: string;
  act: QuestAct;
  region: string;
  status: QuestStatus;
  xp: number;
  started_at: string | null;
  completed_at: string | null;
  updated_by: string;
  updated_at: string;
}

interface RawEventRow {
  id: number;
  ts: string;
  quest_id: string;
  email: string;
  event_type: QuestEventType;
  xp_delta: number;
  detail: string | null;
}

interface RawEntityRow {
  entity_path: EntityPath;
  incorporation_date: string | null;
  election_83b_due: string | null;
  election_83b_filed: number;
  registered_agent: string | null;
  decided_by: string;
  decided_at: string;
}

function parseUtcDayMs(day: string): number | null {
  const m = ISO_DAY.exec(day);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const date = Number(m[3]);
  const ms = Date.UTC(year, month - 1, date);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) return null;
  return ms;
}

/** Validates YYYY-MM-DD strictly and shifts by `days` UTC calendar days. Returns null on invalid date strings. */
export function addCalendarDays(isoDate: string, days: number): string | null {
  const ms = parseUtcDayMs(isoDate);
  if (ms === null || !Number.isInteger(days)) return null;
  return new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

/** Integer calendar days from `today` until `dueDate` (negative if overdue), or null when unscheduled. */
export function daysRemaining(dueDate: string | null, today: string): number | null {
  if (!dueDate) return null;
  const dueMs = parseUtcDayMs(dueDate);
  const todayMs = parseUtcDayMs(today);
  if (dueMs === null || todayMs === null) return null;
  return Math.round((dueMs - todayMs) / DAY_MS);
}

export function levelFromXp(totalXp: number): number {
  return Math.max(1, Math.floor(Math.max(0, totalXp) / XP_PER_LEVEL) + 1);
}

export function countdownStatus(daysLeft: number | null, filed: boolean): EmberStatus {
  if (filed) return 'filed';
  if (daysLeft === null) return 'unscheduled';
  if (daysLeft < 0) return 'overdue';
  if (daysLeft <= 10) return 'urgent';
  return 'open';
}

function toQuest(row: RawQuestRow): QuestProgressRow {
  return {
    id: row.id,
    act: row.act,
    region: row.region,
    status: row.status,
    xp: row.xp,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

function toEvent(row: RawEventRow): QuestEventRow {
  return {
    id: row.id,
    ts: row.ts,
    questId: row.quest_id,
    email: row.email,
    eventType: row.event_type,
    xpDelta: row.xp_delta,
    detail: row.detail,
  };
}

function toEntity(row: RawEntityRow, today: string): EntityDecisionView {
  const filed = row.election_83b_filed === 1;
  const left = daysRemaining(row.election_83b_due, today);
  return {
    entityPath: row.entity_path,
    incorporationDate: row.incorporation_date,
    election83bDue: row.election_83b_due,
    election83bFiled: filed,
    daysLeft: left,
    emberStatus: countdownStatus(left, filed),
    registeredAgent: row.registered_agent,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
  };
}

function isMissingTable(error: unknown): boolean {
  return error instanceof Error && error.message.includes('no such table:');
}

export async function readQuestsSummary(db: D1Database, today: string) {
  try {
    const [progressRes, eventsRes, entityRow] = await Promise.all([
      db.prepare('SELECT * FROM quest_progress ORDER BY act, region, id').all<RawQuestRow>(),
      db.prepare('SELECT * FROM quest_events ORDER BY id DESC LIMIT 25').all<RawEventRow>(),
      db.prepare('SELECT * FROM entity_decisions ORDER BY id DESC LIMIT 1').first<RawEntityRow>(),
    ]);
    const quests = progressRes.results.map(toQuest);
    const totalXp = quests.reduce((sum, q) => sum + q.xp, 0);
    return {
      quests,
      recentEvents: eventsRes.results.map(toEvent),
      totalXp,
      level: levelFromXp(totalXp),
      entity: entityRow ? toEntity(entityRow, today) : null,
    };
  } catch (error) {
    if (isMissingTable(error)) return { quests: [], recentEvents: [], totalXp: 0, level: 1, entity: null };
    throw error;
  }
}

async function readObject(c: RequestContext): Promise<Record<string, unknown> | Response> {
  if (!/^application\/json\s*(;|$)/i.test(c.request.headers.get('Content-Type') ?? '')) return errorJson('unsupported_media_type', 415);
  const text = await readLimited(c.request, MAX_BODY_BYTES);
  if (text === null) return errorJson('payload_too_large', 413);
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : errorJson('invalid_request', 400);
  } catch {
    return errorJson('invalid_json', 400);
  }
}

function defaultEventFor(status: QuestStatus): QuestEventType {
  if (status === 'complete') return 'completed';
  if (status === 'active') return 'started';
  if (status === 'available') return 'unlocked';
  return 'note';
}

async function getQuests(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'view')) return errorJson('forbidden', 403);
  return json(await readQuestsSummary(c.env.DB, roomToday(c.env.TIME_ZONE)));
}

async function getQuestDetail(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'view')) return errorJson('forbidden', 403);
  const id = c.params.id ?? '';
  if (!QUEST_ID_PATTERN.test(id)) return errorJson('invalid_quest_id', 400);
  try {
    const [quest, eventsRes] = await Promise.all([
      c.env.DB.prepare('SELECT * FROM quest_progress WHERE id = ?1').bind(id).first<RawQuestRow>(),
      c.env.DB.prepare('SELECT * FROM quest_events WHERE quest_id = ?1 ORDER BY id DESC LIMIT 25').bind(id).all<RawEventRow>(),
    ]);
    if (!quest) return errorJson('not_found', 404);
    return json({ quest: toQuest(quest), events: eventsRes.results.map(toEvent) });
  } catch (error) {
    if (isMissingTable(error)) return errorJson('not_found', 404);
    throw error;
  }
}

async function postQuestProgress(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'flag')) return errorJson('forbidden', 403);
  const id = c.params.id ?? '';
  if (!QUEST_ID_PATTERN.test(id)) return errorJson('invalid_quest_id', 400);
  const body = await readObject(c);
  if (body instanceof Response) return body;

  const act = body.act;
  const region = typeof body.region === 'string' ? body.region.trim() : '';
  const status = body.status;
  const xpDelta = body.xpDelta === undefined ? 0 : body.xpDelta;
  const eventType = body.eventType === undefined && typeof status === 'string' ? defaultEventFor(status as QuestStatus) : body.eventType;
  const detail = body.detail === undefined || body.detail === null ? null : typeof body.detail === 'string' ? body.detail.trim() : undefined;

  if (!QUEST_ACTS.includes(act as QuestAct)) return json({ error: 'invalid_request', field: 'act' }, 400);
  if (!REGION_PATTERN.test(region)) return json({ error: 'invalid_request', field: 'region' }, 400);
  if (!QUEST_STATUSES.includes(status as QuestStatus)) return json({ error: 'invalid_request', field: 'status' }, 400);
  if (typeof xpDelta !== 'number' || !Number.isInteger(xpDelta) || xpDelta < 0 || xpDelta > MAX_XP_DELTA) {
    return json({ error: 'invalid_request', field: 'xpDelta' }, 400);
  }
  if (!QUEST_EVENT_TYPES.includes(eventType as QuestEventType)) return json({ error: 'invalid_request', field: 'eventType' }, 400);
  if (detail === undefined || (detail !== null && detail.length > 200)) return json({ error: 'invalid_request', field: 'detail' }, 400);

  const nowIso = new Date().toISOString();
  const startedAt = status === 'active' || status === 'complete' ? nowIso : null;
  const completedAt = status === 'complete' ? nowIso : null;

  await c.env.DB.batch([
    c.env.DB
      .prepare(
        `INSERT INTO quest_progress (id, act, region, status, xp, started_at, completed_at, updated_by, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (id) DO UPDATE SET
           act = excluded.act,
           region = excluded.region,
           status = excluded.status,
           xp = quest_progress.xp + excluded.xp,
           started_at = COALESCE(quest_progress.started_at, excluded.started_at),
           completed_at = CASE WHEN excluded.status = 'complete' THEN COALESCE(quest_progress.completed_at, excluded.completed_at) ELSE NULL END,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .bind(id, act as string, region, status as string, xpDelta, startedAt, completedAt, c.member.email, nowIso),
    c.env.DB
      .prepare('INSERT INTO quest_events (ts, quest_id, email, event_type, xp_delta, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(nowIso, id, c.member.email, eventType as string, xpDelta, detail),
  ]);

  const summary = await readQuestsSummary(c.env.DB, roomToday(c.env.TIME_ZONE));
  const quest = summary.quests.find((q) => q.id === id) ?? null;
  return json({ quest, totalXp: summary.totalXp, level: summary.level });
}

async function putEntityDecision(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const body = await readObject(c);
  if (body instanceof Response) return body;

  const entityPath = body.entityPath;
  if (!ENTITY_PATHS.includes(entityPath as EntityPath)) return json({ error: 'invalid_request', field: 'entityPath' }, 400);

  let incorporationDate: string | null = null;
  if (body.incorporationDate !== undefined && body.incorporationDate !== null) {
    if (typeof body.incorporationDate !== 'string' || parseUtcDayMs(body.incorporationDate) === null) {
      return json({ error: 'invalid_request', field: 'incorporationDate' }, 400);
    }
    incorporationDate = body.incorporationDate;
  }

  let election83bDue: string | null = incorporationDate ? addCalendarDays(incorporationDate, SECTION_83B_DAYS) : null;
  if (body.election83bDue !== undefined && body.election83bDue !== null) {
    if (typeof body.election83bDue !== 'string' || parseUtcDayMs(body.election83bDue) === null) {
      return json({ error: 'invalid_request', field: 'election83bDue' }, 400);
    }
    election83bDue = body.election83bDue;
  }

  const filed = body.election83bFiled === undefined ? false : body.election83bFiled;
  if (typeof filed !== 'boolean') return json({ error: 'invalid_request', field: 'election83bFiled' }, 400);

  const agent = body.registeredAgent === undefined || body.registeredAgent === null
    ? null
    : typeof body.registeredAgent === 'string'
      ? body.registeredAgent.trim() || null
      : undefined;
  if (agent === undefined || (agent !== null && agent.length > 120)) {
    return json({ error: 'invalid_request', field: 'registeredAgent' }, 400);
  }

  const nowIso = new Date().toISOString();
  await c.env.DB
    .prepare(
      'INSERT INTO entity_decisions (entity_path, incorporation_date, election_83b_due, election_83b_filed, registered_agent, decided_by, decided_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)',
    )
    .bind(entityPath as string, incorporationDate, election83bDue, filed ? 1 : 0, agent, c.member.email, nowIso)
    .run();

  const summary = await readQuestsSummary(c.env.DB, roomToday(c.env.TIME_ZONE));
  return json({ entity: summary.entity });
}

export const routes: Route[] = [
  { method: 'GET', path: '/api/quests', handler: getQuests },
  { method: 'GET', path: '/api/quests/:id', handler: getQuestDetail },
  { method: 'POST', path: '/api/quests/:id/progress', handler: postQuestProgress },
  { method: 'PUT', path: '/api/quests/entity', handler: putEntityDecision },
];
