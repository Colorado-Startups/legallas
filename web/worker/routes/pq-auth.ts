// SPDX-License-Identifier: Apache-2.0
// Self-hosted post-quantum authentication HTTP routes for legallas-web (PQ-Auth-2).
// Backed by @colorado-startups/post-quantum-encrypted-logins (v0.2.0):
//   - GET  /api/auth/status
//   - POST /api/auth/magic-link/request
//   - POST /api/auth/magic-link/verify
//   - POST /api/auth/passkey/authenticate/options
//   - POST /api/auth/passkey/authenticate/verify
//   - GET  /api/auth/passkey/list
//   - POST /api/auth/passkey/register/options
//   - POST /api/auth/passkey/register/verify
//   - DELETE /api/auth/passkey/:credentialId
//   - POST /api/auth/totp/enroll
//   - POST /api/auth/totp/confirm
//   - POST /api/auth/totp/verify
//   - POST /api/auth/totp/recovery-codes/rotate
//   - DELETE /api/auth/totp
//   - GET  /api/auth/oauth/providers
//   - GET  /api/auth/oauth/:provider/start
//   - GET|POST /api/auth/oauth/:provider/callback
//   - GET  /api/auth/oauth/identities
//   - POST /api/auth/oauth/unlink
//   - POST /api/auth/logout
//   - GET  /logout
//
// Invite-only: /api/auth/join is intentionally never mounted, and every sign-in path re-checks
// `members` (and active `room_members` when ROOMS_ENABLED="1"). Magic-link email delivery uses
// Resend via fetch() and never calls env.EMAIL.send (reserved exclusively for worker/signins.ts).
import {
  buildClearSessionCookieHeaders,
  buildRateLimitKey,
  buildSessionCookieHeaders,
  checkSameOriginCsrf,
  createMemoryRateLimiter,
  isRateLimited,
  isValidEmail,
  jsonResponse,
  jsonWithCookies,
  MAX_AUTH_JSON_BYTES,
  readBodyCapped,
  readCookie,
  readJsonBodyCapped,
  requestMagicLink,
  revokeMemberSession,
  SESSION_TTL_SECONDS,
  sha256Hex,
  verifyAuthTokenAndCreateSession,
  type AuthEmailDispatch,
  type D1AuthEnv,
} from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import {
  constantTimeEqual,
  deriveMlKem768PublicKey,
  importMlKem768PrivateKey,
  type DualVerifyKeyring,
  type MlDsa65SigningKey,
} from '@colorado-startups/post-quantum-encrypted-logins/core';
import {
  createFederationSigningKeyring,
  createMlDsa65KeyEntryFromSeed,
  toDualVerifyKeyring,
} from '@colorado-startups/post-quantum-encrypted-logins/federation';
import {
  createOAuthHandlers,
  exchangeCodeAndFetchProfile,
  getOAuthSigningSecret,
  getProviderCredentials,
  isOAuthProviderId,
  isProviderConfigured,
  listConfiguredProviders,
  listMemberOAuthIdentities,
  OAUTH_STATE_COOKIE,
  resolveOAuthCallbackIdentity,
  sanitizeReturnPath,
  unlinkOAuthIdentity,
  verifyHmacStateToken,
  type FetchLike,
  type OAuthEnv,
  type OAuthIntent,
  type OAuthProviderId,
} from '@colorado-startups/post-quantum-encrypted-logins/oauth';
import {
  countRemainingRecoveryCodes,
  createTotpHandlers,
} from '@colorado-startups/post-quantum-encrypted-logins/totp';
import {
  createWebAuthnHandlers,
  listMemberPasskeys,
} from '@colorado-startups/post-quantum-encrypted-logins/webauthn';
import { normalizeEmail } from '../email.ts';
import type { Env } from '../env.ts';
import { roomMark } from '../extensions.ts';
import { errorJson } from '../http.ts';
import { mfaRequired } from '../mfa.ts';
import {
  checkPqEdgeTls,
  DEFAULT_PQ_SIGNING_KID,
  ensureInvitedCommunityMember,
  inspectRoomPqSession,
  isAuthorizedEmail,
  issueMcpHandoffAssertion,
  MCP_HANDOFF_TTL_SECONDS,
  PQ_SESSION_COOKIE,
  sanitizeMcpReturnTo,
  stampSessionMfa,
  type SessionMfaMethod,
} from '../pq-auth.ts';
import { roomNamesOf } from '../room-names.ts';
import { alertFrom, mcpHost, roomHost } from '../room-settings.ts';

const ROOM_ORIGIN = `https://${roomHost}`;
const MCP_ORIGIN = `https://${mcpHost}`;

const LOGGED_IN_COOKIE = 'cs_logged_in';
const DEFAULT_KEM_KID = 'kem-v1-primary';
const MAGIC_LINK_TTL_SECONDS = 600;
const APPLE_ORIGIN = 'https://appleid.apple.com';
const NEUTRAL_MAGIC_MESSAGE = 'If this email is invited to this room, a sign-in link has been sent.';
const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface PqAuthRouteOptions {
  /** Clock override for tests. */
  now?: () => Date;
  /** Email delivery hook for tests (bypasses Resend fetch). */
  onSendAuthEmail?: (dispatch: AuthEmailDispatch, loginUrl: string) => Promise<void> | void;
  /** Fetch override for OIDC token/userinfo calls in tests. */
  fetchImpl?: FetchLike;
}

