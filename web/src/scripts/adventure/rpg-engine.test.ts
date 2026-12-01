// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeRealReadiness, type ChecklistItemLite, type RoomSnapshot } from './quests-model.ts';
import {
  BOSS_CATALOG,
  buildBossEncounter,
  buildOutcomeLedger,
  classifyHookshotFile,
  computeDiligenceChest,
  computeHeroVitals,
  matchWarHornChord,
  SHIELD_MAX,
  WAR_HORN_CHORDS,
} from './rpg-engine.ts';

function baseSnapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    entity: null,
    starterInitialized: false,
    foldersReady: 0,
    totalDocuments: 0,
    starterFolders: [],
    checklistItems: [],
    pendingProposals: 0,
    saveableProposals: [],
    holdActive: null,
    holdCustodians: 0,
    ...overrides,
  };
}

test('computeHeroVitals reflects overdue 83(b), trap penalties, XP, and defeated table relics', () => {
  const emptySnap = baseSnapshot();
  const emptyReadiness = computeRealReadiness(emptySnap);
  const emptyVitals = computeHeroVitals(emptyReadiness, emptySnap, 0);
  assert.equal(emptyVitals.shieldHearts, SHIELD_MAX);
  assert.equal(emptyVitals.defeatedTracks.length, 0);
  assert.equal(emptyVitals.elixirLabel, 'Set 83(b) Date');

  const overdueSnap = baseSnapshot({
    foldersReady: 6,
    entity: {
      entityPath: 'de_ccorp',
      incorporationDate: '2026-09-01',
      election83bDue: '2026-10-01',
      election83bFiled: false,
      daysLeft: -15,
      emberStatus: 'overdue',
      registeredAgent: null,
      decidedBy: 'owner@example.test',
      decidedAt: '2026-10-01T00:00:00Z',
    },
  });
  const overdueReadiness = computeRealReadiness(overdueSnap);
  const penalised = computeHeroVitals(overdueReadiness, overdueSnap, 2);
  assert.equal(penalised.shieldHearts, 2);
  assert.equal(penalised.elixirUrgent, true);
  assert.equal(penalised.elixirLabel, '83(b) Overdue');
  assert.equal(penalised.defeatedTracks.includes('dataroom-vault'), true);
  assert.equal(penalised.relics.find((r) => r.trackId === 'dataroom-vault')?.unlocked, true);
  assert.ok(penalised.xp > emptyVitals.xp);
});

test('buildBossEncounter exposes active moves and transitions to 0 HP when cleared', () => {
  const openSnap = baseSnapshot();
  const openEncounter = buildBossEncounter('ip-team', computeRealReadiness(openSnap), openSnap);
  assert.equal(openEncounter.defeated, false);
  assert.equal(openEncounter.hp, 100);
  assert.equal(openEncounter.moves.length, 3);
  assert.equal(openEncounter.moves.filter((m) => m.trap).length, 1);

  const doneSnap = baseSnapshot({
    foldersReady: 6,
    starterFolders: [
      { id: '01_Formation', title: 'Formation', guidePresent: true, fileCount: 1 },
      { id: '02_Equity_and_Cap_Table', title: 'Equity', guidePresent: true, fileCount: 1 },
      { id: '03_IP_and_Inventions', title: 'IP', guidePresent: true, fileCount: 1 },
      { id: '04_Commercial_and_Hiring', title: 'Commercial', guidePresent: true, fileCount: 1 },
      { id: '05_Fundraising', title: 'Fundraising', guidePresent: true, fileCount: 1 },
      { id: '06_Disputes_and_Compliance', title: 'Disputes', guidePresent: true, fileCount: 1 },
    ],
  });
  const clearedVault = buildBossEncounter('dataroom-vault', computeRealReadiness(doneSnap), doneSnap);
  assert.equal(clearedVault.defeated, true);
  assert.equal(clearedVault.hp, 0);
});

test('computeDiligenceChest grades danger, tighten, and ready states accurately', () => {
  const lowSnap = baseSnapshot();
  const lowChest = computeDiligenceChest(computeRealReadiness(lowSnap), lowSnap);
  assert.equal(lowChest.verdict, 'danger');
  assert.equal(lowChest.meters.length, 4);

  const items: ChecklistItemLite[] = [
    { id: 'formation.charter', title: 'Signed charter', status: 'in_place' },
    { id: 'intellectual-property.piia', title: 'Founder PIIA', status: 'in_place' },
    { id: 'financing.safe', title: 'Executed SAFE', status: 'in_place' },
    { id: 'compliance-and-governance.hold', title: 'Hold Policy', status: 'in_place', relationship: 'disputes-and-regulators' },
  ];
  const fullSnap = baseSnapshot({
    foldersReady: 6,
    holdActive: true,
    holdCustodians: 2,
    entity: {
      entityPath: 'de_ccorp',
      incorporationDate: '2026-11-01',
      election83bDue: '2026-12-01',
      election83bFiled: true,
      daysLeft: 10,
      emberStatus: 'filed',
      registeredAgent: 'Registered Agent',
      decidedBy: 'owner@example.test',
      decidedAt: '2026-11-01T00:00:00Z',
    },
    starterFolders: [
      { id: '01_Formation', title: 'Formation', guidePresent: true, fileCount: 2 },
      { id: '02_Equity_and_Cap_Table', title: 'Equity', guidePresent: true, fileCount: 2 },
      { id: '03_IP_and_Inventions', title: 'IP', guidePresent: true, fileCount: 2 },
      { id: '04_Commercial_and_Hiring', title: 'Commercial', guidePresent: true, fileCount: 2 },
      { id: '05_Fundraising', title: 'Fundraising', guidePresent: true, fileCount: 3 },
      { id: '06_Disputes_and_Compliance', title: 'Disputes', guidePresent: true, fileCount: 2 },
    ],
    checklistItems: items,
  });
  const readyChest = computeDiligenceChest(computeRealReadiness(fullSnap), fullSnap);
  assert.equal(readyChest.verdict, 'ready');
  assert.ok(readyChest.score >= 75);
});

