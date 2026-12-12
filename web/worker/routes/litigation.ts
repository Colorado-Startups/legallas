// SPDX-License-Identifier: Apache-2.0
// Litigation activation and the owner-only as-of investor snapshot.
import { canPerform } from '../auth.ts';
import { readLimited } from '../comments.ts';
import type { RequestContext } from '../env.ts';
import { errorJson, json } from '../http.ts';
import { investorsAsOf } from '../litigation-history.ts';
import {
  computeDamages,
  LitigationCalculatorError,
  parseDamagesInputs,
  parseSensitivityDeltas,
  parseSettlementInputs,
  scoreSettlement,
  sensitivityGrid,
} from '../litigation-calculators.ts';
import { convertToLitigationRoom, decideDirector, LitigationError, nameDirector, readLitigationStatus } from '../litigation-convert.ts';
import type { Route } from '../router.ts';
import { PrivilegeMarksUnavailable, roomsEnabled } from '../rooms.ts';
import { asOfInstant } from '../versions.ts';

async function getInvestorsAsOf(c: RequestContext): Promise<Response> {
  if (!roomsEnabled(c.env)) return errorJson('not_found', 404);
  if (!canPerform(c.member.role, 'viewActivity')) return errorJson('forbidden', 403);
  const at = asOfInstant(c.url.searchParams.get('at'));
  if (!at) return errorJson('bad_request', 400);
  try {
    return json({ at, investors: await investorsAsOf(c.env, at, new Date()) });
  } catch (error) {
    if (!(error instanceof PrivilegeMarksUnavailable)) throw error;
    return errorJson('unavailable', 503);
  }
}

async function status(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'view') || (c.member.role !== 'owner' && c.member.role !== 'counsel')) return errorJson('forbidden', 403);
  return json({ ...await readLitigationStatus(c.env.DB), can: {
    nameDirector: canPerform(c.member.role, 'setCompany'),
    decideDirector: c.member.role === 'counsel',
    convert: canPerform(c.member.role, 'setCompany'),
  } });
}

async function body(request: Request, limit = 4096): Promise<Record<string, unknown> | null> {
  const raw = await readLimited(request, limit);
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function calculate(kind: 'damages' | 'settlement'): (c: RequestContext) => Promise<Response> {
  return async (c) => {
    if (!canPerform(c.member.role, 'view') || (c.member.role !== 'owner' && c.member.role !== 'counsel')) return errorJson('forbidden', 403);
    if (!/^application\/json\s*(;|$)/i.test(c.request.headers.get('Content-Type') ?? '')) return errorJson('unsupported_media_type', 415);
    const input = await body(c.request, 16_384);
    if (!input) return errorJson('bad_request', 400);
    try {
      if (kind === 'damages') {
        const parsed = parseDamagesInputs(input);
        const discountDeltas = parseSensitivityDeltas(input.discountDeltas, 'discountDeltas');
        const growthDeltas = parseSensitivityDeltas(input.growthDeltas, 'growthDeltas');
        const result = computeDamages(parsed);
        const sensitivity = input.sensitivity === true || discountDeltas !== undefined || growthDeltas !== undefined
          ? sensitivityGrid(parsed, discountDeltas, growthDeltas)
          : undefined;
        return json(sensitivity ? { ...result, sensitivity } : result);
      }
      return json(scoreSettlement(parseSettlementInputs(input.offer), parseDamagesInputs(input.base)));
    } catch (error) {
      if (!(error instanceof LitigationCalculatorError)) throw error;
      return json({ error: error.code, ...(error.field ? { field: error.field } : {}) }, 400);
    }
  };
}

function write(action: 'name' | 'decide' | 'convert'): (c: RequestContext) => Promise<Response> {
  return async (c) => {
    if (action === 'decide' ? c.member.role !== 'counsel' : !canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
    if (!/^application\/json\s*(;|$)/i.test(c.request.headers.get('Content-Type') ?? '')) return errorJson('unsupported_media_type', 415);
    const input = await body(c.request);
    if (!input) return errorJson('bad_request', 400);
    try {
      if (action === 'name') return json({ email: await nameDirector(c.env.DB, c.member.email, input.email) }, 201);
      if (action === 'decide') return json({ email: await decideDirector(c.env.DB, c.member.email, input.email, input.decision as 'keep' | 'remove', new Date()), decision: input.decision });
      return json(await convertToLitigationRoom(c.env.DB, c.member.email, input.confirm, new Date()));
    } catch (error) {
      if (!(error instanceof LitigationError)) throw error;
      return json({ error: error.code, ...(error.emails ? { emails: error.emails } : {}) }, error.status);
    }
  };
}

export const routes: Route[] = [
  { method: 'GET', path: '/api/litigation/as-of', handler: getInvestorsAsOf },
  { method: 'GET', path: '/api/litigation/status', handler: status },
  { method: 'POST', path: '/api/litigation/directors', handler: write('name') },
  { method: 'POST', path: '/api/litigation/directors/decide', handler: write('decide') },
  { method: 'POST', path: '/api/litigation/convert', handler: write('convert') },
  { method: 'POST', path: '/api/litigation/damages', handler: calculate('damages') },
  { method: 'POST', path: '/api/litigation/settlement-score', handler: calculate('settlement') },
];
