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

function requireFiniteOutput(value: number, field: string): number {
  if (!Number.isFinite(value)) {
    throw new LitigationCalculatorError('overflow', `${field} exceeds finite numeric range.`, field);
  }
  return value;
}

type Dec = { readonly c: bigint; readonly s: number };
const DEC_ZERO: Dec = { c: 0n, s: 0 };
const DEC_ONE: Dec = { c: 1n, s: 0 };
const DEC_THREE: Dec = { c: 3n, s: 0 };
const DEC_MAX_SIG_DIGITS = 120;
const DEC_MUL_SIG_DIGITS = 280;
const DEC_DIV_SIG_DIGITS = 40;
const DEC_SCALE_GAP_LIMIT = 140;
const POW10_CACHE = new Map<number, bigint>();

function pow10(n: number): bigint {
  if (n <= 0) return 1n;
  let cached = POW10_CACHE.get(n);
  if (cached === undefined) {
    cached = 10n ** BigInt(n);
    if (n <= 280) POW10_CACHE.set(n, cached);
  }
  return cached;
}

function decTrim(c: bigint, s: number, maxSig = DEC_MAX_SIG_DIGITS): Dec {
  if (c === 0n) return DEC_ZERO;
  const neg = c < 0n;
  let abs = neg ? -c : c;
  let digits = abs.toString();
  let end = digits.length;
  while (end > 0 && digits.charCodeAt(end - 1) === 48) end--;
  if (end < digits.length) {
    s -= digits.length - end;
    digits = digits.slice(0, end);
    abs = BigInt(digits);
  }
  if (digits.length > maxSig) {
    const drop = digits.length - maxSig;
    let q = BigInt(digits.slice(0, maxSig));
    const tailFirst = digits.charCodeAt(maxSig) - 48;
    let restNonZero = false;
    for (let i = maxSig + 1; i < digits.length; i++) {
      if (digits.charCodeAt(i) !== 48) {
        restNonZero = true;
        break;
      }
    }
    if (tailFirst > 5 || (tailFirst === 5 && (restNonZero || (q & 1n) === 1n))) {
      q += 1n;
    }
    return decTrim(neg ? -q : q, s - drop, maxSig);
  }
  return { c: neg ? -abs : abs, s };
}

function decFromNumber(value: number): Dec {
  if (value === 0) return DEC_ZERO;
  const match = /^(-?)(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value.toString());
  if (!match) throw new LitigationCalculatorError('overflow', 'Value exceeds finite numeric range.');
  const neg = match[1] === '-';
  const intPart = match[2] || '0';
  const fracPart = match[3] ?? '';
  const exp = match[4] ? Number(match[4]) : 0;
  const raw = BigInt(intPart + fracPart);
  return decTrim(neg ? -raw : raw, fracPart.length - exp);
}

function decAdd(a: Dec, b: Dec): Dec {
  if (a.c === 0n) return b;
  if (b.c === 0n) return a;
  const aLen = (a.c < 0n ? -a.c : a.c).toString().length;
  const bLen = (b.c < 0n ? -b.c : b.c).toString().length;
  const aTop = aLen - 1 - a.s;
  const bTop = bLen - 1 - b.s;
  if (aTop - bTop > DEC_SCALE_GAP_LIMIT) return decTrim(a.c, a.s);
  if (bTop - aTop > DEC_SCALE_GAP_LIMIT) return decTrim(b.c, b.s);
  if (a.s === b.s) return decTrim(a.c + b.c, a.s);
  if (a.s < b.s) return decTrim(a.c * pow10(b.s - a.s) + b.c, b.s);
  return decTrim(a.c + b.c * pow10(a.s - b.s), a.s);
}

function decSub(a: Dec, b: Dec): Dec {
  return b.c === 0n ? a : decAdd(a, { c: -b.c, s: b.s });
}

function decMul(a: Dec, b: Dec, maxSig = DEC_MUL_SIG_DIGITS): Dec {
  if (a.c === 0n || b.c === 0n) return DEC_ZERO;
  return decTrim(a.c * b.c, a.s + b.s, maxSig);
}