interface OAuthStatePayload {
  v: 1;
  provider: OAuthProviderId;
  state: string;
  codeVerifier: string;
  nonce: string;
  intent: OAuthIntent;
  aiClient: string | null;
  linkMemberId: string | null;
  next: string | null;
  exp: number;
}

/** True for `/logout` and any path under `/api/auth/`. */
export function isAuthRoute(pathname: string): boolean {
  return pathname === '/logout' || pathname.startsWith('/api/auth/');
}

export { EMAIL_DELIVERY_CONTRACT, OAUTH_ENV_CONTRACT, PQ_SECRET_SCHEMA } from '../setup-contract.ts';

const defaultRateLimiter = createMemoryRateLimiter({ limit: 30, windowMs: 60_000 });

function asAuthEnv(env: Env): D1AuthEnv {
  const base = env as unknown as D1AuthEnv;
  return base.AUTH_RATE_LIMIT ? base : { ...base, AUTH_RATE_LIMIT: defaultRateLimiter };
}

function asOAuthEnv(env: Env): OAuthEnv {
  const base = env as unknown as OAuthEnv;
  return base.AUTH_RATE_LIMIT ? base : { ...base, AUTH_RATE_LIMIT: defaultRateLimiter };
}

function cookieOpts(url: URL) {
  return {
    sessionCookieName: PQ_SESSION_COOKIE,
    loggedInCookieName: LOGGED_IN_COOKIE,
    maxAgeSeconds: SESSION_TTL_SECONDS,
    secure: url.protocol === 'https:',
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function methodNotAllowed(allow: readonly string[]): Response {
  const res = errorJson('method_not_allowed', 405);
  res.headers.set('Allow', allow.join(', '));
  return res;
}

function extractSessionCookieFromHeaders(headers: Headers): string | null {
  const setCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('Set-Cookie') ? [headers.get('Set-Cookie')!] : []);
  const prefix = `${PQ_SESSION_COOKIE}=`;
  for (const header of setCookies) {
    const first = header.split(';', 1)[0]?.trim() ?? '';
    if (first.startsWith(prefix)) {
      const value = first.slice(prefix.length);
      if (value.length >= 16 && value.length <= 256) return value;
    }
  }
  return null;
}

function redirect(location: string, status: 302 | 303 = 303, cookies: readonly string[] = []): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status, headers });
}

function clearOAuthStateCookie(provider: OAuthProviderId, secureCookies: boolean): string {
  const sameSite = provider === 'apple' ? 'None' : 'Lax';
  const secureFlag = secureCookies || sameSite === 'None' ? '; Secure' : '';
  return `${OAUTH_STATE_COOKIE}=; Path=/api/auth/oauth/; HttpOnly${secureFlag}; SameSite=${sameSite}; Max-Age=0`;
}

async function sendMagicLinkViaResend(
  env: Env,
  dispatch: AuthEmailDispatch,
  loginUrl: string,
): Promise<void> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) return;
  const from = env.AUTH_EMAIL_FROM?.trim() || alertFrom;
  const instanceName = roomNamesOf(env).instanceName;
  const subject = `${instanceName}: your sign-in link`;
  const text = [
    `Use this link to sign in to ${instanceName}:`,
    '',
    loginUrl,
    '',
    'This link works once and expires in 10 minutes.',
    'If you did not request this link, you can ignore this email.',
  ].join('\n');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [dispatch.email], subject, text }),
  });
  if (!response.ok) {
    console.error(JSON.stringify({ event: 'auth.magic_link_failed', status: response.status }));
  }
}

async function loadStepUpKeys(
  env: Env,
): Promise<{ signingKey?: MlDsa65SigningKey; verifyKeyring?: DualVerifyKeyring }> {
  const seed = env.PQ_SIGNING_SEED_V2?.trim();
  if (!seed) return {};
  const kid = env.PQ_SIGNING_KID?.trim() || DEFAULT_PQ_SIGNING_KID;
  const active = await createMlDsa65KeyEntryFromSeed(kid, seed);
  const federationKeyring = createFederationSigningKeyring({ active });
  return {
    signingKey: { kid, privateKey: active.privateKey },
    verifyKeyring: toDualVerifyKeyring(federationKeyring),
  };
}

function buildWebAuthn(
  env: Env,
  url: URL,
  now: () => Date,
  stepUp: { signingKey?: MlDsa65SigningKey; verifyKeyring?: DualVerifyKeyring },
  allowFreshSessionForStepUp = false,
) {
  return createWebAuthnHandlers({
    rpId: url.hostname,
    rpName: roomNamesOf(env).instanceName,
    expectedOrigin: url.origin,
    routePrefix: '/api/auth/passkey',
    sessionCookieName: PQ_SESSION_COOKIE,
    loggedInCookieName: LOGGED_IN_COOKIE,
    secureCookies: url.protocol === 'https:',
    allowFreshSessionForStepUp,
    allowEmailMagicLinkFallback: !mfaRequired(env),
    allowTotpAsFallback: true,
    ...(stepUp.signingKey ? { stepUpSigningKey: stepUp.signingKey } : {}),
    ...(stepUp.verifyKeyring ? { stepUpVerifyKeyring: stepUp.verifyKeyring } : {}),
    now,
  });
}

