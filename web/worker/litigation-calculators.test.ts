// SPDX-License-Identifier: Apache-2.0
// Faithful port of LegallasCore's DamagesCalculatorTests and SettlementScorerTests plus formatter and parser bounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDamages,
  damagesInputsFromScenario,
  formatDisplayDate,
  formatIsoDate,
  formatMoney,
  formatPercent,
  LitigationCalculatorError,
  parseDamagesInputs,
  parseDamagesTier,
  parseIsoDate,
  parseSensitivityDeltas,
  parseSettlementInputs,
  scoreSettlement,
  sensitivityGrid,
  settlementInputsFromOffer,
  type DamagesInputs,
  type SettlementInputs,
} from './litigation-calculators.ts';

const knowableInputs = (): DamagesInputs => ({
  startingAUM: 100_000_000,
  annualGrowthRate: 0.0,
  managementFeeRate: 0.02,
  claimantFeeShare: 0.5,
  carryRate: 0.2,
  partnerAllocation: 1.0,
  claimantCarryShare: 0.5,
  discountRate: 0.1,
  horizonYears: 5,
  terminalGrowthRate: 0.0,
});

const OFFER_DATE = '2013-03-18';

test('DamagesCalculator: hand-verifiable flat 1M annuity with 10% discount equals 10M', () => {
  const result = computeDamages(knowableInputs());
  assert.ok(Math.abs(result.npv - 10_000_000) < 1.0);
  assert.equal(result.perYear.length, 5);
  assert.equal(result.terminalValueClamped, false);
  for (const row of result.perYear) assert.ok(Math.abs(row.cashFlowToClaimant - 1_000_000) < 0.01);
});

test('DamagesCalculator: trebled NPV equals NPV times 3', () => {
  const result = computeDamages(knowableInputs());
  assert.equal(result.trebledNPV, result.npv * 3);
});

test('DamagesCalculator: zero or negative horizon equals lostDistributions plus governancePremium', () => {
  for (const horizonYears of [0, -2]) {
    const result = computeDamages({ ...knowableInputs(), annualGrowthRate: 0.05, horizonYears, terminalGrowthRate: 0.02, lostDistributions: 250_000, governancePremium: 100_000 });
    assert.deepEqual(result.perYear, []);
    assert.equal(result.terminalValueUndiscounted, 0);
    assert.equal(result.terminalValuePresentValue, 0);
    assert.equal(result.terminalValueClamped, false);
    assert.equal(result.npv, 350_000);
    assert.equal(result.trebledNPV, 1_050_000);
  }
});

test('DamagesCalculator: terminal growth at or above discount triggers clamp flag and keeps TV finite', () => {
  for (const terminalGrowthRate of [0.1, 0.15]) {
    const result = computeDamages({ ...knowableInputs(), annualGrowthRate: 0.08, terminalGrowthRate });
    assert.equal(result.terminalValueClamped, true);
    assert.ok(result.terminalValuePresentValue > 0);
    assert.ok(result.npv > 0);
  }
});

test('DamagesCalculator: lost distributions and governance premium add directly to NPV', () => {
  const base = computeDamages(knowableInputs());
  const adjusted = computeDamages({ ...knowableInputs(), lostDistributions: 500_000, governancePremium: 250_000 });
  assert.ok(Math.abs(adjusted.npv - base.npv - 750_000) < 0.01);
});

test('DamagesCalculator: sensitivity grid returns 9 cells with 0/0 matching base compute', () => {
  const inputs = knowableInputs();
  const cells = sensitivityGrid(inputs);
  assert.equal(cells.length, 9);
  const center = cells.find((c) => c.discountRateDelta === 0 && c.growthRateDelta === 0);
  assert.ok(center);
  assert.ok(Math.abs(center.npv - computeDamages(inputs).npv) < 0.01);
  assert.deepEqual(cells.map((c) => [c.discountRateDelta, c.growthRateDelta]), [
    [-200, -200], [-200, 0], [-200, 200], [0, -200], [0, 0], [0, 200], [200, -200], [200, 0], [200, 200],
  ]);
});

