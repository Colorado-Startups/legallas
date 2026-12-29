// SPDX-License-Identifier: Apache-2.0
// npm run member (scripts/member.ts): parsing, SQL, PQ Auth 4-step revocation order, and audit rows on real SQLite
// with every migration applied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  accountFromWhoami,
  actorFromWhoami,
  isMissingPqAuthTable,
  mcpRevocationSteps,
  MEMBER_EVENTS,
  memberSql,
  parseMemberArgs,
  pqRevokeSql,
  type MemberCommand,
} from './member.ts';
import { ACTOR, revokeSql } from './room.ts';

const BY = 'founder@example.test';

function schema(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const dir = join(import.meta.dirname, '..', 'migrations');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(join(dir, file), 'utf8'));
  return db;
}

const run = (db: DatabaseSync, command: MemberCommand, actor = BY) => db.exec(memberSql(command, actor));
const events = (db: DatabaseSync) =>
  db.prepare('SELECT actor, action, room_id, subject_email, detail_code FROM access_events ORDER BY id').all().map((r) => ({ ...r }));
const members = (db: DatabaseSync) => db.prepare('SELECT email, role, name FROM members ORDER BY email').all().map((r) => ({ ...r }));
const count = (db: DatabaseSync, sql: string) => Number((db.prepare(sql).get() as { n: number }).n);

test('add normalizes the email and accepts only known roles', () => {
  assert.deepEqual(parseMemberArgs(['add', ' Ada@Firm.Example ', 'counsel', 'Ada', 'Lovelace']), {
    kind: 'add',
    email: 'ada@firm.example',
    role: 'counsel',
    name: 'Ada Lovelace',
  });
  assert.throws(() => parseMemberArgs(['add', 'ada@firm.example', 'admin']), /usage/);
  assert.throws(() => parseMemberArgs(['add', 'not-an-email', 'counsel']), /usage/);
});

test('--local is ignored by the parser wherever it appears', () => {
  assert.deepEqual(parseMemberArgs(['--local', 'remove', 'ada@firm.example']), { kind: 'remove', email: 'ada@firm.example' });
  assert.deepEqual(parseMemberArgs(['list', '--local']), { kind: 'list' });
  assert.deepEqual(parseMemberArgs(['history', '--local']), { kind: 'history', email: null });
});

test('history takes no email or one valid email', () => {
  assert.deepEqual(parseMemberArgs(['history']), { kind: 'history', email: null });
  assert.deepEqual(parseMemberArgs(['history', 'Ada@Firm.Example']), { kind: 'history', email: 'ada@firm.example' });
  assert.throws(() => parseMemberArgs(['history', 'not-an-email']), /usage/);
  assert.throws(() => parseMemberArgs(['history', 'ada@firm.example', 'extra']), /usage/);
});

test('generated SQL quotes every value', () => {
  const sql = memberSql({ kind: 'add', email: "o'brien@firm.example", role: 'counsel', name: "Pat O'Brien" }, "o'neil@example.test");
  assert.match(sql, /VALUES \('o''brien@firm\.example', 'counsel', 'Pat O''Brien'\)/);
  assert.match(sql, /SELECT 'o''neil@example\.test', 'person_added'/);
  assert.equal(memberSql({ kind: 'add', email: 'a@b.co', role: 'owner', name: null }).includes(', NULL)'), true);
  assert.match(memberSql({ kind: 'remove', email: 'a@b.co' }), /DELETE FROM members WHERE email = 'a@b\.co';$/);
  const revoke = pqRevokeSql("o'brien@firm.example", "o'neil@example.test");
  assert.match(revoke, /DELETE FROM member_sessions WHERE member_id IN/);
  assert.match(revoke, /'o''brien@firm\.example'/);
});

test('add refuses the retired family role with a message that says so, whatever the email', () => {
  for (const [email, role] of [['Kin@Mail.Example', 'family'], ['not-an-email', 'family'], ['kin@mail.example', 'FAMILY']] as const) {
    assert.throws(() => parseMemberArgs(['add', email, role, 'Pat', 'Doe']), /family role was retired.*owner and counsel only/, role);
  }
  assert.throws(() => parseMemberArgs(['add', 'kin@mail.example', 'relative']), /^Error: usage/, 'any other role is just unknown');
  assert.deepEqual(parseMemberArgs(['remove', 'Kin@Mail.Example']), { kind: 'remove', email: 'kin@mail.example' }, 'a former member can still be removed');
});

