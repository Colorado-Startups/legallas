// SPDX-License-Identifier: Apache-2.0
// Ten playable fight-deciding clause deck cards mapped to docs/design/document-set-and-law.md and templates/.
// Shows every option first (product-notices.md A4 and A5). Zero DOM, network, or Node built-in dependencies.
import type { ConcreteEntityType, StartupEntityType } from './atelier-model.ts';

export type ClauseStage = 'formation' | 'raise' | 'operations';
export type FightScenarioTag = 'ouster' | 'bad-behavior' | 'takeover' | 'ip-ownership' | 'tax-clock' | 'compliance';

export interface ClauseOption {
  key: string;
  label: string;
  shortTag: string;
  summary: string;
  tradeoffs: string;
  statutoryEffect: string;
  applicableEntities: readonly ConcreteEntityType[];
  customary?: boolean;
  riskFlag?: 'elevated' | 'statutory-trap' | 'none';
}

export interface ClauseCard {
  id: string;
  order: number;
  important: true;
  title: string;
  stage: ClauseStage;
  templatePaths: readonly string[];
  statutes: readonly string[];
  fightImpact: string;
  scenarios: readonly FightScenarioTag[];
  promptQuestion: string;
  allOptionsNotice: string;
  reviewNotice: string;
  options: readonly ClauseOption[];
}

export interface ClauseEvaluation {
  cardId: string;
  optionKey: string;
  optionLabel: string;
  summary: string;
  tradeoffs: string;
  statutoryEffect: string;
  templatePaths: readonly string[];
  riskFlag: 'elevated' | 'statutory-trap' | 'none';
  reviewNotice: string;
}

export interface ClauseDeckProgress {
  totalCards: number;
  decidedCount: number;
  remainingIds: readonly string[];
  flaggedSelections: readonly { cardId: string; optionKey: string; reason: string }[];
}

const ALL_ENTITIES: readonly ConcreteEntityType[] = [
  'colorado-llc',
  'colorado-corporation',
  'delaware-llc',
  'delaware-c-corporation',
];

const CORPS_ONLY: readonly ConcreteEntityType[] = ['colorado-corporation', 'delaware-c-corporation'];

const ALL_OPTIONS_NOTICE =
  "Here's every option for this clause. You choose. We do not pick one for you, and no lawyer has reviewed this summary.";

const STANDARD_REVIEW_NOTICE =
  'Not reviewed by a lawyer. Have your own lawyer review before you sign, file or rely on anything.';

const TAX_REVIEW_NOTICE =
  'Shows the tax law with its source. You are not receiving tax advice from a licensed tax professional. Have your own tax professional and lawyer review before you file or elect.';