test('DamagesCalculator: zero starting AUM produces zero cash flows; growth clamps at -0.99; carry accrues on positive growth', () => {
  const zero = computeDamages({ ...knowableInputs(), startingAUM: 0, annualGrowthRate: 0.08, horizonYears: 10, terminalGrowthRate: 0.02, lostDistributions: 100_000 });
  assert.ok(zero.perYear.every((r) => r.cashFlowToClaimant === 0));
  assert.equal(zero.terminalValuePresentValue, 0);
  assert.equal(zero.npv, 100_000);

  const floored = computeDamages({ ...knowableInputs(), annualGrowthRate: -1.5, horizonYears: 2 });
  assert.equal(floored.perYear[0]!.aumEnd, computeDamages({ ...knowableInputs(), annualGrowthRate: -0.99, horizonYears: 2 }).perYear[0]!.aumEnd);

  const positive = computeDamages({ ...knowableInputs(), annualGrowthRate: 0.1, horizonYears: 1 });
  assert.ok(Math.abs(positive.perYear[0]!.carry - 2_000_000) < 0.01);
  assert.ok(Math.abs(positive.perYear[0]!.claimantCarry - 1_000_000) < 0.01);
  assert.ok(Math.abs(positive.perYear[0]!.cashFlowToClaimant - 2_000_000) < 0.01);
});

test('SettlementScorer: higher cashAtClose beats matched installment offer and handles zero discount rate', () => {
  const allCash: SettlementInputs = { fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 5_000_000 };
  const split: SettlementInputs = { fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 3_000_000, installmentAmount: 500_000, installmentYears: 4 };
  const sCash = scoreSettlement(allCash, knowableInputs());
  const sSplit = scoreSettlement(split, knowableInputs());
  assert.ok(sCash.adjustedRatio > sSplit.adjustedRatio);
  assert.ok(sCash.offerPresentValue > sSplit.offerPresentValue);

  const zeroDiscount = scoreSettlement(split, { ...knowableInputs(), discountRate: 0 });
  assert.equal(zeroDiscount.offerPresentValue, 5_000_000);
});

