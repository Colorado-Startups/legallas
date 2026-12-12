// SPDX-License-Identifier: Apache-2.0
// DCF damages model and settlement offer scorer (ported from LegallasCore Calculators & Models). Pure, zero npm deps.

export const DAMAGES_TIERS = ['conservative', 'base', 'aggressive'] as const;
export type DamagesTier = (typeof DAMAGES_TIERS)[number];

export const DEFAULT_SENSITIVITY_DELTAS: readonly number[] = [-200, 0, 200];
export const MAX_HORIZON_YEARS = 100;
export const MAX_INSTALLMENT_YEARS = 100;
export const MAX_SENSITIVITY_AXIS = 25;
export const DENVER_TIME_ZONE = 'America/Denver';
export const MIN_ANNUAL_GROWTH_RATE = -0.99;
export const TERMINAL_CLAMP_SPREAD = 0.0025;
export const COVENANT_PENALTY_PER_ITEM = 0.05;
export const COVENANT_PENALTY_FLOOR = 0.5;
export const CONTINGENCY_PENALTY_PER_ITEM = 0.03;
export const CONTINGENCY_PENALTY_FLOOR = 0.6;

export class LitigationCalculatorError extends Error {
  readonly code: string;
  readonly field?: string;
  constructor(code: string, message: string, field?: string) {
    super(message);
    this.name = 'LitigationCalculatorError';
    this.code = code;
    if (field !== undefined) this.field = field;
  }
}

export interface DamagesInputs {
  startingAUM: number;
  annualGrowthRate: number;
  managementFeeRate: number;
  claimantFeeShare: number;
  carryRate: number;
  partnerAllocation: number;
  claimantCarryShare: number;
  discountRate: number;
  horizonYears: number;
  terminalGrowthRate: number;
  lostDistributions?: number;
  governancePremium?: number;
}

export interface DamagesScenario extends Omit<DamagesInputs, 'horizonYears'> {
  name: string;
  tier?: DamagesTier;
  tierRaw?: string;
  horizonYears?: number;
  cachedNPV?: number | null;
  cachedTrebledNPV?: number | null;
  computedAt?: Date | string | null;
}

export interface DamagesYearRow {
  year: number;
  aumBegin: number;
  aumEnd: number;
  managementFee: number;
  claimantManagementFee: number;
  carry: number;
  claimantCarry: number;
  cashFlowToClaimant: number;
  discountFactor: number;
  presentValue: number;
}

export interface DamagesComputation {
  perYear: DamagesYearRow[];
  terminalValueUndiscounted: number;
  terminalValuePresentValue: number;
  terminalValueClamped: boolean;
  lostDistributionsAdjustment: number;
  governancePremiumAdjustment: number;
  npv: number;
  trebledNPV: number;
}

export interface SensitivityCell {
  discountRateDelta: number;
  growthRateDelta: number;
  npv: number;
  trebledNPV: number;
}

export interface SettlementInputs {
  fromParty: string;
  receivedAt: Date | string;
  totalAmount: number;
  cashAtClose: number;
  installmentAmount?: number | null;
  installmentYears?: number | null;
  restrictiveCovenants?: readonly string[];
  contingencies?: readonly string[];
}

export interface SettlementOffer extends SettlementInputs {
  scoreSummaryMarkdown?: string | null;
}

export interface SettlementScore {
  offerPresentValue: number;
  rawRatio: number;
  covenantPenalty: number;
  contingencyPenalty: number;
  adjustedPresentValue: number;
  adjustedRatio: number;
  trebledNPV: number;
  rationaleMarkdown: string;
}

const USD_WHOLE = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const DENVER_DISPLAY_DATE = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: DENVER_TIME_ZONE });
const DENVER_ISO_DATE = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: DENVER_TIME_ZONE });
const DENVER_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: DENVER_TIME_ZONE, hourCycle: 'h23', hour: 'numeric' });
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const REQUIRED_DAMAGES_NUMBERS = [
  'startingAUM', 'annualGrowthRate', 'managementFeeRate', 'claimantFeeShare', 'carryRate',
  'partnerAllocation', 'claimantCarryShare', 'discountRate', 'terminalGrowthRate',
] as const;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

function denverStartOfDay(year: number, month: number, day: number): Date {
  const probe = new Date(Date.UTC(year, month - 1, day, 7, 0, 0));
  const hour = Number(DENVER_HOUR.formatToParts(probe).find((part) => part.type === 'hour')?.value ?? '0') % 24;
  return new Date(probe.getTime() - hour * 3_600_000);
}