export const CLAUSE_DECK: readonly ClauseCard[] = [
  {
    id: 'entity-jurisdiction',
    order: 1,
    important: true,
    title: 'Entity & Jurisdiction',
    stage: 'formation',
    templatePaths: ['founders/entity-comparison.md', 'founders/delaware-llc-comparison.md'],
    statutes: [
      'C.R.S. 7-80-101 et seq.',
      'C.R.S. 7-101-101 et seq.',
      'C.R.S. 7-90-801, -802',
      '6 Del. C. ch. 18',
      '8 Del. C. ch. 1, ch. 5',
      '26 U.S.C. 1202',
    ],
    fightImpact:
      'Sets internal affairs law (C.R.S. 7-90-805(4)), annual state fees, QSBS eligibility, and which removal and consent defaults govern.',
    scenarios: ['ouster', 'takeover', 'tax-clock', 'compliance'],
    promptQuestion: 'Which state and entity structure fits your ownership, financing, and operating footprint?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'colorado-llc',
        label: 'CO LLC',
        shortTag: '$50 form / $25 yr',
        summary: 'Colorado Limited Liability Company formed under C.R.S. Title 7, Article 80.',
        tradeoffs:
          'Pass-through tax default and flexible operating agreement, but default LLC units cannot grant ISOs (26 U.S.C. 422) and do not start a Section 1202 QSBS clock.',
        statutoryEffect:
          'C.R.S. 7-80-108 lets the operating agreement set governance while barring manifestly unreasonable duty waivers; default member resignation exists under 7-80-602.',
        applicableEntities: ['colorado-llc'],
        riskFlag: 'none',
      },
      {
        key: 'colorado-corporation',
        label: 'CO Corp',
        shortTag: '$50 form / $25 yr',
        summary: 'Domestic Colorado C corporation under the Colorado Business Corporation Act.',
        tradeoffs:
          'Low state fees ($25/yr), eligible for QSBS (26 U.S.C. 1202) and ISOs, and equal Colorado tax treatment; requires opting out of cumulative voting and unanimous consent defaults in initial articles.',
        statutoryEffect:
          'C.R.S. 7-102-102(3) turns cumulative voting on unless opted out, and 7-107-104 requires unanimous written consent unless articles allow less.',
        applicableEntities: ['colorado-corporation'],
        riskFlag: 'none',
      },
      {
        key: 'delaware-llc',
        label: 'DE LLC',
        shortTag: '$110 DE + $100 CO / $425 yr',
        summary: 'Delaware LLC under 6 Del. C. ch. 18 plus Colorado foreign authority ($100) if operating in Colorado.',
        tradeoffs:
          'Maximum freedom of contract (6 Del. C. 18-1101) and Court of Chancery jurisdiction, at $400/yr Delaware tax (June 1) plus Colorado periodic fee ($25/yr).',
        statutoryEffect:
          '6 Del. C. 18-402 supplies no default vote to remove a manager, so a silent operating agreement leaves a governance gap.',
        applicableEntities: ['delaware-llc'],
        riskFlag: 'none',
      },
      {
        key: 'delaware-c-corporation',
        label: 'DE Corp',
        shortTag: '$109+ DE + $100 CO / $250+ yr',
        summary: 'Delaware C corporation under 8 Del. C. plus Colorado foreign authority ($100) when transacting in Colorado.',
        tradeoffs:
          'Assumed by NVCA and Series Seed forms with Court of Chancery precedent and majority consent defaults; adds Delaware registered agent and March 1 franchise tax ($175+ or $400+ minimum).',
        statutoryEffect:
          'Internal affairs follow 8 Del. C. under C.R.S. 7-90-805(4); Section 228 permits written consent by needed votes and Section 214 omits cumulative voting unless opted in.',
        applicableEntities: ['delaware-c-corporation'],
        customary: true,
        riskFlag: 'none',
      },
    ],
  },
  {
    id: 'co-cumulative-voting',
    order: 2,
    important: true,
    title: 'CO Cumulative Voting',
    stage: 'formation',
    templatePaths: ['founders/colorado-corporation-articles.md'],
    statutes: ['C.R.S. 7-102-102(3)', 'C.R.S. 7-107-104(1.5)', 'C.R.S. 7-107-209', '8 Del. C. 214'],
    fightImpact:
      'Decides whether a minority shareholder can retain a board seat or block director removal by written consent under Colorado law.',
    scenarios: ['ouster', 'takeover'],
    promptQuestion: 'Should Colorado Articles of Incorporation opt out of cumulative voting or keep the statutory default?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'opt-out',
        label: 'Opt out in original articles',
        shortTag: 'Majority board control',
        summary: 'Expressly bar cumulative voting in Article 6 of the initial Colorado Articles of Incorporation.',
        tradeoffs:
          'Matches the Delaware default (8 Del. C. 214) and lets a majority elect or remove the board cleanly; minority holders lose statutory cumulative seat math.',
        statutoryEffect:
          'Prevents C.R.S. 7-102-102(3) cumulative voting and avoids the C.R.S. 7-107-104(1.5) rule requiring unanimous consent to elect or remove directors without a meeting.',
        applicableEntities: ['colorado-corporation'],
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'keep-cumulative',
        label: 'Keep statutory cumulative voting',
        shortTag: 'Minority seat protection',
        summary: 'Leave C.R.S. 7-107-209 cumulative voting active in the articles.',
        tradeoffs:
          'Helps a minority co-founder keep a board seat if shares split unevenly, but blocks non-unanimous written consent for board elections or removals and differs from venture templates.',
        statutoryEffect:
          'Under C.R.S. 7-107-104(1.5), shareholder consent to elect or remove directors requires every shareholder when cumulative voting applies.',
        applicableEntities: ['colorado-corporation'],
        riskFlag: 'elevated',
      },
      {
        key: 'not-applicable-entity',
        label: 'Delaware or LLC default applies',
        shortTag: 'Outside CO corp',
        summary: 'Recorded when formed as a Delaware corporation (off by default under 8 Del. C. 214) or an LLC.',
        tradeoffs: 'Verify whether your charter or operating agreement adds any special board or manager voting threshold.',
        statutoryEffect: '8 Del. C. 214 omits cumulative voting unless expressly adopted in the certificate of incorporation.',
        applicableEntities: ['delaware-c-corporation', 'colorado-llc', 'delaware-llc'],
        riskFlag: 'none',
      },
    ],
  },
  {
    id: 'co-written-consent',
    order: 3,
    important: true,
    title: 'CO Written Consent',
    stage: 'formation',
    templatePaths: ['founders/colorado-corporation-articles.md'],
    statutes: ['C.R.S. 7-107-104', 'C.R.S. 7-110-105', '8 Del. C. 228'],
    fightImpact:
      'Controls whether a majority can act quickly by written consent or whether a single dissenting shareholder can force a formal meeting.',
    scenarios: ['takeover', 'ouster'],
    promptQuestion: 'How should shareholders be permitted to act by written consent without a meeting?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'majority-advance-notice',
        label: 'Majority consent with advance notice',
        shortTag: 'Multi-founder balance',
        summary: 'Allow action by minimum required votes with advance written notice to all voting holders before effectiveness.',
        tradeoffs:
          'Prevents one holdout from deadlocking routine corporate action while preventing silent overnight action against co-founders.',
        statutoryEffect:
          'Overrides C.R.S. 7-107-104 unanimous default in original articles while retaining C.R.S. 7-107-104(5.5) notice rules.',
        applicableEntities: ['colorado-corporation'],
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'majority-after-notice',
        label: 'Majority consent with prompt notice after',
        shortTag: 'Matches 8 Del. C. 228',
        summary: 'Allow minimum required votes to act immediately by written consent, with prompt notice sent afterward.',
        tradeoffs:
          'Fastest governance execution matching Delaware Section 228(e), though a minority founder has no advance warning before an action takes effect.',
        statutoryEffect:
          'Authorized by C.R.S. 7-107-104(1)(b) when expressly placed in original articles (or by amendment approved by shareholders under 7-110-105).',
        applicableEntities: ['colorado-corporation', 'delaware-c-corporation'],
        riskFlag: 'none',
      },
      {
        key: 'unanimous-default',
        label: 'Unanimous written consent only',
        shortTag: 'CO statutory default',
        summary: 'Require every voting shareholder to sign any written action taken without a meeting.',
        tradeoffs:
          'Gives any single shareholder a veto over written consent, forcing 10 to 60 days meeting notice under C.R.S. 7-107-105 during a dispute.',
        statutoryEffect:
          'Default under C.R.S. 7-107-104 when Colorado articles are silent; adding majority consent later requires a shareholder vote.',
        applicableEntities: ['colorado-corporation', 'colorado-llc', 'delaware-llc'],
        riskFlag: 'elevated',
      },
    ],
  },
  {
    id: 'removal-rule',
    order: 4,
    important: true,
    title: 'Director Removal Rule',
    stage: 'formation',
    templatePaths: ['founders/removal-rule-check.md'],
    statutes: ['C.R.S. 7-108-108', 'C.R.S. 7-108-303(4)', 'C.R.S. 7-80-402', '8 Del. C. 141(k)', '8 Del. C. 142(b)', '6 Del. C. 18-402'],
    fightImpact:
      'Decides who can remove a co-founder from the board, officer seat, or LLC manager role, by what vote, and whether advance notice is required.',
    scenarios: ['ouster', 'bad-behavior'],
    promptQuestion: 'Which rule governs removing a founder as director, manager, or officer?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'without-cause-majority',
        label: 'Majority with or without cause',
        shortTag: 'Standard corporate default',
        summary: 'Majority voting power can remove a director or manager with or without cause (explicitly drafted for LLCs).',
        tradeoffs:
          'Prevents board deadlock if a co-founder stops contributing, but exposes a minority founder to immediate removal if voting control shifts.',
        statutoryEffect:
          'Aligns with 8 Del. C. 141(k) and C.R.S. 7-108-108(1) (note CO requires a meeting called for that purpose under 7-108-108(4)); fills the 6 Del. C. 18-402 silent gap in Delaware LLCs.',
        applicableEntities: ALL_ENTITIES,
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'meeting-plus-notice',
        label: 'Meeting and advance notice required',
        shortTag: 'Procedural guardrail',
        summary: 'Require advance written notice, a duly called meeting, and opportunity to respond before removing a founder seat.',
        tradeoffs:
          'Slows surprise ousters by written consent (especially in Delaware corporations under 8 Del. C. 228) while preserving majority governance.',
        statutoryEffect:
          'Reinforces C.R.S. 7-108-108(4) meeting rule and records seat vs equity separation across bylaws and founders agreement.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'none',
      },
      {
        key: 'for-cause-or-supermajority',
        label: 'For cause only or supermajority threshold',
        shortTag: 'Entrenched seat protection',
        summary: 'Restrict removal to defined Cause events or require a supermajority / class vote.',
        tradeoffs:
          'Strongly protects an individual founder seat, but can paralyze governance during bad behavior if Cause is narrow and often conflicts with institutional investor terms.',
        statutoryEffect:
          'Permitted for Colorado articles (C.R.S. 7-108-108(1)), Delaware classified boards (8 Del. C. 141(k)(1)), or LLC agreements (7-80-108 / 18-402).',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'elevated',
      },
    ],
  },
  {
    id: 'founder-vesting',
    order: 5,
    important: true,
    title: 'Founder Vesting & Repurchase',
    stage: 'formation',
    templatePaths: ['founders/founder-stock-purchase.md', 'founders/founders-agreement.md'],
    statutes: ['C.R.S. 7-106-401', '8 Del. C. 160', '26 U.S.C. 83', '26 U.S.C. 409A'],
    fightImpact:
      'Determines how much equity a departing or ousted founder keeps, repurchase price (lower of cost or FMV), and whether acceleration triggers.',
    scenarios: ['ouster', 'bad-behavior', 'takeover'],
    promptQuestion: 'What vesting schedule, repurchase right, and acceleration rule applies to founder equity?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: '4yr-1yr-cliff-double-trigger',
        label: '4-year vest, 1-year cliff, double-trigger',
        shortTag: 'Standard venture baseline',
        summary: '25% vests at 12 months, 1/48 monthly over 48 months; unvested shares repurchased at lower of cost or fair value; double-trigger acceleration on change of control.',
        tradeoffs:
          'Protects remaining founders from early departures and aligns with Seed investor expectations while protecting founders fired without cause after an acquisition.',
        statutoryEffect:
          'Company share repurchase remains subject to C.R.S. 7-106-401 distribution tests or 8 Del. C. 160 capital impairment limits.',
        applicableEntities: ALL_ENTITIES,
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'credit-plus-36m',
        label: 'Upfront credit plus 36-month vesting',
        shortTag: 'Prior work credited',
        summary: 'Credit an agreed upfront vested percentage for pre-formation work with the balance vesting monthly over 36 months.',
        tradeoffs:
          'Recognizes uneven pre-incorporation contributions among co-founders; investors may still review remaining unvested runway.',
        statutoryEffect:
          'Unvested balance still creates a substantial risk of forfeiture under 26 U.S.C. 83 requiring timely 83(b) evaluation.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'none',
      },
      {
        key: 'no-vesting',
        label: 'Fully vested at issuance',
        shortTag: 'No repurchase right',
        summary: 'All founder shares or units vest 100% on the purchase date with no company repurchase right.',
        tradeoffs:
          'Avoids Section 83(b) forfeiture exposure, but allows a co-founder who leaves in month two to keep full ownership; Seed investors commonly require re-imposing vesting.',
        statutoryEffect:
          'Fully vested stock is taxed under 26 U.S.C. 83(a) at transfer; no 83(b) forfeiture loss risk applies.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'elevated',
      },
    ],
  },
  {
    id: 'irs-83b-election',
    order: 6,
    important: true,
    title: 'IRS Section 83(b) Election',
    stage: 'formation',
    templatePaths: ['founders/section-83b-election.md'],
    statutes: ['26 U.S.C. 83(a), (b)', '26 U.S.C. 7502, 7503', '26 CFR 1.83-2', 'Rev. Proc. 2001-43'],
    fightImpact:
      'Hard 30-calendar-day statutory deadline after restricted stock transfer; missing it cannot be cured later without IRS consent.',
    scenarios: ['tax-clock'],
    promptQuestion: 'How will Section 83(b) tax treatment be handled on restricted founder equity?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: TAX_REVIEW_NOTICE,
    options: [
      {
        key: 'file-83b-30days',
        label: 'File Form 15620 / 83(b) within 30 days',
        shortTag: 'Strict 30-day postmark',
        summary: 'Mail IRS Form 15620 or written statement by certified mail within 30 calendar days of transfer and archive company copy.',
        tradeoffs:
          'Taxes spread at grant value rather than future appreciated vesting dates; irrevocable without IRS consent and gives no deduction if shares are later forfeited.',
        statutoryEffect:
          '26 U.S.C. 83(b)(2) sets a non-extendable 30-day window (26 U.S.C. 7503 shifts weekend/holiday due dates to next business day).',
        applicableEntities: CORPS_ONLY,
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'wait-83a-vesting',
        label: 'No 83(b) election (taxed under 83(a))',
        shortTag: 'Tax at each vest date',
        summary: 'Do not file an 83(b) election; recognize income at each vesting date on fair market value minus price paid.',
        tradeoffs:
          'Avoids paying tax upfront if spread exists at grant, but creates ordinary income exposure as company valuation grows prior to liquidity.',
        statutoryEffect:
          'Default taxation under 26 U.S.C. 83(a) applies at each lapse of forfeiture restriction.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'elevated',
      },
      {
        key: 'llc-profits-interest',
        label: 'LLC profits interest (Rev. Proc. 2001-43)',
        shortTag: 'LLC safe harbour',
        summary: 'Grant unvested LLC profits interests structured under Rev. Proc. 2001-43 instead of restricted capital stock.',
        tradeoffs:
          'IRS treats grant and vesting as non-taxable when safe-harbour conditions hold, though a capital interest or excluded activity falls outside it and LLC units do not start QSBS.',
        statutoryEffect:
          'Rev. Proc. 2001-43 section 3 provides taxpayers covered by the procedure need not file an 83(b) election.',
        applicableEntities: ['colorado-llc', 'delaware-llc'],
        riskFlag: 'none',
      },
    ],
  },
  {
    id: 'ip-assignment',
    order: 7,
    important: true,
    title: 'IP Assignment + DTSA',
    stage: 'formation',
    templatePaths: ['founders/invention-assignment.md'],
    statutes: ['17 U.S.C. 201, 204(a)', '35 U.S.C. 261', '18 U.S.C. 1833(b)', 'C.R.S. 7-74-101 et seq.', '17 CFR 240.21F-17'],
    fightImpact:
      'Decides whether the company actually owns pre-incorporation and ongoing code/patents when a founder leaves or during Seed diligence.',
    scenarios: ['ip-ownership', 'ouster'],
    promptQuestion: 'How will founder and contributor intellectual property and trade secret notices be documented?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'hereby-assigns-with-prior-dtsa',
        label: 'Present-tense "hereby assigns" + prior IP + DTSA',
        shortTag: 'Complete IP chain',
        summary: 'Execute present-tense assignment covering Schedule 1 prior work, future Company Inventions, and 18 U.S.C. 1833(b) immunity notice.',
        tradeoffs:
          'Transfers ownership automatically at execution and preserves exemplary damages and fee remedies under DTSA; requires checking prior-employer agreements on Schedule 3.',
        statutoryEffect:
          'Satisfies signed writing rules under 17 U.S.C. 204(a) and 35 U.S.C. 261 plus whistleblower notice under 18 U.S.C. 1833(b) and SEC Rule 21F-17.',
        applicableEntities: ALL_ENTITIES,
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'hereby-assigns-future-only',
        label: 'Present-tense assignment for future work only',
        shortTag: 'Excludes prior IP',
        summary: 'Assign Company Inventions created during Service while keeping pre-formation code outside Schedule 1 (licence only if embedded).',
        tradeoffs:
          'Protects a founder bringing independent pre-existing tools, but investors often require outright ownership of core product IP before funding.',
        statutoryEffect:
          'Leaves title to Excluded Prior Work with the founder subject to a non-exclusive product licence in Section 2 of the template.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'elevated',
      },
      {
        key: 'defer-ip-assignment',
        label: 'No signed assignment recorded yet',
        shortTag: 'Diligence blocker',
        summary: 'Proceed without signed PIIA / technology assignment agreements.',
        tradeoffs:
          'Leaves copyright and patent title with individual authors rather than the company, creating a major financing and departing-founder risk.',
        statutoryEffect:
          'Under 17 U.S.C. 201 and 35 U.S.C. 261, non-employee and pre-formation works stay with the author absent a signed written assignment.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'statutory-trap',
      },
    ],
  },
  {
    id: 'fundraising-instrument',
    order: 8,
    important: true,
    title: 'Fundraising Instrument',
    stage: 'raise',
    templatePaths: [
      'raise/safe.md',
      'raise/convertible-note.md',
      'raise/series-seed-colorado.md',
      'raise/series-seed-delaware.md',
    ],
    statutes: ['8 Del. C. 151, 157', 'C.R.S. 7-106-101, -205', 'C.R.S. 5-12-103', '17 CFR 230.503, 230.506'],
    fightImpact:
      'Sets creditor maturity risk, post-money dilution stacking, board seats, protective provisions, and drag-along takeover triggers.',
    scenarios: ['takeover', 'compliance'],
    promptQuestion: 'Which financing instrument structure matches your entity form and investor round?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'post-money-safe',
        label: 'SAFE (Corporations)',
        shortTag: 'No debt / no maturity',
        summary: 'Simple Agreement for Future Equity using Legallas SAFE or unmodified YC post-money SAFE.',
        tradeoffs:
          'No interest or maturity date and minimal governance covenants (no vote or information right), but post-money caps stack dilution against founders and form applies to corporations only.',
        statutoryEffect:
          'Authorized under 8 Del. C. 157 or C.R.S. 7-106-205; signing triggers the 15-day Form D first-sale clock (17 CFR 230.503(a)(1)).',
        applicableEntities: CORPS_ONLY,
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'convertible-note',
        label: 'Convertible Note (Corp or LLC)',
        shortTag: 'Debt + maturity date',
        summary: 'Convertible promissory note accruing interest up to a stated maturity date.',
        tradeoffs:
          'Works for both LLCs and corporations without immediate valuation pricing, but creates debt repayment leverage at maturity if a qualified financing is delayed.',
        statutoryEffect:
          'Subject to Colorado 45% maximum interest cap (C.R.S. 5-12-103) and Form D 15-day notice upon first note closing.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'none',
      },
      {
        key: 'series-seed-colorado',
        label: 'Series Seed Colorado (CO Corp)',
        shortTag: 'CO priced preferred',
        summary: 'Series Seed 3.2 (CC0) adapted with Legallas Colorado Business Corporation Act edits.',
        tradeoffs:
          'Avoids reincorporating to Delaware while granting preferred terms; Colorado C.R.S. 7-110-104 class-vote scope is broader than Delaware Section 242 and edits are unreviewed by Series Seed authors.',
        statutoryEffect:
          'Requires board recommendation, common-stock class approval under C.R.S. 7-110-103 / -104, and Articles of Restatement filed online ($25).',
        applicableEntities: ['colorado-corporation'],
        riskFlag: 'none',
      },
      {
        key: 'series-seed-delaware',
        label: 'Series Seed Delaware (DE Corp)',
        shortTag: 'DE priced preferred',
        summary: 'Unmodified CC0 Series Seed 3.2 term sheet, investment agreement, and restated Delaware certificate.',
        tradeoffs:
          'Standard priced seed package with built-in drag-along, board seat, and information rights; omits co-sale and director indemnification agreements unless added separately.',
        statutoryEffect:
          'Requires board and stockholder approval (8 Del. C. 242, 245, 228) and restated certificate filing with Delaware Division of Corporations.',
        applicableEntities: ['delaware-c-corporation'],
        riskFlag: 'none',
      },
    ],
  },
  {
    id: 'mfn-rofr',
    order: 9,
    important: true,
    title: 'MFN / ROFR & Side Letters',
    stage: 'raise',
    templatePaths: ['raise/rofr-co-sale-agreement.md', 'raise/offering-record.md'],
    statutes: ['C.R.S. 7-106-208, -401', '8 Del. C. 160, 202', '17 CFR 230.502, 230.503, 230.506'],
    fightImpact:
      'Controls whether founder secondary transfers can be blocked or matched and whether MFN side letters cascade lowest-cap terms across investors.',
    scenarios: ['takeover', 'ouster', 'compliance'],
    promptQuestion: 'How will founder transfer restrictions, side letters, and offering records be structured?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'rofr-cosale-uniform',
        label: 'Uniform ROFR & Co-Sale + clean offering log',
        shortTag: 'No MFN side-letter sprawl',
        summary: 'Keep uniform financing terms, track Rule 506(b)/(c) in Offering Record, and adopt ROFR & Co-Sale with stock legend at priced closing.',
        tradeoffs:
          'Prevents later MFN matching disputes and keeps unauthorized founder stock transfers void when legended; limits founder secondary liquidity.',
        statutoryEffect:
          'Transfer restrictions bind third-party buyers only when conspicuously noted on certificates or uncertificated notices (C.R.S. 7-106-208(2); 8 Del. C. 202(a)).',
        applicableEntities: CORPS_ONLY,
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'pro-rata-mfn-side-letters',
        label: 'Pro rata & MFN side letters with ROFR',
        shortTag: 'Check MFN cascade',
        summary: 'Grant pro rata participation and Most Favored Nation side letters to select early investors alongside ROFR/Co-Sale.',
        tradeoffs:
          'Helps close early lead checks, but an MFN clause forces automatic repricing to any lower cap or friendlier term issued in later SAFEs or side letters.',
        statutoryEffect:
          'Side letters remain binding contracts alongside the Offering Record; track every side-letter holder before issuing new convertible instruments.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'elevated',
      },
      {
        key: 'no-transfer-restrictions',
        label: 'No ROFR/Co-Sale or transfer legend',
        shortTag: 'Unrestricted transfers',
        summary: 'Leave founder shares without a ROFR & Co-Sale agreement or certificate transfer legend.',
        tradeoffs:
          'Preserves founder transfer freedom, but allows a departed co-founder to sell shares to an unfriendly third party without company first-refusal protection.',
        statutoryEffect:
          'Without a conspicuous restriction under C.R.S. 7-106-208(2) or 8 Del. C. 202(a), a transferee without actual knowledge takes free of unrecorded limits.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'elevated',
      },
    ],
  },
  {
    id: 'co-noncompete',
    order: 10,
    important: true,
    title: 'Colorado Non-Compete & Notice',
    stage: 'operations',
    templatePaths: ['founders/advisor-agreement.md', 'founders/mutual-nda-record.md'],
    statutes: ['C.R.S. 8-2-113', 'C.R.S. 7-74-101 to -110', '18 U.S.C. 1833(b)', '17 CFR 230.701'],
    fightImpact:
      'Presenting a void non-compete in Colorado risks up to $5,000 per worker plus attorney fees, and out-of-state choice-of-law clauses cannot override C.R.S. 8-2-113.',
    scenarios: ['compliance', 'ip-ownership'],
    promptQuestion: 'How will restrictive covenants, advisor grants, and confidentiality be handled for Colorado workers?',
    allOptionsNotice: ALL_OPTIONS_NOTICE,
    reviewNotice: STANDARD_REVIEW_NOTICE,
    options: [
      {
        key: 'no-noncompete-nda-ip-only',
        label: 'No non-compete; rely on NDA + IP + trade secrets',
        shortTag: 'Avoids C.R.S. 8-2-113 penalty',
        summary: 'Omit non-compete clauses; rely on invention assignment, C.R.S. 7-74 trade secret protection, DTSA 1833(b), and Common Paper Mutual NDA records.',
        tradeoffs:
          'Eliminates void-covenant statutory penalty exposure ($5,000 per worker) and keeps advisor/contractor agreements clean under Rule 701.',
        statutoryEffect:
          'Complies with C.R.S. 8-2-113 default ban and Legallas template rule omitting non-compete clauses (product-notices.md A5).',
        applicableEntities: ALL_ENTITIES,
        customary: true,
        riskFlag: 'none',
      },
      {
        key: 'qualified-exec-with-notice',
        label: 'Qualified HCE covenant with advance signed notice',
        shortTag: 'Lawyer-drafted notice',
        summary: 'Use a narrow trade-secret covenant only for workers meeting Colorado highly compensated thresholds, with separate advance signed notice.',
        tradeoffs:
          'Requires verifying compensation threshold at both signing and enforcement, Colorado governing law and venue, and strict pre-offer or 14-day advance notice.',
        statutoryEffect:
          'C.R.S. 8-2-113(2), (4) requires separate signed notice before offer acceptance (or 14 days before effective date/consideration for current workers).',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'elevated',
      },
      {
        key: 'out-of-state-noncompete',
        label: 'Standard out-of-state non-compete without CO notice',
        shortTag: 'Void in Colorado ($5k/worker)',
        summary: 'Include a blanket non-compete or out-of-state governing law/forum clause for workers primarily working in Colorado.',
        tradeoffs:
          'Enforceability fails for Colorado workers and exposes the company to statutory damages, $5,000 per-worker penalty, injunctive relief, and attorney fees.',
        statutoryEffect:
          'C.R.S. 8-2-113(6), (8) voids out-of-state choice-of-law/forum overrides for workers primarily in Colorado and penalizes presenting a void covenant.',
        applicableEntities: ALL_ENTITIES,
        riskFlag: 'statutory-trap',
      },
    ],
  },
];

