// SPDX-License-Identifier: Apache-2.0
// D1-backed personal MCP bearer tokens (migration 0031_personal_mcp.sql) for CLI, IDE, and open-weight AI clients.
// Secrets are shown once at minting (`lgl_...`), stored only as SHA-256 hashes, checked against the live members table
// on every call, and bounded by expires_at, revoked_at, and litigation conversion.
import { canPerform } from '../worker/auth.ts';
import type { Role } from '../worker/env.ts';
import { proposalsEnabled } from '../worker/proposals.ts';
import { publicRecordsEnabled } from '../worker/public-records.ts';
import { MCP_ORIGIN, type McpEnv, type Props } from './contract.ts';
import { serveMcp } from './server.ts';

/** Prefix on every personal MCP bearer token so /mcp distinguishes it from OAuth KV tokens without a lookup. */
export const MCP_TOKEN_PREFIX = 'lgl_';
export const DEFAULT_TOKEN_TTL_DAYS = 30;
export const MAX_TOKEN_TTL_DAYS = 365;
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^lgl_[A-Za-z0-9_-]{20,160}$/;
const TOKEN_ID_PATTERN = /^[0-9A-Za-z_-]{8,64}$/;
const DAY_MS = 86_400_000;

export interface McpTokenRecord {
  id: string;
  memberEmail: string;
  label: string;
  clientName: string;
  tokenPrefix: string;
  canPropose: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface MintMcpTokenInput {
  memberEmail: string;
  label: string;
  clientName: string;
  canPropose?: boolean;
  /** Number of days until expiry (1..MAX_TOKEN_TTL_DAYS). Defaults to DEFAULT_TOKEN_TTL_DAYS; null sets no expiry. */
  expiresDays?: number | null;
}

interface TokenRow {
  id: string;
  member_email: string;
  label: string;
  client_name: string;
  token_prefix: string;
  can_propose: number;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

interface AuthTokenRow {
  id: string;
  member_email: string;
  client_name: string;
  can_propose: number;
  created_at: string;
  role: string;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Lowercase 64-char SHA-256 hex digest of `raw`. */
export async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** True when `value` matches the syntactic shape of a personal MCP token (`lgl_<token>`). */
export function isPersonalMcpToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

/** Extracts the bearer secret from `Authorization: Bearer ...`, or null when missing/malformed. */
export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1]! : null;
}

function toRecord(row: TokenRow): McpTokenRecord {
  return {
    id: row.id,
    memberEmail: row.member_email,
    label: row.label,
    clientName: row.client_name,
    tokenPrefix: row.token_prefix,
    canPropose: row.can_propose === 1,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

function normalizeText(value: string, field: string, maxLen = 80): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) throw new RangeError(`invalid_${field}`);
  return trimmed;
}

function resolveExpiry(createdAt: Date, expiresDays: number | null | undefined): string | null {
  if (expiresDays === null) return null;
  const days = expiresDays ?? DEFAULT_TOKEN_TTL_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_TTL_DAYS) throw new RangeError('invalid_expires_days');
  return new Date(createdAt.getTime() + days * DAY_MS).toISOString();
}

/**
 * Mints a new personal MCP bearer token for an existing room member, storing only its SHA-256 hash in `mcp_tokens`.
 * Returns the raw `lgl_...` secret once alongside the persisted metadata record.
 */