test('matchWarHornChord matches all 3 chords and returns null on unknown combinations', () => {
  assert.equal(matchWarHornChord(['C4', 'E4', 'G4'])?.id, 'song-founding');
  assert.equal(matchWarHornChord(['A4', 'D4', 'G4', 'A4'])?.id, 'song-vaults');
  assert.equal(matchWarHornChord(['E4', 'G4', 'A4'])?.id, 'song-shielding');
  assert.equal(matchWarHornChord(['C4', 'D4', 'E4']), null);
});

test('classifyHookshotFile routes filename keywords and matches open checklist rows', () => {
  const items: ChecklistItemLite[] = [
    { id: 'formation.bylaws', title: 'Adopted Bylaws', status: 'missing' },
    { id: 'formation.charter', title: 'Certificate of Incorporation (Charter)', status: 'missing' },
    { id: 'intellectual-property.piia', title: 'Founder PIIA Invention Assignment', status: 'missing' },
    { id: 'financing.safe', title: 'Executed Post-Money SAFE', status: 'missing' },
    { id: 'compliance-and-governance.hold', title: 'Legal Hold Preservation Notice', status: 'missing', relationship: 'disputes-and-regulators' },
  ];
  const charter = classifyHookshotFile('signed-charter.pdf', items, 'commercial-ops');
  assert.equal(charter.folder, '01_Formation');
  assert.equal(charter.suggestedItemId, 'formation.charter');

  const piia = classifyHookshotFile('founder-piia.pdf', items, 'entity-forge');
  assert.equal(piia.folder, '03_IP_and_Inventions');
  assert.equal(piia.suggestedItemId, 'intellectual-property.piia');

  const safe = classifyHookshotFile('seed-post-money-safe.pdf', items, 'entity-forge');
  assert.equal(safe.folder, '05_Fundraising');
  assert.equal(safe.suggestedItemId, 'financing.safe');

  const hold = classifyHookshotFile('legal-hold-notice.pdf', items, 'entity-forge');
  assert.equal(hold.folder, '06_Disputes_and_Compliance');
  assert.equal(hold.suggestedItemId, 'compliance-and-governance.hold');
});

test('buildOutcomeLedger tracks relic drops and caps recent room write events cleanly', () => {
  const emptySnap = baseSnapshot();
  const emptyReadiness = computeRealReadiness(emptySnap);
  const emptyVitals = computeHeroVitals(emptyReadiness, emptySnap, 0);
  const emptyLedger = buildOutcomeLedger(emptyReadiness, emptySnap, emptyVitals, []);
  assert.equal(emptyLedger.unlockedCount, 0);
  assert.equal(emptyLedger.totalRelics, 6);
  assert.equal(emptyLedger.summaryText, 'Outcome & Rare Drop Ledger (0/6 Relics)');
  assert.equal(emptyLedger.entries.length, 6);
  assert.equal(emptyLedger.entries[0]?.unlocked, false);

  const activeSnap = baseSnapshot({ foldersReady: 6, totalDocuments: 9 });
  const activeReadiness = computeRealReadiness(activeSnap);
  const activeVitals = computeHeroVitals(activeReadiness, activeSnap, 0);
  const activeLedger = buildOutcomeLedger(activeReadiness, activeSnap, activeVitals, [
    'Event 1',
    'Event 2',
    'Event 3',
    'Event 4',
    'Event 5',
    'Event 6',
  ]);
  assert.equal(activeLedger.unlockedCount, 1);
  assert.equal(activeLedger.summaryText, 'Outcome & Rare Drop Ledger (1/6 Relics)');
  const events = activeLedger.entries.filter((e) => e.kind === 'event');
  assert.equal(events.length, 5);
  assert.equal(events[0]?.title, 'Event 6');
  assert.equal(events[4]?.title, 'Event 2');
  assert.equal(events[0]?.detail, '9 room docs · 6/6 folders');
});

test('RPG strings avoid external brand names and em dashes', () => {
  const banned = new RegExp(
    [
      'zel' + 'da',
      'ocarina' + ' of time',
      'hy' + 'rule',
      'ganon' + 'dorf',
      'lego' + 'las',
      'middle-' + 'earth',
      'mor' + 'dor',
      'riven' + 'dell',
      '\u2014',
    ].join('|'),
    'i',
  );
  for (const boss of Object.values(BOSS_CATALOG)) {
    assert.equal(banned.test(`${boss.name} ${boss.summary} ${boss.relicTitle}`), false, boss.trackId);
    for (const m of boss.moves) assert.equal(banned.test(`${m.label} ${m.feedback}`), false, m.id);
  }
  for (const chord of WAR_HORN_CHORDS) {
    assert.equal(banned.test(`${chord.title} ${chord.summary}`), false, chord.id);
  }
});
