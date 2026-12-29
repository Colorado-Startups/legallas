// SPDX-License-Identifier: Apache-2.0
// `npm run harden` (harden.ts) on a fake Cloudflare API: each row passes, drifts and is unreadable (403); --apply
// changes only the Apply rows and never PUTs a phase entrypoint; the zone must be the account's; output and the report
// carry no hostname, id or token; the data file matches web/README.md "Edge rules".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cloudflareApi } from './backup.ts';
import { checkAll, exitCode, findZone, forRoom, harden, MANAGED_RULESETS, namesAnyHost, namesRoomHost, parseArgs, readEdgeRules, type Context, type Row } from './harden.ts';

const ACCOUNT = 'a'.repeat(32);
const ZONE = 'b'.repeat(32);
const TOKEN = 'fake-token-value';
const ROOM = 'room.doe-harbor.test';
const MCP = 'mcp.room.doe-harbor.test';
const BUCKET = 'doe-backup-bucket';
const NOW = Date.parse('2026-11-17T12:00:00Z');
const rules = readEdgeRules();
const hosts = { room: ROOM, mcp: MCP };

type World = Record<string, unknown>;
const Z = `/zones/${ZONE}`;
const A = `/accounts/${ACCOUNT}`;
const FLOW = `${A}/workflows/legallas-backup/instances`;
/** Rule 1 as harden expects it on Pro or above. */
const SCOPED_RATE = `http.host eq "${MCP}" and ${rules.rateLimit.expression}`;

/** A zone where every row passes. Keys are "METHOD path"; a number is an HTTP status. */
function passing(): World {
  return {
    [`GET ${A}/r2/buckets/${BUCKET}/lock`]: { rules: [{ id: 'keep-objects-30-days', prefix: 'objects/', enabled: true, condition: { type: 'Age', maxAgeSeconds: 30 * 86_400 } }] },
    [`GET ${Z}/security-center/securitytxt`]: { enabled: true, contact: ['mailto:security@example.com'], expires: '2027-11-01T00:00:00Z' },
    [`GET ${Z}`]: { id: ZONE, plan: { legacy_id: 'pro' } },
    [`GET ${Z}/rulesets/phases/http_request_firewall_custom/entrypoint`]: { id: 'c'.repeat(32), rules: rules.custom.map((r) => ({ ref: r.ref, enabled: true, expression: forRoom(r.expression, hosts) })) },
    [`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`]: { id: 'd'.repeat(32), rules: [{ ref: rules.rateLimit.ref, enabled: true, expression: SCOPED_RATE }] },
    [`GET ${Z}/rulesets/phases/http_request_firewall_managed/entrypoint`]: { id: 'e'.repeat(32), rules: Object.values(MANAGED_RULESETS).map((id) => ({ action: 'execute', action_parameters: { id } })) },
    [`GET ${A}`]: { settings: { enforce_twofactor: true } },
    [`GET ${A}/workers/scripts/legallas-web/secrets`]: [{ name: 'PQ_SIGNING_SEED_V2' }, { name: 'PQ_KEM_PRIVATE_SEED_V1' }, { name: 'PASSWORD_PEPPER' }],
    [`GET ${A}/workers/scripts/legallas-mcp/secrets`]: [],
    [`GET ${Z}/settings/min_tls_version`]: { value: '1.3' },
    [`GET ${Z}/settings/always_use_https`]: { value: 'on' },
    [`GET ${Z}/settings/security_header`]: { value: { strict_transport_security: { enabled: true } } },
    [`GET ${Z}/bot_management`]: { fight_mode: false },
    [`GET ${FLOW}?status=complete&per_page=50`]: [
      { id: 'run-drill', ended_on: '2026-11-17T06:00:00Z' },
      { id: 'run-backup', ended_on: '2026-11-17T02:00:00Z' },
    ],
    [`GET ${FLOW}/run-drill`]: { status: 'complete', output: { action: 'drill' } },
    [`GET ${FLOW}/run-backup`]: { status: 'complete', output: { action: 'backup' } },
    [`GET ${A}/r2/buckets/${BUCKET}/objects?prefix=drills%2F&per_page=1000`]: [{ key: 'drills/20261001T080000Z.json' }, { key: 'drills/20260801T080000Z.json' }],
  };
}

