// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ENTITY_TYPES,
  TIER_SPECS,
  computeAtelierProgress,
  computeStatutoryClocks,
  type AtelierSnapshot,
} from './atelier-model.ts';
import {
  CLAUSE_DECK,
  evaluateClauseSelection,
  getClauseDeck,
  summarizeClauseDeckProgress,
} from './clause-deck.ts';
import {
  runFounderDisputeStressTest,
  runSeedVcDiligenceAudit,
} from './audit-sim.ts';
import { buildAtelierBlueprintSvgDescriptor } from './blueprint-svg.ts';
import { resolveSltTemplatesDir } from '../../scripts/legal-templates-pkg.ts';

const ADVENTURE_DIR = import.meta.dirname;
const REPO_ROOT = join(ADVENTURE_DIR, '..', '..', '..', '..');
const SOURCE_FILES = [
  'atelier-model.ts',
  'clause-deck.ts',
  'audit-sim.ts',
  'blueprint-svg.ts',
] as const;

function emptySnapshot(): AtelierSnapshot {
  return {
    profile: {
      entityType: 'undecided',
      formationDate: null,
      reportMonth: null,
      registeredAgentName: null,
      einStatus: 'not_applied',
      election83bFiled: false,
      firstSaleDate: null,
      formDFiled: false,
    },
    clauseDecisions: [],
    starterFolders: [],
    checklistItems: [],
    legalHoldActive: false,
    holdCustodians: 0,
    rooms: [],
  };
}

function fullyArmoredSnapshot(): AtelierSnapshot {
  return {
    profile: {
      companyName: 'Harbor Labs, Inc.',
      entityType: 'delaware-c-corporation',
      formationDate: '2026-11-01',
      reportMonth: 11,
      registeredAgentName: 'Registered Agent Services Inc.',
      einStatus: 'received',
      election83bFiled: true,
      firstSaleDate: '2026-11-15',
      formDFiled: true,
      transactsInColorado: true,
    },
    clauseDecisions: [
      { clauseId: 'entity-jurisdiction', optionKey: 'delaware-c-corporation' },
      { clauseId: 'co-cumulative-voting', optionKey: 'not-applicable-entity' },
      { clauseId: 'co-written-consent', optionKey: 'majority-after-notice' },
      { clauseId: 'removal-rule', optionKey: 'without-cause-majority' },
      { clauseId: 'founder-vesting', optionKey: 'vesting-four-year-cliff' },
      { clauseId: 'irs-83b-election', optionKey: 'file-83b-30days' },
      { clauseId: 'ip-assignment', optionKey: 'hereby-assigns-with-prior-dtsa' },
      { clauseId: 'fundraising-instrument', optionKey: 'post-money-safe' },
      { clauseId: 'mfn-rofr', optionKey: 'rofr-cosale-uniform' },
      { clauseId: 'co-noncompete', optionKey: 'no-noncompete-nda-ip-only' },
    ],
    starterFolders: [
      { id: '01_Formation', guidePresent: true, fileCount: 2 },
      { id: '02_Equity_and_Cap_Table', guidePresent: true, fileCount: 2 },
      { id: '03_IP_and_Inventions', guidePresent: true, fileCount: 1 },
      { id: '04_Commercial_and_Hiring', guidePresent: true, fileCount: 1 },
      { id: '05_Fundraising', guidePresent: true, fileCount: 2 },
      { id: '06_Disputes_and_Compliance', guidePresent: true, fileCount: 1 },
    ],
    checklistItems: [
      { id: 'formation.formation-document', status: 'in_place' },
      { id: 'formation.bylaws', status: 'in_place' },
      { id: 'formation.foreign-qualification', status: 'in_place' },
      { id: 'formation.employer-identification-number', status: 'in_place' },
      { id: 'founders.stock-purchase-agreement', status: 'in_place' },
      { id: 'founders.section-83b-election', status: 'in_place' },
      { id: 'founders.cause-and-good-reason-definitions', status: 'in_place' },
      { id: 'founders.removal-rule-check', status: 'in_place' },
      { id: 'intellectual-property.founder-technology-assignment', status: 'in_place' },
      { id: 'equity.capitalization-table', status: 'in_place' },
      { id: 'financing.safe', status: 'in_place' },
      { id: 'financing.exemption-decision', status: 'in_place' },
      { id: 'financing.form-d-and-state-notices', status: 'in_place' },
      { id: 'people.restrictive-covenants', status: 'in_place' },
      { id: 'people.colorado-wage-rules', status: 'in_place' },
      { id: 'commercial.nondisclosure-agreements', status: 'in_place' },
      { id: 'compliance-and-governance.registered-agent', status: 'in_place' },
      { id: 'compliance-and-governance.minute-book', status: 'in_place' },
    ],
    legalHoldActive: true,
    holdCustodians: 3,
    rooms: [
      { id: 'room-deal-1', kind: 'deal', externalShared: true, privilegedIsolated: true },
      { id: 'room-case-1', kind: 'case', externalShared: false, privilegedIsolated: true },
    ],
  };
}