async function buildTotp(
  env: Env,
  now: () => Date,
  stepUp: { signingKey?: MlDsa65SigningKey; verifyKeyring?: DualVerifyKeyring },
  allowFreshSessionForStepUp = false,
) {
  const seed = env.PQ_KEM_PRIVATE_SEED_V1?.trim();
  if (!seed) return null;
  const kid = env.PQ_KEM_KID?.trim() || DEFAULT_KEM_KID;
  const privateKey = await importMlKem768PrivateKey(seed, { format: 'raw-seed', extractable: false });
  const publicKey = await deriveMlKem768PublicKey(privateKey);
  return createTotpHandlers({
    issuer: roomNamesOf(env).instanceName,
    recipient: { kid, publicKey },
    keyring: [{ kid, privateKey }],
    routePrefix: '/api/auth/totp',
    sessionCookieName: PQ_SESSION_COOKIE,
    enforceLastFactorGuard: true,
    allowFreshSessionForStepUp,
    allowPasskeyAsFallback: true,
    allowEmailMagicLinkFallback: !mfaRequired(env),
    ...(stepUp.signingKey ? { stepUpSigningKey: stepUp.signingKey } : {}),
    ...(stepUp.verifyKeyring ? { stepUpVerifyKeyring: stepUp.verifyKeyring } : {}),
    now,
  });
}

async function hasEnrolledStrongFactor(env: Env, memberId: string): Promise<boolean> {
  const [passkeys, totpRow] = await Promise.all([
    listMemberPasskeys(asAuthEnv(env).DB, memberId),
    env.DB.prepare('SELECT 1 AS found FROM member_totp_factors WHERE member_id = ?1 AND verified_at IS NOT NULL')
      .bind(memberId)
      .first<{ found: number }>(),
  ]);
  return passkeys.length > 0 || Boolean(totpRow);
}

function configuredOidcIds(env: Env): OAuthProviderId[] {
  const map = listConfiguredProviders(asOAuthEnv(env));
  return (Object.keys(map) as OAuthProviderId[]).filter((id) => map[id]);
}

async function guardAuthMutation(request: Request, env: Env, keySuffix: string): Promise<Response | null> {
  if (!checkSameOriginCsrf(request)) return jsonResponse({ error: 'forbidden' }, 403);
  const limited = await isRateLimited(
    asAuthEnv(env).AUTH_RATE_LIMIT,
    buildRateLimitKey(request, keySuffix),
    { failClosed: false },
  );
  if (limited) return jsonResponse({ error: 'rate-limit' }, 429, { 'Retry-After': '60' });
  return null;
}

async function requireInvitedSession(request: Request, env: Env, now: Date) {
  const inspected = await inspectRoomPqSession(request, env, now);
  if (inspected.status === 'unauthenticated') {
    return { ok: false as const, response: jsonResponse({ error: 'unauthorized' }, 401) };
  }
  if (inspected.status === 'not_invited') {
    return { ok: false as const, response: jsonResponse({ error: 'not_invited' }, 403) };
  }
  return { ok: true as const, session: inspected.session, mfaSatisfied: inspected.status === 'authenticated' };
}

function logoutConfirmPage(env: Pick<Env, 'INSTANCE_NAME'>): Response {
  const body =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><meta name="color-scheme" content="light">' +
    '<link rel="icon" href="/welcome/favicon.svg" type="image/svg+xml">' +
    `<link rel="stylesheet" href="/welcome/door.css"><title>${escapeHtml(roomNamesOf(env).instanceName)}</title></head>` +
    `<body><main class="door door-compact">${roomMark()(false)}` +
    '<h1 class="door-title door-title-small">Sign out</h1>' +
    '<p class="door-lede">End your session in this browser.</p>' +
    '<hr class="door-rule">' +
    '<form method="post" action="/api/auth/logout"><button class="door-button" type="submit">Sign out</button></form>' +
    '<p class="door-help"><a href="/">Return to the room</a></p>' +
    '</main></body></html>';
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': 'same-origin',
    },
  });
}

async function handleStatus(request: Request, env: Env, now: Date): Promise<Response> {
  const tls = checkPqEdgeTls(request, { mode: 'observe' });
  const required = mfaRequired(env);
  const base = {
    mfa_required: required,
    totp_configured: Boolean(env.PQ_KEM_PRIVATE_SEED_V1?.trim()),
    magic_link_configured: Boolean(env.RESEND_API_KEY?.trim()),
    oidc_providers: configuredOidcIds(env),
    pq_tls: {
      is_post_quantum: tls.inspection.isPostQuantum,
      key_exchange_group: tls.inspection.keyExchangeGroup,
    },
  };
  const inspected = await inspectRoomPqSession(request, env, now);
  if (inspected.status === 'unauthenticated') {
    return jsonResponse({ authenticated: false, mfa_satisfied: false, ...base }, 200);
  }
  if (inspected.status === 'not_invited') {
    return jsonResponse(
      { authenticated: true, invited: false, email: inspected.email, mfa_satisfied: false, ...base },
      200,
    );
  }
  const { session } = inspected;
  const authDb = asAuthEnv(env).DB;
  const [passkeys, totpRow, remainingRecovery] = await Promise.all([
    listMemberPasskeys(authDb, session.memberId),
    env.DB.prepare('SELECT verified_at FROM member_totp_factors WHERE member_id = ?1')
      .bind(session.memberId)
      .first<{ verified_at: string | null }>(),
    countRemainingRecoveryCodes(authDb, session.memberId),
  ]);
  const role = session.principal.kind === 'member' ? session.principal.member.role : 'guest';
  return jsonResponse(
    {
      authenticated: true,
      invited: true,
      email: session.email,
      role,
      mfa_satisfied: inspected.status === 'authenticated',
      session_mfa_method: session.sessionMfaMethod,
      mfa_verified_at: session.mfaVerifiedAt,
      passkey_count: passkeys.length,
      totp_enrolled: Boolean(totpRow?.verified_at),
      totp_pending: Boolean(totpRow && !totpRow.verified_at),
      remaining_recovery_codes: remainingRecovery,
      ...base,
    },
    200,
  );
}

