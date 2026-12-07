// SPDX-License-Identifier: Apache-2.0
// A room whose `dailyNeurons` is "0": Ask and the scripts spend no free neurons. Set before budget.ts loads, as in
// budget-day.test.ts; node --test runs each file in its own process.
import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as Record<string, unknown>).ROOM_DAILY_NEURONS = '0';
const { NEURON_DAILY_BUDGET, limitOf, neuronLimit, paidStopNeurons, scriptRoom } = await import('./budget.ts');

test('a 0-neuron room blocks: the Workers and the scripts stop at 0', () => {
  assert.equal(NEURON_DAILY_BUDGET, 0);
  assert.equal(limitOf('neurons', '2026-12-07'), 0);
  assert.equal(limitOf('neurons', '2026-12-07', 'script'), 0);
  assert.equal(neuronLimit('2026-12-07', 'worker', null), 0);
  assert.equal(neuronLimit('2026-12-07', 'worker', 0, paidStopNeurons(0)), 0, 'paidMonthlyUsd "0" adds nothing');
  assert.equal(scriptRoom('neurons', '2026-12-07', 0, 0), 0);
});