test('all 4 source files have zero DOM, network, or Node built-in dependencies', () => {
  for (const name of SOURCE_FILES) {
    const src = readFileSync(join(ADVENTURE_DIR, name), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]node:/, `${name} must not import node:*`);
    assert.doesNotMatch(
      src,
      /\b(window|document|localStorage|sessionStorage|navigator)\.[a-zA-Z_$]|\b(fetch|XMLHttpRequest)\s*\(/,
      `${name} must not touch DOM/network`,
    );
  }
});

test('6-tier progression endows Step 1 on arrival, never resets to 0%, and supports all 4 entity types', () => {
  assert.deepEqual(
    TIER_SPECS.map((t) => [t.roman, t.name]),
    [
      ['I', 'Blueprint'],
      ['II', 'Chartered'],
      ['III', 'Founder-Locked'],
      ['IV', 'Operating Vault'],
      ['V', 'Investor-Ready'],
      ['VI', 'Litigation-Armored'],
    ],
  );

  const initial = computeAtelierProgress(emptySnapshot(), '2026-11-10');
  assert.equal(initial.endowedStepLabel, 'Private room active');
  assert.ok(initial.progressPct > 0, 'continuous arc must never start at 0%');
  assert.equal(initial.currentTier.roman, 'I');
  assert.equal(initial.currentTier.name, 'Blueprint');
  assert.equal(initial.tiers[0]?.milestones[0]?.complete, true);
  assert.equal(initial.tiers[0]?.milestones[0]?.endowed, true);

  // Monotonic progression across entity types and milestones without resetting
  let prevPct = initial.progressPct;
  for (const entityType of ENTITY_TYPES) {
    const snap = emptySnapshot();
    snap.profile.entityType = entityType;
    snap.clauseDecisions = [{ clauseId: 'entity-jurisdiction', optionKey: entityType }];
    const step = computeAtelierProgress(snap, '2026-11-10');
    assert.ok(step.progressPct >= prevPct, `${entityType} must stay above endowed baseline`);
  }

  const charteredSnap = emptySnapshot();
  charteredSnap.profile.entityType = 'colorado-corporation';
  charteredSnap.profile.formationDate = '2026-11-01';
  charteredSnap.profile.reportMonth = 11;
  charteredSnap.profile.registeredAgentName = 'Harbor Registered Agent';
  charteredSnap.clauseDecisions = [
    { clauseId: 'entity-jurisdiction', optionKey: 'colorado-corporation' },
    { clauseId: 'co-cumulative-voting', optionKey: 'opt-out' },
  ];
  charteredSnap.checklistItems = [{ id: 'formation.bylaws', status: 'in_place' }];
  const chartered = computeAtelierProgress(charteredSnap, '2026-11-10');
  assert.ok(chartered.progressPct > prevPct);
  assert.equal(chartered.currentTier.roman, 'III');
  prevPct = chartered.progressPct;

  const armored = computeAtelierProgress(fullyArmoredSnapshot(), '2026-11-20');
  assert.ok(armored.progressPct >= prevPct);
  assert.equal(armored.progressPct, 100);
  assert.equal(armored.currentTier.roman, 'VI');
  assert.equal(armored.currentTier.name, 'Litigation-Armored');
  assert.ok(armored.tiers.every((t) => t.status === 'complete'));
});

