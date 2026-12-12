// SPDX-License-Identifier: Apache-2.0
// Pure Section 83(b) equity-event extraction and IRC 7503 deadline math (26 U.S.C. 83(b)(2), 7503).
// Zero DOM, network, or Node built-in dependencies so Worker routes, Setup, and Atelier share one implementation.

export const SECTION_83B_DAYS = 30;
const DAY_MS = 86_400_000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export const EQUITY_EVENT_DATE_KEYS = [
  'equityEventDate',
  'equity_event_date',
  'equityTransferDate',
  'equity_transfer_date',
  'transferDate',
  'transfer_date',
  'stockPurchaseDate',
  'stock_purchase_date',
  'founderStockPurchaseDate',
  'founder_stock_purchase_date',
  'purchaseDate',
  'purchase_date',
  'equityIssuanceDate',
  'equity_issuance_date',
  'stockIssuanceDate',
  'stock_issuance_date',
  'issuanceDate',
  'issuance_date',
  'issueDate',
  'issue_date',
] as const;

export interface EquityEventSource {
  date: string;
  key: string;
  label: string;
  founderName?: string;
}

export interface Section83bHolidayOptions {
  /** Explicit YYYY-MM-DD statewide legal holidays at the taxpayer's Form 1040/15620 IRS Service Center (26 CFR 301.7503-1(b)). */
  extraHolidays?: Iterable<string>;
}

/** Parses a strict YYYY-MM-DD calendar date into UTC midnight milliseconds. */
export function parseIsoDayMs(day: unknown): number | null {
  if (typeof day !== 'string') return null;
  const match = ISO_DAY.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const ms = Date.UTC(year, month - 1, date);
  const check = new Date(ms);
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === date ? ms : null;
}

