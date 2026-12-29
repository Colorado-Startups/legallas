// SPDX-License-Identifier: Apache-2.0
// Invite-only post-quantum authentication core for Legallas rooms, backed by
// @colorado-startups/post-quantum-encrypted-logins (v0.2.0).
//
// Additive foundation (PQ-Auth-1): keeps existing routes unchanged until PQ-Auth-2 and PQ-Auth-3
// swap the web and MCP gates. Pure Web Standards: zero node:* imports.
import {
  enforcePostQuantumTls,
  type EdgeTlsEnforcementResult,
  type EnforceEdgeTlsOptions,
  type MlDsa65VerifyKey,
} from '@colorado-startups/post-quantum-encrypted-logins/core';
import {
  readCookie,
  revokeAllMemberSessions,
  sha256Hex,
  type D1LikeDatabase,
} from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import {
  createMlDsa65KeyEntryFromSeed,
  issueVerifiedMemberAssertionV2,
  verifyVerifiedMemberAssertion,
  type VerifyAssertionResult,
} from '@colorado-startups/post-quantum-encrypted-logins/federation';
import { findMember } from './auth.ts';
import { normalizeEmail } from './email.ts';
import type { Env, Member } from './env.ts';
import { mfaRequired } from './mfa.ts';
import { findRoomGuest, roomsEnabled, type RoomGuest } from './rooms.ts';

/** Default host-only session cookie name used by @colorado-startups/post-quantum-encrypted-logins. */
export const PQ_SESSION_COOKIE = 'cs_session';
/** Default key identifier for ML-DSA-65 MCP handoff assertions. */
export const DEFAULT_PQ_SIGNING_KID = 'dsa-v2-primary';
/** Strict maximum TTL (seconds) for single-RP-ID room-to-MCP handoff assertions. */
export const MCP_HANDOFF_TTL_SECONDS = 60;
/** Assertion scope present only when the issuing session proved a strong second factor. */
export const MFA_VERIFIED_SCOPE = 'mfa:verified';
/** Assertion scope prefix binding a handoff assertion to the issuing room session's token_hash prefix. */
export const SESSION_ID_SCOPE_PREFIX = 'sid:';
/** Number of lowercase hex characters (192 bits) from `member_sessions.token_hash` embedded in `sid:`. */
export const SESSION_ID_PREFIX_LEN = 48;
const SESSION_HASH_HEX = /^[0-9a-f]{64}$/;
/** The only paths on `legallas-mcp` that require a room-to-MCP handoff assertion. */
export const MCP_GATED_PATHS: ReadonlySet<string> = new Set(['/authorize', '/connections', '/admin/clients']);
const MAX_MCP_RETURN_TO_LENGTH = 2048;
/** Strong authentication factor methods recorded per session in member_sessions. */
export type SessionMfaMethod = 'passkey' | 'totp' | 'recovery_code';
const SESSION_MFA_METHODS: ReadonlySet<string> = new Set<SessionMfaMethod>(['passkey', 'totp', 'recovery_code']);

/** Runtime bindings needed by the invite-only PQ auth core. */
export interface PqAuthEnv extends Pick<Env, 'DB' | 'ROOMS_ENABLED' | 'REQUIRE_MFA'> {
  PQ_SIGNING_SEED_V2?: string;
  PQ_KEM_PRIVATE_SEED_V1?: string;
  PASSWORD_PEPPER?: string;
  PQ_SIGNING_KID?: string;
  PQ_KEM_KID?: string;
  PQ_TLS_MODE?: 'observe' | 'enforce';
}

/** Result of checking whether a normalized email is currently invited to the room. */
export type AuthorizedPrincipal =
  | { kind: 'member'; email: string; member: Member }
  | { kind: 'guest'; email: string; guest: RoomGuest };

/** Verified room identity loaded from a host-only PQ session cookie. */
export interface PqSessionIdentity {
  memberId: string;
  email: string;
  emailVerified: boolean;
  /** SHA-256 hex digest of the active `cs_session` cookie (never the raw cookie). */
  sessionTokenHash: string;
  sessionCreatedAt: string;
  sessionExpiresAt: string;
  /** Per-session strong factor proved during authentication (null when email/password-only). */
  sessionMfaMethod: SessionMfaMethod | null;
  mfaVerifiedAt: string | null;
  principal: AuthorizedPrincipal;
}

interface SessionRow {
  member_id: string;
  email: string;
  email_verified_at: string | null;
  session_created_at: string;
  session_expires_at: string;
  session_mfa_method: string | null;
  mfa_verified_at: string | null;
}

