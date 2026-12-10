// SPDX-License-Identifier: Apache-2.0
// Staged MCP sync changeset routes (worker/changesets.ts, migration 0034). Served only while PROPOSALS_ENABLED is "1"
// (worker/room.ts roomRoutes): with it off these paths answer 404 like any unknown path. Every route is owner-only
// (canPerform(role, 'setCompany')): counsel, strangers, and deal-room guests are refused fail-closed.
//
//   GET  /api/changesets              ?view=pending (default) | decided | all
//   POST /api/changesets/batch        { action: 'approve' | 'reject', ids: string[], reason? }
//   GET  /api/changesets/:id          one changeset: metadata, parsed payload, change summary, and history
//   POST /api/changesets/:id/approve  approve and atomically apply profile, clause, and checklist updates
//   POST /api/changesets/:id/reject   { reason } one of REJECT_REASONS
import { clientInfo } from '../audit.ts';
import { canPerform } from '../auth.ts';
import {
  approveChangeset,
  getChangeset,
  listChangesets,
  rejectChangeset,
  type ChangesetViewFilter,
  type DecideChangesetResult,
} from '../changesets.ts';
import { checklistEnabled } from '../checklist.ts';
import { readLimited } from '../comments.ts';
import type { RequestContext } from '../env.ts';
import { errorJson, json } from '../http.ts';
import { REJECT_REASONS, type RejectReason } from '../proposals.ts';
import type { Route } from '../router.ts';
import { roomToday } from './checklist.ts';

const MAX_BODY_BYTES = 16 * 1024;
const MAX_BATCH_IDS = 50;
const VIEWS: readonly ChangesetViewFilter[] = ['pending', 'decided', 'all'];
const ID = /^[A-Za-z0-9-]{1,64}$/;

async function readObject(c: RequestContext): Promise<{ value: Record<string, unknown> } | Response> {
  const type = c.request.headers.get('Content-Type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(type)) return errorJson('unsupported_media_type', 415);
  const text = await readLimited(c.request, MAX_BODY_BYTES);
  if (text === null) return errorJson('payload_too_large', 413);
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return errorJson('invalid_request', 400);
    return { value: value as Record<string, unknown> };
  } catch {
    return errorJson('invalid_json', 400);
  }
}

function field(value: Record<string, unknown>, name: string): unknown {
  return Object.hasOwn(value, name) ? value[name] : undefined;
}

const STATUS_OF: Record<Exclude<DecideChangesetResult, { ok: true }>['error'], number> = {
  forbidden: 403,
  not_found: 404,
  not_pending: 409,
  expired: 409,
  invalid_payload: 409,
};

function decided(result: DecideChangesetResult): Response {
  return result.ok ? json({ status: result.status }) : errorJson(result.error, STATUS_OF[result.error]);
}

async function list(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const view = (c.url.searchParams.get('view') ?? 'pending') as ChangesetViewFilter;
  if (!VIEWS.includes(view)) return json({ error: 'invalid_filter', field: 'view' }, 400);
  return json({
    changesets: await listChangesets(c.env.DB, c.member, view, new Date()),
    can: { approve: true },
  });
}

async function one(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const id = c.params.id!;
  const changeset = ID.test(id) ? await getChangeset(c.env.DB, c.member, id, new Date()) : null;
  if (!changeset) return errorJson('not_found', 404);
  return json({ changeset, can: { approve: true } });
}

async function approve(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const input = await readObject(c);
  if (input instanceof Response) return input;
  const id = c.params.id!;
  if (!ID.test(id)) return errorJson('not_found', 404);
  const now = new Date();
  return decided(
    await approveChangeset(c.env.DB, c.member, id, now, clientInfo(c.request), roomToday(c.env.TIME_ZONE, now), {
      checklistEnabled: checklistEnabled(c.env),
    }),
  );
}

async function reject(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const input = await readObject(c);
  if (input instanceof Response) return input;
  const reason = field(input.value, 'reason');
  if (typeof reason !== 'string' || !(REJECT_REASONS as readonly string[]).includes(reason)) {
    return json({ error: 'invalid_request', field: 'reason' }, 400);
  }
  const id = c.params.id!;
  if (!ID.test(id)) return errorJson('not_found', 404);
  return decided(await rejectChangeset(c.env.DB, c.member, id, reason as RejectReason, new Date(), clientInfo(c.request)));
}

async function batch(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const input = await readObject(c);
  if (input instanceof Response) return input;
  const action = field(input.value, 'action');
  if (action !== 'approve' && action !== 'reject') {
    return json({ error: 'invalid_request', field: 'action' }, 400);
  }
  const reason = field(input.value, 'reason');
  if (action === 'reject' && (typeof reason !== 'string' || !(REJECT_REASONS as readonly string[]).includes(reason))) {
    return json({ error: 'invalid_request', field: 'reason' }, 400);
  }
  const rawIds = field(input.value, 'ids');
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_BATCH_IDS || !rawIds.every((id) => typeof id === 'string' && ID.test(id))) {
    return json({ error: 'invalid_request', field: 'ids' }, 400);
  }
  const ids = [...new Set(rawIds as string[])];
  const now = new Date();
  const today = roomToday(c.env.TIME_ZONE, now);
  const client = clientInfo(c.request);
  const options = { checklistEnabled: checklistEnabled(c.env) };

  const results: { id: string; ok: boolean; status?: string; error?: string }[] = [];
  let approved = 0;
  let rejected = 0;
  let failed = 0;

  for (const id of ids) {
    const res =
      action === 'approve'
        ? await approveChangeset(c.env.DB, c.member, id, now, client, today, options)
        : await rejectChangeset(c.env.DB, c.member, id, reason as RejectReason, now, client);
    if (res.ok) {
      if (res.status === 'approved') approved += 1;
      else rejected += 1;
      results.push({ id, ok: true, status: res.status });
    } else {
      failed += 1;
      results.push({ id, ok: false, error: res.error });
    }
  }

  return json({ action, results, approved, rejected, failed });
}

export const routes: Route[] = [
  { method: 'GET', path: '/api/changesets', handler: list },
  { method: 'POST', path: '/api/changesets/batch', handler: batch },
  { method: 'GET', path: '/api/changesets/:id', handler: one },
  { method: 'POST', path: '/api/changesets/:id/approve', handler: approve },
  { method: 'POST', path: '/api/changesets/:id/reject', handler: reject },
];
