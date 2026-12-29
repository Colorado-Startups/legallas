// SPDX-License-Identifier: Apache-2.0
// Two locks: self-hosted post-quantum authentication (cs_session in D1, worker/pq-auth.ts) proves
// who you are, and the members / room_members tables decide whether you are allowed in.
// Both must pass on every request, including static files outside PUBLIC_PATHS.
// Sync endpoints (/api/sync/*) accept only scoped bearer tokens (lgsync_...), never person cookies.
import {
  readCookie,
  sha256Hex,
} from '@colorado-startups/post-quantum-encrypted-logins/cloudflare-d1';
import { normalizeEmail } from './email.ts';
import type { Env, Member, Role } from './env.ts';
import {
  inspectRoomPqSession,
  PQ_SESSION_COOKIE,
  type AuthorizedPrincipal,
  type SessionMfaMethod,
} from './pq-auth.ts';

type RoomAuthEnv = Pick<Env, 'DB' | 'ROOMS_ENABLED' | 'REQUIRE_MFA' | 'ALLOW_DEV_IDENTITY' | 'DEV_IDENTITY_EMAIL'>;
type SyncAuthEnv = Pick<Env, 'DB' | 'ALLOW_DEV_IDENTITY' | 'DEV_SYNC_CLIENT_ID'>;

/** Hosts where local-only switches (the dev identity, ASK_MOCK) may take effect. */
export const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Prefix for scoped laptop sync bearer tokens. */
export const SYNC_TOKEN_PREFIX = 'lgsync_';
const SYNC_TOKEN_PATTERN = /^lgsync_[A-Za-z0-9_-]{24,240}$/;
const CLIENT_ID = /^[A-Za-z0-9._-]{1,128}$/;
const COUNTRY = /^[A-Z]{2}$/;

/**
 * What the room gate learns from a verified post-quantum session (or localhost dev identity).
 * `sub` and `iat` identify the session for sign-in alerts (`signins.ts`). Only `email` is guaranteed:
 * the localhost dev identity carries nulls so REQUIRE_MFA never blocks local dev and it logs no sign-in.
 */
export interface RoomIdentity {
  email: string;
  sub: string | null;
  iat: number | null;
  country: string | null;
  secondFactor: boolean | null;
  memberId: string | null;
  sessionMfaMethod: SessionMfaMethod | null;
  mfaVerifiedAt: string | null;
  sessionExpiresAt: string | null;
  principal: AuthorizedPrincipal | null;
}

/** Discriminated verification outcome for room requests. */
export type RoomIdentityResult =
  | { status: 'unauthenticated' }
  | { status: 'not_invited'; memberId: string; email: string }
  | { status: 'mfa_required'; identity: RoomIdentity }
  | { status: 'authenticated'; identity: RoomIdentity };

function countryOf(request: Request): string | null {
  const raw = (request as Request & { cf?: { country?: unknown } }).cf?.country;
  return typeof raw === 'string' && COUNTRY.test(raw) ? raw : null;
}

function toRoomIdentity(
  request: Request,
  session: {
    memberId: string;
    email: string;
    sessionCreatedAt: string;
    sessionExpiresAt: string;
    sessionMfaMethod: SessionMfaMethod | null;
    mfaVerifiedAt: string | null;
    principal: AuthorizedPrincipal;
  },
): RoomIdentity {
  const parsedCreated = Date.parse(session.sessionCreatedAt);
  return {
    email: session.email,
    sub: session.memberId,
    iat: Number.isFinite(parsedCreated) ? Math.floor(parsedCreated / 1000) : null,
    country: countryOf(request),
    secondFactor: session.sessionMfaMethod !== null && session.mfaVerifiedAt !== null,
    memberId: session.memberId,
    sessionMfaMethod: session.sessionMfaMethod,
    mfaVerifiedAt: session.mfaVerifiedAt,
    sessionExpiresAt: session.sessionExpiresAt,
    principal: session.principal,
  };
}

/**
 * Verifies the caller's room identity from the host-only `cs_session` cookie (or localhost dev
 * identity when `ALLOW_DEV_IDENTITY === "1"`). Fails closed on missing, expired, unverified, or
 * uninvited sessions, and distinguishes pre-MFA sessions when `mfaRequired(env)` is true.
 */
export async function verifyRoomIdentity(
  request: Request,
  env: RoomAuthEnv,
  now: Date = new Date(),
): Promise<RoomIdentityResult> {
  const { hostname } = new URL(request.url);
  if (env.ALLOW_DEV_IDENTITY === '1' && LOCAL_HOSTS.has(hostname)) {
    const email = normalizeEmail(env.DEV_IDENTITY_EMAIL);
    if (!email) return { status: 'unauthenticated' };
    return {
      status: 'authenticated',
      identity: {
        email,
        sub: null,
        iat: null,
        country: null,
        secondFactor: null,
        memberId: null,
        sessionMfaMethod: null,
        mfaVerifiedAt: null,
        sessionExpiresAt: null,
        principal: null,
      },
    };
  }

  const inspected = await inspectRoomPqSession(request, env, now);
  if (inspected.status === 'unauthenticated' || inspected.status === 'not_invited') {
    return inspected;
  }
  const identity = toRoomIdentity(request, inspected.session);
  return inspected.status === 'mfa_required'
    ? { status: 'mfa_required', identity }
    : { status: 'authenticated', identity };
}

/** SHA-256 hex digest of a raw scoped sync bearer token for storage in `sync_tokens.token_hash`. */
export async function hashSyncBearerToken(rawToken: string): Promise<string> {
  return sha256Hex(rawToken);
}

