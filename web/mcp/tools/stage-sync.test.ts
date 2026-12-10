// SPDX-License-Identifier: Apache-2.0
// legallas_stage_sync (mcp/tools/stage-sync.ts) and legallas:// MCP resources (mcp/resources.ts) through the real
// MCP handler on real SQLite: PROPOSALS_ENABLED gating, SEP-1036 URL elicitation handoff, Copilot 10-tool ceiling,
// PII guard, and fail-closed resource access for non-members, unticked notices, and deal-room guests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOM_READER } from '../../worker/auth.ts';
import { BASELINE } from '../../worker/checklist-baseline.ts';
import { saveStartupProfile } from '../../worker/startup-profile.ts';
import { testDb } from '../../worker/sqlite-d1.ts';
import { LAW_TOOL_NAME, ROOM_ORIGIN, STAGE_SYNC_TOOL_NAME, TOOL_NAMES, type McpEnv, type Props } from '../contract.ts';
import { RESOURCE_URIS } from '../resources.ts';
import { INSTRUCTIONS, instructionsFor, PROPOSE_INSTRUCTION, runTool, serveMcp } from '../server.ts';
import { withToolPrefix } from '../tool-prefix.ts';
import { stageSyncTool } from './stage-sync.ts';

const OWNER_EMAIL = 'founder@example.test';
const COUNSEL_EMAIL = 'ada@firm.example';
const READ_ONLY: Props = { email: COUNSEL_EMAIL, role: 'counsel', clientId: 'client-1', clientName: 'Claude' };
const COUNSEL: Props = { ...READ_ONLY, propose: true };
const OWNER: Props = { email: OWNER_EMAIL, role: 'owner', clientId: 'client-1', clientName: 'Claude', propose: true };
const GUEST: Props = { email: 'ivy@fund.example', role: ROOM_READER, clientId: 'client-1', clientName: 'Claude', propose: true };

function room(vars: Record<string, string> = { PROPOSALS_ENABLED: '1', CHECKLIST_ENABLED: '1', ROOMS_ENABLED: '1' }) {
  const { db, sqlite } = testDb();
  sqlite.exec(`
    INSERT INTO members (email, role, name) VALUES ('${OWNER_EMAIL}', 'owner', 'Founder'), ('${COUNSEL_EMAIL}', 'counsel', NULL);
    INSERT INTO rooms (id, kind, name, created_by) VALUES ('aaaaaaaa-0000-4000-8000-000000000001', 'deal', 'Seed', 'owner');
    INSERT INTO room_members (id, room_id, email, role, invited_by, invited_at, accept_by, expires_at)
      VALUES ('bbbbbbbb-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', '${GUEST.email}', 'investor', 'owner', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
  `);
  const env = { DB: db, TEAM_DOMAIN: '', ACCESS_AUD: '', ...vars } as unknown as McpEnv;
  return { db, sqlite, env };
}

async function rpc(env: McpEnv, method: string, params: Record<string, unknown>, props: Props = COUNSEL) {
  const request = new Request('https://mcp.example.test/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await (await serveMcp(request, env, props)).text();
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  assert.ok(data, `an SSE data line in: ${text.slice(0, 200)}`);
  return JSON.parse(data.slice('data: '.length));
}

test('Copilot 10-tool ceiling: stage_sync is outside TOOL_NAMES, mcp-tools.json, and base INSTRUCTIONS', () => {
  assert.equal((TOOL_NAMES as readonly string[]).includes(STAGE_SYNC_TOOL_NAME), false);
  const mcpTools = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'connect', 'copilot', 'appPackage', 'mcp-tools.json'), 'utf8')) as {
    tools: { name: string }[];
  };
  assert.deepEqual(
    mcpTools.tools.map((t) => t.name),
    [...TOOL_NAMES, LAW_TOOL_NAME],
  );
  assert.equal(INSTRUCTIONS.includes(STAGE_SYNC_TOOL_NAME), false);
  assert.equal(PROPOSE_INSTRUCTION.includes(STAGE_SYNC_TOOL_NAME), true);
  assert.ok(instructionsFor(true, true, true).length <= 2000);
  assert.ok(withToolPrefix(instructionsFor(true, true, true), `a${'b'.repeat(15)}_`).length <= 2048);
});

test('legallas_stage_sync is gated by PROPOSALS_ENABLED and consent, and blocks guests', async (t) => {
  t.mock.method(console, 'error', () => {});
  const off = room({});
  const offNames = ((await rpc(off.env, 'tools/list', {})).result.tools as { name: string }[]).map((x) => x.name);
  assert.equal(offNames.includes(STAGE_SYNC_TOOL_NAME), false);

  const on = room();
  const roNames = ((await rpc(on.env, 'tools/list', {}, READ_ONLY)).result.tools as { name: string }[]).map((x) => x.name);
  assert.equal(roNames.includes(STAGE_SYNC_TOOL_NAME), false);
  const onNames = ((await rpc(on.env, 'tools/list', {}, COUNSEL)).result.tools as { name: string }[]).map((x) => x.name);
  assert.equal(onNames.includes(STAGE_SYNC_TOOL_NAME), true);

  const guestBlocked = await runTool(
    stageSyncTool,
    { title: 'Sync', summary: 'Try', profile: { companyName: 'Harbor Labs, Inc.' } },
    on.env,
    GUEST,
    undefined,
    new Date(),
  );
  assert.equal(guestBlocked.isError, true);
  assert.match((guestBlocked.content[0] as { text: string }).text, /^forbidden:/);
});

