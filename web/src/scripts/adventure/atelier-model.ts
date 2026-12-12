// SPDX-License-Identifier: Apache-2.0
// Pure TypeScript domain model for the Chambers Atelier progression arc and statutory clocks.
// Zero DOM, network, or Node built-in dependencies so unit tests and browser bundles share one source of truth.

export const ENTITY_TYPES = [
  'colorado-llc',
  'colorado-corporation',
  'delaware-llc',
  'delaware-c-corporation',
] as const;

export type ConcreteEntityType = (typeof ENTITY_TYPES)[number];
export type StartupEntityType = ConcreteEntityType | 'undecided';
export type EinStatus = 'not_applied' | 'applied' | 'received';

export type TierId =
  | 'blueprint'
  | 'chartered'
  | 'founder-locked'
  | 'operating-vault'
  | 'investor-ready'
  | 'litigation-armored';

export type TierRoman = 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI';
export type TierStatus = 'complete' | 'active' | 'locked';

export type StatutoryClockKind =
  | 'section-83b'
  | 'sec-form-d'
  | 'co-periodic-report'
  | 'de-corp-franchise-tax'
  | 'de-llc-annual-tax'
  | 'legal-hold-spoliation';

export type StatutoryClockState =
  | 'filed'
  | 'active'
  | 'open'
  | 'urgent'
  | 'overdue'
  | 'unscheduled'
  | 'not-applicable';

export interface StartupProfile {
  companyName?: string | null;
  entityType: StartupEntityType | null;
  formationDate: string | null;
  reportMonth: number | null;
  registeredAgentName?: string | null;
  einStatus?: EinStatus | null;
  election83bDue?: string | null;
  election83bFiled?: boolean;
  firstSaleDate?: string | null;
  formDFiled?: boolean;
  transactsInColorado?: boolean;
  details?: Readonly<Record<string, unknown>>;
}

export interface AtelierClauseDecision {
  clauseId: string;
  optionKey: string;
  rationale?: string | null;
  decidedBy?: string;
  decidedAt?: string;
}

export interface AtelierStarterFolder {
  id: string;
  title?: string;
  guidePresent?: boolean;
  fileCount: number;
}

export interface AtelierChecklistItem {
  id: string;
  title?: string;
  status: string;
  category?: string;
  stage?: string;
  relationship?: string;
  dates?: readonly { date: string; state: string; basis?: string }[];
  matches?: readonly { id: string }[];
}

export interface AtelierRoomSummary {
  id: string;
  kind?: string;
  name?: string;
  title?: string;
  active?: boolean;
  externalShared?: boolean;
  privilegedIsolated?: boolean;
}

export interface AtelierSnapshot {
  profile: StartupProfile;
  clauseDecisions: readonly AtelierClauseDecision[];
  starterFolders: readonly AtelierStarterFolder[];
  checklistItems: readonly AtelierChecklistItem[];
  legalHoldActive: boolean | null;
  holdCustodians?: number;
  rooms: readonly AtelierRoomSummary[];
}

export interface TierMilestone {
  id: string;
  tierId: TierId;
  label: string;
  endowed?: boolean;
  complete: boolean;
  source: string;
}

export interface AtelierTierView {
  id: TierId;
  order: number;
  roman: TierRoman;
  name: string;
  subtitle: string;
  status: TierStatus;
  completedCount: number;
  totalCount: number;
  pct: number;
  milestones: readonly TierMilestone[];
}

export interface StatutoryClock {
  id: StatutoryClockKind;
  title: string;
  statute: string;
  state: StatutoryClockState;
  triggerDate: string | null;
  dueDate: string | null;
  ruleDays: number | null;
  daysRemaining: number | null;
  basis: string;
  notice: string;
}