/**
 * Verifies a scoped sync bearer token (`Authorization: Bearer lgsync_...`) for `/api/sync/*`.
 * Always rejects requests carrying a person's `cs_session` cookie, missing/malformed tokens,
 * revoked rows, wrong scope, or tokens whose owner is no longer a room owner.
 */
export async function verifySyncToken(request: Request, env: SyncAuthEnv): Promise<string | null> {
  if (readCookie(request, PQ_SESSION_COOKIE) !== null) return null;

  const { hostname } = new URL(request.url);
  if (env.ALLOW_DEV_IDENTITY === '1' && LOCAL_HOSTS.has(hostname)) {
    const id = env.DEV_SYNC_CLIENT_ID ?? '';
    return CLIENT_ID.test(id) ? id : null;
  }

  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return null;
  const match = /^Bearer (lgsync_[A-Za-z0-9_-]{24,240})$/.exec(authHeader.trim());
  if (!match) return null;
  const token = match[1]!;
  if (!SYNC_TOKEN_PATTERN.test(token)) return null;

  const tokenHash = await hashSyncBearerToken(token);
  const row = await env.DB.prepare(
    `SELECT t.client_id AS client_id
     FROM sync_tokens t
     JOIN members m ON m.email = t.owner_email
     WHERE t.token_hash = ?1 AND t.scope = 'sync' AND t.revoked_at IS NULL AND m.role = 'owner'`,
  )
    .bind(tokenHash)
    .first<{ client_id: string }>();
  if (!row || !CLIENT_ID.test(row.client_id)) return null;
  return row.client_id;
}

/**
 * The member row for a verified email, or null. Default-deny: no row, no entry. A row whose role the code does not
 * know is no entry either, such as a family row written before migration 0010 retired that role.
 */
export async function findMember(db: D1Database, email: string): Promise<Member | null> {
  const row = await db
    .prepare('SELECT email, role, name FROM members WHERE email = ?1')
    .bind(email)
    .first<{ email: string; role: string; name: string | null }>();
  return row && isRole(row.role) ? { email: row.email, role: row.role, name: row.name } : null;
}

/**
 * Everything a member can try to do in the room. Route modules check one of these before acting.
 * `flag` marks Key; `readComments` sees threads and the feed; `connect` links an AI tool (legallas-mcp);
 * `viewPrivileged` reaches documents under a privileged folder (worker/privilege.ts applies it everywhere).
 * `propose` lets the member's own connected AI propose a draft as them; `approve` lets them approve, edit and approve, or
 * reject what their own AI proposed (worker/proposal-review.ts). Both matter only while PROPOSALS_ENABLED is "1".
 * `viewActivity` also shows the owner every member's proposals, which only their own member decides.
 * `setCompany` changes the company's entity type, formation date and report month on /checklist/ (worker/company-settings.ts).
 */
export type Action =
  | 'view'
  | 'viewPrivileged'
  | 'download'
  | 'readComments'
  | 'comment'
  | 'resolve'
  | 'upload'
  | 'ask'
  | 'flag'
  | 'connect'
  | 'viewActivity'
  | 'propose'
  | 'approve'
  | 'setCompany';

/**
 * Who may do what, and the only roles there are. Counsel can do everything except read the owner's activity log, which
 * includes seeing other members' proposals, and change the company's own facts, which are the owner's to say. Each member decides the proposals their own AI made
 * (docs/design/propose-and-approve.md); sending, filing and sharing will take the owner when those kinds exist.
 * The read-only family role was retired on 2026-10-20 (migration 0010): like any role not listed here, it is allowed
 * nothing (canPerform) and is no member at all (findMember).
 */
const PERMISSIONS: Readonly<Record<Role, Readonly<Record<Action, boolean>>>> = {
  owner: {
    view: true, viewPrivileged: true, download: true, readComments: true, comment: true, resolve: true,
    upload: true, ask: true, flag: true, connect: true, viewActivity: true, propose: true, approve: true, setCompany: true,
  },
  counsel: {
    view: true, viewPrivileged: true, download: true, readComments: true, comment: true, resolve: true,
    upload: true, ask: true, flag: true, connect: true, viewActivity: false, propose: true, approve: true, setCompany: false,
  },
};

/** Whether `value` is a role listed in PERMISSIONS. Own keys only, so a prototype name such as "constructor" is not. */
export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && Object.hasOwn(PERMISSIONS, value);
}

/**
 * The role a room guest's connected AI reads with: a grant's role, and with `#<n>` one tool call's (privilege.ts
 * withGuestScope). Never a members row, so never in PERMISSIONS or isRole. It may only view, and privilege.ts
 * privilegeFilter cuts every document query to that call's rooms.
 */
export const ROOM_READER = 'room_reader' as Role;

/** Whether `role` is ROOM_READER, bare or one call's. */
export function isRoomReader(role: string): boolean {
  return role === ROOM_READER || role.startsWith(`${ROOM_READER}#`);
}

/**
 * The role matrix: may a member with `role` perform `action`? Fails closed: an unknown role or action
 * (including prototype names such as "constructor") is never allowed, because only own keys holding
 * exactly `true` count.
 */
export function canPerform(role: Role, action: Action): boolean {
  if (isRoomReader(role)) return action === 'view';
  if (!isRole(role)) return false;
  const actions = PERMISSIONS[role];
  return Object.hasOwn(actions, action) && actions[action] === true;
}
