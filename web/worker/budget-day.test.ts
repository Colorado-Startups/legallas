// SPDX-License-Identifier: Apache-2.0
// A room that shares its account and keeps 1,000 neurons a day (`dailyNeurons`). The setting is read once, when
// room-settings.ts loads, so it is set before budget.ts is imported; node --test runs each file in its own process.
import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as Record<string, unknown>).ROOM_DAILY_NEURONS = '1000';
const { NEURON_DAILY_BUDGET, limitOf, neuronLimit, paidStopNeurons, scriptRoom } = await import('./budget.ts');

test('a 1,000-neuron room: the Workers stop at 1,000, and scripts, whose headroom is larger, get none', () => {
  assert.equal(NEURON_DAILY_BUDGET, 1_000);
  assert.equal(limitOf('neurons', '2026-12-07'), 1_000);
  assert.equal(neuronLimit('2026-12-07', 'worker', null), 1_000);
  assert.equal(limitOf('neurons', '2026-12-07', 'script'), 0, 'never negative');
  assert.equal(scriptRoom('neurons', '2026-12-07', 0, 0), 0);
});

test('a paid month raises the 1,000-neuron day by its stop; paidMonthlyUsd "0" keeps the day at 1,000', () => {
  const ten = paidStopNeurons(10);
  assert.equal(neuronLimit('2026-12-07', 'worker', 0, ten), 1_000 + ten.worker);
  assert.equal(neuronLimit('2026-12-07', 'worker', 0, paidStopNeurons(0)), 1_000);
  assert.equal(neuronLimit('2026-12-07', 'worker', null, ten), 1_000, 'unknown paid spend: no raise');
});