export interface AtelierProgress {
  endowedStepLabel: string;
  progressPct: number;
  completedMilestones: number;
  totalMilestones: number;
  currentTier: AtelierTierView;
  tiers: readonly AtelierTierView[];
  clocks: readonly StatutoryClock[];
  entityType: StartupEntityType;
  decidedClauseMap: Readonly<Record<string, string>>;
}

interface TierSpec {
  id: TierId;
  order: number;
  roman: TierRoman;
  name: string;
  subtitle: string;
}

export const TIER_SPECS: readonly TierSpec[] = [
  {
    id: 'blueprint',
    order: 1,
    roman: 'I',
    name: 'Blueprint',
    subtitle: 'Private room active, entity structure compared, and initial charter clauses selected.',
  },
  {
    id: 'chartered',
    order: 2,
    roman: 'II',
    name: 'Chartered',
    subtitle: 'Formation date, registered agent, governing bylaws or LLC agreement, and state report month recorded.',
  },
  {
    id: 'founder-locked',
    order: 3,
    roman: 'III',
    name: 'Founder-Locked',
    subtitle: 'Founder stock vesting, Section 83(b) election record, and present-tense IP assignments in place.',
  },
  {
    id: 'operating-vault',
    order: 4,
    roman: 'IV',
    name: 'Operating Vault',
    subtitle: 'Six starter folders forged, EIN received, and Colorado non-compete and NDA guardrails logged.',
  },
  {
    id: 'investor-ready',
    order: 5,
    roman: 'V',
    name: 'Investor-Ready',
    subtitle: 'Financing instrument selected, securities exemption and Form D tracked, and deal room isolated.',
  },
  {
    id: 'litigation-armored',
    order: 6,
    roman: 'VI',
    name: 'Litigation-Armored',
    subtitle: 'Legal Hold custody active or staged, founder removal rules checked, and minute book preserved.',
  },
];

export const ENTITY_LABELS: Readonly<Record<StartupEntityType, string>> = {
  'colorado-llc': 'Colorado LLC',
  'colorado-corporation': 'Colorado C corporation',
  'delaware-llc': 'Delaware LLC',
  'delaware-c-corporation': 'Delaware C corporation',
  undecided: 'Undecided',
};

const DAY_MS = 86_400_000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export const SECTION_83B_DAYS = 30;
export const FORM_D_DAYS = 15;
export const ENDOWED_STEP_LABEL = 'Private room active';

const EQUITY_EVENT_KEYS = [
  'equityEventDate', 'equity_event_date', 'equityTransferDate', 'equity_transfer_date', 'transferDate', 'transfer_date',
  'stockPurchaseDate', 'stock_purchase_date', 'founderStockPurchaseDate', 'founder_stock_purchase_date', 'purchaseDate', 'purchase_date',
  'equityIssuanceDate', 'equity_issuance_date', 'stockIssuanceDate', 'stock_issuance_date', 'issuanceDate', 'issuance_date', 'issueDate', 'issue_date',
] as const;

function equityEventLabel(key: string): string {
  const lower = key.toLowerCase();
  if (lower.includes('transfer')) return 'equity transfer';
  if (lower.includes('purchase')) return 'stock purchase';
  return lower.includes('issu') ? 'equity issuance' : 'equity event';
}

function earliestEquityEvent(details: Readonly<Record<string, unknown>> | undefined): { date: string; label: string } | null {
  if (!details) return null;
  let best: { date: string; label: string } | null = null;
  const scan = (record: Readonly<Record<string, unknown>>) => {
    for (const key of EQUITY_EVENT_KEYS) {
      const val = record[key];
      if (typeof val === 'string' && parseIsoDayMs(val) !== null && (best === null || val < best.date)) {
        best = { date: val, label: equityEventLabel(key) };
      }
    }
  };
  scan(details);
  if (Array.isArray(details.founders)) {
    for (const founder of details.founders) {
      if (typeof founder === 'object' && founder !== null && !Array.isArray(founder)) {
        scan(founder as Readonly<Record<string, unknown>>);
      }
    }
  }
  return best;
}

