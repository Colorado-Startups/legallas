// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ACT_I_QUESTS,
  ACT_I_REGIONS,
  FIGHT_DECIDING_RUNES,
  FOUNDER_MISSIONS,
  JOURNEY_RUNES,
  PROCESS_QUESTS,
  PROCESS_TRACKS,
  TRACK_DEFAULT_FOLDER,
  buildCommercialPlaybook,
  buildConflictBrief,
  buildEquityBlueprint,
  calculateSafeModel,
  computeMissionProgress,
  computeRealReadiness,
  formatEmberClock,
  guideSpeechFor,
  levelProgress,
  mergeActIState,
  parseChecklistTelemetry,
  type EntityDecisionView,
  type RoomSnapshot,
} from './quests-model.ts';

test('computeRealReadiness stays at low baseline when nothing is done and advances strictly from real actions', () => {
  const empty: RoomSnapshot = {
    entity: null,
    starterInitialized: false,
    foldersReady: 0,
    totalDocuments: 0,
    starterFolders: [],
    checklistItems: [],
    pendingProposals: 0,
    saveableProposals: [],
    holdActive: false,
    holdCustodians: 0,
  };
  const base = computeRealReadiness(empty, 'entity-forge');
  assert.equal(base.overallPct, 0);
  assert.equal(base.tier, 'Pre-Formation');
  assert.equal(base.byTrack['entity-forge'].pct, 0);
  assert.equal(base.byTrack['dataroom-vault'].pct, 0);
  assert.equal(base.byTrack['litigation-shield'].pct, 0);
  assert.equal(base.byTrack['entity-forge'].state, 'active');

  const populated: RoomSnapshot = {
    entity: {
      entityPath: 'de_ccorp',
      incorporationDate: '2026-11-25',
      election83bDue: '2026-12-25',
      election83bFiled: true,
      daysLeft: 15,
      emberStatus: 'filed',
      registeredAgent: 'Cogency Global',
      decidedBy: 'owner@example.test',
      decidedAt: '2026-12-01T00:00:00.000Z',
    },
    starterInitialized: true,
    foldersReady: 6,
    totalDocuments: 12,
    starterFolders: [
      { id: '01_Formation', title: 'Formation', guidePresent: true, fileCount: 2 },
      { id: '02_Equity_and_Cap_Table', title: 'Equity', guidePresent: true, fileCount: 2 },
      { id: '03_IP_and_Inventions', title: 'IP', guidePresent: true, fileCount: 1 },
      { id: '04_Commercial_and_Hiring', title: 'Commercial', guidePresent: true, fileCount: 2 },
      { id: '05_Fundraising', title: 'Fundraising', guidePresent: true, fileCount: 2 },
      { id: '06_Disputes_and_Compliance', title: 'Disputes', guidePresent: true, fileCount: 1 },
    ],
    checklistItems: [
      { id: 'formation.bylaws', title: 'Bylaws', status: 'in_place', relationship: 'company-and-state' },
      { id: 'intellectual-property.piia', title: 'PIIA', status: 'in_place', relationship: 'ip-and-assets' },
      { id: 'commercial.msa', title: 'MSA', status: 'in_place', relationship: 'customers-vendors-and-partners' },
      { id: 'financing.safe', title: 'SAFE', status: 'in_place', relationship: 'company-and-investors' },
    ],
    pendingProposals: 0,
    saveableProposals: [],
    holdActive: true,
    holdCustodians: 2,
  };
  const live = computeRealReadiness(populated, 'litigation-shield');
  assert.equal(live.byTrack['entity-forge'].pct, 100);
  assert.equal(live.byTrack['entity-forge'].state, 'complete');
  assert.equal(live.byTrack['dataroom-vault'].pct, 100);
  assert.equal(live.byTrack['litigation-shield'].badgeText, 'HOLD ON');
  assert.ok(live.overallPct >= 85);
  assert.equal(live.tier, 'Citadel Ready');

  const speech = guideSpeechFor('dataroom-vault', 'Legolas', live, populated);
  assert.match(speech, /Legolas \(6\/6\)/);
});

test('SAFE dilution calculator and artifact builders emit structured UPL-clean Markdown', () => {
  const safe = calculateSafeModel({ raiseUsd: 1_000_000, capUsd: 10_000_000, optionPoolPct: 10, instrument: 'post_money_safe' });
  assert.equal(safe.investorPct, 10);
  assert.equal(safe.foundersPct, 80);
  assert.match(safe.summaryMarkdown, /SEC Form D on EDGAR within 15 calendar days/);

  const pre = calculateSafeModel({ raiseUsd: 2_000_000, capUsd: 8_000_000, optionPoolPct: 10, instrument: 'pre_money_safe' });
  assert.equal(pre.investorPct, 20);
  assert.equal(pre.impliedPostMoney, 10_000_000);

  assert.match(buildEquityBlueprint({ founderCount: 2, vestingYears: 4, cliffMonths: 12, optionPoolPct: 10, allPiiaSigned: true }), /4 years monthly, 12-month/);
  assert.match(buildCommercialPlaybook({ governingState: 'Colorado', liabilityMonths: 12, paymentDays: 30 }), /12 months of fees paid/);
  assert.match(buildConflictBrief({ matterLabel: 'Notice A', counterparty: 'Acme', custodians: 'ops@co', notes: 'Hold active.' }), /Counterparty/);
});

