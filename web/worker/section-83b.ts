// SPDX-License-Identifier: Apache-2.0
// Re-exports Section 83(b) equity-event extraction and IRC 7503 deadline math from
// @colorado-startups/startup-legal-templates (pinned in product.lock).
export {
  EQUITY_EVENT_DATE_KEYS,
  SECTION_83B_DAYS,
  SECTION_83B_STATUTORY_BASIS,
  addCalendarDays,
  calculateSection83bDeadline,
  earliestEquityEvent,
  earliestFounderEquityEvent,
  earliestProfileEquityEvent,
  effective83bDue,
  equityEventLabel,
  isWeekendOrLegalHolidayMs,
  parseExtraHolidayDays,
  parseIsoDayMs,
  section83bDueDate,
  type EquityEventSource,
  type Section83bCalculationResult,
  type Section83bHolidayOptions,
} from '@colorado-startups/startup-legal-templates/section-83b';
