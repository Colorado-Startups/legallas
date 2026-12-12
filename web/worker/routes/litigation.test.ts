// SPDX-License-Identifier: Apache-2.0
// Stateless litigation calculator routes (POST /api/litigation/damages, POST /api/litigation/settlement-score) through room.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../room.ts';
import { COUNSEL, HOST, roomsDb, roomsEnv, SAME_ORIGIN, STRANGER } from '../rooms-fixtures.ts';

const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
const BASE = { startingAUM: 100_000_000, annualGrowthRate: 0, managementFeeRate: 0.02, claimantFeeShare: 0.5, carryRate: 0.2, partnerAllocation: 1, claimantCarryShare: 0.5, discountRate: 0.1, horizonYears: 5, terminalGrowthRate: 0 };

function post(path: string, payload: unknown, email = COUNSEL) {
  const { db } = roomsDb();
  return handle(new Request(`${HOST}${path}`, { method: 'POST', headers: SAME_ORIGIN, body: JSON.stringify(payload) }), roomsEnv(db, email).env, ctx);
}

test('POST /api/litigation/damages computes NPV, trebledNPV, and optional sensitivity grid for counsel', async () => {
  const res = await post('/api/litigation/damages', { ...BASE, sensitivity: true });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { npv: number; trebledNPV: number; sensitivity: unknown[] };
  assert.ok(Math.abs(data.npv - 10_000_000) < 1);
  assert.equal(data.trebledNPV, data.npv * 3);
  assert.equal(data.sensitivity.length, 9);
  assert.equal((await post('/api/litigation/damages', { ...BASE, discountRate: -1 })).status, 400);
  assert.equal((await post('/api/litigation/damages', BASE, STRANGER)).status, 403);
});

test('POST /api/litigation/settlement-score scores an offer and rejects malformed payloads', async () => {
  const res = await post('/api/litigation/settlement-score', {
    offer: { fromParty: 'Roe', receivedAt: '2013-03-18', totalAmount: 5_000_000, cashAtClose: 5_000_000, restrictiveCovenants: ['non-disparagement'] },
    base: BASE,
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { covenantPenalty: number; rationaleMarkdown: string };
  assert.ok(Math.abs(data.covenantPenalty - 0.95) < 1e-9);
  assert.ok(data.rationaleMarkdown.includes('Mar 18, 2013'));
  assert.equal((await post('/api/litigation/settlement-score', { offer: { fromParty: '' }, base: BASE })).status, 400);
});