test('legallas_stage_sync validates inputs, blocks PII, stages in mcp_changesets, and returns SEP-1036 URL elicitation', async () => {
  const { env, sqlite } = room();
  const pii = await rpc(env, 'tools/call', {
    name: STAGE_SYNC_TOOL_NAME,
    arguments: { title: 'Sync', summary: 'Has SSN 123-45-6789', profile: { companyName: 'Harbor Labs, Inc.' } },
  });
  assert.equal(pii.result.isError, true);
  assert.match(pii.result.content[0].text, /^pii_detected:/);

  const empty = await rpc(env, 'tools/call', {
    name: STAGE_SYNC_TOOL_NAME,
    arguments: { title: 'Empty', summary: 'Nothing here' },
  });
  assert.equal(empty.result.isError, true);
  assert.match(empty.result.content[0].text, /^invalid_arguments:/);

  const extra = await rpc(env, 'tools/call', {
    name: STAGE_SYNC_TOOL_NAME,
    arguments: { title: 'Bad', summary: 'Extra', status: 'approved', profile: { companyName: 'Harbor Labs, Inc.' } },
  });
  assert.equal(extra.result.isError, true);

  const noChecklistEnv = room({ PROPOSALS_ENABLED: '1' }).env;
  const checkOff = await rpc(noChecklistEnv, 'tools/call', {
    name: STAGE_SYNC_TOOL_NAME,
    arguments: { title: 'Checklist', summary: 'Update', checklist: [{ itemId: BASELINE.items[0]!.id, applies: false }] },
  });
  assert.equal(checkOff.result.isError, true);
  assert.match(checkOff.result.content[0].text, /^not_found:/);

  const out = await rpc(env, 'tools/call', {
    name: STAGE_SYNC_TOOL_NAME,
    arguments: {
      title: 'Sync Delaware incorporation',
      summary: 'Update company facts and vesting clause.',
      profile: { companyName: 'Harbor Labs, Inc.', entityType: 'delaware-c-corporation', formationDate: '2026-03-01' },
      clauses: [{ clauseId: 'vesting', optionKey: 'double_trigger', rationale: 'Standard terms' }],
      checklist: [{ itemId: BASELINE.items[0]!.id, applies: false }],
    },
  });
  assert.equal(out.result.isError, undefined, JSON.stringify(out.result));
  const payload = JSON.parse(out.result.content[0].text) as {
    changeset: { id: string; status: string; review_link: string };
    elicitation: { mode: string; elicitationId: string; url: string; message: string };
  };
  const expectedUrl = `${ROOM_ORIGIN}/proposals/?changeset=${payload.changeset.id}`;
  assert.equal(payload.changeset.status, 'pending');
  assert.equal(payload.changeset.review_link, expectedUrl);
  assert.deepEqual(payload.elicitation, {
    mode: 'url',
    elicitationId: payload.changeset.id,
    url: expectedUrl,
    message: 'Review and approve staged changeset "Sync Delaware incorporation" in the room.',
  });

  // Staged only: live tables are untouched until owner approves in /proposals/.
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_changesets').get()?.n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM startup_profiles').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM clause_decisions').get()?.n, 0);
});

test('legallas://profile, legallas://checklist, and legallas://readiness serve room state and fail closed on guests and non-members', async () => {
  const { db, env } = room();
  await saveStartupProfile(db, { email: OWNER_EMAIL }, { companyName: 'Harbor Labs, Inc.', entityType: 'delaware-c-corporation' }, new Date('2026-03-10T10:00:00.000Z'));

  const listed = await rpc(env, 'resources/list', {}, OWNER);
  const uris = (listed.result.resources as { uri: string }[]).map((r) => r.uri);
  for (const uri of Object.values(RESOURCE_URIS)) assert.ok(uris.includes(uri), uri);

  const profileRes = await rpc(env, 'resources/read', { uri: RESOURCE_URIS.profile }, COUNSEL);
  const profileJson = JSON.parse(profileRes.result.contents[0].text) as { profile: { companyName: string }; fieldMap: Record<string, string> };
  assert.equal(profileJson.profile.companyName, 'Harbor Labs, Inc.');
  assert.equal(profileJson.fieldMap.COMPANY_NAME, 'Harbor Labs, Inc.');

  const checklistRes = await rpc(env, 'resources/read', { uri: RESOURCE_URIS.checklist }, COUNSEL);
  const checklistJson = JSON.parse(checklistRes.result.contents[0].text) as { enabled: boolean; entityLabel: string };
  assert.equal(checklistJson.enabled, true);
  assert.equal(checklistJson.entityLabel, 'Delaware C corporation');

  const readinessRes = await rpc(env, 'resources/read', { uri: RESOURCE_URIS.readiness }, OWNER);
  const readinessJson = JSON.parse(readinessRes.result.contents[0].text) as { entity: { companyName: string }; dataroom: { folders: unknown[] } };
  assert.equal(readinessJson.entity.companyName, 'Harbor Labs, Inc.');
  assert.equal(readinessJson.dataroom.folders.length, 6);

  // Guest does not see legallas:// resources listed and cannot read them even directly.
  const guestList = await rpc(env, 'resources/list', {}, GUEST);
  const guestUris = (guestList.result.resources as { uri: string }[]).map((r) => r.uri);
  for (const uri of Object.values(RESOURCE_URIS)) assert.equal(guestUris.includes(uri), false, uri);

  const guestRead = await rpc(env, 'resources/read', { uri: RESOURCE_URIS.profile }, GUEST);
  assert.ok(guestRead.error, 'guest read refused');

  const removedRead = await rpc(env, 'resources/read', { uri: RESOURCE_URIS.profile }, { ...COUNSEL, email: 'removed@example.test' });
  assert.ok(removedRead.error, 'non-member read refused');
});