interface Call {
  method: string;
  path: string;
  body?: unknown;
  auth: string;
}

function fakeFetch(world: World, calls: Call[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const pathPart = String(url).replace('https://api.cloudflare.com/client/v4', '');
    const method = init.method ?? 'GET';
    calls.push({ method, path: pathPart, body: init.body ? JSON.parse(String(init.body)) : undefined, auth: String((init.headers as Record<string, string>).authorization) });
    const key = `${method} ${pathPart}`;
    const value = key in world ? world[key] : method === 'GET' ? 404 : { id: 'f'.repeat(32) };
    if (typeof value === 'number') return new Response(JSON.stringify({ success: false, errors: [{ code: 10000 }] }), { status: value });
    return new Response(JSON.stringify({ success: true, result: value }), { status: 200 });
  }) as typeof fetch;
}

const VALID_VERIFY_KEYS = '{"keys":[{"kty":"AKP","alg":"ML-DSA-65","use":"sig","kid":"k1","pub":"pub"}]}';

function context(world: World, calls: Call[] = [], extra: Partial<Context> = {}): Context {
  return {
    api: cloudflareApi(async () => TOKEN, fakeFetch(world, calls)),
    account: ACCOUNT,
    zone: ZONE,
    hosts,
    pqAuth: {
      webScript: 'legallas-web',
      webFlags: ['nodejs_compat', 'webcrypto_modern_algorithms'],
      webVars: { REQUIRE_MFA: '1', PQ_TLS_MODE: 'enforce' },
      mcpScript: 'legallas-mcp',
    },
    backupBucket: BUCKET,
    mcpVars: { REQUIRE_MFA: '1', PQ_VERIFY_KEYS_V2: VALID_VERIFY_KEYS, RETAIN_SIGNINS_DAYS: '90', RETAIN_AUDIT_DAYS_AFTER_CLOSE: '365' },
    rules,
    now: NOW,
    ...extra,
  };
}

const byKey = (rows: Row[]) => Object.fromEntries(rows.map((r) => [r.key, r]));
const KEYS = ['lock', 'security_txt', 'custom_rules', 'rate_limit', 'managed', 'account_2fa', 'pq_auth', 'zone_tls', 'bot_fight', 'backup_running', 'drill_age', 'retention'];

test('every row passes on a hardened zone: exit 0', async () => {
  const rows = await checkAll(context(passing()));
  assert.deepEqual(rows.map((r) => r.key), KEYS);
  for (const row of rows) assert.equal(row.status, 'pass', `${row.key}: ${row.detail}`);
  assert.equal(exitCode(rows), 0);
  assert.equal(byKey(rows).drill_age!.days, 47);
});

