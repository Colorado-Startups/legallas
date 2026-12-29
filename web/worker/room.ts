// SPDX-License-Identifier: Apache-2.0
// legallas-web's gate and router: the core room. run_worker_first is true, so this runs for every request, static
// files included. Order: check hybrid PQ edge TLS, serve the front door's public files (public.ts), handle
// self-hosted post-quantum auth routes (/api/auth/*, /logout), handle scoped sync bearer token routes
// (/api/sync/*), verify the cs_session cookie (auth.ts), enforce per-session MFA when REQUIRE_MFA is "1"
// (mfa.ts), require an invited member or active room guest, note a new sign-in, check write origin, then route
// or serve assets. Feature modules never see an unauthenticated request.
// This file must never import cloudflare:workers or agents: tests load it under plain Node.
import { findMember, verifyRoomIdentity, verifySyncToken } from './auth.ts';
import { checklistEnabled, type ChecklistSetting } from './checklist.ts';
import type { Env } from './env.ts';
import { extensionRoutes, roomMark } from './extensions.ts';
import { withSecurityHeaders } from './headers.ts';
import { errorJson, isSameOriginWrite, isWrite } from './http.ts';
import { noticeGate } from './notice-gate.ts';
import { checkPqEdgeTls } from './pq-auth.ts';
import { proposalsEnabled, type ProposalSetting } from './proposals.ts';
import { isPublicPath, servePublic } from './public.ts';
import { redirectFor } from './redirects.ts';
import { roomNamesOf } from './room-names.ts';
import { servePage } from './room-shape.ts';
import { findRoomGuest, roomsEnabled } from './rooms.ts';
import { buildWebHealthPayload, healthResponse } from './setup-contract.ts';
import { matchRoute, type Route } from './router.ts';
import { routes as adventureAssetRoutes } from './routes/adventure-assets.ts';
import { routes as changesetRoutes } from './routes/changesets.ts';
import { routes as checkRoutes } from './routes/checks.ts';
import { routes as checklistRoutes } from './routes/checklist.ts';
import { routes as commentRoutes } from './routes/comments.ts';
import { routes as dataroomRoutes } from './routes/dataroom.ts';
import { routes as entityMatrixRoutes } from './routes/entity-matrix.ts';
import { routes as fileRoutes } from './routes/files.ts';
import { routes as holdRoutes } from './routes/hold.ts';
import { routes as litigationRoutes } from './routes/litigation.ts';
import { routes as meRoutes } from './routes/me.ts';
import { handleAuthRoute, isAuthRoute, type PqAuthRouteOptions } from './routes/pq-auth.ts';
import { routes as profileRoutes } from './routes/profile.ts';
import { routes as proposalRoutes } from './routes/proposals.ts';
import { routes as questRoutes } from './routes/quests.ts';
import { escapeHtml, handleGuest, OWNER_ROOM_ROUTES } from './routes/rooms.ts';
import { routes as setupRoutes } from './routes/setup.ts';
import { handleSync } from './routes/sync.ts';
import { routes as versionRoutes } from './routes/versions.ts';
import { trackSignIn } from './signins.ts';
import { isSyncPath, syncEnabled } from './sync.ts';

/** The core's routes. */
export const CORE_ROUTES: readonly Route[] = [...meRoutes, ...fileRoutes, ...commentRoutes, ...checkRoutes, ...OWNER_ROOM_ROUTES, ...holdRoutes, ...versionRoutes, ...litigationRoutes, ...entityMatrixRoutes, ...questRoutes, ...profileRoutes, ...setupRoutes, ...adventureAssetRoutes, ...dataroomRoutes];

/**
 * Every route the room serves: the core's, then the ones packages added (extensions.ts), read per request, then the
 * proposals routes only while the room's PROPOSALS_ENABLED is "1" (worker/proposals.ts), and the checklist's only while
 * its CHECKLIST_ENABLED is "1" (worker/checklist.ts).
 */
export function roomRoutes(env?: ProposalSetting & ChecklistSetting): readonly Route[] {
  const routes = [...CORE_ROUTES, ...extensionRoutes()];
  if (env === undefined) return routes;
  return [...routes, ...(proposalsEnabled(env) ? [...proposalRoutes, ...changesetRoutes] : []), ...(checklistEnabled(env) ? checklistRoutes : [])];
}

const SIGN_OUT_FORM = '<form method="post" action="/api/auth/logout"><button class="door-button" type="submit">Sign out</button></form>';