/** Returns all 10 playable Clause Deck cards (all options always preserved for A4/A5 compliance). */
export function getClauseDeck(): readonly ClauseCard[] {
  return CLAUSE_DECK;
}

/** Looks up one Clause Deck card by id. */
export function getClauseCard(clauseId: string): ClauseCard | undefined {
  return CLAUSE_DECK.find((c) => c.id === clauseId);
}

/** Filters options relevance note without hiding any option (all options shown first per A4/A5). */
export function evaluateClauseSelection(
  clauseId: string,
  optionKey: string,
  entityType?: StartupEntityType | null,
): ClauseEvaluation | null {
  const card = getClauseCard(clauseId);
  if (!card) return null;
  const option = card.options.find((o) => o.key === optionKey);
  if (!option) return null;

  const entityMismatch =
    entityType && entityType !== 'undecided' && !option.applicableEntities.includes(entityType);

  const statutoryEffect = entityMismatch
    ? `${option.statutoryEffect} Check entity fit: this option is written for ${option.applicableEntities.join(', ')}, not ${entityType}.`
    : option.statutoryEffect;

  return {
    cardId: card.id,
    optionKey: option.key,
    optionLabel: option.label,
    summary: option.summary,
    tradeoffs: option.tradeoffs,
    statutoryEffect,
    templatePaths: card.templatePaths,
    riskFlag: entityMismatch && option.riskFlag === 'none' ? 'elevated' : (option.riskFlag ?? 'none'),
    reviewNotice: card.reviewNotice,
  };
}

/** Summarizes how many of the 10 fight-deciding clause cards are decided and flags statutory traps. */
export function summarizeClauseDeckProgress(
  decisions: Readonly<Record<string, string>>,
): ClauseDeckProgress {
  const remainingIds: string[] = [];
  const flaggedSelections: { cardId: string; optionKey: string; reason: string }[] = [];
  let decidedCount = 0;

  for (const card of CLAUSE_DECK) {
    const chosenKey = decisions[card.id];
    if (!chosenKey) {
      remainingIds.push(card.id);
      continue;
    }
    const opt = card.options.find((o) => o.key === chosenKey);
    if (!opt) {
      remainingIds.push(card.id);
      continue;
    }
    decidedCount += 1;
    if (opt.riskFlag === 'statutory-trap' || opt.riskFlag === 'elevated') {
      flaggedSelections.push({
        cardId: card.id,
        optionKey: opt.key,
        reason: opt.tradeoffs,
      });
    }
  }

  return {
    totalCards: CLAUSE_DECK.length,
    decidedCount,
    remainingIds,
    flaggedSelections,
  };
}