const DEADLINE_NOTICE =
  'AI can miss or misread a deadline. Check the date and how it is counted yourself, and have your own lawyer review before you rely on it.';

/** Parses a strict YYYY-MM-DD calendar date into UTC midnight milliseconds. */
export function parseIsoDayMs(day: string | null | undefined): number | null {
  if (typeof day !== 'string') return null;
  const match = ISO_DAY.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const ms = Date.UTC(year, month - 1, date);
  const check = new Date(ms);
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === date
    ? ms
    : null;
}

/** Adds calendar days to an ISO YYYY-MM-DD string. */
export function addCalendarDays(day: string, days: number): string | null {
  const ms = parseIsoDayMs(day);
  return ms === null ? null : new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

/** Computes whole calendar days from today until dueDate (negative when overdue). */
export function diffCalendarDays(dueDate: string | null, today: string | null | undefined): number | null {
  const dueMs = parseIsoDayMs(dueDate);
  const todayMs = parseIsoDayMs(today);
  if (dueMs === null || todayMs === null) return null;
  return Math.round((dueMs - todayMs) / DAY_MS);
}

/** Normalizes entity type into one of the four concrete entity strings or undecided. */
export function normalizeEntityType(value: string | null | undefined): StartupEntityType {
  if (value && (ENTITY_TYPES as readonly string[]).includes(value)) {
    return value as ConcreteEntityType;
  }
  return 'undecided';
}

/** Builds a lookup map of latest clause decisions keyed by clauseId. */
export function buildClauseMap(decisions: readonly AtelierClauseDecision[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of decisions) {
    if (d.clauseId && d.optionKey) out[d.clauseId] = d.optionKey;
  }
  return out;
}

function isItemInPlace(items: readonly AtelierChecklistItem[], id: string): boolean {
  const item = items.find((entry) => entry.id === id);
  return item?.status === 'in_place' || item?.status === 'complete' || (item?.matches?.length ?? 0) > 0;
}

function isAnyItemInPlace(items: readonly AtelierChecklistItem[], ids: readonly string[]): boolean {
  return ids.some((id) => isItemInPlace(items, id));
}

function nextAnnualFixedDate(month: number, day: number, today: string | null | undefined): string | null {
  const todayMs = parseIsoDayMs(today);
  if (todayMs === null) return null;
  const now = new Date(todayMs);
  const year = now.getUTCFullYear();
  const candidate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const candidateMs = parseIsoDayMs(candidate);
  if (candidateMs !== null && candidateMs >= todayMs) return candidate;
  return `${String(year + 1).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function nextColoradoReportWindowEnd(reportMonth: number | null | undefined, today: string | null | undefined): string | null {
  if (typeof reportMonth !== 'number' || !Number.isInteger(reportMonth) || reportMonth < 1 || reportMonth > 12) return null;
  const todayMs = parseIsoDayMs(today);
  if (todayMs === null) return null;
  const now = new Date(todayMs);
  const baseYear = now.getUTCFullYear();
  // C.R.S. 7-90-501: periodic report window opens 2 months before reportMonth and closes on the last day of 2 months after.
  for (const yearOffset of [-1, 0, 1]) {
    const closeYear = baseYear + yearOffset;
    const closeMonthIndex = reportMonth - 1 + 2; // 0-based month + 2
    const endDate = new Date(Date.UTC(closeYear, closeMonthIndex + 1, 0));
    if (endDate.getTime() >= todayMs) {
      return endDate.toISOString().slice(0, 10);
    }
  }
  return null;
}

function classifyCountdown(
  filed: boolean,
  dueDate: string | null,
  today: string | null | undefined,
  urgentThresholdDays: number,
): StatutoryClockState {
  if (filed) return 'filed';
  if (!dueDate) return 'unscheduled';
  const remaining = diffCalendarDays(dueDate, today);
  if (remaining === null) return 'open';
  if (remaining < 0) return 'overdue';
  if (remaining <= urgentThresholdDays) return 'urgent';
  return 'open';
}

/**
 * Derives real statutory clocks from profile dates, entity type, and legal hold state.
 * Never fabricates deadlines; dates come solely from statutory rules and stored dates.
 */
export function computeStatutoryClocks(snapshot: AtelierSnapshot, today?: string | null): StatutoryClock[] {
  const { profile, checklistItems, legalHoldActive, holdCustodians = 0 } = snapshot;
  const entity = normalizeEntityType(profile.entityType);
  const clauses = buildClauseMap(snapshot.clauseDecisions);
  const clocks: StatutoryClock[] = [];

  // 1. 30-day IRS Section 83(b) election clock
  const isProfitsInterest = clauses['irs-83b-election'] === 'llc-profits-interest';
  const has83bItem = isItemInPlace(checklistItems, 'founders.section-83b-election');
  const filed83b = Boolean(profile.election83bFiled || has83bItem);
  const equityEvent = earliestEquityEvent(profile.details);
  const overrideDue = parseIsoDayMs(profile.election83bDue) !== null ? (profile.election83bDue as string) : null;
  const due83b = overrideDue ?? (equityEvent ? addCalendarDays(equityEvent.date, SECTION_83B_DAYS) : null);
  const days83b = diffCalendarDays(due83b, today);
  let state83b: StatutoryClockState;
  if (isProfitsInterest && (entity === 'colorado-llc' || entity === 'delaware-llc')) {
    state83b = 'not-applicable';
  } else {
    state83b = classifyCountdown(filed83b, due83b, today, 10);
  }
  const eventDerivedDue = equityEvent ? addCalendarDays(equityEvent.date, SECTION_83B_DAYS) : null;
  const matchesEventDue = Boolean(equityEvent && due83b && eventDerivedDue === due83b);
  let basis83b: string;
  if (matchesEventDue && equityEvent) {
    basis83b = `Worked out as 30 calendar days after ${equityEvent.label} date ${equityEvent.date} (IRS Form 15620 mail postmark).`;
  } else if (due83b) {
    basis83b = equityEvent
      ? `Using explicit Section 83(b) due date override ${due83b} (${equityEvent.label} date ${equityEvent.date}; IRS Form 15620 mail postmark).`
      : `Using explicit Section 83(b) due date override ${due83b} (IRS Form 15620 mail postmark).`;
  } else {
    basis83b =
      'Waiting on an equity transfer, purchase, or issuance date (or explicit 83(b) due date). Formation date alone does not start the 30-day clock.';
  }
  clocks.push({
    id: 'section-83b',
    title: 'IRS Section 83(b) Election',
    statute: '26 U.S.C. 83(b); 26 CFR 1.83-2',
    state: state83b,
    triggerDate: equityEvent?.date ?? null,
    dueDate: due83b,
    ruleDays: SECTION_83B_DAYS,
    daysRemaining: days83b,
    basis: basis83b,
    notice: DEADLINE_NOTICE,
  });

  // 2. 15-day SEC Form D clock
  const hasFormDItem = isItemInPlace(checklistItems, 'financing.form-d-and-state-notices');
  const filedFormD = Boolean(profile.formDFiled || hasFormDItem);
  const dueFormD = profile.firstSaleDate ? addCalendarDays(profile.firstSaleDate, FORM_D_DAYS) : null;
  const daysFormD = diffCalendarDays(dueFormD, today);
  clocks.push({
    id: 'sec-form-d',
    title: 'SEC Form D & State Rule 506 Notice',
    statute: '17 CFR 230.503(a)(1); C.R.S. 11-51-308(1)(p); 6 Del. C. 73-208',
    state: classifyCountdown(filedFormD, dueFormD, today, 7),
    triggerDate: profile.firstSaleDate ?? null,
    dueDate: dueFormD,
    ruleDays: FORM_D_DAYS,
    daysRemaining: daysFormD,
    basis: profile.firstSaleDate
      ? `Worked out as 15 calendar days after first irrevocable sale on ${profile.firstSaleDate}.`
      : 'Triggered 15 calendar days after the first irrevocable investor commitment (including a signed SAFE).',
    notice: DEADLINE_NOTICE,
  });

  // 3. Colorado Periodic Report (for CO entities or DE entities transacting in CO)
  const hasReportMonth =
    typeof profile.reportMonth === 'number' &&
    Number.isInteger(profile.reportMonth) &&
    profile.reportMonth >= 1 &&
    profile.reportMonth <= 12;
  const validReportMonth = hasReportMonth ? (profile.reportMonth as number) : null;
  const coApplies =
    entity === 'colorado-llc' ||
    entity === 'colorado-corporation' ||
    Boolean(profile.transactsInColorado) ||
    hasReportMonth;
  const coFiled = isItemInPlace(checklistItems, 'compliance-and-governance.colorado-periodic-report');
  const coDue = coApplies ? nextColoradoReportWindowEnd(validReportMonth, today) : null;
  const coDays = diffCalendarDays(coDue, today);
  clocks.push({
    id: 'co-periodic-report',
    title: 'Colorado Periodic Report',
    statute: 'C.R.S. 7-90-501 ($25 online; $50 late penalty)',
    state: coApplies ? classifyCountdown(coFiled, coDue, today, 30) : 'not-applicable',
    triggerDate: profile.formationDate,
    dueDate: coDue,
    ruleDays: null,
    daysRemaining: coDays,
    basis:
      validReportMonth !== null
        ? `Worked out from periodic report month ${validReportMonth} (5-month window closing at end of month + 2).`
        : 'Set periodic report month to compute the 5-month Colorado Secretary of State filing window.',
    notice: DEADLINE_NOTICE,
  });

  // 4. Delaware Annual Report & Franchise Tax / Delaware LLC Annual Tax
  if (entity === 'delaware-c-corporation') {
    const deCorpFiled = isItemInPlace(checklistItems, 'compliance-and-governance.delaware-franchise-tax');
    const deCorpDue = nextAnnualFixedDate(3, 1, today);
    clocks.push({
      id: 'de-corp-franchise-tax',
      title: 'Delaware Corporate Franchise Tax & Report',
      statute: '8 Del. C. 502, 503 (March 1)',
      state: classifyCountdown(deCorpFiled, deCorpDue, today, 30),
      triggerDate: profile.formationDate,
      dueDate: deCorpDue,
      ruleDays: null,
      daysRemaining: diffCalendarDays(deCorpDue, today),
      basis: 'Fixed statutory deadline of March 1 each year for domestic Delaware corporations ($50 report plus tax).',
      notice: DEADLINE_NOTICE,
    });
  } else if (entity === 'delaware-llc') {
    const deLlcFiled = isItemInPlace(checklistItems, 'compliance-and-governance.delaware-llc-annual-tax');
    const deLlcDue = nextAnnualFixedDate(6, 1, today);
    clocks.push({
      id: 'de-llc-annual-tax',
      title: 'Delaware LLC Annual Tax',
      statute: '6 Del. C. 18-1107 (June 1; $400 flat tax)',
      state: classifyCountdown(deLlcFiled, deLlcDue, today, 30),
      triggerDate: profile.formationDate,
      dueDate: deLlcDue,
      ruleDays: null,
      daysRemaining: diffCalendarDays(deLlcDue, today),
      basis: 'Fixed statutory deadline of June 1 each year for Delaware LLCs ($400 annual tax, no report).',
      notice: DEADLINE_NOTICE,
    });
  }

  // 5. Legal Hold Spoliation Duty (immediate upon reasonable anticipation of dispute)
  let holdState: StatutoryClockState = 'unscheduled';
  if (legalHoldActive === true && holdCustodians > 0) holdState = 'active';
  else if (legalHoldActive === true) holdState = 'urgent';
  else if (legalHoldActive === false) holdState = 'open';
  clocks.push({
    id: 'legal-hold-spoliation',
    title: 'Legal Hold Preservation Duty',
    statute: 'Fed. R. Civ. P. 37(e); Del. Ct. Ch. R. 37(e); 18 U.S.C. 1519',
    state: holdState,
    triggerDate: null,
    dueDate: null,
    ruleDays: 0,
    daysRemaining: null,
    basis:
      legalHoldActive === true
        ? `Legal Hold is active with ${holdCustodians} custodian(s) tracked; preservation duty is continuous.`
        : 'Preservation attaches immediately when litigation is reasonably anticipated; confirm hold standby and custodians.',
    notice: DEADLINE_NOTICE,
  });

  return clocks;
}

/**
 * Evaluates Tiers I to VI along one continuous arc (never resets to 0% because Step 1 is endowed on arrival).
 */
export function computeAtelierProgress(snapshot: AtelierSnapshot, today?: string | null): AtelierProgress {
  const { profile, starterFolders, checklistItems, legalHoldActive, holdCustodians = 0, rooms } = snapshot;
  const entity = normalizeEntityType(profile.entityType);
  const clauseMap = buildClauseMap(snapshot.clauseDecisions);
  const clocks = computeStatutoryClocks(snapshot, today);

  const hasConcreteEntity = entity !== 'undecided';
  const hasFormationClauses =
    'entity-jurisdiction' in clauseMap ||
    'co-cumulative-voting' in clauseMap ||
    'co-written-consent' in clauseMap ||
    'removal-rule' in clauseMap;

  const isLlc = entity === 'colorado-llc' || entity === 'delaware-llc';
  const hasGovernanceDoc = isLlc
    ? isItemInPlace(checklistItems, 'formation.operating-agreement')
    : isItemInPlace(checklistItems, 'formation.bylaws');
  const hasStateReportSet =
    entity === 'delaware-c-corporation' || entity === 'delaware-llc'
      ? Boolean(profile.formationDate)
      : profile.reportMonth !== null || isItemInPlace(checklistItems, 'compliance-and-governance.colorado-periodic-report');

  const hasFounderVesting =
    'founder-vesting' in clauseMap ||
    isAnyItemInPlace(checklistItems, ['founders.stock-purchase-agreement', 'founders.founder-agreement', 'founders.vesting-schedule']);
  const clock83b = clocks.find((c) => c.id === 'section-83b');
  const has83bHandled = clock83b?.state === 'filed' || clock83b?.state === 'not-applicable';
  const hasIpAssigned =
    clauseMap['ip-assignment'] === 'hereby-assigns-with-prior-dtsa' ||
    clauseMap['ip-assignment'] === 'hereby-assigns-future-only' ||
    isAnyItemInPlace(checklistItems, [
      'intellectual-property.founder-technology-assignment',
      'intellectual-property.founder-invention-assignment',
    ]);

  const foldersReadyCount = starterFolders.filter((f) => f.guidePresent || f.fileCount > 0).length;
  const hasStarterVault = starterFolders.length >= 6 && foldersReadyCount >= 6;
  const hasEinAndSeparation =
    profile.einStatus === 'received' ||
    isAnyItemInPlace(checklistItems, ['formation.employer-identification-number', 'formation.bank-account']);
  const hasCommercialAndCovenantHygiene =
    ('co-noncompete' in clauseMap && clauseMap['co-noncompete'] !== 'out-of-state-noncompete') ||
    isAnyItemInPlace(checklistItems, ['commercial.nondisclosure-agreements', 'people.restrictive-covenants']);

  const hasFinancingChoice =
    'fundraising-instrument' in clauseMap ||
    'mfn-rofr' in clauseMap ||
    isAnyItemInPlace(checklistItems, ['financing.safe', 'financing.convertible-note', 'financing.preferred-stock-purchase-agreement']);
  const clockFormD = clocks.find((c) => c.id === 'sec-form-d');
  const hasSecuritiesTracked =
    clockFormD?.state === 'filed' ||
    isAnyItemInPlace(checklistItems, ['financing.exemption-decision', 'financing.form-d-and-state-notices']) ||
    (Boolean(profile.firstSaleDate) && clockFormD?.state !== 'overdue');
  const hasUnisolatedExternalRoom = rooms.some((r) => r.privilegedIsolated === false);
  const hasCleanDealRoom =
    !hasUnisolatedExternalRoom &&
    (rooms.some((r) => (r.kind === 'deal' || r.kind === 'fund' || r.kind === 'investor') && r.privilegedIsolated !== false) ||
      hasStarterVault);

  const hasHoldVerified = Boolean(legalHoldActive === true && holdCustodians > 0);
  const hasRemovalAudited =
    'removal-rule' in clauseMap || isItemInPlace(checklistItems, 'founders.removal-rule-check');
  const hasMinuteBookAndCaseIsolation =
    isAnyItemInPlace(checklistItems, ['compliance-and-governance.minute-book', 'compliance-and-governance.disputes-and-claims-list']) ||
    rooms.some((r) => r.kind === 'case' && r.privilegedIsolated !== false);

  const milestonesByTier: Record<TierId, readonly TierMilestone[]> = {
    blueprint: [
      {
        id: 'bp-room-active',
        tierId: 'blueprint',
        label: ENDOWED_STEP_LABEL,
        endowed: true,
        complete: true,
        source: 'Endowed on workspace arrival',
      },
      {
        id: 'bp-entity-selected',
        tierId: 'blueprint',
        label: 'Entity type and state selected',
        complete: hasConcreteEntity || 'entity-jurisdiction' in clauseMap,
        source: 'Startup profile / Clause 1',
      },
      {
        id: 'bp-initial-clauses',
        tierId: 'blueprint',
        label: 'Formation fight-deciding clauses logged',
        complete: hasFormationClauses,
        source: 'Clause deck decisions',
      },
    ],
    chartered: [
      {
        id: 'ch-formation-date',
        tierId: 'chartered',
        label: 'Formation date and registered agent recorded',
        complete: Boolean(profile.formationDate && (profile.registeredAgentName || isItemInPlace(checklistItems, 'compliance-and-governance.registered-agent'))),
        source: 'Startup profile / Registered agent',
      },
      {
        id: 'ch-governing-doc',
        tierId: 'chartered',
        label: isLlc ? 'Operating agreement in place' : 'Corporate bylaws in place',
        complete: hasGovernanceDoc,
        source: isLlc ? 'formation.operating-agreement' : 'formation.bylaws',
      },
      {
        id: 'ch-report-cadence',
        tierId: 'chartered',
        label: 'Periodic report month or state tax cadence set',
        complete: hasStateReportSet,
        source: 'Profile reportMonth / State filings',
      },
    ],
    'founder-locked': [
      {
        id: 'fl-vesting',
        tierId: 'founder-locked',
        label: 'Founder stock vesting and repurchase terms set',
        complete: hasFounderVesting,
        source: 'Clause 5 / Stock purchase agreement',
      },
      {
        id: 'fl-83b',
        tierId: 'founder-locked',
        label: 'Section 83(b) election filed or LLC profits-interest checked',
        complete: has83bHandled,
        source: '26 U.S.C. 83(b) / Form 15620',
      },
      {
        id: 'fl-ip-assign',
        tierId: 'founder-locked',
        label: 'Present-tense IP assignment and DTSA notice executed',
        complete: hasIpAssigned,
        source: 'Clause 7 / Invention assignment',
      },
    ],
    'operating-vault': [
      {
        id: 'ov-folders',
        tierId: 'operating-vault',
        label: 'Six starter data-room folders initialized',
        complete: hasStarterVault,
        source: 'R2 starter folders (01 to 06)',
      },
      {
        id: 'ov-ein-bank',
        tierId: 'operating-vault',
        label: 'EIN received and separate corporate banking confirmed',
        complete: hasEinAndSeparation,
        source: 'Profile einStatus / Banking',
      },
      {
        id: 'ov-covenants-nda',
        tierId: 'operating-vault',
        label: 'C.R.S. 8-2-113 restrictive covenant check and NDA record logged',
        complete: hasCommercialAndCovenantHygiene,
        source: 'Clause 10 / Commercial checklist',
      },
    ],
    'investor-ready': [
      {
        id: 'ir-instrument',
        tierId: 'investor-ready',
        label: 'Fundraising instrument and ROFR/side-letter posture decided',
        complete: hasFinancingChoice,
        source: 'Clauses 8 & 9 / Financing checklist',
      },
      {
        id: 'ir-securities',
        tierId: 'investor-ready',
        label: 'Offering exemption record and 15-day Form D clock tracked',
        complete: hasSecuritiesTracked,
        source: '17 CFR 230.503 / 230.506',
      },
      {
        id: 'ir-deal-room',
        tierId: 'investor-ready',
        label: 'Investor deal room staged with privilege separation intact',
        complete: hasCleanDealRoom,
        source: 'Rooms privilege isolation',
      },
    ],
    'litigation-armored': [
      {
        id: 'la-legal-hold',
        tierId: 'litigation-armored',
        label: 'Legal Hold active with custodians tracked',
        complete: hasHoldVerified,
        source: 'Legal Hold / Custodians',
      },
      {
        id: 'la-removal-check',
        tierId: 'litigation-armored',
        label: 'Director/officer/manager removal rules checked',
        complete: hasRemovalAudited,
        source: 'Clause 4 / Removal rule check',
      },
      {
        id: 'la-minute-book',
        tierId: 'litigation-armored',
        label: 'Minute book and dispute isolation records in place',
        complete: hasMinuteBookAndCaseIsolation,
        source: 'Minute book / Case room isolation',
      },
    ],
  };

  let totalMilestones = 0;
  let completedMilestones = 0;

  const prelimTiers = TIER_SPECS.map((spec) => {
    const milestones = milestonesByTier[spec.id];
    const done = milestones.filter((m) => m.complete).length;
    totalMilestones += milestones.length;
    completedMilestones += done;
    const pct = Math.round((done / milestones.length) * 100);
    return {
      ...spec,
      completedCount: done,
      totalCount: milestones.length,
      pct,
      milestones,
    };
  });

  // Determine active tier: the first tier not 100% complete, or Tier VI if all are complete.
  const firstIncompleteIndex = prelimTiers.findIndex((t) => t.completedCount < t.totalCount);
  const activeIndex = firstIncompleteIndex === -1 ? prelimTiers.length - 1 : firstIncompleteIndex;

  const tiers: AtelierTierView[] = prelimTiers.map((t, idx) => {
    let status: TierStatus;
    if (t.completedCount === t.totalCount) status = 'complete';
    else if (idx <= activeIndex || t.completedCount > 0) status = 'active';
    else status = 'locked';
    return { ...t, status };
  });

  // Single continuous arc from endowed Step 1 (~6%) to 100%, never resets to 0%.
  const progressPct = Math.max(1, Math.round((completedMilestones / totalMilestones) * 100));
  const currentTier = tiers[activeIndex] ?? tiers[0]!;

  return {
    endowedStepLabel: ENDOWED_STEP_LABEL,
    progressPct,
    completedMilestones,
    totalMilestones,
    currentTier,
    tiers,
    clocks,
    entityType: entity,
    decidedClauseMap: clauseMap,
  };
}