test('each add, role change and removal writes one audit row: who ran it, which email, which role', () => {
  const db = schema();
  run(db, { kind: 'add', email: 'ada@firm.example', role: 'counsel', name: 'Ada' });
  run(db, { kind: 'add', email: 'ada@firm.example', role: 'owner', name: 'Ada' });
  run(db, { kind: 'remove', email: 'ada@firm.example' });
  assert.deepEqual(events(db), [
    { actor: BY, action: 'person_added', room_id: null, subject_email: 'ada@firm.example', detail_code: 'counsel' },
    { actor: BY, action: 'grant_changed', room_id: null, subject_email: 'ada@firm.example', detail_code: 'role_counsel_to_owner' },
    { actor: BY, action: 'person_disabled', room_id: null, subject_email: 'ada@firm.example', detail_code: 'owner' },
  ]);
  assert.deepEqual(members(db), []);
});

test('no change, no row: a re-add with the same role (a new name only) or a removal of a non-member', () => {
  const db = schema();
  run(db, { kind: 'add', email: 'ada@firm.example', role: 'counsel', name: 'Ada' });
  run(db, { kind: 'add', email: 'ada@firm.example', role: 'counsel', name: 'Ada Lovelace' });
  run(db, { kind: 'remove', email: 'nobody@firm.example' });
  assert.equal(events(db).length, 1);
  assert.deepEqual(members(db), [{ email: 'ada@firm.example', role: 'counsel', name: 'Ada Lovelace' }]);
});