test('statutory clocks compute real 30-day 83(b), 15-day Form D, CO/DE annual reports, and Legal Hold', () => {
  // Profile with only formationDate (or option grant dates) leaves 83(b) unscheduled without fabricating formationDate + 30 days (#229).
  const formationOnly = emptySnapshot();
  formationOnly.profile = {
    entityType: 'delaware-c-corporation',
    formationDate: '2026-10-15',
    reportMonth: 11,
    registeredAgentName: 'DE Agent',
    firstSaleDate: '2026-11-10',
    transactsInColorado: true,
    details: { grantDate: '2026-11-01', optionGrantDate: '2026-11-02' },
  };
  const c83bUnscheduled = computeStatutoryClocks(formationOnly, '2026-11-25').find((c) => c.id === 'section-83b');
  assert.deepEqual([c83bUnscheduled?.dueDate, c83bUnscheduled?.triggerDate, c83bUnscheduled?.daysRemaining, c83bUnscheduled?.state], [null, null, null, 'unscheduled']);
  assert.doesNotMatch(c83bUnscheduled?.basis ?? '', /2026-10-15/);

  // Equity transfer event drives 30-day 83(b) clock and cites equity transfer date instead of formationDate (#229).
  const snap = emptySnapshot();
  snap.profile = { ...formationOnly.profile, election83bDue: '2026-12-01', details: { transferDate: '2026-11-01' } };
  const clocksUrgent = computeStatutoryClocks(snap, '2026-11-25');
  const c83b = clocksUrgent.find((c) => c.id === 'section-83b');
  const cFormD = clocksUrgent.find((c) => c.id === 'sec-form-d');
  assert.deepEqual([c83b?.dueDate, c83b?.triggerDate, c83b?.daysRemaining, c83b?.state], ['2026-12-01', '2026-11-01', 6, 'urgent']);
  assert.match(c83b?.basis ?? '', /equity transfer date 2026-11-01/);
  assert.doesNotMatch(c83b?.basis ?? '', /2026-10-15/);

  // Founder-level purchaseDate and explicit election83bDue override each cite their real basis, never formationDate.
  const purchaseSnap = emptySnapshot();
  purchaseSnap.profile = { entityType: 'delaware-c-corporation', formationDate: '2026-10-15', reportMonth: 11, details: { founders: [{ name: 'Avery Founder', purchaseDate: '2026-11-01' }] } };
  const purchaseClock = computeStatutoryClocks(purchaseSnap, '2026-11-25').find((c) => c.id === 'section-83b');
  assert.equal(purchaseClock?.dueDate, '2026-12-01');
  assert.match(purchaseClock?.basis ?? '', /stock purchase date 2026-11-01/);
  assert.doesNotMatch(purchaseClock?.basis ?? '', /2026-10-15/);

  const overrideSnap = emptySnapshot();
  overrideSnap.profile = { entityType: 'delaware-c-corporation', formationDate: '2026-10-15', reportMonth: 11, election83bDue: '2026-12-10' };
  const overrideClock = computeStatutoryClocks(overrideSnap, '2026-11-25').find((c) => c.id === 'section-83b');
  assert.equal(overrideClock?.dueDate, '2026-12-10');
  assert.match(overrideClock?.basis ?? '', /explicit Section 83\(b\) due date override 2026-12-10/);
  assert.doesNotMatch(overrideClock?.basis ?? '', /2026-10-15/);

  const eventFieldSnap = emptySnapshot();
  eventFieldSnap.profile = { entityType: 'delaware-c-corporation', formationDate: '2026-10-15', reportMonth: 11, details: { equityEventDate: '2026-11-01' } };
  const eventFieldClock = computeStatutoryClocks(eventFieldSnap, '2026-11-25').find((c) => c.id === 'section-83b');
  assert.equal(eventFieldClock?.dueDate, '2026-12-01');
  assert.match(eventFieldClock?.basis ?? '', /equity event date 2026-11-01/);

  // 26 U.S.C. 7503 shifts weekend + Monday legal-holiday deadlines to the next business day in Atelier statutory clocks too.
  const weekendHolidaySnap = emptySnapshot();
  weekendHolidaySnap.profile = { entityType: 'delaware-c-corporation', formationDate: '2026-04-01', reportMonth: 4, details: { transferDate: '2026-04-23' } };
  const weekendHolidayClock = computeStatutoryClocks(weekendHolidaySnap, '2026-05-15').find((c) => c.id === 'section-83b');
  assert.equal(weekendHolidayClock?.dueDate, '2026-05-26');
  assert.equal(weekendHolidayClock?.daysRemaining, 11);
  assert.match(weekendHolidayClock?.basis ?? '', /shifted from 2026-05-23 to the next business day under 26 U\.S\.C\. 7503/);

  // Historical holidays apply only from their statutory effective years (Juneteenth 2021+, Emancipation Day 2006+).
  const preJuneteenthSnap = emptySnapshot();
  preJuneteenthSnap.profile = { entityType: 'delaware-c-corporation', formationDate: '2019-05-01', reportMonth: 5, details: { transferDate: '2019-05-20' } };
  const preJuneteenthClock = computeStatutoryClocks(preJuneteenthSnap, '2019-06-10').find((c) => c.id === 'section-83b');
  assert.equal(preJuneteenthClock?.dueDate, '2019-06-19');
  assert.doesNotMatch(preJuneteenthClock?.basis ?? '', /shifted/);

  const postJuneteenthSnap = emptySnapshot();
  postJuneteenthSnap.profile = { entityType: 'delaware-c-corporation', formationDate: '2024-05-01', reportMonth: 5, details: { transferDate: '2024-05-20' } };
  const postJuneteenthClock = computeStatutoryClocks(postJuneteenthSnap, '2024-06-10').find((c) => c.id === 'section-83b');
  assert.equal(postJuneteenthClock?.dueDate, '2024-06-20');
  assert.match(postJuneteenthClock?.basis ?? '', /shifted from 2024-06-19/);

  // Conservative Federal/D.C. baseline + 26 CFR 301.7503-1(b) IRS filing-center holiday caveat (#231).
  const stateHolidayCaveatSnap = emptySnapshot();
  stateHolidayCaveatSnap.profile = { entityType: 'delaware-c-corporation', formationDate: '2026-06-01', reportMonth: 6, details: { transferDate: '2026-06-24' } };
  const stateHolidayCaveatClock = computeStatutoryClocks(stateHolidayCaveatSnap, '2026-07-01').find((c) => c.id === 'section-83b');
  assert.equal(stateHolidayCaveatClock?.dueDate, '2026-07-24');
  assert.match(stateHolidayCaveatClock?.basis ?? '', /Federal\/D\.C\. legal holidays as the conservative baseline/);
  assert.match(stateHolidayCaveatClock?.basis ?? '', /26 CFR 301\.7503-1\(b\)/);
  assert.match(stateHolidayCaveatClock?.basis ?? '', /Austin TX, Kansas City MO, or Ogden UT/);
  assert.match(overrideClock?.basis ?? '', /26 CFR 301\.7503-1\(b\)/);

  assert.deepEqual([cFormD?.dueDate, cFormD?.daysRemaining, cFormD?.state], ['2026-11-25', 0, 'urgent']);
  assert.equal(clocksUrgent.find((c) => c.id === 'de-corp-franchise-tax')?.dueDate, '2027-03-01');
  assert.equal(clocksUrgent.find((c) => c.id === 'co-periodic-report')?.dueDate, '2027-01-31');

  const clocksOverdue = computeStatutoryClocks(snap, '2026-12-05');
  assert.equal(clocksOverdue.find((c) => c.id === 'section-83b')?.state, 'overdue');
  assert.equal(clocksOverdue.find((c) => c.id === 'sec-form-d')?.state, 'overdue');

  const llcSnap = emptySnapshot();
  llcSnap.profile.entityType = 'delaware-llc';
  llcSnap.profile.formationDate = '2026-05-01';
  llcSnap.clauseDecisions = [{ clauseId: 'irs-83b-election', optionKey: 'llc-profits-interest' }];
  const llcClocks = computeStatutoryClocks(llcSnap, '2026-05-15');
  assert.equal(llcClocks.find((c) => c.id === 'de-llc-annual-tax')?.dueDate, '2026-06-01');
  assert.equal(llcClocks.find((c) => c.id === 'section-83b')?.state, 'not-applicable');
});

