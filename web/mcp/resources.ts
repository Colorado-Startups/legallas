// SPDX-License-Identifier: Apache-2.0
// Read-only MCP resources for startup state, checklist, and room readiness:
//   legallas://profile    startup profile, company facts, clause decisions, and template field map
//   legallas://checklist  company checklist status, reached stages, counts, and upcoming dates
//   legallas://readiness  overall room readiness across entity, starter folders, checklist, holds, and pending sync
//
// Registered only when env.DB is present and the caller is not a deal-room guest; every read callback re-checks
// membership, notice acceptance, conversion, zero-retention policy, and rate/daily caps fail-closed.
import type { McpServer } from '@modelcontextprotocol/server';
import { canPerform } from '../worker/auth.ts';
import { checklistEnabled, type ChecklistCounts } from '../worker/checklist.ts';
import type { Member } from '../worker/env.ts';
import { proposalsEnabled } from '../worker/proposals.ts';
import { readChecklist, roomToday } from '../worker/routes/checklist.ts';
import { readStarterSummary } from '../worker/routes/dataroom.ts';
import {
  profileFieldMap,
  readClauseDecisions,
  readCompanySafe,
  readStartupProfile,
} from '../worker/startup-profile.ts';
import { withinBurst } from '../worker/burst.ts';
import { utcDay } from '../worker/usage.ts';
import { dailyToolCap, takeToolCall } from './caps.ts';
import { NOTICE_FIRST, type ClientKind, type McpEnv, type Props } from './contract.ts';
import { convertedAt, stoppedByConversion } from './conversion.ts';
import { retentionRefusal } from './retention.ts';

export const RESOURCE_URIS = {
  profile: 'legallas://profile',
  checklist: 'legallas://checklist',
  readiness: 'legallas://readiness',
} as const;

const JSON_MIME = 'application/json';

class ResourceError extends Error {
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'ResourceError';
  }
}

export type ResourceCallerGate = (
  env: McpEnv,
  email: string,
  now: Date,
) => Promise<{ member: Member; guest?: unknown } | 'notice' | null>;

const isMissingTable = (error: unknown): boolean => error instanceof Error && error.message.includes('no such table:');

async function safeCount(db: D1Database, sql: string, ...binds: unknown[]): Promise<number> {
  try {
    const row = await db.prepare(sql).bind(...binds).first<{ n: number }>();
    return Number(row?.n ?? 0);
  } catch (error) {
    if (isMissingTable(error)) return 0;
    throw error;
  }
}

async function authorizeResource(
  callerOf: ResourceCallerGate,
  env: McpEnv,
  props: Props,
  at: Date,
  clientKind: ClientKind,
): Promise<Member> {
  const caller = await callerOf(env, props.email, at);
  if (caller === 'notice') throw new ResourceError('notice_required', NOTICE_FIRST);
  if (!caller) throw new ResourceError('not_a_member', 'This connection no longer has access to the counsel room. Ask the room owner.');
  if (caller.guest) {
    throw new ResourceError('forbidden', 'Room guests cannot read company profile, checklist, or readiness resources.');
  }
  const retention = retentionRefusal(env, clientKind, props.clientId, props.email);
  if (retention) throw new ResourceError('zero_retention', retention);
  if (stoppedByConversion(props, await convertedAt(env.DB))) {
    throw new ResourceError('reapprove', 'This room became a litigation room, so every AI connection stopped. Connect this app again to approve it.');
  }
  if (!(await withinBurst(env.TOOL_LIMIT, caller.member.email, 'mcp_resource_ratelimit_error'))) {
    throw new ResourceError('rate_limited', 'Too many requests in one minute. Wait a minute, then try again.');
  }
  if (!(await takeToolCall(env.DB, caller.member.email, dailyToolCap(env), utcDay(at)))) {
    throw new ResourceError('daily_limit', 'The daily limit for AI tool calls is reached. It resets at midnight UTC.');
  }
  return caller.member;
}

async function profileResource(env: McpEnv, today: string) {
  const [profile, clauses] = await Promise.all([readStartupProfile(env.DB, today), readClauseDecisions(env.DB)]);
  return {
    retrieved: today,
    profile,
    clauses,
    fieldMap: profileFieldMap(profile, clauses),
  };
}

async function checklistResource(env: McpEnv, member: Member, today: string) {
  if (!checklistEnabled(env)) {
    const company = await readCompanySafe(env.DB);
    return {
      retrieved: today,
      enabled: false,
      company,
      counts: null,
      stages: [],
      dates: [],
      items: [],
    };
  }
  const { view } = await readChecklist(env.DB, member.role, env.TIME_ZONE);
  return {
    retrieved: view.today,
    enabled: true,
    entityLabel: view.entityLabel,
    formationDate: view.formationDate,
    reportMonth: view.reportMonth,
    reachedStageLabels: view.reachedStageLabels,
    counts: view.counts,
    stages: view.stages,
    dates: view.dates,
    items: view.items.map((item) => ({
      id: item.id,
      title: item.title,
      stage: item.stage,
      status: item.status,
      matches: item.matches.length,
      dates: item.dates,
      dateHint: item.dateHint,
    })),
  };
}