test('Journey constants retain 6 tracks, 12 runes, and zero trademark literals in quest labels', () => {
  assert.equal(PROCESS_TRACKS.length, 6);
  assert.equal(PROCESS_QUESTS.length, 24);
  assert.equal(JOURNEY_RUNES.length, 12);
  assert.ok(JOURNEY_RUNES.every((r) => r.important === true));
  for (const q of PROCESS_QUESTS) {
    assert.doesNotMatch(q.deepLinkLabel, /\blegolas\b/i, q.id);
  }
});

test('Act I backward-compatible helpers preserve 5 regions, 10 quests, ranks, and Ember Clock', () => {
  assert.equal(ACT_I_REGIONS.length, 5);
  assert.equal(ACT_I_QUESTS.length, 10);
  assert.ok(FIGHT_DECIDING_RUNES.every((r) => r.important === true));
  const merged = mergeActIState([
    {
      id: 'act1-entity-select',
      act: 'formation',
      region: 'entity-forge',
      status: 'complete',
      xp: 100,
      startedAt: '2026-12-01T00:00:00.000Z',
      completedAt: '2026-12-01T00:05:00.000Z',
      updatedBy: 'owner@example.test',
      updatedAt: '2026-12-01T00:05:00.000Z',
    },
  ]);
  assert.equal(merged[0]?.completed, 1);
  assert.equal(merged[0]?.total, 2);

  assert.deepEqual(levelProgress(375), { level: 2, xpInLevel: 125, xpForNext: 250, pct: 50, rank: 'Charter Architect' });
  assert.equal(formatEmberClock(null).status, 'unscheduled');

  const base: EntityDecisionView = {
    entityPath: 'de_ccorp',
    incorporationDate: '2026-11-25',
    election83bDue: '2026-12-25',
    election83bFiled: false,
    daysLeft: 6,
    emberStatus: 'urgent',
    registeredAgent: 'Registered Agent Inc.',
    decidedBy: 'owner@example.test',
    decidedAt: '2026-12-01T00:00:00.000Z',
  };
  assert.equal(formatEmberClock(base).status, 'urgent');
  const parsed = parseChecklistTelemetry({
    counts: { in_place: 5 },
    items: [
      {
        id: 'formation.bylaws',
        title: 'Adopt Bylaws',
        status: 'in_place',
        matches: [{ id: 'm1', documentId: 'd1', where: '01_Formation/bylaws.pdf', href: '/doc/?id=d1', control: 4, signed: 'yes' }],
      },
    ],
  });
  assert.equal(parsed?.matched, 5);
  assert.equal(parsed?.total, 1);
  assert.equal(parsed?.items[0]?.title, 'Adopt Bylaws');
  assert.equal(parsed?.items[0]?.matches?.[0]?.where, '01_Formation/bylaws.pdf');
});

test('FOUNDER_MISSIONS, TRACK_DEFAULT_FOLDER, and computeMissionProgress guide next action cleanly', () => {
  assert.equal(FOUNDER_MISSIONS.length, 3);
  assert.equal(TRACK_DEFAULT_FOLDER['fundraising-round'], '05_Fundraising');
  assert.equal(TRACK_DEFAULT_FOLDER['ip-team'], '03_IP_and_Inventions');

  const emptyRoom: RoomSnapshot = {
    entity: null,
    starterInitialized: false,
    foldersReady: 0,
    totalDocuments: 0,
    starterFolders: [],
    checklistItems: [{ id: 'intellectual-property.piia', title: 'PIIA', status: 'missing', relationship: 'ip-and-assets' }],
    pendingProposals: 0,
    saveableProposals: [],
    holdActive: false,
    holdCustodians: 0,
  };
  const readiness = computeRealReadiness(emptyRoom, 'entity-forge');

  const launch = computeMissionProgress('launch', readiness, emptyRoom);
  assert.equal(launch.pct, 0);
  assert.equal(launch.nextTrackId, 'entity-forge');
  assert.equal(launch.nextActionKind, 'focus-station');

  const fundraise = computeMissionProgress('fundraise', readiness, emptyRoom);
  assert.equal(fundraise.nextTrackId, 'dataroom-vault');
  assert.equal(fundraise.nextActionKind, 'forge-folders');

  const conflict = computeMissionProgress('conflict', readiness, emptyRoom);
  assert.equal(conflict.nextTrackId, 'litigation-shield');
  assert.equal(conflict.nextActionKind, 'open-hold');
});