async function handleMagicLinkRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  now: Date,
  opts: PqAuthRouteOptions,
): Promise<Response> {
  const blocked = await guardAuthMutation(request, env, '/api/auth/magic-link/request');
  if (blocked) return blocked;
  const body = await readJsonBodyCapped(request, MAX_AUTH_JSON_BYTES);
  if (!body.ok || !isPlainObject(body.data)) return jsonResponse({ error: 'invalid' }, 400);
  const rawEmail = body.data.email;
  if (typeof rawEmail !== 'string' || rawEmail.length > 254) return jsonResponse({ error: 'invalid' }, 400);
  const email = normalizeEmail(rawEmail);
  if (!email || !isValidEmail(email)) return jsonResponse({ error: 'invalid' }, 400);
  const safeNext = sanitizeReturnPath(typeof body.data.next === 'string' ? body.data.next : null);

  if (!opts.onSendAuthEmail && !env.RESEND_API_KEY?.trim()) {
    return jsonResponse({ error: 'email_unavailable' }, 503);
  }

  const ensured = await ensureInvitedCommunityMember(env.DB, email, env.ROOMS_ENABLED, now);
  if (ensured) {
    const issued = await requestMagicLink(asAuthEnv(env).DB, ensured.email, {
      now,
      tokenTtlSeconds: MAGIC_LINK_TTL_SECONDS,
    });
    if (issued.issued) {
      const nextParam = safeNext && safeNext !== '/' ? `&next=${encodeURIComponent(safeNext)}` : '';
      const loginUrl = `${url.origin}/login/?token=${encodeURIComponent(issued.token)}${nextParam}`;
      const dispatch: AuthEmailDispatch = {
        purpose: 'magic_login',
        email: issued.email,
        memberId: issued.memberId,
        displayName: issued.displayName,
        token: issued.token,
        expiresAt: issued.expiresAt,
      };
      const sendPromise = Promise.resolve()
        .then(() =>
          opts.onSendAuthEmail
            ? opts.onSendAuthEmail(dispatch, loginUrl)
            : sendMagicLinkViaResend(env, dispatch, loginUrl),
        )
        .catch(() => console.error('magic_link_dispatch_failed'));
      if (typeof ctx.waitUntil === 'function') ctx.waitUntil(sendPromise);
      else await sendPromise;
    }
  }
  return jsonResponse({ ok: true, message: NEUTRAL_MAGIC_MESSAGE }, 202);
}

async function handleMagicLinkVerify(
  request: Request,
  env: Env,
  url: URL,
  now: Date,
): Promise<Response> {
  const blocked = await guardAuthMutation(request, env, '/api/auth/magic-link/verify');
  if (blocked) return blocked;
  const body = await readJsonBodyCapped(request, MAX_AUTH_JSON_BYTES);
  if (!body.ok || !isPlainObject(body.data)) return jsonResponse({ error: 'invalid' }, 400);
  const token = body.data.token;
  if (typeof token !== 'string' || token.length < 16 || token.length > 256) {
    return jsonResponse({ error: 'invalid' }, 400);
  }

  const verified = await verifyAuthTokenAndCreateSession(asAuthEnv(env).DB, token, {
    purpose: 'magic_login',
    now,
    sessionTtlSeconds: SESSION_TTL_SECONDS,
  });
  if (!verified.ok) return jsonResponse({ error: verified.code }, 400);

  const principal = await isAuthorizedEmail(env.DB, verified.member.email, env.ROOMS_ENABLED, now);
  if (!principal) {
    const tokenHash = await sha256Hex(verified.sessionToken);
    await revokeMemberSession(asAuthEnv(env).DB, tokenHash);
    return jsonWithCookies(
      { error: 'not_invited' },
      403,
      buildClearSessionCookieHeaders(cookieOpts(url)),
    );
  }

  const required = mfaRequired(env);
  return jsonWithCookies(
    {
      ok: true,
      email: principal.email,
      mfa_required: required,
      mfa_satisfied: !required,
    },
    200,
    buildSessionCookieHeaders(verified.sessionToken, cookieOpts(url)),
  );
}