function decDiv(num: Dec, den: Dec, sigDigits = DEC_DIV_SIG_DIGITS): Dec {
  if (num.c === 0n) return DEC_ZERO;
  const neg = (num.c < 0n) !== (den.c < 0n);
  const a = num.c < 0n ? -num.c : num.c;
  const b = den.c < 0n ? -den.c : den.c;
  const aLen = a.toString().length;
  const bLen = b.toString().length;
  const shift = Math.max(0, sigDigits + bLen - aLen + 2);
  const scaledA = a * pow10(shift);
  let q = scaledA / b;
  const rem = scaledA % b;
  const twiceRem = 2n * rem;
  if (twiceRem > b || (twiceRem === b && (q & 1n) === 1n)) q += 1n;
  return decTrim(neg ? -q : q, num.s - den.s + shift, sigDigits);
}

function decToNumber(d: Dec): number {
  if (d.c === 0n) return 0;
  const neg = d.c < 0n;
  const digits = (neg ? -d.c : d.c).toString();
  const topExp = digits.length - 1 - d.s;
  if (topExp > 310) return neg ? -Infinity : Infinity;
  if (topExp < -330) return 0;
  return Number(`${neg ? '-' : ''}${digits}e${-d.s}`);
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
  if (strict && (installmentAmount !== null) !== (installmentYears !== null)) {
    throw new LitigationCalculatorError(
      'invalid_installments',
      'installmentAmount and installmentYears must both be provided or both omitted.',
      installmentAmount === null ? 'installmentAmount' : 'installmentYears',
    );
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
  return computeDamagesWithDec(rawInputs).computation;
}

function computeDamagesWithDec(rawInputs: DamagesInputs): { computation: DamagesComputation; trebledNPVDec: Dec } {
  const inputs = normalizeDamagesInputs(rawInputs, false);
  const growth = Math.max(MIN_ANNUAL_GROWTH_RATE, inputs.annualGrowthRate);
  const r = inputs.discountRate;
  const gT = inputs.terminalGrowthRate;
  const horizon = inputs.horizonYears;

  const startingAUMDec = decFromNumber(inputs.startingAUM);
  const growthDec = decFromNumber(growth);
  const growthBaseDec = decAdd(DEC_ONE, growthDec);
  const feeRateDec = decFromNumber(inputs.managementFeeRate);
  const feeShareDec = decFromNumber(inputs.claimantFeeShare);
  const carryRateDec = decFromNumber(inputs.carryRate);
  const partnerAllocDec = decFromNumber(inputs.partnerAllocation);
  const carryShareDec = decFromNumber(inputs.claimantCarryShare);
  const rDec = decFromNumber(r);
  const discountBaseDec = decAdd(DEC_ONE, rDec);
  const gTDec = decFromNumber(gT);

  const perYear: DamagesYearRow[] = [];
  let sumPVDec = DEC_ZERO;
  let lastCashFlowDec = DEC_ZERO;
  let growthPowPrev = DEC_ONE;
  let discountPow = DEC_ONE;

  for (let t = 1; t <= horizon; t++) {
    const growthPowNext = decMul(growthPowPrev, growthBaseDec, DEC_MAX_SIG_DIGITS);
    discountPow = decMul(discountPow, discountBaseDec, DEC_MAX_SIG_DIGITS);
    if (discountPow.c <= 0n) {
      throw new LitigationCalculatorError('invalid_discount_rate', 'discountRate must be greater than -1.', 'discountRate');
    }
    const aumBeginDec = decMul(startingAUMDec, growthPowPrev, DEC_MUL_SIG_DIGITS);
    const aumEndDec = decMul(startingAUMDec, growthPowNext, DEC_MUL_SIG_DIGITS);
    const managementFeeDec = decMul(aumBeginDec, feeRateDec);
    const claimantFeeDec = decMul(managementFeeDec, feeShareDec);
    const carryDec = decMul(decMul(aumBeginDec, growthDec), carryRateDec);
    const claimantCarryDec = decMul(decMul(carryDec, partnerAllocDec), carryShareDec);
    const cashFlowDec = decAdd(claimantFeeDec, claimantCarryDec);
    const discountFactorDec = decDiv(DEC_ONE, discountPow);
    const presentValueDec = cashFlowDec.c === 0n ? DEC_ZERO : decDiv(cashFlowDec, discountPow);

    perYear.push({
      year: t,
      aumBegin: requireFiniteOutput(decToNumber(aumBeginDec), 'aumBegin'),
      aumEnd: requireFiniteOutput(decToNumber(aumEndDec), 'aumEnd'),
      managementFee: requireFiniteOutput(decToNumber(managementFeeDec), 'managementFee'),
      claimantManagementFee: requireFiniteOutput(decToNumber(claimantFeeDec), 'claimantManagementFee'),
      carry: requireFiniteOutput(decToNumber(carryDec), 'carry'),
      claimantCarry: requireFiniteOutput(decToNumber(claimantCarryDec), 'claimantCarry'),
      cashFlowToClaimant: requireFiniteOutput(decToNumber(cashFlowDec), 'cashFlowToClaimant'),
      discountFactor: requireFiniteOutput(decToNumber(discountFactorDec), 'discountFactor'),
      presentValue: requireFiniteOutput(decToNumber(presentValueDec), 'presentValue'),
    });
    sumPVDec = decAdd(sumPVDec, presentValueDec);
    lastCashFlowDec = cashFlowDec;
    growthPowPrev = growthPowNext;
  }

  let terminalValueClamped = false;
  let terminalValueUndiscountedDec = DEC_ZERO;
  let terminalValuePresentValueDec = DEC_ZERO;
  if (horizon > 0) {
    terminalValueClamped = gT >= r;
    const effectiveRDec = terminalValueClamped ? decAdd(gTDec, decFromNumber(TERMINAL_CLAMP_SPREAD)) : rDec;
    const denomDec = decSub(effectiveRDec, gTDec);
    if (denomDec.c !== 0n && lastCashFlowDec.c !== 0n) {
      const nextCashFlowDec = decMul(lastCashFlowDec, decAdd(DEC_ONE, gTDec));
      terminalValueUndiscountedDec = decDiv(nextCashFlowDec, denomDec);
      terminalValuePresentValueDec = decDiv(terminalValueUndiscountedDec, discountPow);
    }
  }

  const lostDistributionsAdjustment = inputs.lostDistributions ?? 0;
  const governancePremiumAdjustment = inputs.governancePremium ?? 0;
  const npvDec = decAdd(
    decAdd(sumPVDec, terminalValuePresentValueDec),
    decAdd(decFromNumber(lostDistributionsAdjustment), decFromNumber(governancePremiumAdjustment)),
  );
  const trebledNPVDec = decMul(npvDec, DEC_THREE);

  const terminalValueUndiscounted = requireFiniteOutput(decToNumber(terminalValueUndiscountedDec), 'terminalValueUndiscounted');
  const terminalValuePresentValue = requireFiniteOutput(decToNumber(terminalValuePresentValueDec), 'terminalValuePresentValue');
  const npv = requireFiniteOutput(decToNumber(npvDec), 'npv');
  const trebledNPV = requireFiniteOutput(decToNumber(trebledNPVDec), 'trebledNPV');

  return {
    computation: {
      perYear,
      terminalValueUndiscounted,
      terminalValuePresentValue,
      terminalValueClamped,
      lostDistributionsAdjustment,
      governancePremiumAdjustment,
      npv,
      trebledNPV,
    },
    trebledNPVDec,
  };
}

export function sensitivityGrid(
  inputs: DamagesInputs,
  discountDeltas: readonly number[] = DEFAULT_SENSITIVITY_DELTAS,
  growthDeltas: readonly number[] = DEFAULT_SENSITIVITY_DELTAS,
): SensitivityCell[] {
  if (discountDeltas.length > MAX_SENSITIVITY_AXIS) throw new LitigationCalculatorError('invalid_sensitivity', 'Too many discountDeltas.', 'discountDeltas');
  if (growthDeltas.length > MAX_SENSITIVITY_AXIS) throw new LitigationCalculatorError('invalid_sensitivity', 'Too many growthDeltas.', 'growthDeltas');
  const baseGrowthDec = decFromNumber(requireFinite(inputs.annualGrowthRate, 'annualGrowthRate'));
  const baseDiscountDec = decFromNumber(requireFinite(inputs.discountRate, 'discountRate'));
  const cells: SensitivityCell[] = [];
  for (const rawDd of discountDeltas) {
    const dd = Math.trunc(requireFinite(rawDd, 'discountDeltas'));
    const nextDiscount = requireFiniteOutput(decToNumber(decAdd(baseDiscountDec, { c: BigInt(dd), s: 4 })), 'discountRate');
    for (const rawGd of growthDeltas) {
      const gd = Math.trunc(requireFinite(rawGd, 'growthDeltas'));
      const nextGrowth = requireFiniteOutput(decToNumber(decAdd(baseGrowthDec, { c: BigInt(gd), s: 4 })), 'annualGrowthRate');
      const c = computeDamages({ ...inputs, annualGrowthRate: nextGrowth, discountRate: nextDiscount });
      cells.push({ discountRateDelta: dd, growthRateDelta: gd, npv: c.npv, trebledNPV: c.trebledNPV });
    }
  }
  return cells;
}

function settlementVerdict(trebledNPV: number, adjustedRatio: number): string {
  if (trebledNPV <= 0) return 'Base trebled NPV is zero or negative; ratios are not meaningful. Set up a positive base-tier damages scenario before relying on this score.';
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

function decMax(a: Dec, b: Dec): Dec {
  return decSub(a, b).c >= 0n ? a : b;
}

export function scoreSettlement(rawOffer: SettlementInputs, base: DamagesInputs): SettlementScore {
  const offer = normalizeSettlementInputs(rawOffer, false);
  const { computation: baseComputation, trebledNPVDec } = computeDamagesWithDec(base);
  const trebledNPV = baseComputation.trebledNPV;
  const r = base.discountRate;

  let installmentsPVDec = DEC_ZERO;
  if (offer.installmentAmount != null && offer.installmentYears != null && offer.installmentYears > 0) {
    const amtDec = decFromNumber(offer.installmentAmount);
    if (r === 0) {
      installmentsPVDec = decMul(amtDec, { c: BigInt(offer.installmentYears), s: 0 });
    } else {
      const discountBaseDec = decAdd(DEC_ONE, decFromNumber(r));
      let discountPow = DEC_ONE;
      for (let t = 1; t <= offer.installmentYears; t++) {
        discountPow = decMul(discountPow, discountBaseDec, DEC_MAX_SIG_DIGITS);
        if (discountPow.c <= 0n) {
          throw new LitigationCalculatorError('invalid_discount_rate', 'discountRate must be greater than -1.', 'discountRate');
        }
        installmentsPVDec = decAdd(installmentsPVDec, amtDec.c === 0n ? DEC_ZERO : decDiv(amtDec, discountPow));
      }
    }
  }

  const offerPresentValueDec = decAdd(decFromNumber(offer.cashAtClose), installmentsPVDec);
  const covCount = BigInt(offer.restrictiveCovenants?.length ?? 0);
  const conCount = BigInt(offer.contingencies?.length ?? 0);
  const covenantPenaltyDec = decMax(
    decFromNumber(COVENANT_PENALTY_FLOOR),
    decSub(DEC_ONE, decMul(decFromNumber(COVENANT_PENALTY_PER_ITEM), { c: covCount, s: 0 })),
  );
  const contingencyPenaltyDec = decMax(
    decFromNumber(CONTINGENCY_PENALTY_FLOOR),
    decSub(DEC_ONE, decMul(decFromNumber(CONTINGENCY_PENALTY_PER_ITEM), { c: conCount, s: 0 })),
  );
  const adjustedPresentValueDec = decMul(
    offerPresentValueDec,
    decMul(covenantPenaltyDec, contingencyPenaltyDec),
  );

  const covenantPenalty = requireFiniteOutput(decToNumber(covenantPenaltyDec), 'covenantPenalty');
  const contingencyPenalty = requireFiniteOutput(decToNumber(contingencyPenaltyDec), 'contingencyPenalty');
  const installmentsPV = requireFiniteOutput(decToNumber(installmentsPVDec), 'installmentsPV');
  const offerPresentValue = requireFiniteOutput(decToNumber(offerPresentValueDec), 'offerPresentValue');
  const adjustedPresentValue = requireFiniteOutput(decToNumber(adjustedPresentValueDec), 'adjustedPresentValue');

  const scorable = trebledNPVDec.c > 0n && trebledNPV > 0;
  const rawRatio = scorable ? requireFiniteOutput(decToNumber(decDiv(offerPresentValueDec, trebledNPVDec)), 'rawRatio') : 0;
  const adjustedRatio = scorable ? requireFiniteOutput(decToNumber(decDiv(adjustedPresentValueDec, trebledNPVDec)), 'adjustedRatio') : 0;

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
