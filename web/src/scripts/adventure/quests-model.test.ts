// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ACT_I_QUESTS,
  ACT_I_REGIONS,
  FIGHT_DECIDING_RUNES,
  formatEmberClock,
  levelProgress,
  mergeActIState,
  type EntityDecisionView,
} from './quests-model.ts';

test('Act I catalog spans 5 regions, 10 quests, and important Fight-Deciding Runes', () => {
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

test('levelProgress computes level and remainder accurately', () => {
  assert.deepEqual(levelProgress(0), { level: 1, xpInLevel: 0, xpForNext: 250, pct: 0 });
  assert.deepEqual(levelProgress(375), { level: 2, xpInLevel: 125, xpForNext: 250, pct: 50 });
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