async function handleOAuthCallback(
  provider: OAuthProviderId,
  request: Request,
  env: Env,
  url: URL,
  now: Date,
  opts: PqAuthRouteOptions,
): Promise<Response> {
  const secureCookies = url.protocol === 'https:';
  const clearState = clearOAuthStateCookie(provider, secureCookies);
  const oauthEnv = asOAuthEnv(env);
  const signingSecret = getOAuthSigningSecret(oauthEnv);
  const creds = getProviderCredentials(provider, oauthEnv);
  if (!signingSecret || !creds || !isProviderConfigured(provider, oauthEnv)) {
    return redirect(`/login/?oauth_error=provider_unavailable&provider=${encodeURIComponent(provider)}`, 303, [clearState]);
  }

  const statePayload = await verifyHmacStateToken<OAuthStatePayload>(
    signingSecret,
    readCookie(request, OAUTH_STATE_COOKIE),
  );
  const nowSec = Math.floor(now.getTime() / 1000);
  const stateValid =
    statePayload !== null &&
    statePayload.v === 1 &&
    statePayload.provider === provider &&
    typeof statePayload.state === 'string' &&
    typeof statePayload.codeVerifier === 'string' &&
    typeof statePayload.nonce === 'string' &&
    typeof statePayload.exp === 'number' &&
    statePayload.exp > nowSec;
  const intent: OAuthIntent = stateValid ? statePayload.intent : 'login';
  const safeNext = stateValid ? sanitizeReturnPath(statePayload.next) : null;
  const errBase = intent === 'link' ? '/security/' : '/login/';
  const errRedirect = (code: string) => {
    const params = new URLSearchParams({ oauth_error: code, provider });
    if (intent !== 'link' && safeNext) params.set('next', safeNext);
    return redirect(`${errBase}?${params.toString()}`, 303, [clearState]);
  };

  let code: string | null = null;
  let state: string | null = null;
  let oauthError: string | null = null;
  let appleUser: string | null = null;
  if (request.method === 'POST') {
    if (provider !== 'apple') return errRedirect('state_invalid');
    const origin = request.headers.get('Origin')?.trim();
    if (origin && origin !== APPLE_ORIGIN) return errRedirect('state_invalid');
    const bytes = await readBodyCapped(request, MAX_AUTH_JSON_BYTES);
    if (!bytes) return errRedirect('state_invalid');
    const form = new URLSearchParams(textDecoder.decode(bytes));
    code = form.get('code');
    state = form.get('state');
    oauthError = form.get('error');
    appleUser = form.get('user');
  } else if (request.method === 'GET') {
    code = url.searchParams.get('code');
    state = url.searchParams.get('state');
    oauthError = url.searchParams.get('error');
  } else {
    return methodNotAllowed(provider === 'apple' ? ['GET', 'POST'] : ['GET']);
  }

  if (oauthError) return errRedirect('access_denied');
  if (
    !stateValid ||
    !state ||
    !code ||
    !constantTimeEqual(textEncoder.encode(statePayload.state), textEncoder.encode(state))
  ) {
    return errRedirect('state_invalid');
  }

  let profile;
  try {
    profile = await exchangeCodeAndFetchProfile(provider, creds, {
      code,
      redirectUri: `${url.origin}/api/auth/oauth/${provider}/callback`,
      codeVerifier: statePayload.codeVerifier,
      nonce: statePayload.nonce,
      appleUserJson: appleUser,
      now,
      fetchImpl: opts.fetchImpl,
    });
  } catch {
    return errRedirect('exchange_failed');
  }

  if (!profile.email || !profile.emailVerified) {
    return errRedirect('email_unverified');
  }
  const authorized = await isAuthorizedEmail(env.DB, profile.email, env.ROOMS_ENABLED, now);
  if (!authorized) {
    return errRedirect('not_invited');
  }
  if (intent === 'link') {
    if (provider === 'apple' && request.method === 'POST') {
      // Apple form_post omits SameSite=Lax cs_session cookies; verify via the SameSite=None HMAC-signed state payload
      // and confirm the initiating member still has at least one live session in D1.
      if (!statePayload.linkMemberId) return errRedirect('session_required');
      const [linkRow, activeSession] = await Promise.all([
        env.DB.prepare('SELECT email FROM community_members WHERE id = ?1')
          .bind(statePayload.linkMemberId)
          .first<{ email: string }>(),
        env.DB.prepare('SELECT 1 AS live FROM member_sessions WHERE member_id = ?1 AND expires_at > ?2 LIMIT 1')
          .bind(statePayload.linkMemberId, now.toISOString())
          .first<{ live: number }>(),
      ]);
      if (!linkRow || !activeSession) return errRedirect('session_required');
      const linkAuth = await isAuthorizedEmail(env.DB, linkRow.email, env.ROOMS_ENABLED, now);
      if (!linkAuth) return errRedirect('not_invited');
      if (authorized.email !== linkAuth.email) return errRedirect('already_linked');
    } else {
      const current = await inspectRoomPqSession(request, env, now);
      if (
        (current.status !== 'authenticated' && current.status !== 'mfa_required') ||
        current.session.memberId !== statePayload.linkMemberId
      ) {
        return errRedirect('session_required');
      }
      if (authorized.email !== current.session.email) {
        return errRedirect('already_linked');
      }
    }
  } else {
    // Verified OIDC login for an invited email clears any unverified passwordless row left by a pending magic-link request.
    const existing = await env.DB.prepare(
      'SELECT id, email_verified_at, password_hash FROM community_members WHERE email = ?1',
    )
      .bind(authorized.email)
      .first<{ id: string; email_verified_at: string | null; password_hash: string | null }>();
    if (existing && existing.email_verified_at === null && existing.password_hash === null) {
      const nowIso = now.toISOString();
      await env.DB.batch([
        env.DB.prepare(
          'UPDATE community_members SET email_verified_at = ?1, updated_at = ?1 WHERE id = ?2 AND email_verified_at IS NULL AND password_hash IS NULL',
        ).bind(nowIso, existing.id),
        env.DB.prepare(
          "UPDATE member_auth_tokens SET consumed_at = ?1 WHERE member_id = ?2 AND purpose = 'magic_login' AND consumed_at IS NULL",
        ).bind(nowIso, existing.id),
      ]);
    }
  }

  const resolved = await resolveOAuthCallbackIdentity(oauthEnv.DB, {
    profile: { ...profile, email: authorized.email },
    intent,
    linkMemberId: statePayload.linkMemberId,
    aiClientId: statePayload.aiClient,
    consentVersion: 'v1',
    sessionTtlSeconds: SESSION_TTL_SECONDS,
    now,
  });
  if (resolved.outcome === 'error') return errRedirect(resolved.code);
  if (resolved.outcome === 'linked') {
    return redirect(`/security/?linked=${encodeURIComponent(provider)}`, 303, [clearState]);
  }
  if (resolved.outcome === 'authenticated') {
    const target = mfaRequired(env)
      ? `/login/?mfa=required${safeNext ? `&next=${encodeURIComponent(safeNext)}` : ''}`
      : (safeNext ?? '/');
    return redirect(target, 303, [
      clearState,
      ...buildSessionCookieHeaders(resolved.sessionToken, cookieOpts(url)),
    ]);
  }
  return errRedirect('email_unverified');
}