test('PQ Auth removal order clears members, room_members, sessions, tokens, challenges, and OAuth links, leaving other members untouched', () => {
  const db = schema();
  const now = '2026-12-29T12:00:00.000Z';
  const later = '2026-12-30T12:00:00.000Z';
  run(db, { kind: 'add', email: 'ada@firm.example', role: 'counsel', name: 'Ada' });
  run(db, { kind: 'add', email: 'bob@firm.example', role: 'owner', name: 'Bob' });
  db.exec(`
    INSERT INTO rooms (id, name, created_by) VALUES ('aaaaaaaa-0000-4000-8000-000000000001', 'Series A', 'bob@firm.example');
    INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at)
      VALUES ('g-ada', 'aaaaaaaa-0000-4000-8000-000000000001', 'ada@firm.example', 'counsel', 'bob@firm.example', '${now}', '${later}', '${later}');
    INSERT INTO community_members (id, email, created_at, updated_at)
      VALUES ('cm-ada', 'Ada@Firm.Example', '${now}', '${now}'),
             ('cm-bob', 'bob@firm.example', '${now}', '${now}');
    INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at, last_seen_at)
      VALUES ('${'1'.repeat(64)}', 'cm-ada', '${now}', '${later}', '${now}'),
             ('${'2'.repeat(64)}', 'cm-bob', '${now}', '${later}', '${now}');
    INSERT INTO member_auth_tokens (token_hash, purpose, member_id, expires_at, created_at)
      VALUES ('${'3'.repeat(64)}', 'magic_login', 'cm-ada', '${later}', '${now}'),
             ('${'5'.repeat(64)}', 'magic_login', 'cm-bob', '${later}', '${now}');
    INSERT INTO member_webauthn_challenges (challenge_hash, member_id, ceremony, rp_id, expected_origin, expires_at, created_at)
      VALUES ('${'6'.repeat(64)}', 'cm-ada', 'authentication', 'room.example.com', 'https://room.example.com', '${later}', '${now}'),
             ('${'7'.repeat(64)}', 'cm-bob', 'authentication', 'room.example.com', 'https://room.example.com', '${later}', '${now}');
    INSERT INTO member_oauth_identities (id, member_id, provider, provider_subject, created_at, updated_at)
      VALUES ('oa-ada', 'cm-ada', 'google', 'sub-ada', '${now}', '${now}'),
             ('oa-bob', 'cm-bob', 'google', 'sub-bob', '${now}', '${now}');
  `);

  db.exec(memberSql({ kind: 'remove', email: 'ada@firm.example' }, BY));
  db.exec(revokeSql('ada@firm.example', new Date(now), null));
  db.exec(pqRevokeSql('ada@firm.example', BY));

  assert.equal(count(db, "SELECT COUNT(*) AS n FROM members WHERE email = 'ada@firm.example'"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM room_members WHERE email = 'ada@firm.example' AND revoked_at IS NULL"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_sessions WHERE member_id = 'cm-ada'"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_auth_tokens WHERE member_id = 'cm-ada'"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_webauthn_challenges WHERE member_id = 'cm-ada'"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_oauth_identities WHERE member_id = 'cm-ada'"), 0);

  // Other member state stays intact.
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM members WHERE email = 'bob@firm.example'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_sessions WHERE member_id = 'cm-bob'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_auth_tokens WHERE member_id = 'cm-bob'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_webauthn_challenges WHERE member_id = 'cm-bob'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM member_oauth_identities WHERE member_id = 'cm-bob'"), 1);

  assert.deepEqual(
    events(db).filter((e) => e.subject_email === 'ada@firm.example' && e.room_id === null),
    [
      { actor: BY, action: 'person_added', room_id: null, subject_email: 'ada@firm.example', detail_code: 'counsel' },
      { actor: BY, action: 'person_disabled', room_id: null, subject_email: 'ada@firm.example', detail_code: 'counsel' },
      { actor: BY, action: 'sessions_ended', room_id: null, subject_email: 'ada@firm.example', detail_code: 'pq_d1_revoked' },
    ],
  );
  assert.throws(() => db.exec("UPDATE access_events SET actor = 'someone-else'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM access_events'), /append-only/);
});

test('history lists install-level events only, and filters by email', () => {
  const db = schema();
  run(db, { kind: 'add', email: 'ada@firm.example', role: 'counsel', name: 'Ada' });
  run(db, { kind: 'add', email: 'bob@firm.example', role: 'owner', name: 'Bob' });
  db.exec("INSERT INTO rooms (id, name, created_by) VALUES ('aaaaaaaa-0000-4000-8000-00000000000a', 'Series A', 'bob@firm.example')");
  db.exec("INSERT INTO access_events (actor, action, room_id, subject_email) VALUES ('owner-cli', 'grant_changed', 'aaaaaaaa-0000-4000-8000-00000000000a', 'ada@firm.example')");
  assert.equal(db.prepare(memberSql({ kind: 'history', email: null })).all().length, 2);
  assert.equal(db.prepare(memberSql({ kind: 'history', email: 'ada@firm.example' })).all().length, 1);
  assert.ok(MEMBER_EVENTS.includes('sessions_ended'));
});

test('actor comes from wrangler whoami, else ACTOR; account comes from env or the sole account', () => {
  assert.equal(actorFromWhoami('{"email":"Owner@Example.Test"}'), 'owner@example.test');
  assert.equal(actorFromWhoami('notice\n{"email":"token:abc"}'), ACTOR);
  assert.equal(actorFromWhoami('not json'), ACTOR);
  assert.equal(accountFromWhoami('{"accounts":[{"id":"one"}]}', {}), 'one');
  assert.equal(accountFromWhoami('{"accounts":[{"id":"one"},{"id":"two"}]}', {}), '');
  assert.equal(accountFromWhoami('{"accounts":[{"id":"one"}]}', { CLOUDFLARE_ACCOUNT_ID: ' env ' }), 'env');
});

test('missing PQ Auth table detection and step 4 MCP guidance', () => {
  assert.equal(isMissingPqAuthTable('ERROR: no such table: member_sessions'), true);
  assert.equal(isMissingPqAuthTable('ERROR: syntax error'), false);
  const steps = mcpRevocationSteps('ada@firm.example');
  assert.match(steps, /Step 1-3 complete in D1/);
  assert.match(steps, /Step 4 \(MCP grants\)/);
  assert.match(steps, /\/connections/);
  assert.doesNotMatch(steps, /Zero Trust|LEGALLAS_ACCESS_API_TOKEN/);
});
