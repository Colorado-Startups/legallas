// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ACT_I_QUESTS,
  ACT_I_REGIONS,
  FIGHT_DECIDING_RUNES,
  FOUNDER_TRIALS,
  JOURNEY_RUNES,
  PROCESS_QUESTS,
  PROCESS_TRACKS,
  formatEmberClock,
  levelProgress,
  mergeActIState,
  mergeJourneyState,
  parseChecklistTelemetry,
  type EntityDecisionView,
} from './quests-model.ts';

test('Startup Journey spans 6 processes, 24 quests, 12 important Runes, and 12 Founder Trials', () => {
  assert.equal(PROCESS_TRACKS.length, 6);
  assert.equal(PROCESS_QUESTS.length, 24);
  assert.equal(JOURNEY_RUNES.length, 12);
  assert.equal(FOUNDER_TRIALS.length, 12);
  assert.ok(JOURNEY_RUNES.every((r) => r.important === true));
  for (const q of PROCESS_QUESTS) {
    assert.doesNotMatch(q.deepLinkLabel, /\blegolas\b/i, q.id);
  }
  for (const trial of FOUNDER_TRIALS) {
    assert.equal(trial.options.filter((o) => o.correct).length, 1, trial.id);
  }

  const merged = mergeJourneyState([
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
    {
      id: 'trial-entity-issuance',
      act: 'formation',
      region: 'entity-forge',
      status: 'complete',
      xp: 75,
      startedAt: '2026-12-01T00:06:00.000Z',
      completedAt: '2026-12-01T00:06:00.000Z',
      updatedBy: 'owner@example.test',
      updatedAt: '2026-12-01T00:06:00.000Z',
    },
  ]);
  assert.equal(merged.length, 6);
  assert.equal(merged[0]?.completed, 1);
  assert.equal(merged[0]?.total, 4);
  assert.equal(merged[0]?.trialsSolved, 1);
  assert.equal(merged[0]?.runes.length, 2);
});

test('Act I backward-compatible helpers preserve 5 regions and 10 quests', () => {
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
  assert.equal(merged[0]?.quests[0]?.status, 'complete');
  assert.equal(merged[0]?.quests[1]?.status, 'available');
});

test('levelProgress computes level, remainder, and Founder Rank accurately', () => {
  assert.deepEqual(levelProgress(0), { level: 1, xpInLevel: 0, xpForNext: 250, pct: 0, rank: 'Founding Scribe' });
  assert.deepEqual(levelProgress(375), { level: 2, xpInLevel: 125, xpForNext: 250, pct: 50, rank: 'Charter Architect' });
  assert.equal(levelProgress(1300).rank, 'Citadel Commander');
});

test('formatEmberClock handles all 5 EmberStatus states cleanly', () => {
  assert.equal(formatEmberClock(null).status, 'unscheduled');

  const base: EntityDecisionView = {
    entityPath: 'de_ccorp',
    incorporationDate: '2026-11-25',
    election83bDue: '2026-12-25',
    election83bFiled: false,
    daysLeft: 15,
    emberStatus: 'open',
    registeredAgent: 'Registered Agent Inc.',
    decidedBy: 'owner@example.test',
    decidedAt: '2026-12-01T00:00:00.000Z',
  };
  const open = formatEmberClock(base);
  assert.equal(open.status, 'open');
  assert.equal(open.badgeText, '15d left');

  const urgent = formatEmberClock({ ...base, daysLeft: 6, emberStatus: 'urgent' });
  assert.equal(urgent.status, 'urgent');
  assert.equal(urgent.badgeText, '6d left');

  const overdue = formatEmberClock({ ...base, daysLeft: -2, emberStatus: 'overdue' });
  assert.equal(overdue.status, 'overdue');
  assert.equal(overdue.badgeText, '2d overdue');

  const filed = formatEmberClock({ ...base, election83bFiled: true, emberStatus: 'filed' });
  assert.equal(filed.status, 'filed');
  assert.equal(filed.badgeText, 'Filed');
});

test('parseChecklistTelemetry reads top-level ServedChecklist counts and items length', () => {
  assert.deepEqual(
    parseChecklistTelemetry({ counts: { in_place: 5, missing: 2 }, items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }),
    { matched: 5, total: 3 },
  );
  assert.equal(parseChecklistTelemetry({ view: { counts: { in_place: 1, total: 2 } } }), null);
  assert.equal(parseChecklistTelemetry(null), null);
});