test('10 playable Clause Deck cards map to real templates/, show all options first, and flag traps', () => {
  const deck = getClauseDeck();
  assert.equal(deck.length, 10);
  assert.equal(CLAUSE_DECK.length, 10);

  for (const card of deck) {
    assert.equal(card.important, true);
    assert.ok(card.options.length >= 3, `${card.id} must show all options`);
    assert.ok(card.templatePaths.length >= 1, `${card.id} must cite templates`);
    for (const rel of card.templatePaths) {
      const fullPath = join(resolveSltTemplatesDir(), rel);
      assert.equal(existsSync(fullPath), true, `Missing template path in @colorado-startups/startup-legal-templates: ${rel}`);
    }
  }

  assert.deepEqual(
    deck[0]?.options.map((o) => o.label),
    ['CO LLC', 'CO Corp', 'DE LLC', 'DE Corp'],
  );
  assert.equal(deck[9]?.id, 'co-noncompete');
  assert.ok(deck[9]?.statutes.some((s) => s.includes('8-2-113')));

  const evalTrap = evaluateClauseSelection('co-noncompete', 'out-of-state-noncompete', 'colorado-corporation');
  assert.equal(evalTrap?.riskFlag, 'statutory-trap');

  const evalMismatch = evaluateClauseSelection('fundraising-instrument', 'post-money-safe', 'colorado-llc');
  assert.equal(evalMismatch?.riskFlag, 'elevated');
  assert.match(evalMismatch?.statutoryEffect ?? '', /Check entity fit/);

  const summary = summarizeClauseDeckProgress({
    'entity-jurisdiction': 'colorado-corporation',
    'co-noncompete': 'out-of-state-noncompete',
  });
  assert.equal(summary.totalCards, 10);
  assert.equal(summary.decidedCount, 2);
  assert.equal(summary.remainingIds.length, 8);
  assert.equal(summary.flaggedSelections.length, 1);
});

