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
} from '@colorado-startups/post-quantum-encrypted-logins/core';
import {
  readCookie,
  revokeAllMemberSessions,
  sha256Hex,
  type D1LikeDatabase,
} from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import {
  createFederationSigningKeyring,
  createMlDsa65KeyEntryFromSeed,
  issueVerifiedMemberAssertionV2,
  toDualVerifyKeyring,
  verifyVerifiedMemberAssertion,
  type VerifyAssertionResult,
} from '@colorado-startups/post-quantum-encrypted-logins/federation';
import { findMember } from './auth.ts';
import { normalizeEmail } from './email.ts';
import type { Env, Member } from './env.ts';
import { findRoomGuest, roomsEnabled, type RoomGuest } from './rooms.ts';

/** Default host-only session cookie name used by @colorado-startups/post-quantum-encrypted-logins. */
export const PQ_SESSION_COOKIE = 'cs_session';
/** Default key identifier for ML-DSA-65 MCP handoff assertions. */
export const DEFAULT_PQ_SIGNING_KID = 'dsa-v2-primary';
/** Short TTL for single-RP-ID room-to-MCP handoff assertions. */
export const MCP_HANDOFF_TTL_SECONDS = 60;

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
  sessionCreatedAt: string;
  sessionExpiresAt: string;
  /** True when the account has an enrolled WebAuthn passkey or verified TOTP factor. */
  hasStrongFactor: boolean;
  principal: AuthorizedPrincipal;
}

interface SessionRow {
  member_id: string;
  email: string;
  email_verified_at: string | null;
  session_created_at: string;
  session_expires_at: string;
  has_passkey: number;
  has_totp: number;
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

/**
 * Reads and verifies the host-only `cs_session` cookie against D1, re-checking invite-only
 * membership on every request. Fails closed when missing, expired, unverified, or not invited.
 * When `REQUIRE_MFA="1"`, accounts without an enrolled passkey or verified TOTP factor return null.
 */
export async function verifyRoomPqSession(
  request: Request,
  env: Pick<PqAuthEnv, 'DB' | 'ROOMS_ENABLED' | 'REQUIRE_MFA'>,
  now: Date = new Date(),
): Promise<PqSessionIdentity | null> {
  const rawToken = readCookie(request, PQ_SESSION_COOKIE);
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) return null;
  const tokenHash = await sha256Hex(rawToken);
  const nowIso = now.toISOString();
  const row = await env.DB.prepare(
    `SELECT
       s.member_id AS member_id,
       m.email AS email,
       m.email_verified_at AS email_verified_at,
       s.created_at AS session_created_at,
       s.expires_at AS session_expires_at,
       EXISTS (SELECT 1 FROM member_passkeys p WHERE p.member_id = m.id) AS has_passkey,
       EXISTS (SELECT 1 FROM member_totp_factors t WHERE t.member_id = m.id AND t.verified_at IS NOT NULL) AS has_totp
     FROM member_sessions s
     INNER JOIN community_members m ON m.id = s.member_id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2`,
  )
    .bind(tokenHash, nowIso)
    .first<SessionRow>();
  if (!row || !row.email_verified_at) return null;

  const principal = await isAuthorizedEmail(env.DB, row.email, env.ROOMS_ENABLED, now);
  if (!principal) return null;

  const hasStrongFactor = Boolean(row.has_passkey) || Boolean(row.has_totp);
  if (env.REQUIRE_MFA === '1' && !hasStrongFactor) return null;

  return {
    memberId: row.member_id,
    email: principal.email,
    emailVerified: true,
    sessionCreatedAt: row.session_created_at,
    sessionExpiresAt: row.session_expires_at,
    hasStrongFactor,
    principal,
  };
}

/** Input for issuing a short-lived ML-DSA-65 room-to-MCP handoff assertion. */
export interface McpHandoffParams {
  memberId: string;
  email: string;
  issuer: string;
  audience: string;
  displayName?: string;
  nowSeconds?: number;
  ttlSeconds?: number;
}

/**
 * Issues a 60-second ML-DSA-65 (`v2`) assertion proving a verified room session so `legallas-mcp`
 * can complete `/authorize` without requiring a separate WebAuthn RP ID or Cloudflare Access.
 */