function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

function requireFinite(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new LitigationCalculatorError('invalid_number', `${field} must be a finite number.`, field);
  }
  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200 || value.some((item) => typeof item !== 'string')) {
    throw new LitigationCalculatorError('invalid_array', `${field} must be an array of strings.`, field);
  }
  return value as string[];
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new LitigationCalculatorError('invalid_request', `${field} must be a JSON object.`, field);
  }
  return value as Record<string, unknown>;
}

export function parseDamagesTier(raw: unknown): DamagesTier {
  return typeof raw === 'string' && (DAMAGES_TIERS as readonly string[]).includes(raw) ? (raw as DamagesTier) : 'base';
}

export function damagesInputsFromScenario(scenario: DamagesScenario): DamagesInputs {
  return {
    startingAUM: scenario.startingAUM,
    annualGrowthRate: scenario.annualGrowthRate,
    managementFeeRate: scenario.managementFeeRate,
    claimantFeeShare: scenario.claimantFeeShare,
    carryRate: scenario.carryRate,
    partnerAllocation: scenario.partnerAllocation,
    claimantCarryShare: scenario.claimantCarryShare,
    discountRate: scenario.discountRate,
    horizonYears: scenario.horizonYears ?? 10,
    terminalGrowthRate: scenario.terminalGrowthRate,
    lostDistributions: scenario.lostDistributions ?? 0,
    governancePremium: scenario.governancePremium ?? 0,
  };
}

export function settlementInputsFromOffer(offer: SettlementOffer): SettlementInputs {
  return {
    fromParty: offer.fromParty,
    receivedAt: offer.receivedAt,
    totalAmount: offer.totalAmount,
    cashAtClose: offer.cashAtClose,
    installmentAmount: offer.installmentAmount ?? null,
    installmentYears: offer.installmentYears ?? null,
    restrictiveCovenants: [...(offer.restrictiveCovenants ?? [])],
    contingencies: [...(offer.contingencies ?? [])],
  };
}

export function formatMoney(amount: number): string {
  if (!Number.isFinite(amount)) return '$0';
  const rounded = roundHalfEven(amount);
  return USD_WHOLE.format(rounded === 0 ? 0 : rounded);
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '0.0%';
  const rendered = (value * 100).toFixed(1);
  return `${rendered === '-0.0' ? '0.0' : rendered}%`;
}

export function parseIsoDate(raw: string): Date | null {
  const trimmed = raw.trim();
  const dateOnly = ISO_DATE_RE.exec(trimmed);
  if (dateOnly) {
    const [year, month, day] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
    return isValidCalendarDate(year, month, day) ? denverStartOfDay(year, month, day) : null;
  }
  const dateTime = ISO_DATETIME_RE.exec(trimmed);
  if (!dateTime) return null;
  const [year, month, day, hour, minute, second] = dateTime.slice(1, 7).map(Number);
  if (!isValidCalendarDate(year!, month!, day!) || hour! > 23 || minute! > 59 || second! > 59) return null;
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : new Date(ms);
}

function resolveDate(value: Date | string, field: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new LitigationCalculatorError('invalid_date', `${field} must be a valid Date.`, field);
    return value;
  }
  if (typeof value === 'string') {
    const parsed = parseIsoDate(value);
    if (parsed) return parsed;
  }
  throw new LitigationCalculatorError('invalid_date', `${field} must be an ISO date or valid Date.`, field);
}

export function formatDisplayDate(date: Date | string): string {
  return DENVER_DISPLAY_DATE.format(resolveDate(date, 'date'));
}

export function formatIsoDate(date: Date | string): string {
  return DENVER_ISO_DATE.format(resolveDate(date, 'date'));
}