test('Seed VC Diligence Audit and Founder-Dispute Stress Test produce valid stamps and routes', () => {
  const risky = emptySnapshot();
  risky.profile = {
    entityType: 'delaware-llc',
    formationDate: '2026-10-01',
    reportMonth: null,
    firstSaleDate: '2026-10-10',
    transactsInColorado: true,
  };
  risky.clauseDecisions = [
    { clauseId: 'founder-vesting', optionKey: 'no-vesting' },
    { clauseId: 'ip-assignment', optionKey: 'defer-ip-assignment' },
    { clauseId: 'co-noncompete', optionKey: 'out-of-state-noncompete' },
    { clauseId: 'mfn-rofr', optionKey: 'no-transfer-restrictions' },
  ];
  risky.legalHoldActive = true;
  risky.holdCustodians = 0;
  risky.rooms = [{ id: 'deal-1', kind: 'deal', externalShared: true, privilegedIsolated: false }];

  const vcRisky = runSeedVcDiligenceAudit(risky, '2026-11-20');
  assert.ok(vcRisky.counts.EXPOSED >= 4);
  assert.ok(vcRisky.readinessPct < 50);
  for (const item of vcRisky.items) {
    assert.ok(['SEALED', 'GAP', 'CLOCK', 'EXPOSED'].includes(item.stamp));
    assert.ok(['/template/', '/rooms/', '/setup/'].includes(item.fixRoute), item.fixRoute);
  }

  const disputeRisky = runFounderDisputeStressTest(risky);
  assert.ok(disputeRisky.counts.VULNERABLE >= 4);
  assert.ok(disputeRisky.resiliencePct < 50);
  for (const item of disputeRisky.items) {
    assert.ok(['ARMORED', 'WATCH', 'VULNERABLE'].includes(item.stamp));
    assert.ok(['/hold/', '/litigation/', '/template/'].includes(item.fixRoute), item.fixRoute);
  }

  const armored = fullyArmoredSnapshot();
  const vcArmored = runSeedVcDiligenceAudit(armored, '2026-11-20');
  assert.equal(vcArmored.counts.EXPOSED, 0);
  assert.equal(vcArmored.counts.GAP, 0);
  assert.equal(vcArmored.readinessPct, 100);

  const disputeArmored = runFounderDisputeStressTest(armored);
  assert.equal(disputeArmored.counts.VULNERABLE, 0);
  assert.equal(disputeArmored.counts.WATCH, 0);
  assert.equal(disputeArmored.resiliencePct, 100);
});