/**
 * Invite-only authorization check: `members` first, then (only while ROOMS_ENABLED="1") active
 * `room_members` invitations. Returns null for strangers, invalid emails, revoked/expired guests.
 */
export async function isAuthorizedEmail(
  db: D1Database,
  rawEmail: string,
  roomsFlag: string | undefined,
  now: Date = new Date(),
): Promise<AuthorizedPrincipal | null> {
  const email = normalizeEmail(rawEmail);
  if (!email) return null;
  const member = await findMember(db, email);
  if (member) return { kind: 'member', email, member };
  if (!roomsEnabled({ ROOMS_ENABLED: roomsFlag })) return null;
  const guest = await findRoomGuest(db, email, now);
  return guest ? { kind: 'guest', email, guest } : null;
}

/** Discriminated result of inspecting a host-only `cs_session` cookie against D1 and invite-only tables. */
export type PqSessionInspection =
  | { status: 'unauthenticated' }
  | { status: 'not_invited'; memberId: string; email: string }
  | { status: 'mfa_required'; session: PqSessionIdentity }
  | { status: 'authenticated'; session: PqSessionIdentity };

/**
 * Inspects the host-only `cs_session` cookie against D1 and re-checks invite-only membership on
 * every request, distinguishing unauthenticated, signed-in non-invited, pre-MFA, and full sessions.
 */
export async function inspectRoomPqSession(
  request: Request,
  env: Pick<PqAuthEnv, 'DB' | 'ROOMS_ENABLED' | 'REQUIRE_MFA'>,
  now: Date = new Date(),
): Promise<PqSessionInspection> {
  const rawToken = readCookie(request, PQ_SESSION_COOKIE);
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) return { status: 'unauthenticated' };
  const tokenHash = await sha256Hex(rawToken);
  const nowIso = now.toISOString();
  const row = await env.DB.prepare(
    `SELECT
       s.member_id AS member_id,
       m.email AS email,
       m.email_verified_at AS email_verified_at,
       s.created_at AS session_created_at,
       s.expires_at AS session_expires_at,
       s.session_mfa_method AS session_mfa_method,
       s.mfa_verified_at AS mfa_verified_at
     FROM member_sessions s
     INNER JOIN community_members m ON m.id = s.member_id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2`,
  )
    .bind(tokenHash, nowIso)
    .first<SessionRow>();
  if (!row || !row.email_verified_at) return { status: 'unauthenticated' };

  const normalized = normalizeEmail(row.email);
  if (!normalized) return { status: 'unauthenticated' };
  const principal = await isAuthorizedEmail(env.DB, normalized, env.ROOMS_ENABLED, now);
  if (!principal) return { status: 'not_invited', memberId: row.member_id, email: normalized };

  const sessionMfaMethod =
    row.session_mfa_method && SESSION_MFA_METHODS.has(row.session_mfa_method)
      ? (row.session_mfa_method as SessionMfaMethod)
      : null;
  const mfaVerifiedAt = sessionMfaMethod && row.mfa_verified_at ? row.mfa_verified_at : null;
  const session: PqSessionIdentity = {
    memberId: row.member_id,
    email: principal.email,
    emailVerified: true,
    sessionTokenHash: tokenHash,
    sessionCreatedAt: row.session_created_at,
    sessionExpiresAt: row.session_expires_at,
    sessionMfaMethod,
    mfaVerifiedAt,
    principal,
  };
  if (mfaRequired(env) && (!sessionMfaMethod || !mfaVerifiedAt)) {
    return { status: 'mfa_required', session };
  }
  return { status: 'authenticated', session };
}

/**
 * Reads and verifies the host-only `cs_session` cookie against D1, re-checking invite-only
 * membership on every request. Fails closed when missing, expired, unverified, or not invited.
 * When `mfaRequired(env)` is true (`REQUIRE_MFA="1"`), requires per-session strong-factor proof
 * (`session_mfa_method` and `mfa_verified_at` set on this session row), not mere account enrollment.
 */
export async function verifyRoomPqSession(
  request: Request,
  env: Pick<PqAuthEnv, 'DB' | 'ROOMS_ENABLED' | 'REQUIRE_MFA'>,
  now: Date = new Date(),
): Promise<PqSessionIdentity | null> {
  const inspected = await inspectRoomPqSession(request, env, now);
  return inspected.status === 'authenticated' ? inspected.session : null;
}

/**
 * Ensures an invited email has a `community_members` row for magic-link or OIDC first sign-in.
 * Returns null immediately for strangers or revoked/expired guests without writing to D1.
 */