async function readinessResource(env: McpEnv, member: Member, at: Date, today: string) {
  const [profile, clauses, starter, holdCount] = await Promise.all([
    readStartupProfile(env.DB, today),
    readClauseDecisions(env.DB),
    readStarterSummary(env.DB, member.role),
    safeCount(env.DB, 'SELECT COUNT(*) AS n FROM legal_holds WHERE released_at IS NULL'),
  ]);

  let checklist: { counts: ChecklistCounts; reachedStageLabels: string[]; nextDatesCount: number } | null = null;
  if (checklistEnabled(env)) {
    const { view } = await readChecklist(env.DB, member.role, env.TIME_ZONE);
    checklist = {
      counts: view.counts,
      reachedStageLabels: view.reachedStageLabels,
      nextDatesCount: view.dates.filter((d) => d.state !== 'done').length,
    };
  }

  let pendingProposals: number | null = null;
  let pendingChangesets: number | null = null;
  if (proposalsEnabled(env)) {
    const nowIso = at.toISOString();
    const seesAll = canPerform(member.role, 'viewActivity');
    pendingProposals = seesAll
      ? await safeCount(env.DB, "SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending' AND expires_at > ?1", nowIso)
      : await safeCount(
          env.DB,
          "SELECT COUNT(*) AS n FROM proposals WHERE proposed_by = ?1 AND status = 'pending' AND expires_at > ?2",
          member.email,
          nowIso,
        );
    pendingChangesets = canPerform(member.role, 'setCompany')
      ? await safeCount(env.DB, "SELECT COUNT(*) AS n FROM mcp_changesets WHERE status = 'pending' AND expires_at > ?1", nowIso)
      : await safeCount(
          env.DB,
          "SELECT COUNT(*) AS n FROM mcp_changesets WHERE proposed_by = ?1 AND status = 'pending' AND expires_at > ?2",
          member.email,
          nowIso,
        );
  }

  return {
    retrieved: today,
    entity: {
      companyName: profile.companyName,
      entityType: profile.entityType,
      formationDate: profile.formationDate,
      reportMonth: profile.reportMonth,
      einStatus: profile.einStatus,
      election83bDue: profile.election83bDue,
      election83bFiled: profile.election83bFiled,
      daysLeft: profile.daysLeft,
      emberStatus: profile.emberStatus,
    },
    clausesCount: clauses.length,
    dataroom: starter,
    checklist,
    holdActive: holdCount > 0,
    pendingProposals,
    pendingChangesets,
  };
}

/** Registers legallas://profile, legallas://checklist, and legallas://readiness on `server`. */
export function registerRoomResources(
  server: McpServer,
  env: McpEnv,
  props: Props,
  now: () => Date,
  clientKind: ClientKind,
  callerOf: ResourceCallerGate,
): void {
  const wrap = (name: string, load: (member: Member, at: Date, today: string) => Promise<unknown>) => async (url: URL) => {
    try {
      const at = now();
      const member = await authorizeResource(callerOf, env, props, at, clientKind);
      const today = roomToday(env.TIME_ZONE, at);
      const payload = await load(member, at, today);
      return { contents: [{ uri: url.href, mimeType: JSON_MIME, text: JSON.stringify(payload) }] };
    } catch (error) {
      if (error instanceof ResourceError) throw error;
      console.error('mcp_resource_failed', name, error instanceof Error ? error.name : 'unknown');
      throw new ResourceError('internal_error', 'The resource could not be read. Try again later.');
    }
  };

  server.registerResource(
    'legallas-profile',
    RESOURCE_URIS.profile,
    {
      title: 'Startup profile',
      description: 'Current startup profile, company facts, clause decisions, and template field map.',
      mimeType: JSON_MIME,
    },
    wrap('profile', (_member, _at, today) => profileResource(env, today)),
  );

  server.registerResource(
    'legallas-checklist',
    RESOURCE_URIS.checklist,
    {
      title: 'Company checklist',
      description: 'Company checklist status, reached stages, item statuses, and upcoming deadlines.',
      mimeType: JSON_MIME,
    },
    wrap('checklist', (member, _at, today) => checklistResource(env, member, today)),
  );

  server.registerResource(
    'legallas-readiness',
    RESOURCE_URIS.readiness,
    {
      title: 'Room readiness',
      description: 'Overall room readiness across entity setup, starter folders, checklist, holds, and pending changesets.',
      mimeType: JSON_MIME,
    },
    wrap('readiness', (member, at, today) => readinessResource(env, member, at, today)),
  );
}