async function handleMcpHandoff(
  request: Request,
  env: Env,
  url: URL,
  now: Date,
): Promise<Response> {
  const safeReturnTo = sanitizeMcpReturnTo(url.searchParams.get('return_to'));
  if (!safeReturnTo) return errorJson('invalid_return_to', 400);
  const nextPath = `/api/auth/mcp-handoff?return_to=${encodeURIComponent(safeReturnTo)}`;
  const inspected = await inspectRoomPqSession(request, env, now);
  if (inspected.status === 'unauthenticated') {
    return redirect(`/login/?next=${encodeURIComponent(nextPath)}`, 302);
  }
  if (inspected.status === 'not_invited') {
    const body =
      '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<meta name="robots" content="noindex"><meta name="color-scheme" content="light">' +
      '<link rel="icon" href="/welcome/favicon.svg" type="image/svg+xml">' +
      `<link rel="stylesheet" href="/welcome/door.css"><title>${escapeHtml(roomNamesOf(env).instanceName)}</title></head>` +
      `<body><main class="door door-compact">${roomMark()(false)}` +
      '<h1 class="door-title door-title-small">This room is private.</h1>' +
      '<p class="door-lede">If you were invited, ask the person who invited you ' +
      'to add the email address you signed in with.</p>' +
      '<hr class="door-rule"><form method="post" action="/api/auth/logout">' +
      '<button class="door-button" type="submit">Sign out</button></form></main></body></html>';
    return new Response(body, {
      status: 403,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'same-origin',
      },
    });
  }
  if (inspected.status === 'mfa_required') {
    return redirect(`/login/?mfa=required&next=${encodeURIComponent(nextPath)}`, 302);
  }
  if (!env.PQ_SIGNING_SEED_V2?.trim()) {
    return jsonResponse({ error: 'mcp_handoff_unavailable' }, 503);
  }
  const { session } = inspected;
  const assertion = await issueMcpHandoffAssertion(
    {
      memberId: session.memberId,
      email: session.email,
      issuer: ROOM_ORIGIN,
      audience: MCP_ORIGIN,
      mfaVerified: session.sessionMfaMethod !== null && session.mfaVerifiedAt !== null,
      sessionTokenHash: session.sessionTokenHash,
      nowSeconds: Math.floor(now.getTime() / 1000),
      ttlSeconds: MCP_HANDOFF_TTL_SECONDS,
    },
    env,
  );
  const action = `${MCP_ORIGIN}/handoff`;
  const body =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><meta name="color-scheme" content="light">' +
    '<link rel="icon" href="/welcome/favicon.svg" type="image/svg+xml">' +
    `<link rel="stylesheet" href="/welcome/door.css"><title>${escapeHtml(roomNamesOf(env).instanceName)}</title></head>` +
    `<body><main class="door door-compact">${roomMark()(false)}` +
    '<h1 class="door-title door-title-small">Continuing to AI connection.</h1>' +
    `<form method="post" action="${escapeHtml(action)}" data-mcp-handoff>` +
    `<input type="hidden" name="assertion" value="${escapeHtml(assertion)}">` +
    `<input type="hidden" name="return_to" value="${escapeHtml(safeReturnTo)}">` +
    '<button class="door-button" type="submit">Continue to AI connection</button>' +
    '</form>' +
    '<script src="/login/handoff.js" defer></script>' +
    '</main></body></html>';
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'self'; img-src 'self'; script-src 'self'; form-action ${MCP_ORIGIN}; frame-ancestors 'none'; base-uri 'none'`,
      'Referrer-Policy': 'strict-origin',
    },
  });
}

async function handleLogout(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed(['POST']);
  const blocked = await guardAuthMutation(request, env, '/api/auth/logout');
  if (blocked) return blocked;
  const rawToken = readCookie(request, PQ_SESSION_COOKIE);
  if (rawToken && rawToken.length >= 16 && rawToken.length <= 256) {
    const tokenHash = await sha256Hex(rawToken);
    await revokeMemberSession(asAuthEnv(env).DB, tokenHash);
  }
  const cleared = buildClearSessionCookieHeaders(cookieOpts(url));
  const accept = request.headers.get('Accept') ?? '';
  const contentType = request.headers.get('Content-Type') ?? '';
  if (accept.includes('text/html') && !contentType.includes('application/json')) {
    return redirect('/login/', 303, cleared);
  }
  return jsonWithCookies({ ok: true }, 200, cleared);
}

/** Dispatches `/logout` and `/api/auth/*` endpoints. */
export async function handleAuthRoute(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  opts: PqAuthRouteOptions = {},
): Promise<Response> {
  const now = opts.now ?? (() => new Date());
  const path = url.pathname;
  const authEnv = asAuthEnv(env);

  if (path === '/logout') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    return logoutConfirmPage(env);
  }

  if (path === '/api/auth/mcp-handoff') {
    if (request.method !== 'GET') return methodNotAllowed(['GET']);
    return handleMcpHandoff(request, env, url, now());
  }

  if (path === '/api/auth/status') {
    if (request.method !== 'GET') return methodNotAllowed(['GET']);
    return handleStatus(request, env, now());
  }

  if (path === '/api/auth/logout') {
    return handleLogout(request, env, url);
  }

  if (path === '/api/auth/magic-link/request') {
    if (request.method !== 'POST') return methodNotAllowed(['POST']);
    return handleMagicLinkRequest(request, env, ctx, url, now(), opts);
  }
  if (path === '/api/auth/magic-link/verify') {
    if (request.method !== 'POST') return methodNotAllowed(['POST']);
    return handleMagicLinkVerify(request, env, url, now());
  }

  // WebAuthn L3 Passkeys
  if (path.startsWith('/api/auth/passkey/')) {
    const stepUp = await loadStepUpKeys(env);
    const webauthn = buildWebAuthn(env, url, now, stepUp);
    if (path === '/api/auth/passkey/authenticate/options') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      return webauthn.handleAuthenticateOptions(request, authEnv);
    }
    if (path === '/api/auth/passkey/authenticate/verify') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      const rawBody = await request.clone().json().catch(() => null);
      const verifyCurrentSession = isPlainObject(rawBody) && rawBody.verify_current_session === true;
      const res = await webauthn.handleAuthenticateVerify(request, authEnv);
      if (res.status !== 200) return res;
      const body = (await res.clone().json()) as { member?: { email?: string } };
      const rawSession = extractSessionCookieFromHeaders(res.headers);
      const email = normalizeEmail(body.member?.email ?? '');
      const principal = email ? await isAuthorizedEmail(env.DB, email, env.ROOMS_ENABLED, now()) : null;
      if (!principal || !rawSession) {
        if (rawSession) {
          await revokeMemberSession(authEnv.DB, await sha256Hex(rawSession));
        }
        return jsonWithCookies(
          { error: 'not_invited' },
          403,
          buildClearSessionCookieHeaders(cookieOpts(url)),
        );
      }
      if (verifyCurrentSession) {
        const current = await inspectRoomPqSession(request, env, now());
        if (
          (current.status === 'authenticated' || current.status === 'mfa_required') &&
          current.session.email !== principal.email
        ) {
          await revokeMemberSession(authEnv.DB, await sha256Hex(rawSession));
          return jsonResponse({ error: 'account_mismatch' }, 403);
        }
      }
      const tokenHash = await sha256Hex(rawSession);
      const ts = now();
      await stampSessionMfa(env.DB, tokenHash, 'passkey', ts);
      const outHeaders = new Headers(res.headers);
      outHeaders.delete('Content-Length');
      return new Response(
        JSON.stringify({
          ...body,
          mfa_required: mfaRequired(env),
          mfa_satisfied: true,
          session_mfa_method: 'passkey' as SessionMfaMethod,
          mfa_verified_at: ts.toISOString(),
        }),
        { status: 200, headers: outHeaders },
      );
    }
    const auth = await requireInvitedSession(request, env, now());
    if (!auth.ok) return auth.response;
    if (path === '/api/auth/passkey/list') {
      if (request.method !== 'GET') return methodNotAllowed(['GET']);
      return webauthn.handleListPasskeys(request, authEnv);
    }
    const hasFactor = await hasEnrolledStrongFactor(env, auth.session.memberId);
    if ((!auth.session.sessionMfaMethod || !auth.session.mfaVerifiedAt) && hasFactor) {
      return jsonResponse({ error: 'mfa_required' }, 403);
    }
    if (path === '/api/auth/passkey/register/options') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      return webauthn.handleRegisterOptions(request, authEnv);
    }
    if (path === '/api/auth/passkey/register/verify') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      return webauthn.handleRegisterVerify(request, authEnv);
    }
    const deleteMatch = /^\/api\/auth\/passkey\/([^/]+)$/.exec(path);
    if (deleteMatch) {
      if (request.method !== 'DELETE') return methodNotAllowed(['DELETE']);
      let credentialId: string;
      try {
        credentialId = decodeURIComponent(deleteMatch[1]!);
      } catch {
        return jsonResponse({ error: 'invalid' }, 400);
      }
      // Deleting a passkey always requires real step-up proof, never a fresh magic-link session.
      const strictWebAuthn = buildWebAuthn(env, url, now, stepUp, false);
      return strictWebAuthn.handleDeletePasskey(request, authEnv, credentialId);
    }
    return errorJson('not_found', 404);
  }

  // ML-KEM-768 Encrypted TOTP MFA + Recovery Codes
  if (path === '/api/auth/totp' || path.startsWith('/api/auth/totp/')) {
    const auth = await requireInvitedSession(request, env, now());
    if (!auth.ok) return auth.response;
    const stepUp = await loadStepUpKeys(env);
    const hasFactor = await hasEnrolledStrongFactor(env, auth.session.memberId);
    const isVerify = path === '/api/auth/totp/verify';
    if (!isVerify && mfaRequired(env) && !auth.mfaSatisfied && hasFactor) {
      return jsonResponse({ error: 'mfa_required' }, 403);
    }
    const isDestructive = path === '/api/auth/totp/recovery-codes/rotate' || path === '/api/auth/totp';
    const totp = await buildTotp(env, now, stepUp, !hasFactor && !isDestructive);
    if (!totp) return jsonResponse({ error: 'totp_unavailable' }, 503);
    if (path === '/api/auth/totp/enroll') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      return totp.handleEnroll(request, authEnv);
    }
    if (path === '/api/auth/totp/confirm') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      return totp.handleConfirm(request, authEnv);
    }
    if (path === '/api/auth/totp/verify') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      const res = await totp.handleVerify(request, authEnv);
      if (res.status !== 200) return res;
      const rawSession = readCookie(request, PQ_SESSION_COOKIE);
      const body = (await res.clone().json()) as { method?: string };
      const method: SessionMfaMethod = body.method === 'recovery_code' ? 'recovery_code' : 'totp';
      const ts = now();
      if (rawSession && rawSession.length >= 16 && rawSession.length <= 256) {
        await stampSessionMfa(env.DB, await sha256Hex(rawSession), method, ts);
      }
      const outHeaders = new Headers(res.headers);
      outHeaders.delete('Content-Length');
      return new Response(
        JSON.stringify({
          ...body,
          mfa_required: mfaRequired(env),
          mfa_satisfied: true,
          session_mfa_method: method,
          mfa_verified_at: ts.toISOString(),
        }),
        { status: 200, headers: outHeaders },
      );
    }
    if (path === '/api/auth/totp/recovery-codes/rotate') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      return totp.handleRotateRecoveryCodes(request, authEnv);
    }
    if (path === '/api/auth/totp') {
      if (request.method !== 'DELETE') return methodNotAllowed(['DELETE']);
      return totp.handleDisable(request, authEnv);
    }
    return errorJson('not_found', 404);
  }

  // Optional OIDC providers
  if (path.startsWith('/api/auth/oauth/')) {
    const oauthEnv = asOAuthEnv(env);
    const oauth = createOAuthHandlers({
      routePrefix: '/api/auth/oauth',
      loginPath: '/login/',
      accountPath: '/security/',
      sessionCookieName: PQ_SESSION_COOKIE,
      loggedInCookieName: LOGGED_IN_COOKIE,
      secureCookies: url.protocol === 'https:',
      allowPasskeyAsFallback: true,
      allowEmailMagicLinkFallback: !mfaRequired(env),
      fetchImpl: opts.fetchImpl,
      now,
    });
    if (path === '/api/auth/oauth/providers') {
      if (request.method !== 'GET') return methodNotAllowed(['GET']);
      return jsonResponse({ providers: configuredOidcIds(env) }, 200, { 'Cache-Control': 'no-store' });
    }
    if (path === '/api/auth/oauth/identities') {
      if (request.method !== 'GET') return methodNotAllowed(['GET']);
      const auth = await requireInvitedSession(request, env, now());
      if (!auth.ok) return auth.response;
      const identities = await listMemberOAuthIdentities(oauthEnv.DB, auth.session.memberId);
      return jsonResponse({ identities }, 200);
    }
    if (path === '/api/auth/oauth/unlink') {
      if (request.method !== 'POST') return methodNotAllowed(['POST']);
      const blocked = await guardAuthMutation(request, env, '/api/auth/oauth/unlink');
      if (blocked) return blocked;
      const auth = await requireInvitedSession(request, env, now());
      if (!auth.ok) return auth.response;
      if (mfaRequired(env) && !auth.mfaSatisfied && (await hasEnrolledStrongFactor(env, auth.session.memberId))) {
        return jsonResponse({ error: 'mfa_required' }, 403);
      }
      const body = await readJsonBodyCapped(request, MAX_AUTH_JSON_BYTES);
      if (!body.ok || !isPlainObject(body.data) || typeof body.data.identity_id !== 'string') {
        return jsonResponse({ error: 'invalid' }, 400);
      }
      const verifiedTotp = await env.DB.prepare('SELECT 1 AS ok FROM member_totp_factors WHERE member_id = ?1 AND verified_at IS NOT NULL')
        .bind(auth.session.memberId)
        .first<{ ok: number }>();
      const allowEmailFallback =
        !mfaRequired(env) ||
        (Boolean(verifiedTotp) &&
          Boolean(env.PQ_KEM_PRIVATE_SEED_V1?.trim()) &&
          Boolean(env.RESEND_API_KEY?.trim()));
      const unlinked = await unlinkOAuthIdentity(oauthEnv.DB, auth.session.memberId, body.data.identity_id, {
        allowPasskeyAsFallback: true,
        allowEmailMagicLinkFallback: allowEmailFallback,
      });
      if (!unlinked.ok) {
        return jsonResponse({ error: unlinked.code }, unlinked.code === 'not_found' ? 404 : 409);
      }
      return jsonResponse({ ok: true, unlinked: unlinked.unlinked }, 200);
    }
    const startMatch = /^\/api\/auth\/oauth\/([a-z0-9_-]+)\/start$/.exec(path);
    if (startMatch) {
      if (request.method !== 'GET') return methodNotAllowed(['GET']);
      const provider = startMatch[1]!;
      if (!isOAuthProviderId(provider)) return errorJson('not_found', 404);
      return oauth.handleStart(provider, request, oauthEnv);
    }
    const cbMatch = /^\/api\/auth\/oauth\/([a-z0-9_-]+)\/callback$/.exec(path);
    if (cbMatch) {
      const provider = cbMatch[1]!;
      if (!isOAuthProviderId(provider)) return errorJson('not_found', 404);
      return handleOAuthCallback(provider, request, env, url, now(), opts);
    }
    return errorJson('not_found', 404);
  }

  return errorJson('not_found', 404);
}