export async function ensureInvitedCommunityMember(
  db: D1Database,
  rawEmail: string,
  roomsFlag: string | undefined,
  now: Date = new Date(),
): Promise<{ id: string; email: string; displayName: string | null; principal: AuthorizedPrincipal } | null> {
  const principal = await isAuthorizedEmail(db, rawEmail, roomsFlag, now);
  if (!principal) return null;
  const existing = await db
    .prepare('SELECT id, email, display_name FROM community_members WHERE email = ?1')
    .bind(principal.email)
    .first<{ id: string; email: string; display_name: string | null }>();
  if (existing) {
    return { id: existing.id, email: existing.email, displayName: existing.display_name, principal };
  }
  const nowIso = now.toISOString();
  const displayName = principal.kind === 'member' ? principal.member.name : null;
  const id = crypto.randomUUID();
  await db
    .prepare(
      'INSERT INTO community_members (id, email, display_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT (email) DO NOTHING',
    )
    .bind(id, principal.email, displayName, nowIso)
    .run();
  const row = await db
    .prepare('SELECT id, email, display_name FROM community_members WHERE email = ?1')
    .bind(principal.email)
    .first<{ id: string; email: string; display_name: string | null }>();
  return row ? { id: row.id, email: row.email, displayName: row.display_name, principal } : null;
}

/**
 * Records per-session strong-factor proof on `member_sessions` and ensures `email_verified_at` is set
 * on the owning `community_members` row.
 */
export async function stampSessionMfa(
  db: D1Database,
  sessionTokenHash: string,
  method: SessionMfaMethod,
  now: Date = new Date(),
): Promise<boolean> {
  const nowIso = now.toISOString();
  const res = await db
    .prepare('UPDATE member_sessions SET session_mfa_method = ?1, mfa_verified_at = ?2 WHERE token_hash = ?3')
    .bind(method, nowIso, sessionTokenHash)
    .run();
  if ((res.meta.changes ?? 0) === 0) return false;
  await db
    .prepare(
      'UPDATE community_members SET email_verified_at = COALESCE(email_verified_at, ?1), updated_at = ?1 WHERE id = (SELECT member_id FROM member_sessions WHERE token_hash = ?2)',
    )
    .bind(nowIso, sessionTokenHash)
    .run();
  return true;
}

/** Input for issuing a short-lived ML-DSA-65 room-to-MCP handoff assertion. */
export interface McpHandoffParams {
  memberId: string;
  email: string;
  issuer: string;
  audience: string;
  displayName?: string;
  /** True when the issuing session proved a strong second factor (passkey, TOTP, or recovery code). */
  mfaVerified?: boolean;
  /** SHA-256 hex digest of the issuing room session cookie, bound via `sid:` scope prefix. */
  sessionTokenHash?: string;
  nowSeconds?: number;
  ttlSeconds?: number;
}

/**
 * Validates a relative `return_to` path targeting a gated `legallas-mcp` endpoint.
 * Rejects absolute URLs, protocol-relative URLs, backslashes, control chars, oversized strings,
 * and paths outside `MCP_GATED_PATHS`. Drops any fragment.
 */
export function sanitizeMcpReturnTo(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_MCP_RETURN_TO_LENGTH) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed, 'https://mcp.invalid');
    if (parsed.origin !== 'https://mcp.invalid') return null;
    if (!MCP_GATED_PATHS.has(parsed.pathname)) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

/**
 * Issues a short-lived (<= 60s) ML-DSA-65 (`v2`) assertion proving a verified room session so
 * `legallas-mcp` can complete `/authorize` using public keys only (never holding the signing seed).
 */