test('each row drifts on its own setting: exit 1', async () => {
  const drift: Record<string, (w: World) => void> = {
    lock: (w) => (w[`GET ${A}/r2/buckets/${BUCKET}/lock`] = { rules: [{ id: 'short', prefix: 'objects/', enabled: true, condition: { type: 'Age', maxAgeSeconds: 86_400 } }] }),
    security_txt: (w) => (w[`GET ${Z}/security-center/securitytxt`] = { enabled: true, contact: ['mailto:security@example.com'], expires: '2026-11-01T00:00:00Z' }),
    custom_rules: (w) => (w[`GET ${Z}/rulesets/phases/http_request_firewall_custom/entrypoint`] = { id: 'c'.repeat(32), rules: [{ ref: rules.custom[0]!.ref }] }),
    rate_limit: (w) => (w[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = { id: 'd'.repeat(32), rules: [{ ref: rules.rateLimit.ref, enabled: false, expression: SCOPED_RATE }] }),
    managed: (w) => (w[`GET ${Z}/rulesets/phases/http_request_firewall_managed/entrypoint`] = 404),
    account_2fa: (w) => (w[`GET ${A}`] = { settings: { enforce_twofactor: false } }),
    pq_auth: (w) => (w[`GET ${A}/workers/scripts/legallas-mcp/secrets`] = [{ name: 'OAUTH_STATE_SECRET' }]),
    zone_tls: (w) => (w[`GET ${Z}/settings/min_tls_version`] = { value: '1.0' }),
    bot_fight: (w) => (w[`GET ${Z}/bot_management`] = { fight_mode: true }),
    backup_running: (w) => (w[`GET ${FLOW}?status=complete&per_page=50`] = [{ id: 'run-backup', ended_on: '2026-11-10T02:00:00Z' }]),
    drill_age: (w) => (w[`GET ${A}/r2/buckets/${BUCKET}/objects?prefix=drills%2F&per_page=1000`] = [{ key: 'drills/20260701T080000Z.json' }]),
  };
  for (const [key, change] of Object.entries(drift)) {
    const world = passing();
    change(world);
    const rows = byKey(await checkAll(context(world)));
    assert.equal(rows[key]!.status, 'drift', key);
    assert.ok(rows[key]!.step, `${key} prints a step`);
    for (const other of KEYS.filter((k) => k !== key)) assert.equal(rows[other]!.status, 'pass', `${key} changed ${other}`);
    assert.equal(exitCode(Object.values(rows)), 1);
  }
  const warn = byKey(await checkAll(context(passing(), [], { mcpVars: { REQUIRE_MFA: '1', PQ_VERIFY_KEYS_V2: VALID_VERIFY_KEYS, RETAIN_SIGNINS_DAYS: '' } })));
  assert.equal(warn.retention!.status, 'warn');
  assert.equal(exitCode(Object.values(warn)), 0, 'a warning alone does not fail');
  const mcpNoMfa = byKey(await checkAll(context(passing(), [], { mcpVars: { PQ_VERIFY_KEYS_V2: VALID_VERIFY_KEYS, RETAIN_SIGNINS_DAYS: '90', RETAIN_AUDIT_DAYS_AFTER_CLOSE: '365' } })));
  assert.equal(mcpNoMfa.pq_auth!.status, 'drift');
  const emptyKeyring = byKey(await checkAll(context(passing(), [], { mcpVars: { REQUIRE_MFA: '1', PQ_VERIFY_KEYS_V2: '{"keys":[]}', RETAIN_SIGNINS_DAYS: '90', RETAIN_AUDIT_DAYS_AFTER_CLOSE: '365' } })));
  assert.equal(emptyKeyring.pq_auth!.status, 'drift');
  const verifyKeySecret = passing();
  verifyKeySecret[`GET ${A}/workers/scripts/legallas-mcp/secrets`] = [{ name: 'PQ_VERIFY_KEYS_V2' }];
  const withSecretKey = byKey(await checkAll(context(verifyKeySecret, [], { mcpVars: { REQUIRE_MFA: '1', RETAIN_SIGNINS_DAYS: '90', RETAIN_AUDIT_DAYS_AFTER_CLOSE: '365' } })));
  assert.equal(withSecretKey.pq_auth!.status, 'pass', 'PQ_VERIFY_KEYS_V2 may be set as var or secret');
  const missingVerifyKey = byKey(await checkAll(context(passing(), [], { mcpVars: { REQUIRE_MFA: '1', RETAIN_SIGNINS_DAYS: '90', RETAIN_AUDIT_DAYS_AFTER_CLOSE: '365' } })));
  assert.equal(missingVerifyKey.pq_auth!.status, 'drift');
  const tlsObserve = byKey(await checkAll(context(passing(), [], { pqAuth: { webScript: 'legallas-web', webFlags: ['webcrypto_modern_algorithms'], webVars: { REQUIRE_MFA: '1', PQ_TLS_MODE: 'observe' }, mcpScript: 'legallas-mcp' } })));
  assert.equal(tlsObserve.pq_auth!.status, 'warn');
  const missingFlag = byKey(await checkAll(context(passing(), [], { pqAuth: { webScript: 'legallas-web', webFlags: ['nodejs_compat'], webVars: { REQUIRE_MFA: '1', PQ_TLS_MODE: 'enforce' }, mcpScript: 'legallas-mcp' } })));
  assert.equal(missingFlag.pq_auth!.status, 'drift');
  const legacyVar = byKey(await checkAll(context(passing(), [], { pqAuth: { webScript: 'legallas-web', webFlags: ['webcrypto_modern_algorithms'], webVars: { REQUIRE_MFA: '1', PQ_TLS_MODE: 'enforce', ACCESS_AUD: 'legacy' }, mcpScript: 'legallas-mcp' } })));
  assert.equal(legacyVar.pq_auth!.status, 'drift');
});

test('a 403 on any row makes it unreadable: exit 2, with the token hint', async () => {
  for (const key of Object.keys(passing())) {
    const world = passing();
    world[key] = 403;
    const rows = await checkAll(context(world));
    const bad = rows.filter((r) => r.status === 'error');
    assert.equal(bad.length, 1, key);
    assert.match(bad[0]!.detail, /403.*permission/);
    assert.equal(exitCode(rows), 2);
  }
});

test('--apply fixes only the Apply rows, one rule at a time, and never PUTs an entrypoint', async () => {
  const world = passing();
  for (const phase of ['http_request_firewall_custom', 'http_ratelimit', 'http_request_firewall_managed']) world[`GET ${Z}/rulesets/phases/${phase}/entrypoint`] = 404;
  world[`GET ${Z}/security-center/securitytxt`] = 404;
  world[`GET ${Z}/bot_management`] = { fight_mode: true };
  world[`GET ${Z}/settings/always_use_https`] = { value: 'off' };
  world[`GET ${A}/r2/buckets/${BUCKET}/lock`] = { rules: [{ id: 'mine', prefix: 'runs/', enabled: true, condition: { type: 'Indefinite' } }] };
  world[`GET ${A}`] = { settings: { enforce_twofactor: false } };
  const calls: Call[] = [];
  const lines: string[] = [];
  const code = await harden({ mode: 'apply' }, context(world, calls, { contact: 'mailto:security@example.com' }), (line) => lines.push(line));
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.ok(writes.every((c) => !c.path.includes('/entrypoint')), 'no write to an entrypoint');
  assert.ok(writes.every((c) => c.method === 'POST' || c.method === 'PUT'));
  const allowed = [/\/r2\/buckets\/[^/]+\/lock$/, /\/security-center\/securitytxt$/, /\/rulesets$/, /\/rulesets\/[^/]+\/rules$/];
  for (const write of writes) assert.ok(allowed.some((re) => re.test(write.path)), `unexpected write ${write.method}`);
  assert.ok(!writes.some((c) => /settings|bot_management|access|workflows|\/accounts\/[a-f]+$/.test(c.path)), 'check-only rows untouched');
  // Lock: the owner's own rule is sent back with the new one.
  const lock = writes.find((c) => c.path.endsWith('/lock'))!;
  assert.deepEqual((lock.body as { rules: { id: string }[] }).rules.map((r) => r.id), ['mine', 'keep-objects-30-days']);
  // Custom rules: the first creates the phase ruleset, each other is its own POST; hosts swapped in.
  const custom = writes.filter((c) => c.path.endsWith('/rulesets') && (c.body as { phase: string }).phase === 'http_request_firewall_custom');
  assert.equal(custom.length, 1);
  assert.equal((custom[0]!.body as { rules: unknown[] }).rules.length, 1);
  assert.equal(writes.filter((c) => c.path.endsWith('/rules')).length, rules.custom.length - 1);
  const bodies = JSON.stringify(writes.map((c) => c.body));
  assert.match(bodies, /room\.doe-harbor\.test/);
  assert.match(bodies, /mcp\.room\.doe-harbor\.test/);
  assert.doesNotMatch(bodies, /room\.example\.com/);
  const rate = writes.filter((c) => (c.body as { phase?: string })?.phase === 'http_ratelimit');
  assert.equal(rate.length, 1);
  assert.equal((rate[0]!.body as { rules: { expression: string }[] }).rules[0]!.expression, SCOPED_RATE, 'Pro: rule 1 names the MCP host');
  assert.ok(lines.some((l) => l.startsWith('APPLY')));
  assert.equal(code, 1, 'the fake still answers 404 afterwards, so rows still drift');
});

test('--apply leaves a filled rate-limit slot and an existing security.txt alone', async () => {
  const world = passing();
  world[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = { id: 'd'.repeat(32), rules: [{ ref: 'owners-own', expression: 'http.request.uri.path eq "/x"' }] };
  world[`GET ${Z}/security-center/securitytxt`] = { enabled: false, contact: ['mailto:security@example.com'] };
  const calls: Call[] = [];
  await harden({ mode: 'apply' }, context(world, calls, { contact: 'mailto:security@example.com' }), () => undefined);
  assert.deepEqual(calls.filter((c) => c.method !== 'GET'), []);
});

/** One phase's entrypoint for a world, with rule ids. */
const entry = (id: string, list: Record<string, unknown>[]) => ({ id, rules: list });

test('rule 1 on the Free plan: path only passes, and --apply adds it path only', async () => {
  const world = passing();
  world[`GET ${Z}`] = { id: ZONE, plan: { legacy_id: 'free' } };
  world[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = entry('d'.repeat(32), [{ id: 'r1', ref: rules.rateLimit.ref, enabled: true, expression: rules.rateLimit.expression }]);
  const row = byKey(await checkAll(context(world))).rate_limit!;
  assert.equal(row.status, 'pass');
  assert.match(row.detail, /path only/, 'the plan was read');
  world[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = 404;
  const calls: Call[] = [];
  await harden({ mode: 'apply' }, context(world, calls), () => undefined);
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.equal(writes.length, 1);
  assert.equal((writes[0]!.body as { rules: { expression: string }[] }).rules[0]!.expression, rules.rateLimit.expression);
});

test('Pro: ours naming no room host drift, and --apply narrows each with one PATCH', async () => {
  const world = passing();
  const probes = rules.custom.find((r) => r.ref === 'legallas_scanner_probes')!;
  const bare = probes.expression.slice(probes.expression.indexOf(' and (') + ' and '.length);
  world[`GET ${Z}/rulesets/phases/http_request_firewall_custom/entrypoint`] = entry(
    'c'.repeat(32),
    rules.custom.map((r) => (r === probes ? { id: 'r4', ref: r.ref, enabled: true, expression: bare } : { id: `id-${r.ref}`, ref: r.ref, enabled: true, expression: forRoom(r.expression, hosts) })),
  );
  // The owner tuned rule 1: a higher limit and a challenge. Narrowing keeps both.
  const tuned = { requests_per_period: 40, period: 60, characteristics: ['cf.colo.id', 'ip.src'], mitigation_timeout: 60 };
  world[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = entry('d'.repeat(32), [
    { id: 'r1', version: '3', last_updated: '2026-11-01T00:00:00Z', ref: rules.rateLimit.ref, description: 'tuned', action: 'managed_challenge', ratelimit: tuned, enabled: false, expression: rules.rateLimit.expression },
  ]);
  const rows = byKey(await checkAll(context(world)));
  assert.equal(rows.custom_rules!.status, 'drift');
  assert.equal(rows.rate_limit!.status, 'drift');
  const calls: Call[] = [];
  await harden({ mode: 'apply' }, context(world, calls), () => undefined);
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(writes.map((c) => `${c.method} ${c.path}`), [`PATCH ${Z}/rulesets/${'c'.repeat(32)}/rules/r4`, `PATCH ${Z}/rulesets/${'d'.repeat(32)}/rules/r1`]);
  const [custom, rate] = writes.map((c) => c.body as Record<string, unknown>);
  assert.deepEqual([custom!.ref, custom!.expression, custom!.enabled], [probes.ref, forRoom(probes.expression, hosts), true]);
  assert.deepEqual(rate, { ref: rules.rateLimit.ref, description: 'tuned', action: 'managed_challenge', ratelimit: tuned, expression: SCOPED_RATE, enabled: false }, 'only the expression changes; it stays off');
});

test('Pro: ours naming another host drift, and --apply leaves them for the step', async () => {
  const world = passing();
  const other = 'http.host eq "other.example.test"';
  const probes = rules.custom.find((r) => r.ref === 'legallas_scanner_probes')!;
  const bare = probes.expression.slice(probes.expression.indexOf(' and (') + ' and '.length);
  world[`GET ${Z}/rulesets/phases/http_request_firewall_custom/entrypoint`] = entry(
    'c'.repeat(32),
    rules.custom.map((r) => (r === probes ? { id: 'r4', ref: r.ref, enabled: true, expression: `${other} and ${bare}` } : { id: `id-${r.ref}`, ref: r.ref, enabled: true, expression: forRoom(r.expression, hosts) })),
  );
  world[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = entry('d'.repeat(32), [{ id: 'r1', ref: rules.rateLimit.ref, enabled: true, expression: `${other} and ${rules.rateLimit.expression}` }]);
  const rows = byKey(await checkAll(context(world)));
  assert.equal(rows.custom_rules!.status, 'drift');
  assert.equal(rows.custom_rules!.apply, undefined);
  assert.equal(rows.rate_limit!.status, 'drift');
  assert.equal(rows.rate_limit!.apply, undefined);
  const calls: Call[] = [];
  await harden({ mode: 'apply' }, context(world, calls), () => undefined);
  assert.deepEqual(calls.filter((c) => c.method !== 'GET'), []);
  assert.ok(namesAnyHost(other) && !namesAnyHost(rules.rateLimit.expression));
});

test('Pro: a hand-added "/token" rule naming no host drifts, and --apply leaves it', async () => {
  const world = passing();
  world[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = entry('d'.repeat(32), [{ id: 'h1', enabled: true, expression: rules.rateLimit.expression }]);
  const row = byKey(await checkAll(context(world))).rate_limit!;
  assert.equal(row.status, 'drift');
  assert.equal(row.apply, undefined);
  const calls: Call[] = [];
  await harden({ mode: 'apply' }, context(world, calls), () => undefined);
  assert.deepEqual(calls.filter((c) => c.method !== 'GET'), []);
});

test('Pro with no MCP host in the configs: rule 1 drifts and --apply writes nothing for it', async () => {
  for (const slot of [404, entry('d'.repeat(32), [{ id: 'r1', ref: rules.rateLimit.ref, enabled: true, expression: rules.rateLimit.expression }])]) {
    const world = passing();
    world[`GET ${Z}/rulesets/phases/http_ratelimit/entrypoint`] = slot;
    const row = byKey(await checkAll(context(world, [], { hosts: { room: ROOM } }))).rate_limit!;
    assert.equal(row.status, 'drift');
    assert.equal(row.apply, undefined);
  }
});

test('the zone is the longest suffix match and must be this account\'s', async () => {
  const zones = [
    { id: 'z-short', name: 'doe-harbor.test', account: { id: ACCOUNT } },
    { id: 'z-long', name: 'room.doe-harbor.test', account: { id: ACCOUNT } },
  ];
  const api = cloudflareApi(async () => TOKEN, fakeFetch({ [`GET /zones?account.id=${ACCOUNT}&per_page=50&page=1`]: zones }, []));
  assert.equal(await findZone(api, ACCOUNT, [ROOM, MCP]), 'z-long');
  const foreign = cloudflareApi(async () => TOKEN, fakeFetch({ [`GET /zones?account.id=${ACCOUNT}&per_page=50&page=1`]: [{ id: 'z', name: 'doe-harbor.test', account: { id: 'c'.repeat(32) } }] }, []));
  await assert.rejects(findZone(foreign, ACCOUNT, [ROOM]), /not this account/);
  await assert.rejects(findZone(api, ACCOUNT, ['elsewhere.test']), /No zone/);
});

test('output and the report carry no hostname, id, bucket or token', async () => {
  const world = passing();
  world[`GET ${A}`] = 403;
  world[`GET ${Z}/bot_management`] = { fight_mode: true };
  const lines: string[] = [];
  let html = '';
  await harden({ mode: 'check', report: 'r.html' }, context(world), (l) => lines.push(l), (_f, h) => (html = h));
  const text = `${lines.join('\n')}\n${html}`;
  for (const secret of [ROOM, MCP, ACCOUNT, ZONE, BUCKET, TOKEN, 'app-1', 'aud-1', 'run-backup']) assert.equal(text.split(secret).length, 1, secret);
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /Restore drill: 47 of 90 days/);
  assert.doesNotMatch(html, /<script|src=|href=/);
});

test('PQ Auth secret check flags missing web secrets without leaking names beyond metadata', async () => {
  const world = passing();
  world[`GET ${A}/workers/scripts/legallas-web/secrets`] = [{ name: 'PQ_SIGNING_SEED_V2' }];
  const row = byKey(await checkAll(context(world))).pq_auth!;
  assert.equal(row.status, 'drift');
  assert.match(row.detail, /PQ_KEM_PRIVATE_SEED_V1/);
  assert.match(row.detail, /PASSWORD_PEPPER/);
});

test('arguments and host swaps', () => {
  assert.deepEqual(parseArgs(['--check']), { mode: 'check' });
  assert.deepEqual(parseArgs(['--apply', '--report', 'x.html']), { mode: 'apply', report: 'x.html' });
  for (const bad of [[], ['--check', '--apply'], ['--report'], ['--force']]) assert.throws(() => parseArgs(bad), /usage/);
  assert.equal(forRoom('http.host eq "mcp.room.example.com" or http.host eq "room.example.com"', hosts), `http.host eq "${MCP}" or http.host eq "${ROOM}"`);
  assert.equal(forRoom('http.host eq "mcp.room.example.com"', { room: ROOM }), null);
});

test('every custom rule names a room host, so a shared zone keeps its other sites', () => {
  for (const rule of rules.custom) {
    const expression = forRoom(rule.expression, hosts)!;
    assert.match(expression, /http\.host (eq|in) [{"]/, rule.ref);
    assert.ok(expression.includes(`"${ROOM}"`) || expression.includes(`"${MCP}"`), rule.ref);
    assert.ok(!expression.includes('example.com'), rule.ref);
  }
  const probes = rules.custom.find((r) => r.ref === 'legallas_scanner_probes')!;
  assert.ok(forRoom(probes.expression, hosts)!.startsWith(`http.host in {"${ROOM}" "${MCP}"} and (`));
  assert.equal(forRoom(probes.expression, { room: ROOM }), null, 'no MCP host: not addable');
  assert.equal(forRoom(probes.expression, {}), null);
  assert.ok(!namesRoomHost(`http.host eq "x.${ROOM}"`, hosts), 'a whole quoted host only');
  assert.ok(!namesRoomHost('http.host eq ""', { room: '' }));
});

test('edge-rules.json is the README "Edge rules" table', () => {
  const readme = readFileSync(path.join(import.meta.dirname, '..', 'README.md'), 'utf8');
  const section = readme.slice(readme.indexOf('## Edge rules'));
  const table = [...section.matchAll(/^\| (\d) \| [^|]+ \| `(.+)` \| [^|]+ \|$/gm)].map((m) => [Number(m[1]), m[2]] as const);
  assert.deepEqual(
    table.map(([, expression]) => expression),
    [rules.rateLimit, ...rules.custom].map((r) => r.expression),
  );
  assert.equal(new Set([rules.rateLimit, ...rules.custom].map((r) => r.ref)).size, 5);
});
