// SPDX-License-Identifier: Apache-2.0
// legallas_stage_sync: stages structured startup profile, clause, and checklist updates as a pending changeset in
// mcp_changesets (migration 0034, worker/changesets.ts) and returns a SEP-1036 URL elicitation handoff to
// /proposals/?changeset=<id> for room-owner approval. Listed only while PROPOSALS_ENABLED is "1" on a connection that
// may propose; never added to TOOL_NAMES or Copilot's 10-tool package.
import { z } from 'zod';
import { canPerform } from '../../worker/auth.ts';
import {
  CHANGESET_LIMITS,
  cleanChangesetMeta,
  parseChangesetPayload,
  stageChangeset,
} from '../../worker/changesets.ts';
import { checklistEnabled } from '../../worker/checklist.ts';
import { holdsPrintedNumber } from '../../worker/printed-number.ts';
import { proposalsEnabled } from '../../worker/proposals.ts';
import { roomToday } from '../../worker/routes/checklist.ts';
import { auditVia } from '../audit.ts';
import { ROOM_ORIGIN, STAGE_SYNC_TOOL_NAME, toProposalClientKind, type ToolDefinition } from '../contract.ts';
import { jsonResult, toolError } from '../format.ts';
import { STAGE_SYNC_OUTPUT } from './output.ts';

const CLAUSE_SCHEMA = z.strictObject({
  clauseId: z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/),
  optionKey: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
  rationale: z.string().max(500).nullable().optional(),
});

const CHECKLIST_SCHEMA = z.strictObject({
  itemId: z.string().regex(/^[a-z0-9.-]{1,100}$/),
  applies: z.boolean(),
});

const inputSchema = z.strictObject({
  title: z.string().min(1).max(CHANGESET_LIMITS.title).describe('Short title for this staged sync changeset.'),
  summary: z.string().min(1).max(CHANGESET_LIMITS.summary).describe('Why these updates are staged for room-owner approval.'),
  profile: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Partial startup profile fields (companyName, entityType, formationDate, reportMonth, einStatus, authorizedShares, addresses, details).'),
  clauses: z.array(CLAUSE_SCHEMA).max(CHANGESET_LIMITS.maxClauses).optional().describe('Clause decisions to stage.'),
  checklist: z.array(CHECKLIST_SCHEMA).max(CHANGESET_LIMITS.maxChecklist).optional().describe('Checklist applicability updates to stage.'),
});

export interface UrlElicitationHandoff {
  mode: 'url';
  elicitationId: string;
  url: string;
  message: string;
}

/** SEP-1036 URL mode elicitation handoff pointing the room owner to /proposals/?changeset=<id>. */
export function urlElicitationFor(id: string, title: string, origin: string = ROOM_ORIGIN): UrlElicitationHandoff {
  const url = `${origin}/proposals/?changeset=${encodeURIComponent(id)}`;
  return {
    mode: 'url',
    elicitationId: id,
    url,
    message: `Review and approve staged changeset "${title}" in the room.`,
  };
}

/** Tool that stages a structured profile, clause, and checklist sync changeset for owner approval. */
export const stageSyncTool: ToolDefinition<typeof inputSchema> = {
  name: STAGE_SYNC_TOOL_NAME,
  title: 'Stage room sync changeset',
  description:
    'Stages structured startup profile, clause decision, and checklist updates as a pending changeset for the room owner ' +
    'to approve at /proposals/?changeset=<id>. Returns the changeset id and a SEP-1036 URL elicitation handoff; nothing ' +
    'changes in the room until approved by the owner.',
  inputSchema,
  outputSchema: STAGE_SYNC_OUTPUT,
  async handler(args, ctx) {
    if (!proposalsEnabled(ctx.env)) return toolError('not_found', 'Proposals are off in this counsel room.');
    if (ctx.props.propose !== true) {
      return toolError('forbidden', 'This connection is read-only. Its member can connect it again and allow proposals.');
    }
    if (!canPerform(ctx.member.role, 'propose')) {
      return toolError('forbidden', "This member's role cannot stage changesets in the counsel room.");
    }
    if (holdsPrintedNumber(args.title) || holdsPrintedNumber(args.summary)) {
      return toolError('pii_detected', 'Printed ID or SSN-like numbers cannot be staged in a changeset.');
    }
    const meta = cleanChangesetMeta(args.title, args.summary);
    if (!meta) {
      return toolError('invalid_arguments', 'Title and summary must each hold text within their limits.');
    }
    const parsed = parseChangesetPayload(
      { profile: args.profile, clauses: args.clauses, checklist: args.checklist },
      roomToday(ctx.env.TIME_ZONE, ctx.now),
      { checklistEnabled: checklistEnabled(ctx.env) },
    );
    if (!parsed.ok) {
      if (parsed.error === 'pii_detected') {
        return toolError('pii_detected', 'Printed ID or SSN-like numbers cannot be staged in a changeset.');
      }
      if (parsed.error === 'checklist_disabled') {
        return toolError('not_found', 'Checklist updates require the company checklist to be enabled.');
      }
      if (parsed.error === 'empty_changeset') {
        return toolError('invalid_arguments', 'Stage at least one profile field, clause decision, or checklist update.');
      }
      return toolError('invalid_arguments', `Invalid changeset field: ${parsed.field}.`);
    }

    const result = await stageChangeset(
      ctx.env.DB,
      {
        member: ctx.member,
        via: auditVia(ctx.props.clientName),
        clientKind: ctx.props.ask === true ? 'ask' : toProposalClientKind(ctx.clientKind),
      },
      { title: meta.title, summary: meta.summary, payload: parsed.value, serialized: parsed.serialized },
      ctx.now,
    );

    if (!result.ok) {
      if (result.error === 'pending_limit') {
        return toolError(
          'pending_limit',
          `This member already has ${CHANGESET_LIMITS.pendingPerMember} changesets waiting. A person must decide some first.`,
        );
      }
      if (result.error === 'daily_limit') {
        return toolError(
          'daily_limit',
          `The daily limit of ${CHANGESET_LIMITS.perDay} staged changesets is reached. It resets at midnight UTC.`,
        );
      }
      return toolError('forbidden', "This member's role cannot stage changesets in the counsel room.");
    }

    const elicitation = urlElicitationFor(result.id, meta.title);
    return jsonResult({
      changeset: {
        id: result.id,
        status: 'pending',
        expires: result.expiresAt.slice(0, 10),
        review_link: elicitation.url,
      },
      elicitation,
      note: 'Changeset staged as pending. Nothing changes until the room owner approves it at elicitation.url.',
    });
  },
};
