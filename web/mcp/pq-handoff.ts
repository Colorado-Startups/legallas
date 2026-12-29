// SPDX-License-Identifier: Apache-2.0
// Post-quantum room-to-MCP handoff verification for legallas-mcp (PQ-Auth-3).
// Verifies short-lived (<= 60s) ML-DSA-65 (`v2`) assertions issued by legallas-web using public
// verification keys only (never holding PQ_SIGNING_SEED_V2). Exchanges a POST /handoff assertion
// for a 10-minute host-only opaque cookie backed by OAUTH_KV and live D1 member_sessions re-checks.
// Pure Web Standards: zero jose imports, zero node:* imports.
import {
  importMlDsa65PublicKey,
  type MlDsa65VerifyKey,
} from '@colorado-startups/post-quantum-encrypted-logins/core';
import {
  readCookie,
  sha256Hex,
} from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import {
  importKeyringFromJwks,
} from '@colorado-startups/post-quantum-encrypted-logins/federation';
import { findMember, LOCAL_HOSTS } from '../worker/auth.ts';
import { normalizeEmail } from '../worker/email.ts';
import { mfaRequired } from '../worker/mfa.ts';
import {
  MFA_VERIFIED_SCOPE,
  sanitizeMcpReturnTo,
  SESSION_ID_PREFIX_LEN,
  SESSION_ID_SCOPE_PREFIX,
  verifyMcpHandoffAssertion,
} from '../worker/pq-auth.ts';
import { findAiGuest } from '../worker/rooms.ts';
import { STORED_NAME } from '../worker/stored-name.ts';
import { MCP_ORIGIN, ROOM_ORIGIN, type McpEnv } from './contract.ts';
import { htmlResponse, renderMessage } from './pages/index.ts';

/** Host-only opaque cookie storing the verified room-to-MCP handoff session key. */
export const MCP_AUTH_COOKIE = `__Host-${STORED_NAME}-mcp-auth`;
/** Lifetime (seconds) of the exchanged MCP handoff session cookie. */
export const MCP_HANDOFF_SESSION_TTL_SECONDS = 600;
/** Minimum remaining cookie lifetime (seconds) required on gated GET before triggering a silent re-handoff. */
export const MCP_HANDOFF_GET_MIN_REMAINING_SECONDS = 300;
/** KV prefix for exchanged MCP handoff session records (value keyed by SHA-256 hex of cookie). */
export const HANDOFF_SESSION_PREFIX = `${STORED_NAME}-mcp-auth:`;

const HANDOFF_JTI_TTL_SECONDS = 120;
const MAX_HANDOFF_BODY_BYTES = 16_384;
const KID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const JTI_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const SESSION_PREFIX_PATTERN = new RegExp(`^[0-9a-f]{${SESSION_ID_PREFIX_LEN}}$`);
const COOKIE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_KEY_CACHE_ENTRIES = 4;

const parsedKeyCache = new Map<string, readonly MlDsa65VerifyKey[]>();

export interface McpHandoffIdentity {
  email: string;
  memberId: string | null;
  secondFactor: boolean | null;
}

export type McpIdentityResolution =
  | { kind: 'authenticated'; identity: McpHandoffIdentity }
  | { kind: 'redirect'; location: string; clearCookie?: boolean }
  | { kind: 'refused'; code: string; clearCookie?: boolean };

interface StoredHandoffSession {
  email: string;
  memberId: string;
  sessionPrefix: string;
  secondFactor: boolean;
  expiresAt: number;
}

interface LiveSessionMfaRow {
  session_mfa_method: string | null;
  mfa_verified_at: string | null;
}

function randomCookieToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Set-Cookie header that clears `MCP_AUTH_COOKIE`. */
export function clearMcpAuthCookieHeader(): string {
  return `${MCP_AUTH_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function mcpAuthCookieHeader(token: string): string {
  return `${MCP_AUTH_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${MCP_HANDOFF_SESSION_TTL_SECONDS}`;
}

function cacheKeys(raw: string, keys: readonly MlDsa65VerifyKey[]): readonly MlDsa65VerifyKey[] {
  if (parsedKeyCache.size >= MAX_KEY_CACHE_ENTRIES) {
    const oldest = parsedKeyCache.keys().next().value;
    if (oldest !== undefined) parsedKeyCache.delete(oldest);
  }
  parsedKeyCache.set(raw, keys);
  return keys;
}

/**
 * Parses `PQ_VERIFY_KEYS_V2` as either a JWKS JSON object (`{"keys":[...]}`) or comma-separated
 * `kid:base64urlPublicKey` entries. Fails closed (`[]`) on empty or malformed input.
 */
export async function parseMcpVerifyKeys(raw: string | undefined): Promise<readonly MlDsa65VerifyKey[]> {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return [];
  const cached = parsedKeyCache.get(trimmed);
  if (cached) return cached;

  try {
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed) as unknown;
      const keyring = await importKeyringFromJwks(parsed);
      return keyring.mlDsa65Keys.length > 0 ? cacheKeys(trimmed, keyring.mlDsa65Keys) : [];
    }
    const entries = trimmed.split(',').map((part) => part.trim()).filter(Boolean);
    if (entries.length === 0) return [];
    const keys: MlDsa65VerifyKey[] = [];
    for (const entry of entries) {
      const colon = entry.indexOf(':');
      if (colon <= 0 || colon === entry.length - 1 || entry.indexOf(':', colon + 1) !== -1) return [];
      const kid = entry.slice(0, colon);
      const pub = entry.slice(colon + 1);
      if (!KID_PATTERN.test(kid)) return [];
      const publicKey = await importMlDsa65PublicKey(pub);
      keys.push({ kid, publicKey });
    }
    return cacheKeys(trimmed, keys);
  } catch {
    return [];
  }
}

async function resolveVerifyKeys(
  env: Pick<McpEnv, 'PQ_VERIFY_KEYS_V2'>,
  override?: readonly MlDsa65VerifyKey[],
): Promise<readonly MlDsa65VerifyKey[]> {
  if (override !== undefined) return override;
  return parseMcpVerifyKeys(env.PQ_VERIFY_KEYS_V2);
}

async function readLiveSessionMfa(
  db: D1Database,
  memberId: string,
  sessionPrefix: string,
  nowIso: string,
): Promise<{ active: boolean; hasMfa: boolean }> {
  const row = await db
    .prepare(
      'SELECT session_mfa_method, mfa_verified_at FROM member_sessions WHERE member_id = ?1 AND substr(token_hash, 1, 48) = ?2 AND expires_at > ?3 LIMIT 1',
    )
    .bind(memberId, sessionPrefix, nowIso)
    .first<LiveSessionMfaRow>();
  if (!row) return { active: false, hasMfa: false };
  return { active: true, hasMfa: Boolean(row.session_mfa_method) && Boolean(row.mfa_verified_at) };
}

function extractSessionPrefix(scopes: readonly string[] | undefined): string | null {
  if (!scopes) return null;
  for (const scope of scopes) {
    if (scope.startsWith(SESSION_ID_SCOPE_PREFIX)) {
      const value = scope.slice(SESSION_ID_SCOPE_PREFIX.length);
      return SESSION_PREFIX_PATTERN.test(value) ? value : null;
    }
  }
  return null;
}

function isStoredHandoffSession(value: unknown): value is StoredHandoffSession {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.email === 'string' &&
    typeof record.memberId === 'string' &&
    record.memberId.length > 0 &&
    typeof record.sessionPrefix === 'string' &&
    SESSION_PREFIX_PATTERN.test(record.sessionPrefix) &&
    typeof record.secondFactor === 'boolean' &&
    typeof record.expiresAt === 'number' &&
    Number.isFinite(record.expiresAt)
  );
}

function roomHandoffRedirect(request: Request): string | null {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  const safeReturnTo = sanitizeMcpReturnTo(`${url.pathname}${url.search}`);
  if (!safeReturnTo) return null;
  return `${ROOM_ORIGIN}/api/auth/mcp-handoff?return_to=${encodeURIComponent(safeReturnTo)}`;
}

function handoffMessage(status: number, title: string, message: string, links?: readonly { href: string; label: string }[]): Response {
  return htmlResponse(renderMessage({ title, message, status, ...(links ? { links } : {}) }), status);
}

/**
 * Resolves the caller identity for gated `legallas-mcp` routes (`/authorize`, `/connections`,
 * `/admin/clients`). Accepts localhost dev identity or `MCP_AUTH_COOKIE` exchanged via
 * `POST /handoff` and re-checked against OAUTH_KV and a live D1 `member_sessions` row.
 * Direct assertion headers are never accepted on gated routes (prevents `jti` replay and
 * live-session revocation bypass).
 */
export async function resolveMcpIdentity(
  request: Request,
  env: Pick<McpEnv, 'DB' | 'OAUTH_KV' | 'PQ_VERIFY_KEYS_V2' | 'ALLOW_DEV_IDENTITY' | 'DEV_IDENTITY_EMAIL'>,
  opts: { verifyKeys?: readonly MlDsa65VerifyKey[]; now?: Date } = {},
): Promise<McpIdentityResolution> {
  const url = new URL(request.url);
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();

  if (env.ALLOW_DEV_IDENTITY === '1' && LOCAL_HOSTS.has(url.hostname)) {
    const email = normalizeEmail(env.DEV_IDENTITY_EMAIL);
    if (!email) return { kind: 'refused', code: 'DEV_IDENTITY_MISSING' };
    return { kind: 'authenticated', identity: { email, memberId: null, secondFactor: null } };
  }

  let clearCookie = false;
  const rawCookie = readCookie(request, MCP_AUTH_COOKIE);
  if (rawCookie !== null) {
    clearCookie = true;
    if (COOKIE_TOKEN_PATTERN.test(rawCookie)) {
      const hash = await sha256Hex(rawCookie);
      const rawSession = await env.OAUTH_KV.get(`${HANDOFF_SESSION_PREFIX}${hash}`);
      if (rawSession !== null) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(rawSession);
        } catch {
          parsed = null;
        }
        if (isStoredHandoffSession(parsed) && parsed.expiresAt > now.getTime()) {
          const nearExpiryGet =
            request.method === 'GET' &&
            parsed.expiresAt - now.getTime() < MCP_HANDOFF_GET_MIN_REMAINING_SECONDS * 1000;
          if (!nearExpiryGet) {
            const email = normalizeEmail(parsed.email);
            if (email) {
              const live = await readLiveSessionMfa(env.DB, parsed.memberId, parsed.sessionPrefix, nowIso);
              if (live.active) {
                return {
                  kind: 'authenticated',
                  identity: {
                    email,
                    memberId: parsed.memberId,
                    secondFactor: parsed.secondFactor && live.hasMfa,
                  },
                };
              }
            }
          }
        }
      }
    }
  }

  const verifyKeys = await resolveVerifyKeys(env, opts.verifyKeys);
  if (verifyKeys.length === 0) {
    return { kind: 'refused', code: 'NO_KEYS', ...(clearCookie ? { clearCookie: true } : {}) };
  }
  const location = roomHandoffRedirect(request);
  if (location) {
    return { kind: 'redirect', location, ...(clearCookie ? { clearCookie: true } : {}) };
  }
  return { kind: 'refused', code: 'UNAUTHENTICATED', ...(clearCookie ? { clearCookie: true } : {}) };
}

async function readBodyCapped(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

/**
 * `POST /handoff`: exchanges a single-use ML-DSA-65 room-to-MCP handoff assertion for a 10-minute
 * host-only opaque cookie (`MCP_AUTH_COOKIE`) and redirects to the validated `return_to` path.
 */
export async function handleHandoff(
  request: Request,
  env: McpEnv,
  opts: { verifyKeys?: readonly MlDsa65VerifyKey[]; now?: Date } = {},
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { allow: 'POST' } });
  }
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const allowedOrigin =
    env.ALLOW_DEV_IDENTITY === '1' && LOCAL_HOSTS.has(url.hostname)
      ? origin === url.origin || origin === ROOM_ORIGIN
      : origin === ROOM_ORIGIN;
  if (!allowedOrigin) {
    console.warn('mcp_handoff_refused', 'BAD_ORIGIN');
    return handoffMessage(403, 'Sign in first', 'Start again from your AI app.');
  }
  const rawBody = await readBodyCapped(request, MAX_HANDOFF_BODY_BYTES);
  if (rawBody === null) {
    return handoffMessage(413, 'Request too large', 'Start again from the counsel room.');
  }
  const form = new URLSearchParams(rawBody);
  const assertion = form.get('assertion') ?? '';
  const safeReturnTo = sanitizeMcpReturnTo(form.get('return_to'));
  if (!safeReturnTo) {
    return handoffMessage(400, 'Invalid destination', 'Start again from your AI app.');
  }

  const verifyKeys = await resolveVerifyKeys(env, opts.verifyKeys);
  const now = opts.now ?? new Date();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const nowIso = now.toISOString();

  const verified = await verifyMcpHandoffAssertion(assertion, verifyKeys, {
    issuer: ROOM_ORIGIN,
    audience: MCP_ORIGIN,
    nowSeconds,
  });
  if (!verified.ok) {
    console.warn('mcp_handoff_refused', verified.code);
    return handoffMessage(403, 'Sign in first', 'Your sign-in assertion could not be verified. Start again from your AI app.');
  }

  const jti = verified.claims.jti;
  if (!jti || !JTI_PATTERN.test(jti)) {
    console.warn('mcp_handoff_refused', 'MISSING_JTI');
    return handoffMessage(403, 'Sign in first', 'Your sign-in assertion could not be verified. Start again from your AI app.');
  }
  const sessionPrefix = extractSessionPrefix(verified.claims.scopes);
  if (!sessionPrefix) {
    console.warn('mcp_handoff_refused', 'MISSING_SID');
    return handoffMessage(403, 'Sign in first', 'Your sign-in assertion could not be verified. Start again from your AI app.');
  }
  const jtiExpiresAt = new Date(now.getTime() + HANDOFF_JTI_TTL_SECONDS * 1000).toISOString();
  const inserted = await env.DB.prepare(
    'INSERT INTO mcp_handoff_jtis (jti, expires_at) VALUES (?1, ?2) ON CONFLICT (jti) DO NOTHING',
  )
    .bind(jti, jtiExpiresAt)
    .run();
  if ((inserted.meta.changes ?? 0) !== 1) {
    console.warn('mcp_handoff_refused', 'REPLAY');
    return handoffMessage(403, 'Link already used', 'That sign-in handoff was already used. Start again from your AI app.');
  }

  const email = normalizeEmail(verified.claims.email);
  if (!email) {
    console.warn('mcp_handoff_refused', 'INVALID_CLAIMS');
    return handoffMessage(403, 'Sign in first', 'Your sign-in assertion could not be verified. Start again from your AI app.');
  }
  const memberId = verified.claims.sub;
  const live = await readLiveSessionMfa(env.DB, memberId, sessionPrefix, nowIso);
  if (!live.active) {
    console.warn('mcp_handoff_refused', 'SESSION_INACTIVE');
    return handoffMessage(403, 'Sign in first', 'Your counsel room session has ended. Sign in again from your AI app.');
  }

  const isAuthorize = safeReturnTo === '/authorize' || safeReturnTo.startsWith('/authorize?');
  const member = await findMember(env.DB, email);
  const guest = !member && isAuthorize ? await findAiGuest(env, email, now) : null;
  if (!member && !guest) {
    console.warn('mcp_handoff_refused', 'NOT_INVITED');
    return handoffMessage(403, 'No access', 'Your email address is not invited to this room.');
  }

  const claimedMfa = verified.claims.scopes?.includes(MFA_VERIFIED_SCOPE) === true;
  const secondFactor = claimedMfa && live.hasMfa;
  if (mfaRequired(env) && !secondFactor) {
    console.warn('mcp_access_refused', 'second_factor');
    return handoffMessage(
      403,
      'Add a second sign-in step',
      'The counsel room asks for a passkey, security key, authenticator app code, or recovery code as well as your email sign-in link. Open Security to add or verify a second step, or sign out and reconnect from your AI app.',
      [
        { href: `${ROOM_ORIGIN}/security/`, label: 'Open Security' },
        { href: `${ROOM_ORIGIN}/logout`, label: 'Sign out' },
      ],
    );
  }

  const rawCookieToken = randomCookieToken();
  const cookieHash = await sha256Hex(rawCookieToken);
  const record: StoredHandoffSession = {
    email,
    memberId,
    sessionPrefix,
    secondFactor,
    expiresAt: now.getTime() + MCP_HANDOFF_SESSION_TTL_SECONDS * 1000,
  };
  await env.OAUTH_KV.put(
    `${HANDOFF_SESSION_PREFIX}${cookieHash}`,
    JSON.stringify(record),
    { expirationTtl: MCP_HANDOFF_SESSION_TTL_SECONDS },
  );

  return new Response(null, {
    status: 303,
    headers: {
      location: safeReturnTo,
      'set-cookie': mcpAuthCookieHeader(rawCookieToken),
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}