function normalizeDamagesInputs(raw: unknown, strict: boolean): DamagesInputs {
  const obj = asRecord(raw, 'inputs');
  for (const field of REQUIRED_DAMAGES_NUMBERS) requireFinite(obj[field], field);
  const discountRate = obj.discountRate as number;
  if (discountRate <= -1) throw new LitigationCalculatorError('invalid_discount_rate', 'discountRate must be greater than -1.', 'discountRate');
  const rawHorizon = requireFinite(obj.horizonYears, 'horizonYears');
  if (strict && (!Number.isInteger(rawHorizon) || rawHorizon < 0 || rawHorizon > MAX_HORIZON_YEARS)) {
    throw new LitigationCalculatorError('invalid_horizon', `horizonYears must be an integer between 0 and ${MAX_HORIZON_YEARS}.`, 'horizonYears');
  }
  if (rawHorizon > MAX_HORIZON_YEARS) {
    throw new LitigationCalculatorError('invalid_horizon', `horizonYears cannot exceed ${MAX_HORIZON_YEARS}.`, 'horizonYears');
  }
  return {
    startingAUM: obj.startingAUM as number,
    annualGrowthRate: obj.annualGrowthRate as number,
    managementFeeRate: obj.managementFeeRate as number,
    claimantFeeShare: obj.claimantFeeShare as number,
    carryRate: obj.carryRate as number,
    partnerAllocation: obj.partnerAllocation as number,
    claimantCarryShare: obj.claimantCarryShare as number,
    discountRate,
    horizonYears: strict ? rawHorizon : Math.max(0, Math.trunc(rawHorizon)),
    terminalGrowthRate: obj.terminalGrowthRate as number,
    lostDistributions: obj.lostDistributions === undefined ? 0 : requireFinite(obj.lostDistributions, 'lostDistributions'),
    governancePremium: obj.governancePremium === undefined ? 0 : requireFinite(obj.governancePremium, 'governancePremium'),
  };
}

export function parseDamagesInputs(raw: unknown): DamagesInputs {
  return normalizeDamagesInputs(raw, true);
}

export function parseSensitivityDeltas(raw: unknown, field: string): number[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_SENSITIVITY_AXIS) {
    throw new LitigationCalculatorError('invalid_sensitivity', `${field} must be an array of at most ${MAX_SENSITIVITY_AXIS} integers.`, field);
  }
  return raw.map((item) => {
    const n = requireFinite(item, field);
    if (!Number.isInteger(n)) throw new LitigationCalculatorError('invalid_sensitivity', `${field} entries must be integers.`, field);
    return n;
  });
}

function normalizeSettlementInputs(raw: unknown, strict: boolean): SettlementInputs & { receivedDate: Date } {
  const obj = asRecord(raw, 'offer');
  const rawParty = typeof obj.fromParty === 'string' ? obj.fromParty : '';
  const fromParty = strict ? rawParty.trim() : rawParty;
  if (strict && (!fromParty || fromParty.length > 200)) {
    throw new LitigationCalculatorError('invalid_from_party', 'fromParty must be a non-empty string.', 'fromParty');
  }
  const receivedDate = resolveDate(obj.receivedAt as Date | string, 'receivedAt');
  const installmentAmount = obj.installmentAmount == null ? null : requireFinite(obj.installmentAmount, 'installmentAmount');
  let installmentYears: number | null = null;
  if (obj.installmentYears != null) {
    const rawYears = requireFinite(obj.installmentYears, 'installmentYears');
    if (strict && (!Number.isInteger(rawYears) || rawYears < 0 || rawYears > MAX_INSTALLMENT_YEARS)) {
      throw new LitigationCalculatorError('invalid_installment_years', `installmentYears must be an integer between 0 and ${MAX_INSTALLMENT_YEARS}.`, 'installmentYears');
    }
    if (rawYears > MAX_INSTALLMENT_YEARS) {
      throw new LitigationCalculatorError('invalid_installment_years', `installmentYears cannot exceed ${MAX_INSTALLMENT_YEARS}.`, 'installmentYears');
    }
    installmentYears = strict ? rawYears : Math.trunc(rawYears);
  }
  return {
    fromParty,
    receivedAt: receivedDate,
    receivedDate,
    totalAmount: requireFinite(obj.totalAmount, 'totalAmount'),
    cashAtClose: requireFinite(obj.cashAtClose, 'cashAtClose'),
    installmentAmount,
    installmentYears,
    restrictiveCovenants: requireStringArray(obj.restrictiveCovenants, 'restrictiveCovenants'),
    contingencies: requireStringArray(obj.contingencies, 'contingencies'),
  };
}

export function parseSettlementInputs(raw: unknown): SettlementInputs {
  const { receivedDate: _date, ...inputs } = normalizeSettlementInputs(raw, true);
  return inputs;
}

