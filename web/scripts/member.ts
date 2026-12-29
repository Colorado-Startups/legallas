// SPDX-License-Identifier: Apache-2.0
// Manage who may use the room. Members are managed only from the owner's own machine, never over the web.
//
//   npm run member -- add <email> <owner|counsel> [name...] [--local]
//   npm run member -- remove <email> [--local]
//   npm run member -- list [--local]
//   npm run member -- history [email] [--local]
//
// Remote by default (production D1). Every add, role change and removal writes one append-only access_events row
// (migration 0012): who ran it (the Cloudflare login wrangler uses, else ACTOR), the email, and the role. `history`
// lists those rows.
//
// Explicit 4-step revocation order on `member remove <email>`:
//   1. Record person_disabled, delete from `members`, and revoke active `room_members` invitations (immediate gate denial).
//   2. Delete D1 PQ sessions (`member_sessions`), auth tokens (`member_auth_tokens`), and WebAuthn challenges (`member_webauthn_challenges`).
//   3. Unlink third-party OAuth identities (`member_oauth_identities`).
//   4. Record `sessions_ended` (`pq_d1_revoked`) and print the MCP grant cleanup step (`OAUTH_KV` / `mcp_handoff_jtis`).
import { execFileSync } from 'node:child_process';
import { normalizeEmail } from '../worker/email.ts';
import { inviteMessage, readerOfRole } from '../worker/invite.ts';
import { sqlLiteral } from '../worker/sql.ts';
import { ACTOR, revokeSql } from './room.ts';

// Mirrors Role in worker/env.ts (the scripts tsconfig cannot see the Worker's Cloudflare types).
type Role = 'owner' | 'counsel';
const ROLES: ReadonlySet<string> = new Set<Role>(['owner', 'counsel']);
const USAGE = 'usage: member add <email> <owner|counsel> [name] | member remove <email> | member list | member history [email]   [--local]';

export type MemberCommand =
  | { kind: 'add'; email: string; role: Role; name: string | null }
  | { kind: 'remove'; email: string }
  | { kind: 'list' }
  | { kind: 'history'; email: string | null };

/** Parses argv (without node and script path). Throws a usage message on bad input. */
export function parseMemberArgs(args: string[]): MemberCommand {
  const [verb, rawEmail, rawRole, ...rest] = args.filter((arg) => arg !== '--local');
  if (verb === 'list') return { kind: 'list' };
  const email = normalizeEmail(rawEmail);
  if (verb === 'history' && rawRole === undefined && (rawEmail === undefined || email)) return { kind: 'history', email };
  if (verb === 'remove' && email) return { kind: 'remove', email };
  if (verb === 'add' && rawRole?.toLowerCase() === 'family') {
    throw new Error('the family role was retired on 2026-10-20: members are the owner and counsel only. ' + USAGE);
  }
  if (verb === 'add' && email && rawRole && ROLES.has(rawRole)) {
    const name = rest.join(' ').trim();
    return { kind: 'add', email, role: rawRole as Role, name: name || null };
  }
  throw new Error(USAGE);
}

/**
 * The access_events actions this script writes, and `history` lists. room_id is NULL on each: the install itself.
 * Legacy `access_removed` and `access_sync_failed` remain readable in `history` for pre-PQ audit rows.
 */
export const MEMBER_EVENTS = ['person_added', 'grant_changed', 'person_disabled', 'sessions_ended', 'access_removed', 'access_sync_failed'] as const;
type MemberEvent = (typeof MEMBER_EVENTS)[number];

/** One access_events row about the install (room_id NULL). `detail` must already be a valid detail_code or NULL. */
export function eventSql(actor: string, action: MemberEvent, email: string, detail: string | null): string {
  return (
    'INSERT INTO access_events (actor, action, subject_email, detail_code) ' +
    `VALUES (${sqlLiteral(actor)}, '${action}', ${sqlLiteral(email)}, ${sqlLiteral(detail)});`
  );
}

/**
 * The statements for a command, run by wrangler as one batch. The audit rows come before the change they describe and
 * read the state it changes, so each is written only when something changes: person_added for a new member, grant_changed
 * (detail role_<old>_to_<new>) for a new role, person_disabled (detail: the role they had) for a removal. A re-add with the
 * same role, or a removal of someone who is no member, writes no row.
 */