test('6-Wing SVG Blueprint descriptor emits pure token classes, canonical shapes, zero style=, and zero hex colors', () => {
  const progress = computeAtelierProgress(emptySnapshot(), '2026-11-10');
  const svg = buildAtelierBlueprintSvgDescriptor(progress, 'wing-entity');

  assert.equal(svg.viewBox, '0 0 960 540');
  assert.equal(svg.wings.length, 6);
  assert.equal(svg.connectors.length, 5);
  assert.equal(svg.wings[0]?.selected, true);
  assert.match(svg.wings[0]?.className ?? '', /\batelier-wing--selected\b/);
  assert.doesNotMatch(svg.wings[0]?.className ?? '', /\b(c-fog|c-select)\b/);

  const shapes = new Set(svg.wings.map((w) => w.shape.shapeName));
  assert.deepEqual(
    shapes,
    new Set(['hexagon', 'circle', 'square-outline', 'square', 'triangle', 'diamond']),
  );

  for (const wing of svg.wings) {
    assert.equal(wing.lineIcon.strokeWidth, 1.5);
    assert.equal(wing.lineIcon.fill, 'none');
    assert.equal(wing.lineIcon.stroke, 'currentColor');
  }

  const serialized = JSON.stringify(svg);
  assert.doesNotMatch(serialized, /#[0-9a-f]{3,8}\b/i, 'must not contain literal hex colors');
  assert.doesNotMatch(serialized, /style=/i, 'must not contain inline style= attributes');
});

test('review regressions: Jan/Feb prior-year report window, undefined reportMonth, partial external isolation, and partial governance/wage stamps', () => {
  const janSnap = emptySnapshot();
  janSnap.profile.entityType = 'colorado-corporation';
  janSnap.profile.reportMonth = 11;
  const janClocks = computeStatutoryClocks(janSnap, '2027-01-15');
  const coClock = janClocks.find((c) => c.id === 'co-periodic-report');
  assert.equal(coClock?.dueDate, '2027-01-31');
  assert.equal(coClock?.daysRemaining, 16);
  assert.equal(coClock?.state, 'urgent');

  const undefSnap = emptySnapshot();
  undefSnap.profile.entityType = 'colorado-llc';
  (undefSnap.profile as { reportMonth?: number | null }).reportMonth = undefined;
  const undefClock = computeStatutoryClocks(undefSnap, '2027-01-15').find((c) => c.id === 'co-periodic-report');
  assert.equal(undefClock?.dueDate, null);
  assert.doesNotMatch(undefClock?.basis ?? '', /undefined/);

  const mixedRooms = fullyArmoredSnapshot();
  mixedRooms.rooms = [
    { id: 'deal-ok', kind: 'deal', externalShared: true, privilegedIsolated: true },
    { id: 'deal-bad', kind: 'deal', externalShared: true, privilegedIsolated: false },
  ];
  const irProgress = computeAtelierProgress(mixedRooms, '2026-11-20');
  const irDeal = irProgress.tiers.flatMap((t) => t.milestones).find((m) => m.id === 'ir-deal-room');
  assert.equal(irDeal?.complete, false);

  const partialGov = emptySnapshot();
  partialGov.checklistItems = [{ id: 'formation.formation-document', status: 'in_place' }];
  const vcPartial = runSeedVcDiligenceAudit(partialGov, '2026-11-20').items.find((i) => i.id === 'vc-governance');
  assert.equal(vcPartial?.stamp, 'GAP');

  const partialWage = emptySnapshot();
  partialWage.clauseDecisions = [{ clauseId: 'co-noncompete', optionKey: 'qualified-exec-with-notice' }];
  const fdPartial = runFounderDisputeStressTest(partialWage).items.find((i) => i.id === 'fd-wage-noncompete');
  assert.equal(fdPartial?.stamp, 'WATCH');
});

test('guardrails: zero em dashes, zero exclamation marks, zero counsel room, zero Privileged status', () => {
  for (const name of SOURCE_FILES) {
    const src = readFileSync(join(ADVENTURE_DIR, name), 'utf8');
    assert.doesNotMatch(src, /—/, `${name}: em dash forbidden`);
    assert.doesNotMatch(src, /\u2013/, `${name}: en dash forbidden`);
    assert.doesNotMatch(src, /\bcounsel\s+room\b/i, `${name}: counsel room forbidden`);
    assert.doesNotMatch(src, /(['"`>])\s*Privileged\b[^'"`<\n]{0,40}(['"`<])/, `${name}: Privileged status forbidden`);
    assert.doesNotMatch(src, /[\p{L}\p{N})'"]!(?![=\w])/u, `${name}: exclamation mark forbidden`);
  }
});