export async function mintMcpToken(
  db: D1Database,
  input: MintMcpTokenInput,
  now: Date = new Date(),
): Promise<{ token: string; record: McpTokenRecord }> {
  const memberEmail = normalizeText(input.memberEmail.toLowerCase(), 'member_email', 254);
  const label = normalizeText(input.label, 'label');
  const clientName = normalizeText(input.clientName, 'client_name');
  const member = await db.prepare('SELECT email FROM members WHERE email = ?').bind(memberEmail).first<{ email: string }>();
  if (!member) throw new Error('unknown_member');

  const rawSecret = `${MCP_TOKEN_PREFIX}${base64url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)))}`;
  const tokenPrefix = rawSecret.slice(0, 12);
  const tokenHash = await sha256Hex(rawSecret);
  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = resolveExpiry(now, input.expiresDays);
  const canPropose = input.canPropose ? 1 : 0;

  await db
    .prepare(
      'INSERT INTO mcp_tokens (id, member_email, label, client_name, token_hash, token_prefix, can_propose, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(id, memberEmail, label, clientName, tokenHash, tokenPrefix, canPropose, createdAt, expiresAt)
    .run();

  return {
    token: rawSecret,
    record: {
      id,
      memberEmail,
      label,
      clientName,
      tokenPrefix,
      canPropose: canPropose === 1,
      createdAt,
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
    },
  };
}

/**
 * Verifies a personal MCP bearer token against `mcp_tokens` joined to `members`. Updates `last_used_at` on success.
 * Stamps `reapprovedAt` from `created_at` so tokens minted before a litigation conversion stop automatically.
 */
export async function authenticateMcpToken(
  db: D1Database,
  rawToken: string,
  now: Date = new Date(),
): Promise<{ props: Props; tokenId: string; canPropose: boolean } | null> {
  if (!isPersonalMcpToken(rawToken)) return null;
  const tokenHash = await sha256Hex(rawToken);
  const nowIso = now.toISOString();
  const row = await db
    .prepare(
      `SELECT t.id, t.member_email, t.client_name, t.can_propose, t.created_at, m.role
       FROM mcp_tokens t
       JOIN members m ON m.email = t.member_email
       WHERE t.token_hash = ? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)`,
    )
    .bind(tokenHash, nowIso)
    .first<AuthTokenRow>();
  if (!row || (row.role !== 'owner' && row.role !== 'counsel')) return null;
  try {
    await db.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL').bind(nowIso, row.id).run();
  } catch (error) {
    console.error('mcp_token_touch_failed', error instanceof Error ? error.name : 'unknown');
  }
  const props: Props = {
    email: row.member_email,
    role: row.role as Role,
    clientId: `token:${row.id}`,
    clientName: row.client_name,
    reapprovedAt: row.created_at,
  };
  return { props, tokenId: row.id, canPropose: row.can_propose === 1 };
}

/** Lists non-secret metadata for personal MCP tokens (newest first; optionally scoped to one member). */
export async function listMcpTokens(
  db: D1Database,
  options: { memberEmail?: string; includeRevoked?: boolean } = {},
): Promise<McpTokenRecord[]> {
  const filters: string[] = [];
  const args: string[] = [];
  if (options.memberEmail) {
    filters.push('member_email = ?');
    args.push(options.memberEmail.trim().toLowerCase());
  }
  if (!options.includeRevoked) filters.push('revoked_at IS NULL');
  const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
  const stmt = db.prepare(
    `SELECT id, member_email, label, client_name, token_prefix, can_propose, created_at, last_used_at, expires_at, revoked_at
     FROM mcp_tokens ${where} ORDER BY created_at DESC, id DESC`,
  );
  try {
    const { results } = await (args.length > 0 ? stmt.bind(...args) : stmt).all<TokenRow>();
    return results.map(toRecord);
  } catch (error) {
    if (error instanceof Error && error.message.includes('no such table: mcp_tokens')) return [];
    throw error;
  }
}

/** Revokes an active personal token. When `actorEmail` is given, restricts revocation to that member's own tokens. */
export async function revokeMcpToken(
  db: D1Database,
  tokenId: string,
  options: { actorEmail?: string; now?: Date } = {},
): Promise<boolean> {
  if (!TOKEN_ID_PATTERN.test(tokenId)) return false;
  const nowIso = (options.now ?? new Date()).toISOString();
  const actor = options.actorEmail?.trim().toLowerCase();
  const sql = actor
    ? 'UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL AND member_email = ?'
    : 'UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL';
  const res = await (actor ? db.prepare(sql).bind(nowIso, tokenId, actor) : db.prepare(sql).bind(nowIso, tokenId)).run();
  return Number(res.meta?.changes ?? 0) > 0;
}

function invalidTokenResponse(): Response {
  return Response.json(
    { error: 'invalid_token', error_description: 'The personal MCP token is missing, invalid, expired, or revoked.' },
    {
      status: 401,
      headers: {
        'cache-control': 'no-store',
        'www-authenticate': `Bearer error="invalid_token", resource_metadata="${MCP_ORIGIN}/.well-known/oauth-protected-resource"`,
      },
    },
  );
}

/**
 * Intercepts `/mcp` requests carrying a personal `Bearer lgl_...` token before the OAuthProvider wrapper runs.
 * Returns null for all other requests so OAuth bearer tokens and public/OAuth routes flow unmodified.
 */
export async function handleBearerMcp(
  request: Request,
  env: McpEnv,
  serve: typeof serveMcp = serveMcp,
  now: () => Date = () => new Date(),
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname !== '/mcp') return null;
  const rawToken = extractBearerToken(request);
  if (!rawToken || !rawToken.startsWith(MCP_TOKEN_PREFIX)) return null;
  const auth = await authenticateMcpToken(env.DB, rawToken, now());
  if (!auth) return invalidTokenResponse();
  const allowPropose = auth.canPropose && canPerform(auth.props.role, 'propose') && (proposalsEnabled(env) || publicRecordsEnabled(env));
  return serve(request, env, { ...auth.props, ...(allowPropose ? { propose: true as const } : {}) });
}