/** Adds calendar days to an ISO YYYY-MM-DD string. */
export function addCalendarDays(day: string, days: number): string | null {
  const ms = parseIsoDayMs(day);
  return ms === null ? null : new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

function observedFixedHolidayMs(year: number, month: number, day: number, observeSaturday = true): number {
  const ms = Date.UTC(year, month - 1, day);
  const dow = new Date(ms).getUTCDay();
  if (dow === 6 && observeSaturday) return ms - DAY_MS;
  if (dow === 0) return ms + DAY_MS;
  return ms;
}

function nthWeekdayMs(year: number, month: number, weekday: number, nth: number): number {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  return Date.UTC(year, month - 1, 1 + offset + (nth - 1) * 7);
}

function lastWeekdayMs(year: number, month: number, weekday: number): number {
  const lastDate = new Date(Date.UTC(year, month, 0));
  const offset = (lastDate.getUTCDay() - weekday + 7) % 7;
  return lastDate.getTime() - offset * DAY_MS;
}

function legalHolidaysForYear(year: number): Set<number> {
  // Federal (5 U.S.C. 6103) and D.C. Code 28-2701 legal holidays in effect for `year` (per 26 CFR 301.7503-1(b)).
  const holidays = new Set<number>([
    observedFixedHolidayMs(year, 1, 1), // New Year's Day
    year >= 1971 ? nthWeekdayMs(year, 2, 1, 3) : observedFixedHolidayMs(year, 2, 22), // Washington's Birthday (Pub. L. 90-363, eff. 1971)
    year >= 1971 ? lastWeekdayMs(year, 5, 1) : observedFixedHolidayMs(year, 5, 30), // Memorial Day (Pub. L. 90-363, eff. 1971)
    observedFixedHolidayMs(year, 7, 4), // Independence Day
    year >= 1971 && year <= 1977
      ? nthWeekdayMs(year, 10, 1, 4)
      : observedFixedHolidayMs(year, 11, 11), // Veterans Day (4th Mon Oct 1971-1977, Nov 11 otherwise; Pub. L. 94-97)
    observedFixedHolidayMs(year, 12, 25), // Christmas Day
  ]);
  if (year >= 1894) holidays.add(nthWeekdayMs(year, 9, 1, 1)); // Labor Day
  if (year >= 1942) holidays.add(nthWeekdayMs(year, 11, 4, 4)); // Thanksgiving Day
  if (year >= 1971) holidays.add(nthWeekdayMs(year, 10, 1, 2)); // Columbus Day (Pub. L. 90-363, eff. 1971)
  if (year >= 1986) {
    holidays.add(nthWeekdayMs(year, 1, 1, 3)); // MLK Jr. Day (Pub. L. 98-144 / D.C. Law 5-155, eff. 1986)
  } else if (year >= 1976) {
    // D.C. Code 28-2701 moved Sunday-only before D.C. Law 4-77 (eff. Mar 16, 1982); Sat->Fri took effect for Jan 15 in 1983.
    holidays.add(observedFixedHolidayMs(year, 1, 15, year >= 1983));
  }
  if (year >= 2006) holidays.add(observedFixedHolidayMs(year, 4, 16)); // D.C. Emancipation Day (D.C. Law 16-91, eff. Apr 7, 2006)
  if (year >= 2021) holidays.add(observedFixedHolidayMs(year, 6, 19)); // Juneteenth National Independence Day (Pub. L. 117-17, eff. 2021)
  if (year >= 1957 && (year - 1957) % 4 === 0) {
    const inaug = Date.UTC(year, 0, 20);
    holidays.add(new Date(inaug).getUTCDay() === 0 ? inaug + DAY_MS : inaug);
  }
  return holidays;
}

/** Parses explicit YYYY-MM-DD holiday dates into UTC midnight timestamps for 26 CFR 301.7503-1(b) checks. */
export function parseExtraHolidayDays(dates?: Iterable<string>): Set<number> {
  const days = new Set<number>();
  if (!dates) return days;
  for (const day of dates) {
    const ms = parseIsoDayMs(day);
    if (ms !== null) days.add(ms);
  }
  return days;
}

/** True when UTC midnight `ms` is a weekend, federal/DC legal holiday (26 U.S.C. 7503), or listed service-center holiday (26 CFR 301.7503-1(b)). */
export function isWeekendOrLegalHolidayMs(ms: number, opts?: Section83bHolidayOptions | Set<number>): boolean {
  const dt = new Date(ms);
  const dow = dt.getUTCDay();
  if (dow === 0 || dow === 6) return true;
  const year = dt.getUTCFullYear();
  if (legalHolidaysForYear(year).has(ms)) return true;
  // Dec 31 can observe next year's Jan 1 New Year's Day when Jan 1 falls on Saturday.
  if (dt.getUTCMonth() === 11 && dt.getUTCDate() === 31 && legalHolidaysForYear(year + 1).has(ms)) return true;
  if (!opts) return false;
  const extraDays = opts instanceof Set ? opts : parseExtraHolidayDays(opts.extraHolidays);
  return extraDays.has(ms);
}

/**
 * Computes the Section 83(b) postmark deadline: 30 calendar days after `eventDate`, shifted to the next
 * non-weekend, non-legal-holiday business day under 26 U.S.C. 7503 and 26 CFR 301.7503-1(b) (Federal/D.C.
 * baseline, plus any explicit `extraHolidays` for the taxpayer's Form 1040/15620 IRS Service Center state).
 */
export function section83bDueDate(eventDate: string, opts?: Section83bHolidayOptions): string | null {
  const startMs = parseIsoDayMs(eventDate);
  if (startMs === null) return null;
  const extraDays = parseExtraHolidayDays(opts?.extraHolidays);
  const extraArg = extraDays.size > 0 ? extraDays : undefined;
  let dueMs = startMs + SECTION_83B_DAYS * DAY_MS;
  while (isWeekendOrLegalHolidayMs(dueMs, extraArg)) dueMs += DAY_MS;
  return new Date(dueMs).toISOString().slice(0, 10);
}

export function equityEventLabel(key: string): string {
  const lower = key.toLowerCase();
  if (lower.includes('transfer')) return 'equity transfer';
  if (lower.includes('purchase')) return 'stock purchase';
  return lower.includes('issu') ? 'equity issuance' : 'equity event';
}

function recordEventSource(record: Readonly<Record<string, unknown>>, founderName?: string): EquityEventSource | null {
  let best: EquityEventSource | null = null;
  for (const key of EQUITY_EVENT_DATE_KEYS) {
    const val = record[key];
    if (typeof val === 'string' && parseIsoDayMs(val) !== null && (best === null || val < best.date)) {
      best = {
        date: val,
        key,
        label: equityEventLabel(key),
        ...(founderName ? { founderName } : {}),
      };
    }
  }
  return best;
}

/** Earliest valid profile-wide equity event date on `details` (excluding founder entries). */
export function earliestProfileEquityEvent(details: Readonly<Record<string, unknown>> | undefined): EquityEventSource | null {
  return details ? recordEventSource(details) : null;
}

/** Earliest valid equity event date across `details` and `details.founders`. */
export function earliestEquityEvent(details: Readonly<Record<string, unknown>> | undefined): EquityEventSource | null {
  if (!details) return null;
  let best = recordEventSource(details);
  if (Array.isArray(details.founders)) {
    for (const founder of details.founders) {
      if (typeof founder !== 'object' || founder === null || Array.isArray(founder)) continue;
      const rec = founder as Readonly<Record<string, unknown>>;
      const founderName = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
      const candidate = recordEventSource(rec, founderName);
      if (candidate && (best === null || candidate.date < best.date)) best = candidate;
    }
  }
  return best;
}

/** Earliest valid equity event date across `details.founders` entries only. */
export function earliestFounderEquityEvent(details: Readonly<Record<string, unknown>> | undefined): EquityEventSource | null {
  if (!details || !Array.isArray(details.founders)) return null;
  let best: EquityEventSource | null = null;
  for (const founder of details.founders) {
    if (typeof founder !== 'object' || founder === null || Array.isArray(founder)) continue;
    const rec = founder as Readonly<Record<string, unknown>>;
    const founderName = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
    const candidate = recordEventSource(rec, founderName);
    if (candidate && (best === null || candidate.date < best.date)) best = candidate;
  }
  return best;
}

/** Stored override when set, otherwise 30 calendar days after earliest equity event shifted per 26 U.S.C. 7503 and 26 CFR 301.7503-1(b). */
export function effective83bDue(
  details: Readonly<Record<string, unknown>> | undefined,
  override: string | null,
  opts?: Section83bHolidayOptions,
): string | null {
  if (override) return override;
  const event = earliestEquityEvent(details);
  return event ? section83bDueDate(event.date, opts) : null;
}