export function memberSql(command: MemberCommand, actor: string = ACTOR): string {
  const by = sqlLiteral(actor);
  switch (command.kind) {
    case 'add': {
      const email = sqlLiteral(command.email);
      const role = sqlLiteral(command.role);
      return (
        `INSERT INTO access_events (actor, action, subject_email, detail_code) SELECT ${by}, 'person_added', ${email}, ${role} ` +
        `WHERE NOT EXISTS (SELECT 1 FROM members WHERE email = ${email}); ` +
        `INSERT INTO access_events (actor, action, subject_email, detail_code) SELECT ${by}, 'grant_changed', email, 'role_' || role || '_to_' || ${role} ` +
        `FROM members WHERE email = ${email} AND role <> ${role}; ` +
        `INSERT INTO members (email, role, name) VALUES (${email}, ${role}, ${sqlLiteral(command.name)}) ` +
        'ON CONFLICT (email) DO UPDATE SET role = excluded.role, name = excluded.name;'
      );
    }
    case 'remove': {
      const email = sqlLiteral(command.email);
      return (
        `INSERT INTO access_events (actor, action, subject_email, detail_code) SELECT ${by}, 'person_disabled', email, role ` +
        `FROM members WHERE email = ${email}; ` +
        `DELETE FROM members WHERE email = ${email};`
      );
    }
    case 'list':
      return 'SELECT email, role, name, added_at FROM members ORDER BY role, email;';
    case 'history': {
      const who = command.email === null ? '' : ` AND subject_email = ${sqlLiteral(command.email)}`;
      return (
        'SELECT ts, actor, action, subject_email, detail_code FROM access_events ' +
        `WHERE room_id IS NULL AND action IN (${MEMBER_EVENTS.map((a) => `'${a}'`).join(', ')})${who} ORDER BY id;`
      );
    }
  }
}

/**
 * Steps 2 and 3 of the explicit PQ Auth revocation order, run after `members` and `room_members` revocation:
 *   - deletes all D1 PQ sessions (`member_sessions`)
 *   - deletes pending auth tokens (`member_auth_tokens`) and WebAuthn challenges (`member_webauthn_challenges`)
 *   - unlinks third-party OAuth identities (`member_oauth_identities`)
 *   - records `sessions_ended` (`detail_code = 'pq_d1_revoked'`) in `access_events`
 */
export function pqRevokeSql(email: string, actor: string = ACTOR): string {
  const addr = sqlLiteral(email);
  const memberIds = `SELECT id FROM community_members WHERE lower(email) = ${addr}`;
  return (
    `DELETE FROM member_sessions WHERE member_id IN (${memberIds}); ` +
    `DELETE FROM member_auth_tokens WHERE member_id IN (${memberIds}); ` +
    `DELETE FROM member_webauthn_challenges WHERE member_id IN (${memberIds}); ` +
    `DELETE FROM member_oauth_identities WHERE member_id IN (${memberIds}); ` +
    eventSql(actor, 'sessions_ended', email, 'pq_d1_revoked')
  );
}

/** Whether wrangler failed only because migration 0012 (deal rooms) is not applied to this database yet. */
export function isMissingRoomsTable(stderr: string): boolean {
  return /no such table: room_members/.test(stderr);
}

/** Whether wrangler failed only because migration 0035 (PQ Auth) is not applied to this database yet. */
export function isMissingPqAuthTable(stderr: string): boolean {
  return /no such table: member_sessions/.test(stderr);
}

/**
 * Who ran the command, for access_events.actor: the email of the Cloudflare login wrangler uses (`wrangler whoami --json`),
 * which is what can write to the room's database, else ACTOR. A login by API token has no email, and --local needs none.
 */
export function actorFromWhoami(stdout: string): string {
  try {
    const parsed = JSON.parse(stdout.slice(Math.max(0, stdout.indexOf('{')))) as { email?: unknown };
    const email = normalizeEmail(typeof parsed.email === 'string' ? parsed.email : undefined);
    return email && !email.includes(':') ? email : ACTOR;
  } catch {
    return ACTOR;
  }
}