export async function issueMcpHandoffAssertion(
  params: McpHandoffParams,
  env: Pick<PqAuthEnv, 'PQ_SIGNING_SEED_V2' | 'PQ_SIGNING_KID'>,
): Promise<string> {
  const seed = env.PQ_SIGNING_SEED_V2?.trim();
  if (!seed) throw new Error('PQ_SIGNING_SEED_V2 is not configured');
  const kid = env.PQ_SIGNING_KID?.trim() || DEFAULT_PQ_SIGNING_KID;
  const active = await createMlDsa65KeyEntryFromSeed(kid, seed);
  return issueVerifiedMemberAssertionV2(
    {
      sub: params.memberId,
      iss: params.issuer,
      aud: params.audience,
      emailVerified: true,
      email: params.email,
      ...(params.displayName ? { displayName: params.displayName } : {}),
      scopes: ['mcp:authorize'],
    },
    { kid: active.kid, privateKey: active.privateKey },
    {
      ttlSeconds: params.ttlSeconds ?? MCP_HANDOFF_TTL_SECONDS,
      ...(params.nowSeconds !== undefined ? { nowSeconds: params.nowSeconds } : {}),
    },
  );
}

/**
 * Verifies a room-to-MCP ML-DSA-65 (`v2`) handoff assertion with strict issuer, audience,
 * verified-email, scope, and 60-second lifetime checks. Legacy v1 HMAC tokens are refused.
 */
export async function verifyMcpHandoffAssertion(
  token: string,
  env: Pick<PqAuthEnv, 'PQ_SIGNING_SEED_V2' | 'PQ_SIGNING_KID'>,
  expected: { issuer: string; audience: string; nowSeconds?: number },
): Promise<VerifyAssertionResult> {
  const seed = env.PQ_SIGNING_SEED_V2?.trim();
  if (!seed) return { ok: false, code: 'UNKNOWN_KID', message: 'PQ_SIGNING_SEED_V2 is not configured' };
  const kid = env.PQ_SIGNING_KID?.trim() || DEFAULT_PQ_SIGNING_KID;
  const active = await createMlDsa65KeyEntryFromSeed(kid, seed);
  const keyring = toDualVerifyKeyring(createFederationSigningKeyring({ active }));
  return verifyVerifiedMemberAssertion(token, keyring, {
    expectedIss: expected.issuer,
    expectedAud: expected.audience,
    expectedScopes: ['mcp:authorize'],
    requireEmailVerified: true,
    allowV1: false,
    maxLifetimeSeconds: MCP_HANDOFF_TTL_SECONDS,
    ...(expected.nowSeconds !== undefined ? { nowSeconds: expected.nowSeconds } : {}),
  });
}

/**
 * Immediately revokes all active PQ sessions and unconsumed login tokens for the normalized email.
 * Returns counts deleted so operator CLIs can record revocation cleanly without Cloudflare Access.
 */
export async function revokeMemberPqSessions(
  db: D1Database,
  rawEmail: string,
): Promise<{ sessionsDeleted: number; tokensDeleted: number }> {
  const email = normalizeEmail(rawEmail);
  if (!email) return { sessionsDeleted: 0, tokensDeleted: 0 };
  const row = await db
    .prepare('SELECT id FROM community_members WHERE email = ?1')
    .bind(email)
    .first<{ id: string }>();
  if (!row) return { sessionsDeleted: 0, tokensDeleted: 0 };
  const sessionsDeleted = await revokeAllMemberSessions(db as unknown as D1LikeDatabase, row.id);
  const tokensRes = await db
    .prepare('DELETE FROM member_auth_tokens WHERE member_id = ?1 AND consumed_at IS NULL')
    .bind(row.id)
    .run();
  return { sessionsDeleted, tokensDeleted: tokensRes.meta.changes ?? 0 };
}

/** Inspects or enforces hybrid post-quantum edge TLS (`X25519MLKEM768`) on incoming requests. */
export function checkPqEdgeTls(
  request: Request | { cf?: { tlsClientKeyExchangeGroup?: string; tlsVersion?: string; tlsCipher?: string } },
  options?: EnforceEdgeTlsOptions,
): EdgeTlsEnforcementResult {
  return enforcePostQuantumTls(request, options);
}