export function computeDamages(rawInputs: DamagesInputs): DamagesComputation {
  const inputs = normalizeDamagesInputs(rawInputs, false);
  const growth = Math.max(MIN_ANNUAL_GROWTH_RATE, inputs.annualGrowthRate);
  const r = inputs.discountRate;
  const gT = inputs.terminalGrowthRate;
  const horizon = inputs.horizonYears;
  const growthBase = 1 + growth;
  const discountBase = 1 + r;

  const perYear: DamagesYearRow[] = [];
  let sumPV = 0;
  let lastCashFlow = 0;

  for (let t = 1; t <= horizon; t++) {
    const aumBegin = inputs.startingAUM * Math.pow(growthBase, t - 1);
    const aumEnd = inputs.startingAUM * Math.pow(growthBase, t);
    const managementFee = aumBegin * inputs.managementFeeRate;
    const claimantManagementFee = managementFee * inputs.claimantFeeShare;
    const carry = aumBegin * growth * inputs.carryRate;
    const claimantCarry = carry * inputs.partnerAllocation * inputs.claimantCarryShare;
    const cashFlowToClaimant = claimantManagementFee + claimantCarry;
    const discountFactor = Math.pow(discountBase, -t);
    const presentValue = cashFlowToClaimant * discountFactor;
    perYear.push({
      year: t, aumBegin, aumEnd, managementFee, claimantManagementFee, carry, claimantCarry, cashFlowToClaimant, discountFactor, presentValue,
    });
    sumPV += presentValue;
    lastCashFlow = cashFlowToClaimant;
  }

  let terminalValueClamped = false;
  let terminalValueUndiscounted = 0;
  let terminalValuePresentValue = 0;
  if (horizon > 0) {
    let effectiveR = r;
    if (gT >= r) {
      terminalValueClamped = true;
      effectiveR = gT + TERMINAL_CLAMP_SPREAD;
    }
    const denom = effectiveR - gT;
    terminalValueUndiscounted = denom === 0 ? 0 : (lastCashFlow * (1 + gT)) / denom;
    terminalValuePresentValue = terminalValueUndiscounted * Math.pow(discountBase, -horizon);
  }

  const lostDistributionsAdjustment = inputs.lostDistributions ?? 0;
  const governancePremiumAdjustment = inputs.governancePremium ?? 0;
  const npv = sumPV + terminalValuePresentValue + lostDistributionsAdjustment + governancePremiumAdjustment;
  return {
    perYear,
    terminalValueUndiscounted,
    terminalValuePresentValue,
    terminalValueClamped,
    lostDistributionsAdjustment,
    governancePremiumAdjustment,
    npv,
    trebledNPV: npv * 3,
  };
}

export function sensitivityGrid(
  inputs: DamagesInputs,
  discountDeltas: readonly number[] = DEFAULT_SENSITIVITY_DELTAS,
  growthDeltas: readonly number[] = DEFAULT_SENSITIVITY_DELTAS,
): SensitivityCell[] {
  if (discountDeltas.length > MAX_SENSITIVITY_AXIS) throw new LitigationCalculatorError('invalid_sensitivity', 'Too many discountDeltas.', 'discountDeltas');
  if (growthDeltas.length > MAX_SENSITIVITY_AXIS) throw new LitigationCalculatorError('invalid_sensitivity', 'Too many growthDeltas.', 'growthDeltas');
  const cells: SensitivityCell[] = [];
  for (const rawDd of discountDeltas) {
    const dd = Math.trunc(requireFinite(rawDd, 'discountDeltas'));
    for (const rawGd of growthDeltas) {
      const gd = Math.trunc(requireFinite(rawGd, 'growthDeltas'));
      const c = computeDamages({ ...inputs, annualGrowthRate: inputs.annualGrowthRate + gd / 10_000, discountRate: inputs.discountRate + dd / 10_000 });
      cells.push({ discountRateDelta: dd, growthRateDelta: gd, npv: c.npv, trebledNPV: c.trebledNPV });
    }
  }
  return cells;
}

function settlementVerdict(trebledNPV: number, adjustedRatio: number): string {
  if (trebledNPV === 0) return 'Base trebled NPV is zero; ratios are not meaningful. Set up a base-tier damages scenario before relying on this score.';
  if (adjustedRatio >= 0.8) return 'Strong offer. Within 20% of the trebled recovery after adjustments.';
  if (adjustedRatio >= 0.5) return 'Reasonable offer. Below trebled but above the single-damages benchmark.';
  if (adjustedRatio >= 0.25) return 'Weak offer. Worth a counter; below a litigation-risk-adjusted midpoint.';
  return 'Low offer. Opening-position territory; counter or walk.';
}