test('SettlementScorer: restrictive covenant and contingency penalties and floors', () => {
  const base = knowableInputs();
  const clean = scoreSettlement({ fromParty: 'Moe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 5_000_000 }, base);
  const oneCov = scoreSettlement({ fromParty: 'Moe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 5_000_000, restrictiveCovenants: ['non-disparagement'] }, base);
  assert.ok(oneCov.adjustedRatio < clean.adjustedRatio);
  assert.ok(Math.abs(oneCov.covenantPenalty - 0.95) < 1e-9);
  assert.ok(Math.abs(oneCov.adjustedRatio - clean.rawRatio * 0.95) < 1e-9);

  const oneCont = scoreSettlement({ fromParty: 'Granite Mutual', receivedAt: OFFER_DATE, totalAmount: 4_000_000, cashAtClose: 4_000_000, contingencies: ['insurer approval'] }, base);
  assert.ok(Math.abs(oneCont.contingencyPenalty - 0.97) < 1e-9);

  const manyCov = scoreSettlement({
    fromParty: 'any',
    receivedAt: OFFER_DATE,
    totalAmount: 1_000_000,
    cashAtClose: 1_000_000,
    restrictiveCovenants: Array.from({ length: 15 }, (_, i) => `covenant ${i}`),
    contingencies: Array.from({ length: 20 }, (_, i) => `contingency ${i}`),
  }, base);
  assert.ok(Math.abs(manyCov.covenantPenalty - 0.5) < 1e-9);
  assert.ok(Math.abs(manyCov.contingencyPenalty - 0.6) < 1e-9);
});

test('SettlementScorer: markdown rationale, Denver date, verdict bands, zero trebled base', () => {
  const base = knowableInputs(); // trebled = 30M
  const bands: [number, string][] = [
    [25_000_000, 'Strong offer.'],
    [18_000_000, 'Reasonable offer.'],
    [10_000_000, 'Weak offer.'],
    [5_000_000, 'Low offer.'],
  ];
  for (const [amount, expectedVerdict] of bands) {
    const score = scoreSettlement({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: amount, cashAtClose: amount }, base);
    assert.ok(score.rationaleMarkdown.includes('Roe'));
    assert.ok(score.rationaleMarkdown.includes('Mar 18, 2013'));
    assert.ok(score.rationaleMarkdown.includes('Settlement Score'));
    assert.ok(score.rationaleMarkdown.includes('Interpretation'));
    assert.ok(score.rationaleMarkdown.includes(expectedVerdict));
    assert.doesNotMatch(score.rationaleMarkdown, /\u2014/);
  }

  const zeroBase: DamagesInputs = { startingAUM: 0, annualGrowthRate: 0, managementFeeRate: 0, claimantFeeShare: 0, carryRate: 0, partnerAllocation: 0, claimantCarryShare: 0, discountRate: 0.1, horizonYears: 5, terminalGrowthRate: 0 };
  const zeroScore = scoreSettlement({ fromParty: 'anyone', receivedAt: OFFER_DATE, totalAmount: 1_000_000, cashAtClose: 1_000_000 }, zeroBase);
  assert.equal(zeroScore.rawRatio, 0);
  assert.equal(zeroScore.adjustedRatio, 0);
  assert.ok(zeroScore.rationaleMarkdown.includes('not meaningful'));
});

test('Scenario, Offer, Formatters, and strict JSON validation helpers', () => {
  assert.equal(parseDamagesTier('aggressive'), 'aggressive');
  assert.equal(parseDamagesTier('unknown'), 'base');
  const scenarioInputs = damagesInputsFromScenario({
    name: 'Base',
    startingAUM: 50_000_000,
    annualGrowthRate: 0.05,
    managementFeeRate: 0.02,
    claimantFeeShare: 0.1,
    carryRate: 0.2,
    partnerAllocation: 0.4,
    claimantCarryShare: 0.15,
    discountRate: 0.1,
    terminalGrowthRate: 0.02,
  });
  assert.equal(scenarioInputs.horizonYears, 10);
  assert.equal(scenarioInputs.lostDistributions, 0);
  assert.equal(settlementInputsFromOffer({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 100, cashAtClose: 100 }).restrictiveCovenants?.length, 0);

  assert.equal(formatMoney(0), '$0');
  assert.equal(formatMoney(-0), '$0');
  assert.equal(formatMoney(-0.4), '$0');
  assert.equal(formatMoney(1234.5), '$1,234');
  assert.equal(formatMoney(1235.5), '$1,236');
  assert.equal(formatPercent(-0.0001), '0.0%');
  assert.equal(formatPercent(0.95), '95.0%');

  const parsed = parseIsoDate('2013-03-18');
  assert.ok(parsed);
  assert.equal(formatIsoDate(parsed), '2013-03-18');
  assert.equal(formatDisplayDate(parsed), 'Mar 18, 2013');
  assert.equal(parseIsoDate('2013-02-30'), null);
  assert.equal(parseIsoDate('2013-02-30T00:00:00Z'), null);

  assert.throws(() => parseDamagesInputs({ ...knowableInputs(), discountRate: -1 }), LitigationCalculatorError);
  assert.throws(() => parseDamagesInputs({ ...knowableInputs(), horizonYears: 1.5 }), LitigationCalculatorError);
  assert.throws(() => parseSensitivityDeltas([1.5], 'discountDeltas'), LitigationCalculatorError);
  assert.throws(() => parseSettlementInputs({ fromParty: '', receivedAt: OFFER_DATE, totalAmount: 1, cashAtClose: 1 }), LitigationCalculatorError);

  assert.throws(
    () => parseSettlementInputs({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 3_000_000, installmentAmount: 500_000 }),
    (err) => err instanceof LitigationCalculatorError && err.code === 'invalid_installments' && err.field === 'installmentYears',
  );
  assert.throws(
    () => parseSettlementInputs({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 3_000_000, installmentAmount: 500_000, installmentYears: null }),
    (err) => err instanceof LitigationCalculatorError && err.code === 'invalid_installments' && err.field === 'installmentYears',
  );
  assert.throws(
    () => parseSettlementInputs({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 3_000_000, installmentYears: 4 }),
    (err) => err instanceof LitigationCalculatorError && err.code === 'invalid_installments' && err.field === 'installmentAmount',
  );
  const cashOnlyNull = parseSettlementInputs({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 5_000_000, installmentAmount: null, installmentYears: null });
  assert.equal(cashOnlyNull.installmentAmount, null);
  assert.equal(cashOnlyNull.installmentYears, null);
  const cashOnlyOmitted = parseSettlementInputs({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 5_000_000 });
  assert.equal(cashOnlyOmitted.installmentAmount, null);
  assert.equal(cashOnlyOmitted.installmentYears, null);
});

test('DamagesCalculator and SettlementScorer: exact decimal cancellation when fees offset negative carry', () => {
  for (const startingAUM of [100_000_000.09, 100_000_000.03]) {
    const offsetting: DamagesInputs = {
      startingAUM,
      annualGrowthRate: -0.375,
      managementFeeRate: 0.140625,
      claimantFeeShare: 0.5,
      carryRate: 0.375,
      partnerAllocation: 1,
      claimantCarryShare: 0.5,
      discountRate: 0.1,
      horizonYears: 3,
      terminalGrowthRate: 0,
    };
    const damages = computeDamages(offsetting);
    for (const row of damages.perYear) assert.equal(row.cashFlowToClaimant, 0);
    assert.equal(damages.npv, 0);
    assert.equal(damages.trebledNPV, 0);

    const score = scoreSettlement({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 5_000_000, cashAtClose: 5_000_000 }, offsetting);
    assert.equal(score.trebledNPV, 0);
    assert.equal(score.offerPresentValue, 5_000_000);
    assert.equal(score.rawRatio, 0);
    assert.equal(score.adjustedRatio, 0);
    assert.ok(score.rationaleMarkdown.includes('not meaningful'));
    assert.doesNotMatch(score.rationaleMarkdown, /Strong offer\./);
  }
});

test('SettlementScorer: negative trebled NPV is unscorable rather than Low offer', () => {
  const downside: DamagesInputs = {
    startingAUM: 100_000_000,
    annualGrowthRate: -0.15,
    managementFeeRate: 0.02,
    claimantFeeShare: 0.5,
    carryRate: 0.2,
    partnerAllocation: 1,
    claimantCarryShare: 0.5,
    discountRate: 0.1,
    horizonYears: 10,
    terminalGrowthRate: 0,
  };
  for (const cashAtClose of [5_000_000, 50_000_000]) {
    const score = scoreSettlement({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: cashAtClose, cashAtClose }, downside);
    assert.ok(score.trebledNPV < 0);
    assert.equal(score.offerPresentValue, cashAtClose);
    assert.equal(score.rawRatio, 0);
    assert.equal(score.adjustedRatio, 0);
    assert.ok(score.rationaleMarkdown.includes('zero or negative'));
    assert.ok(score.rationaleMarkdown.includes('not meaningful'));
    assert.doesNotMatch(score.rationaleMarkdown, /Low offer\./);
  }
});

test('DamagesCalculator and SettlementScorer: extreme numeric overflow throws LitigationCalculatorError', () => {
  assert.throws(
    () => computeDamages({ ...knowableInputs(), startingAUM: 1e308, annualGrowthRate: 1, horizonYears: 1 }),
    (err) => err instanceof LitigationCalculatorError && err.code === 'overflow',
  );
  assert.throws(
    () => computeDamages({ ...knowableInputs(), startingAUM: 1e308, annualGrowthRate: 0.1, horizonYears: 10 }),
    (err) => err instanceof LitigationCalculatorError && err.code === 'overflow',
  );
  assert.throws(
    () => computeDamages({ ...knowableInputs(), discountRate: -0.9999999, horizonYears: 50 }),
    (err) => err instanceof LitigationCalculatorError && err.code === 'overflow',
  );
  assert.throws(
    () => scoreSettlement({ fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 1e308, cashAtClose: 1e308, installmentAmount: 1e308, installmentYears: 1 }, knowableInputs()),
    (err) => err instanceof LitigationCalculatorError && err.code === 'overflow',
  );
});

test('SettlementScorer: exact cutoff offers hit Strong, Reasonable, and Weak verdict boundaries without binary drift', () => {
  const thresholdBase: DamagesInputs = { ...knowableInputs(), startingAUM: 1_900_190 }; // trebled = 570,057
  const at80 = scoreSettlement({
    fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 480_048, cashAtClose: 480_048, restrictiveCovenants: ['non-compete'],
  }, thresholdBase);
  assert.equal(at80.adjustedRatio, 0.8);
  assert.ok(at80.rationaleMarkdown.includes('Strong offer.'));

  const below80 = scoreSettlement({
    fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 480_047, cashAtClose: 480_047, restrictiveCovenants: ['non-compete'],
  }, thresholdBase);
  assert.ok(below80.adjustedRatio < 0.8);
  assert.ok(below80.rationaleMarkdown.includes('Reasonable offer.'));

  const at50 = scoreSettlement({
    fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 300_030, cashAtClose: 300_030, restrictiveCovenants: ['non-compete'],
  }, thresholdBase);
  assert.equal(at50.adjustedRatio, 0.5);
  assert.ok(at50.rationaleMarkdown.includes('Reasonable offer.'));

  const at25 = scoreSettlement({
    fromParty: 'Roe', receivedAt: OFFER_DATE, totalAmount: 150_015, cashAtClose: 150_015, restrictiveCovenants: ['non-compete'],
  }, thresholdBase);
  assert.equal(at25.adjustedRatio, 0.25);
  assert.ok(at25.rationaleMarkdown.includes('Weak offer.'));
});
