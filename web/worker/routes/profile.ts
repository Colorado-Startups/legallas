// SPDX-License-Identifier: Apache-2.0
// Startup profile and clause decision routes (worker/startup-profile.ts, migration 0033). room.ts has already verified
// Access, loaded the member row and enforced same-origin headers on writes.
//
//   GET /api/profile                 the newest profile, latest clause decisions and template field map
//   PUT /api/profile                 append a merged profile save and synchronize company_settings (setCompany)
//   PUT /api/profile/clauses/:id     append one clause decision (setCompany)
import { canPerform } from '../auth.ts';
import { entityTypeOptions } from '../company-settings.ts';
import type { RequestContext } from '../env.ts';
import { errorJson, json, readLimited } from '../http.ts';
import type { Route } from '../router.ts';
import {
  parseClauseInput,
  parseProfileInput,
  ProfileSaveError,
  profileFieldMap,
  readClauseDecisions,
  readStartupProfile,
  saveClauseDecision,
  saveStartupProfile,
} from '../startup-profile.ts';
import { roomToday } from './checklist.ts';

const MAX_BODY_BYTES = 24 * 1024;
const MAX_CLAUSE_BYTES = 4 * 1024;

async function readObject(c: RequestContext, maxBytes: number): Promise<Record<string, unknown> | Response> {
  if (!/^application\/json\s*(;|$)/i.test(c.request.headers.get('Content-Type') ?? '')) return errorJson('unsupported_media_type', 415);
  const text = await readLimited(c.request, maxBytes);
  if (text === null) return errorJson('payload_too_large', 413);
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : errorJson('invalid_request', 400);
  } catch {
    return errorJson('invalid_json', 400);
  }
}

async function profilePayload(c: RequestContext) {
  const today = roomToday(c.env.TIME_ZONE);
  const [profile, clauses] = await Promise.all([readStartupProfile(c.env.DB, today), readClauseDecisions(c.env.DB)]);
  return {
    profile,
    clauses,
    editable: canPerform(c.member.role, 'setCompany'),
    entityTypes: entityTypeOptions(),
    fieldMap: profileFieldMap(profile, clauses),
  };
}

async function getProfile(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'view')) return errorJson('forbidden', 403);
  return json(await profilePayload(c));
}

async function putProfile(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const body = await readObject(c, MAX_BODY_BYTES);
  if (body instanceof Response) return body;
  const input = parseProfileInput(body, roomToday(c.env.TIME_ZONE));
  if (!input.ok) {
    if (input.error === 'pii_detected') return errorJson('pii_detected', 422);
    return json({ error: input.error, field: input.field }, 400);
  }
  try {
    await saveStartupProfile(c.env.DB, c.member, input.value, new Date());
  } catch (error) {
    if (error instanceof ProfileSaveError) return json({ error: error.code, field: error.field }, error.status);
    throw error;
  }
  return json(await profilePayload(c));
}

async function putClause(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  const body = await readObject(c, MAX_CLAUSE_BYTES);
  if (body instanceof Response) return body;
  const input = parseClauseInput(c.params.id ?? '', body);
  if (!input.ok) {
    if (input.error === 'pii_detected') return errorJson('pii_detected', 422);
    return json({ error: input.error, field: input.field }, 400);
  }
  const clause = await saveClauseDecision(c.env.DB, c.member, input.value, new Date());
  const today = roomToday(c.env.TIME_ZONE);
  const [profile, clauses] = await Promise.all([readStartupProfile(c.env.DB, today), readClauseDecisions(c.env.DB)]);
  return json({ clause, clauses, fieldMap: profileFieldMap(profile, clauses) });
}

export const routes: Route[] = [
  { method: 'GET', path: '/api/profile', handler: getProfile },
  { method: 'PUT', path: '/api/profile', handler: putProfile },
  { method: 'PUT', path: '/api/profile/clauses/:id', handler: putClause },
];