function buildSettlementMarkdown(
  offer: SettlementInputs,
  receivedAt: Date,
  trebledNPV: number,
  offerPresentValue: number,
  installmentsPV: number,
  adjustedPresentValue: number,
  covenantPenalty: number,
  contingencyPenalty: number,
  rawRatio: number,
  adjustedRatio: number,
): string {
  const covenants = offer.restrictiveCovenants ?? [];
  const contingencies = offer.contingencies ?? [];
  const listSection = (label: string, items: readonly string[]) =>
    items.length === 0 ? `- **${label} (0)**: none` : `- **${label} (${items.length})**:\n${items.map((item) => `  - ${item}`).join('\n')}`;

  return [
    '## Settlement Score', '', `**Offer from ${offer.fromParty}** received ${formatDisplayDate(receivedAt)}`, '',
    '| | Value |', '| --- | --- |',
    `| Cash at close | ${formatMoney(offer.cashAtClose)} |`,
    `| Installment (annual) | ${offer.installmentAmount != null ? formatMoney(offer.installmentAmount) : 'none'} |`,
    `| Installment term | ${offer.installmentYears != null ? `${offer.installmentYears} years` : 'none'} |`,
    `| Installments present value | ${formatMoney(installmentsPV)} |`,
    `| Total nominal | ${formatMoney(offer.totalAmount)} |`,
    `| **Present value** | **${formatMoney(offerPresentValue)}** |`, '',
    '## Comparison to Base Damages', '',
    '| | Value |', '| --- | --- |',
    `| Base trebled NPV | ${formatMoney(trebledNPV)} |`,
    `| Raw ratio (PV / trebled) | ${formatPercent(rawRatio)} |`,
    `| Covenant multiplier | ${formatPercent(covenantPenalty)} |`,
    `| Contingency multiplier | ${formatPercent(contingencyPenalty)} |`,
    `| **Adjusted PV** | **${formatMoney(adjustedPresentValue)}** |`,
    `| **Adjusted ratio** | **${formatPercent(adjustedRatio)}** |`, '',
    '## Adjustments', '', listSection('Restrictive covenants', covenants), listSection('Contingencies', contingencies), '',
    '## Interpretation', '', settlementVerdict(trebledNPV, adjustedRatio),
  ].join('\n');
}

export function scoreSettlement(rawOffer: SettlementInputs, base: DamagesInputs): SettlementScore {
  const offer = normalizeSettlementInputs(rawOffer, false);
  const trebledNPV = computeDamages(base).trebledNPV;
  const r = base.discountRate;

  let installmentsPV = 0;
  if (offer.installmentAmount != null && offer.installmentYears != null && offer.installmentYears > 0) {
    if (r === 0) installmentsPV = offer.installmentAmount * offer.installmentYears;
    else {
      for (let t = 1; t <= offer.installmentYears; t++) installmentsPV += offer.installmentAmount * Math.pow(1 + r, -t);
    }
  }

  const offerPresentValue = offer.cashAtClose + installmentsPV;
  const covenantPenalty = Math.max(COVENANT_PENALTY_FLOOR, 1 - COVENANT_PENALTY_PER_ITEM * (offer.restrictiveCovenants?.length ?? 0));
  const contingencyPenalty = Math.max(CONTINGENCY_PENALTY_FLOOR, 1 - CONTINGENCY_PENALTY_PER_ITEM * (offer.contingencies?.length ?? 0));
  const adjustedPresentValue = offerPresentValue * (covenantPenalty * contingencyPenalty);
  const rawRatio = trebledNPV === 0 ? 0 : offerPresentValue / trebledNPV;
  const adjustedRatio = trebledNPV === 0 ? 0 : adjustedPresentValue / trebledNPV;

  return {
    offerPresentValue,
    rawRatio,
    covenantPenalty,
    contingencyPenalty,
    adjustedPresentValue,
    adjustedRatio,
    trebledNPV,
    rationaleMarkdown: buildSettlementMarkdown(
      offer, offer.receivedDate, trebledNPV, offerPresentValue, installmentsPV, adjustedPresentValue, covenantPenalty, contingencyPenalty, rawRatio, adjustedRatio,
    ),
  };
}