export async function issueMcpHandoffAssertion(
  params: McpHandoffParams,
  env: Pick<PqAuthEnv, 'PQ_SIGNING_SEED_V2' | 'PQ_SIGNING_KID'>,
): Promise<string> {
  const seed = env.PQ_SIGNING_SEED_V2?.trim();
  if (!seed) throw new Error('PQ_SIGNING_SEED_V2 is not configured');
  const email = normalizeEmail(params.email);
  if (!email) throw new Error('Invalid email for MCP handoff assertion');
  const ttlSeconds = params.ttlSeconds ?? MCP_HANDOFF_TTL_SECONDS;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MCP_HANDOFF_TTL_SECONDS) {
    throw new Error(`ttlSeconds must be an integer between 1 and ${MCP_HANDOFF_TTL_SECONDS}`);
  }
  const kid = env.PQ_SIGNING_KID?.trim() || DEFAULT_PQ_SIGNING_KID;
  const active = await createMlDsa65KeyEntryFromSeed(kid, seed);
  const scopes: string[] = ['mcp:authorize'];
  if (params.mfaVerified) scopes.push(MFA_VERIFIED_SCOPE);
  if (params.sessionTokenHash !== undefined) {
    if (!SESSION_HASH_HEX.test(params.sessionTokenHash)) {
      throw new Error('Invalid sessionTokenHash for MCP handoff assertion');
    }
    scopes.push(`${SESSION_ID_SCOPE_PREFIX}${params.sessionTokenHash.slice(0, SESSION_ID_PREFIX_LEN)}`);
  }
  return issueVerifiedMemberAssertionV2(
    {
      sub: params.memberId,
      iss: params.issuer,
      aud: params.audience,
      emailVerified: true,
      email,
      ...(params.displayName ? { displayName: params.displayName } : {}),
      scopes,
    },
    { kid: active.kid, privateKey: active.privateKey },
    {
      ttlSeconds,
      ...(params.nowSeconds !== undefined ? { nowSeconds: params.nowSeconds } : {}),
    },
  );
}

/**
 * Verifies a room-to-MCP ML-DSA-65 (`v2`) handoff assertion using public verification keys only
 * (supports zero-downtime key rotation), enforcing issuer, audience, normalized email, scope,
 * `allowV1: false`, and a 60-second lifetime cap.
 */
export async function verifyMcpHandoffAssertion(
  token: string,
  publicKeys: readonly MlDsa65VerifyKey[],
  expected: { issuer: string; audience: string; nowSeconds?: number },
): Promise<VerifyAssertionResult> {
  if (publicKeys.length === 0) {
    return { ok: false, code: 'UNKNOWN_KID', message: 'No ML-DSA-65 verification keys configured' };
  }
  const verified = await verifyVerifiedMemberAssertion(
    token,
    { mlDsa65Keys: publicKeys },
    {
      expectedIss: expected.issuer,
      expectedAud: expected.audience,
      expectedScopes: ['mcp:authorize'],
      requireEmailVerified: true,
      allowV1: false,
      maxLifetimeSeconds: MCP_HANDOFF_TTL_SECONDS,
      ...(expected.nowSeconds !== undefined ? { nowSeconds: expected.nowSeconds } : {}),
    },
  );
  if (!verified.ok) return verified;
  const email = normalizeEmail(verified.claims.email);
  if (!email) {
    return { ok: false, code: 'INVALID_CLAIMS', message: 'Assertion email claim is missing or invalid' };
  }
  return { ...verified, claims: { ...verified.claims, email } };
}

/**
 * Immediately revokes all active PQ sessions, unconsumed login tokens, and unconsumed WebAuthn
 * challenges for the normalized email. Returns counts deleted for operator CLI audit logging.
 */
export async function revokeMemberPqSessions(
  db: D1Database,
  rawEmail: string,
): Promise<{ sessionsDeleted: number; tokensDeleted: number; challengesDeleted: number }> {
  const email = normalizeEmail(rawEmail);
  if (!email) return { sessionsDeleted: 0, tokensDeleted: 0, challengesDeleted: 0 };
  const row = await db
    .prepare('SELECT id FROM community_members WHERE email = ?1')
    .bind(email)
    .first<{ id: string }>();
  if (!row) return { sessionsDeleted: 0, tokensDeleted: 0, challengesDeleted: 0 };
  const sessionsDeleted = await revokeAllMemberSessions(db as unknown as D1LikeDatabase, row.id);
  const [tokensRes, challengesRes] = await Promise.all([
    db.prepare('DELETE FROM member_auth_tokens WHERE member_id = ?1 AND consumed_at IS NULL').bind(row.id).run(),
    db.prepare('DELETE FROM member_webauthn_challenges WHERE member_id = ?1 AND consumed_at IS NULL').bind(row.id).run(),
  ]);
  return {
    sessionsDeleted,
    tokensDeleted: tokensRes.meta.changes ?? 0,
    challengesDeleted: challengesRes.meta.changes ?? 0,
  };
}

/** Inspects or enforces hybrid post-quantum edge TLS (`X25519MLKEM768`) on incoming requests. */
export function checkPqEdgeTls(
  request: Request | { cf?: { tlsClientKeyExchangeGroup?: string; tlsVersion?: string; tlsCipher?: string } },
  options?: EnforceEdgeTlsOptions,
): EdgeTlsEnforcementResult {
  return enforcePostQuantumTls(request, options);
}