// A refused person must not load the room's scripts or styles, so these pages use only the front door's public
// stylesheet (/welcome/door.css) and the room's mark inline (extensions.ts roomMark).
function doorPage(env: Pick<Env, 'INSTANCE_NAME'>, main: string): Response {
  const body =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><meta name="color-scheme" content="light">' +
    '<link rel="icon" href="/welcome/favicon.svg" type="image/svg+xml">' +
    `<link rel="stylesheet" href="/welcome/door.css"><title>${escapeHtml(roomNamesOf(env).instanceName)}</title></head>` +
    `<body><main class="door door-compact">${roomMark()(false)}${main}</main></body></html>`;
  const response = withSecurityHeaders(
    new Response(body, { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    'page',
  );
  // Keep Origin intact on the same-origin POST /api/auth/logout form submit.
  response.headers.set('Referrer-Policy', 'same-origin');
  return response;
}

// A signed-in non-member. Same words as /welcome/denied/.
function denied(env: Pick<Env, 'INSTANCE_NAME'>): Response {
  return doorPage(
    env,
    '<h1 class="door-title door-title-small">This room is private.</h1>' +
      '<p class="door-lede">If you were invited, ask the person who invited you ' +
      'to add the email address you signed in with.</p>' +
      `<hr class="door-rule">${SIGN_OUT_FORM}`,
  );
}

/**
 * A session without per-session strong-factor proof while REQUIRE_MFA is "1" (worker/mfa.ts).
 * Links to self-hosted /security/ to enroll or verify a passkey, authenticator app code, or recovery code.
 */
function secondStepNeeded(env: Pick<Env, 'INSTANCE_NAME'>): Response {
  return doorPage(
    env,
    '<h1 class="door-title door-title-small">Add a second sign-in step.</h1>' +
      '<p class="door-lede">This room asks for a passkey, security key, authenticator app code, or recovery code ' +
      'as well as your email sign-in link. Open Security to enroll or verify a second step, or sign out and sign in again.</p>' +
      `<hr class="door-rule"><a class="door-button" href="/security/">Open Security</a> ${SIGN_OUT_FORM}`,
  );
}

function isApiOrAssetPath(pathname: string): boolean {
  return pathname.startsWith('/api/') || pathname.startsWith('/files/') || pathname.startsWith('/_astro/');
}

function isSecurityPage(pathname: string): boolean {
  return pathname === '/security' || pathname === '/security/';
}

function loginRedirect(url: URL): Response {
  const target = new URL('/login/', url.origin);
  if (url.pathname !== '/' || url.search) {
    target.searchParams.set('next', `${url.pathname}${url.search}`);
  }
  return withSecurityHeaders(Response.redirect(target.href, 302), 'page');
}

/** `authOpts` exists for tests (clock, email dispatch, OIDC fetch). */
export async function handle(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  authOpts?: PqAuthRouteOptions,
): Promise<Response> {
  const url = new URL(request.url);

  const tlsMode = env.PQ_TLS_MODE === 'enforce' ? 'enforce' : 'observe';
  const tls = checkPqEdgeTls(request, { mode: tlsMode });
  if (!tls.allowed && tls.response) {
    return withSecurityHeaders(tls.response, 'api');
  }

  // Non-secret deployment readiness probe for Colympus desktop setup (LG-3).
  if (url.pathname === '/health') {
    return withSecurityHeaders(healthResponse(request, buildWebHealthPayload(env)), 'api');
  }

  // The front door's static files, before any identity check (public.ts holds the exact list).
  if (isPublicPath(url.pathname)) return servePublic(request, env, url.pathname);

  // Self-hosted post-quantum authentication endpoints (/api/auth/* and /logout).
  if (isAuthRoute(url.pathname)) {
    const isHandoff = url.pathname === '/api/auth/mcp-handoff';
    const raw = await handleAuthRoute(request, env, ctx, url, authOpts);
    const isHtml = (raw.headers.get('Content-Type') ?? '').includes('text/html');
    const kind = url.pathname === '/logout' || (isHandoff && isHtml) ? 'page' : 'api';
    const response = withSecurityHeaders(raw, kind);
    if (url.pathname === '/logout' || (isHandoff && response.status === 403 && isHtml)) {
      response.headers.set('Referrer-Policy', 'same-origin');
    } else if (isHandoff && response.status === 200) {
      response.headers.set('Referrer-Policy', 'strict-origin');
    }
    return response;
  }

  // The laptop's sync endpoints accept only scoped sync bearer tokens (routes/sync.ts), never person cookies.
  if (syncEnabled(env) && isSyncPath(url.pathname)) {
    return withSecurityHeaders(await handleSync(request, env, url, await verifySyncToken(request, env)), 'api');
  }

  const now = authOpts?.now?.() ?? new Date();
  const auth = await verifyRoomIdentity(request, env, now);
  if (auth.status === 'unauthenticated') {
    if ((request.method === 'GET' || request.method === 'HEAD') && !isApiOrAssetPath(url.pathname)) {
      return loginRedirect(url);
    }
    return withSecurityHeaders(errorJson('unauthorized', 401), 'api');
  }

  if (auth.status === 'not_invited') {
    return isApiOrAssetPath(url.pathname)
      ? withSecurityHeaders(errorJson('forbidden', 403), 'api')
      : denied(env);
  }

  // /security/ is reachable by any authenticated, invited session (including pre-MFA sessions) so users can enroll
  // or verify a passkey/TOTP factor. It loads standalone /security/* assets and never touches /_astro/ or room data.
  if (isSecurityPage(url.pathname)) {
    if (auth.identity.principal === null) {
      const invited =
        (await findMember(env.DB, auth.identity.email)) ??
        (roomsEnabled(env) ? await findRoomGuest(env.DB, auth.identity.email, now) : null);
      if (!invited) return denied(env);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const refused = errorJson('method_not_allowed', 405);
      refused.headers.set('Allow', 'GET, HEAD');
      return withSecurityHeaders(refused, 'api');
    }
    if (url.pathname === '/security') {
      return withSecurityHeaders(Response.redirect(new URL('/security/', url.origin).href, 301), 'page');
    }
    return withSecurityHeaders(await env.ASSETS.fetch(request), 'page');
  }

  // REQUIRE_MFA (mfa.ts): before any room lookup or sign-in record, so a pre-MFA session reaches nothing else.
  if (auth.status === 'mfa_required') {
    return isApiOrAssetPath(url.pathname)
      ? withSecurityHeaders(errorJson('mfa_required', 403), 'api')
      : secondStepNeeded(env);
  }

  const { identity } = auth;
  const member =
    identity.principal?.kind === 'member'
      ? identity.principal.member
      : identity.principal === null
        ? await findMember(env.DB, identity.email)
        : null;
  if (!member) {
    // Deal and matter rooms (rooms.ts): with ROOMS_ENABLED, someone invited to a room reaches that room's guest routes
    // and nothing else. Off, or with no active invitation, they are refused exactly like a stranger.
    const guest =
      identity.principal?.kind === 'guest'
        ? identity.principal.guest
        : identity.principal === null && roomsEnabled(env)
          ? await findRoomGuest(env.DB, identity.email, now)
          : null;
    if (!guest) {
      return isApiOrAssetPath(url.pathname)
        ? withSecurityHeaders(errorJson('forbidden', 403), 'api')
        : denied(env);
    }
    trackSignIn(env, ctx, identity, request);
    return handleGuest(request, env, ctx, url, guest, now);
  }
  // A member's first request in a new session emails the owner (after the response; see signins.ts).
  trackSignIn(env, ctx, identity, request);

  if (isWrite(request.method) && !isSameOriginWrite(request)) {
    return withSecurityHeaders(errorJson('forbidden', 403), 'api');
  }
  // A3 (notice-gate.ts): until this member ticks the current full notice, only /notice/ and sign-out answer.
  const notice = await noticeGate(request, env, url, member);
  if (notice) return notice;

  const match = matchRoute(roomRoutes(env), request.method, url.pathname);
  if (match.kind === 'found') {
    const response = await match.route.handler({
      request,
      env,
      ctx,
      url,
      member,
      params: match.params,
      sessionExpiresAt: identity.sessionExpiresAt,
    });
    return withSecurityHeaders(response, 'api');
  }
  if (match.kind === 'wrong-method') {
    const response = errorJson('method_not_allowed', 405);
    response.headers.set('Allow', match.allow.join(', '));
    return withSecurityHeaders(response, 'api');
  }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/')) {
    return withSecurityHeaders(errorJson('not_found', 404), 'api');
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return withSecurityHeaders(errorJson('method_not_allowed', 405), 'api');
  }
  const moved = redirectFor(url);
  if (moved) return withSecurityHeaders(Response.redirect(new URL(moved, url).href, 301), 'page');
  return withSecurityHeaders(await servePage(request, env, url, member), 'page');
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      return await handle(request, env, ctx);
    } catch (error) {
      // Log the error type only: messages can carry filenames or document text.
      console.error('unhandled', error instanceof Error ? error.name : typeof error);
      return withSecurityHeaders(errorJson('internal_error', 500), 'api');
    }
  },
} satisfies ExportedHandler<Env>;
