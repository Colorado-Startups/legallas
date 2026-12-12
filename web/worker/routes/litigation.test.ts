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
  const overflowAum = await post('/api/litigation/damages', { ...BASE, startingAUM: 1e308, annualGrowthRate: 1, horizonYears: 1 });
  assert.equal(overflowAum.status, 400);
  assert.equal(((await overflowAum.json()) as { error: string }).error, 'overflow');
  const overflowDiscount = await post('/api/litigation/damages', { ...BASE, discountRate: -0.9999999, horizonYears: 50 });
  assert.equal(overflowDiscount.status, 400);
  assert.equal(((await overflowDiscount.json()) as { error: string }).error, 'overflow');
  assert.equal((await post('/api/litigation/damages', BASE, STRANGER)).status, 403);
});

test('POST /api/litigation/settlement-score scores an offer and rejects malformed payloads', async () => {
  const res = await post('/api/litigation/settlement-score', {
    offer: { fromParty: 'Roe', receivedAt: '2013-03-18', totalAmount: 5_000_000, cashAtClose: 5_000_000, restrictiveCovenants: ['non-disparagement'] },
    base: BASE,
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { covenantPenalty: number; offerPresentValue: number; rationaleMarkdown: string };
  assert.equal(data.offerPresentValue, 5_000_000);
  assert.ok(Math.abs(data.covenantPenalty - 0.95) < 1e-9);
  assert.ok(data.rationaleMarkdown.includes('Mar 18, 2013'));
  assert.ok(data.rationaleMarkdown.includes('| Installment (annual) | none |'));

  const nullCashRes = await post('/api/litigation/settlement-score', {
    offer: { fromParty: 'Roe', receivedAt: '2013-03-18', totalAmount: 5_000_000, cashAtClose: 5_000_000, installmentAmount: null, installmentYears: null },
    base: BASE,
  });
  assert.equal(nullCashRes.status, 200);
  assert.equal(((await nullCashRes.json()) as { offerPresentValue: number }).offerPresentValue, 5_000_000);

  const missingYears = await post('/api/litigation/settlement-score', {
    offer: { fromParty: 'Roe', receivedAt: '2013-03-18', totalAmount: 5_000_000, cashAtClose: 3_000_000, installmentAmount: 500_000 },
    base: BASE,
  });
  assert.equal(missingYears.status, 400);
  assert.deepEqual(await missingYears.json(), { error: 'invalid_installments', field: 'installmentYears' });

  const missingAmount = await post('/api/litigation/settlement-score', {
    offer: { fromParty: 'Roe', receivedAt: '2013-03-18', totalAmount: 5_000_000, cashAtClose: 3_000_000, installmentYears: 4 },
    base: BASE,
  });
  assert.equal(missingAmount.status, 400);
  assert.deepEqual(await missingAmount.json(), { error: 'invalid_installments', field: 'installmentAmount' });

  assert.equal((await post('/api/litigation/settlement-score', { offer: { fromParty: '' }, base: BASE })).status, 400);
});