/** The Cloudflare account of wrangler's login: CLOUDFLARE_ACCOUNT_ID, else the only account whoami lists, else ''. */
export function accountFromWhoami(stdout: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.CLOUDFLARE_ACCOUNT_ID) return env.CLOUDFLARE_ACCOUNT_ID.trim();
  try {
    const parsed = JSON.parse(stdout.slice(Math.max(0, stdout.indexOf('{')))) as { accounts?: { id?: unknown }[] };
    const ids = (parsed.accounts ?? []).map((a) => a?.id).filter((id): id is string => typeof id === 'string');
    return ids.length === 1 ? ids[0]! : '';
  } catch {
    return '';
  }
}

/** Step 4 note printed after D1 PQ revocation completes. */
export function mcpRevocationSteps(email: string): string {
  return (
    `Step 1-3 complete in D1: ${email} is deleted from members, room invitations are revoked, ` +
    'and PQ sessions, auth tokens, WebAuthn challenges, and OAuth links are removed.\n' +
    'Step 4 (MCP grants): legallas-mcp rejects removed members on every request immediately; ' +
    'cached handoff cookies expire within 10 minutes. To revoke existing OAuth grants right away, ' +
    'remove them on /connections (or wait for the daily sweep in mcp/sweep.ts).\n'
  );
}

function d1(where: string, sql: string): void {
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'legallas', where, '--command', sql], { stdio: 'inherit' });
}

/**
 * Removal ends every deal-room invitation too (scripts/room.ts revokeSql), so nobody removed from the install keeps a
 * way in. Run after the members DELETE, which has already taken effect, as its own command: a database without
 * migration 0012 has no invitations to end, and that failure is expected and silent.
 */
function revokeRoomInvitations(email: string, where: string): void {
  try {
    execFileSync('npx', ['wrangler', 'd1', 'execute', 'legallas', where, '--command', revokeSql(email, new Date(), null)], {
      stdio: ['ignore', 'inherit', 'pipe'],
      encoding: 'utf8',
    });
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '');
    if (isMissingRoomsTable(stderr)) return;
    process.stderr.write(stderr);
    throw new Error(`Removed from the room, but ending their deal-room invitations failed: run npm run room -- revoke-all ${email}`);
  }
}

/**
 * Revokes D1 PQ sessions, pending auth tokens, WebAuthn challenges, and linked OAuth identities.
 * Silent when migration 0035 has not been applied yet.
 */
function revokePqAuthState(email: string, actor: string, where: string): void {
  try {
    execFileSync('npx', ['wrangler', 'd1', 'execute', 'legallas', where, '--command', pqRevokeSql(email, actor)], {
      stdio: ['ignore', 'inherit', 'pipe'],
      encoding: 'utf8',
    });
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '');
    if (isMissingPqAuthTable(stderr)) return;
    process.stderr.write(stderr);
    throw new Error(`Removed from members, but revoking PQ Auth D1 state failed for ${email}`);
  }
}

/** `wrangler whoami --json`, or '' when it fails (not logged in, offline): the callers fall back. */
function whoami(): string {
  try {
    return execFileSync('npx', ['wrangler', 'whoami', '--json'], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  } catch {
    return '';
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    const command = parseMemberArgs(args);
    const local = args.includes('--local');
    const where = local ? '--local' : '--remote';
    const writes = command.kind === 'add' || command.kind === 'remove';
    const login = writes && !local ? whoami() : '';
    const actor = login ? actorFromWhoami(login) : ACTOR;
    d1(where, memberSql(command, actor));
    if (command.kind === 'remove') {
      revokeRoomInvitations(command.email, where);
      revokePqAuthState(command.email, actor, where);
      process.stdout.write(`\nRemoved from the room.\n${mcpRevocationSteps(command.email)}`);
    }
    if (command.kind === 'add') {
      process.stdout.write(`\nAdded. Ask ${command.email} to sign in at /login/ and enroll a passkey or TOTP authenticator at /security/.\n`);
      process.stdout.write(`Then send them this invitation yourself:\n\n${inviteMessage(readerOfRole(command.role), command.email).replace(/^(?=.)/gm, '  ')}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
