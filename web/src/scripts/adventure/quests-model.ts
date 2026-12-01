// SPDX-License-Identifier: Apache-2.0
// Full 6-process gamified Startup Founder Journey + backward-compatible Act I catalog, Fight-Deciding Clause Runes,
// playable Founder Trials, Founder Rank progression, and 30-day Section 83(b) Ember Clock helpers.
// Persisted to D1 migration 0032 via GET /api/quests, POST /api/quests/:id/progress, and PUT /api/quests/entity.

export const ACT_I_XP_PER_LEVEL = 250;

export type ProcessTrackId =
  | 'entity-forge'
  | 'dataroom-vault'
  | 'ip-team'
  | 'commercial-ops'
  | 'fundraising-round'
  | 'litigation-shield';

export type ActIRegionId =
  | 'entity-forge'
  | 'equity-83b'
  | 'ip-assignment'
  | 'governance-cap'
  | 'filings-compliance';

export type QuestAct = 'formation' | 'fundraising' | 'litigation';
export type QuestStatus = 'locked' | 'available' | 'active' | 'complete';
export type EntityPath = 'de_ccorp' | 'co_pbc' | 'wy_llc' | 'undecided';
export type EmberStatus = 'filed' | 'unscheduled' | 'urgent' | 'open' | 'overdue';

export interface QuestProgressView {
  id: string;
  act: string;
  region: string;
  status: QuestStatus;
  xp: number;
  startedAt: string | null;
  completedAt: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface QuestEventView {
  id: number;
  ts: string;
  questId: string;
  email: string;
  eventType: string;
  xpDelta: number;
  detail: string | null;
}

export interface EntityDecisionView {
  entityPath: EntityPath;
  incorporationDate: string | null;
  election83bDue: string | null;
  election83bFiled: boolean;
  daysLeft: number | null;
  emberStatus: EmberStatus;
  registeredAgent: string | null;
  decidedBy: string;
  decidedAt: string;
}

export interface QuestsSummaryResponse {
  quests: QuestProgressView[];
  recentEvents: QuestEventView[];
  totalXp: number;
  level: number;
  entity: EntityDecisionView | null;
}

export interface ProcessPromptDef {
  label: string;
  question: string;
}

export interface ProcessTrackDef {
  id: ProcessTrackId;
  order: number;
  act: QuestAct;
  title: string;
  shortTitle: string;
  subtitle: string;
  guideSummary: string;
  deepLink: string;
  deepLinkLabel: string;
  askPrompts: readonly ProcessPromptDef[];
}

export interface ProcessQuestDef {
  id: string;
  track: ProcessTrackId;
  act: QuestAct;
  title: string;
  summary: string;
  xpReward: number;
  deepLink: string;
  deepLinkLabel: string;
}

export interface ProcessRuneDef {
  id: string;
  track: ProcessTrackId;
  title: string;
  important: true;
  rule: string;
  href: string;
  hrefLabel: string;
}

export interface FounderTrialOption {
  id: string;
  label: string;
  correct: boolean;
  explanation: string;
}

export interface FounderTrialDef {
  id: string;
  track: ProcessTrackId;
  act: QuestAct;
  title: string;
  scenario: string;
  xpReward: number;
  options: readonly FounderTrialOption[];
}

export interface EntityOptionDef {
  id: EntityPath;
  label: string;
  note: string;
}

export interface ActIRegionDef {
  id: ActIRegionId;
  order: number;
  title: string;
  subtitle: string;
  deepLink: string;
  deepLinkLabel: string;
}

export interface ActIQuestDef {
  id: string;
  region: ActIRegionId;
  title: string;
  summary: string;
  xpReward: number;
  deepLink: string;
  deepLinkLabel: string;
}

export interface ClauseRuneDef {
  id: string;
  region: ActIRegionId;
  title: string;
  important: boolean;
  rule: string;
  href: string;
  hrefLabel: string;
}

export const PROCESS_TRACKS: readonly ProcessTrackDef[] = [
  {
    id: 'entity-forge',
    order: 1,
    act: 'formation',
    title: 'Corporate Entity Setup',
    shortTitle: '1. Entity',
    subtitle: 'Compare structures, file charter, authorize founder shares, and lock the 30-day 83(b) window.',
    guideSummary: 'Choose Delaware C corp, Colorado PBC, or Wyoming LLC, file your charter, and track founder stock and Section 83(b) deadlines.',
    deepLink: '/entity/',
    deepLinkLabel: 'Open entity comparison',
    askPrompts: [
      { label: 'Compare LLC vs C corp', question: 'Compare a Delaware C corp, a Colorado PBC, and a Wyoming LLC for this company with statutes.' },
      { label: 'Formation order', question: 'Which formation steps and board consents come before issuing initial founder shares?' },
      { label: '83(b) clock rules', question: 'How is the 30-calendar-day Section 83(b) postmark deadline measured from stock transfer?' },
    ],
  },
  {
    id: 'dataroom-vault',
    order: 2,
    act: 'formation',
    title: 'Legal Data Room',
    shortTitle: '2. Data Room',
    subtitle: 'Initialize 6 standard folders, assign control numbers, match checklist items, and save approved drafts.',
    guideSummary: 'Create 01_Formation through 06_Disputes_and_Compliance in one click, upload proof, and save approved proposals into the room.',
    deepLink: '/documents/',
    deepLinkLabel: 'Open data room',
    askPrompts: [
      { label: 'Diligence structure', question: 'Which core documents should live in each of the 6 starter data-room folders?' },
      { label: 'Missing proof', question: 'Based on the current data room and checklist, which diligence gaps should we close next?' },
      { label: 'Pending proposals', question: 'Summarize pending AI draft proposals waiting for approval and where each belongs.' },
    ],
  },
  {
    id: 'ip-team',
    order: 3,
    act: 'formation',
    title: 'Team, Equity & IP',
    shortTitle: '3. Team & IP',
    subtitle: 'Present-tense invention assignments, contractor releases, domains and repos, and option plan records.',
    guideSummary: 'Confirm every founder and contractor executed a present-tense IP transfer and keep your stock ledger and option records aligned.',
    deepLink: '/checklist/',
    deepLinkLabel: 'Open IP checklist',
    askPrompts: [
      { label: 'Audit IP chain', question: 'Which PIIAs, contractor assignments, and repo transfer records are in the room vs missing?' },
      { label: 'Advisor equity', question: 'What terms and vesting schedules appear in standard startup advisor agreements here?' },
      { label: 'Cap table ledger', question: 'Check the stock ledger and option pool records we currently hold in the room.' },
    ],
  },
  {
    id: 'commercial-ops',
    order: 4,
    act: 'fundraising',
    title: 'Commercial & Tax Ops',
    shortTitle: '4. Operations',
    subtitle: 'Federal EIN, separate banking, foreign qualification, mutual NDAs, customer terms, and insurance.',
    guideSummary: 'Keep corporate funds separated, maintain state qualifications on time, and standardize mutual NDAs and customer contracts.',
    deepLink: '/template/',
    deepLinkLabel: 'Browse templates',
    askPrompts: [
      { label: 'State compliance', question: 'What periodic report dates and foreign qualification requirements apply to this company?' },
      { label: 'Customer MSA risk', question: 'Which limitation of liability, IP indemnity, and data terms should be checked in customer contracts?' },
      { label: 'Public record checks', question: 'What state corporate filings or public records entries apply to our company today?' },
    ],
  },
  {
    id: 'fundraising-round',
    order: 5,
    act: 'fundraising',
    title: 'Raising Funding',
    shortTitle: '5. Fundraising',
    subtitle: 'Compare SAFE, convertible note, and priced round mechanics, Form D timing, and scoped investor rooms.',
    guideSummary: 'Organize diligence records, review financing mechanics with your lawyer, and track Reg D Form D 15-day notice deadlines.',
    deepLink: '/documents/',
    deepLinkLabel: 'Review financing folder',
    askPrompts: [
      { label: 'SAFE vs priced round', question: 'Explain post-money SAFE dilution caps versus convertible notes and priced preferred equity.' },
      { label: 'Form D timing', question: 'When does SEC Form D become due after first sale under Regulation D Rule 506(b) or 506(c)?' },
      { label: 'Diligence readiness', question: 'Audit what our room already holds against a typical seed diligence checklist.' },
    ],
  },
  {
    id: 'litigation-shield',
    order: 6,
    act: 'litigation',
    title: 'Litigation & Conflict Room',
    shortTitle: '6. Conflict Room',
    subtitle: 'Activate immediate Legal Holds, preserve custodians, enforce privilege rules, and track dated chronologies.',
    guideSummary: 'When dispute risk arises, issue a legal hold immediately, preserve As-Of snapshots, and keep privileged materials strictly separated.',
    deepLink: '/hold/',
    deepLinkLabel: 'Open Legal Hold',
    askPrompts: [
      { label: 'Hold status', question: 'Which custodians are tracked under an active legal hold and who still owes an acknowledgment?' },
      { label: 'Privilege hygiene', question: 'How does the room separate privileged counsel materials from investor or counterparty views?' },
      { label: 'Conflict triage', question: 'Outline immediate preservation and evidence-log steps after receiving a demand letter.' },
    ],
  },
];

export const PROCESS_QUESTS: readonly ProcessQuestDef[] = [
  // 1. Entity Setup
  {
    id: 'act1-entity-select',
    track: 'entity-forge',
    act: 'formation',
    title: 'Compare entity structures and record choice',
    summary: 'Review statutory differences across Delaware C corp, Colorado PBC, and Wyoming LLC before filing.',
    xpReward: 100,
    deepLink: '/entity/',
    deepLinkLabel: 'Compare entities',
  },
  {
    id: 'act1-charter-file',
    track: 'entity-forge',
    act: 'formation',
    title: 'File formation charter and appoint registered agent',
    summary: 'Record incorporation date and registered agent in Entity Forge so statutory clocks run accurately.',
    xpReward: 150,
    deepLink: '/checklist/',
    deepLinkLabel: 'Open checklist',
  },
  {
    id: 'act1-founder-stock',
    track: 'entity-forge',
    act: 'formation',
    title: 'Execute founder stock purchase agreements',
    summary: 'Issue founder shares only after board approval, with clear par-value consideration and reverse vesting.',
    xpReward: 125,
    deepLink: '/checklist/',
    deepLinkLabel: 'Stock checklist',
  },
  {
    id: 'act1-83b-election',
    track: 'entity-forge',
    act: 'formation',
    title: 'Mail Section 83(b) election and retain certified receipt',
    summary: 'Postmark signed IRS Section 83(b) election within 30 calendar days and archive the proof receipt.',
    xpReward: 200,
    deepLink: '/template/',
    deepLinkLabel: 'View 83(b) template',
  },
  // 2. Legal Data Room
  {
    id: 'act2-starter-folders',
    track: 'dataroom-vault',
    act: 'formation',
    title: 'Initialize the 6 starter data-room folders',
    summary: 'Create 01_Formation through 06_Disputes_and_Compliance with clear folder guides.',
    xpReward: 125,
    deepLink: '/documents/',
    deepLinkLabel: 'View folders',
  },
  {
    id: 'act2-upload-charter',
    track: 'dataroom-vault',
    act: 'formation',
    title: 'Upload executed charter, EIN, and stock files',
    summary: 'Store signed PDFs so permanent control numbers are assigned automatically.',
    xpReward: 125,
    deepLink: '/documents/',
    deepLinkLabel: 'Upload documents',
  },
  {
    id: 'act2-match-checklist',
    track: 'dataroom-vault',
    act: 'formation',
    title: 'Match uploaded proofs to company checklist items',
    summary: 'Link live data-room documents to checklist obligations so missing items and due dates surface cleanly.',
    xpReward: 150,
    deepLink: '/checklist/',
    deepLinkLabel: 'Match items',
  },
  {
    id: 'act2-save-proposal',
    track: 'dataroom-vault',
    act: 'formation',
    title: 'Review and save an approved AI proposal to the room',
    summary: 'Approve a drafted memo or filled template in Proposals and store it directly into its folder.',
    xpReward: 125,
    deepLink: '/proposals/',
    deepLinkLabel: 'Review proposals',
  },
  // 3. Team, Equity & IP
  {
    id: 'act1-piia-assign',
    track: 'ip-team',
    act: 'formation',
    title: 'Execute present-tense invention assignments (PIIAs)',
    summary: 'Confirm every founder, employee, and contractor signed a present-tense IP transfer to the company.',
    xpReward: 150,
    deepLink: '/checklist/',
    deepLinkLabel: 'Check IP items',
  },
  {
    id: 'act1-domain-repos',
    track: 'ip-team',
    act: 'formation',
    title: 'Consolidate repositories, domains, and marks',
    summary: 'Verify entity ownership of primary source code, domains, brand marks, and open-source inventory.',
    xpReward: 125,
    deepLink: '/documents/',
    deepLinkLabel: 'Inspect records',
  },
  {
    id: 'act1-board-consent',
    track: 'ip-team',
    act: 'formation',
    title: 'Adopt bylaws and initial organizational board consent',
    summary: 'Ratify officer seats, banking resolution, and share authorizations prior to stock issuance.',
    xpReward: 125,
    deepLink: '/checklist/',
    deepLinkLabel: 'Check governance',
  },
  {
    id: 'act1-cap-ledger',
    track: 'ip-team',
    act: 'formation',
    title: 'Initialize stock ledger and option incentive pool',
    summary: 'Track issued shares, vesting start dates, advisor grants, and reserved option shares.',
    xpReward: 125,
    deepLink: '/checklist/',
    deepLinkLabel: 'Stock ledger',
  },
  // 4. Commercial & Tax Ops
  {
    id: 'act1-ein-bank',
    track: 'commercial-ops',
    act: 'fundraising',
    title: 'Obtain federal EIN and separate corporate banking',
    summary: 'Keep corporate treasury and founder personal accounts strictly separated from day one.',
    xpReward: 100,
    deepLink: '/checklist/',
    deepLinkLabel: 'Banking check',
  },
  {
    id: 'act1-foreign-qual',
    track: 'commercial-ops',
    act: 'fundraising',
    title: 'Check foreign qualification and state periodic reports',
    summary: 'Maintain authority to transact business in every state where founders or staff operate.',
    xpReward: 125,
    deepLink: '/checks/',
    deepLinkLabel: 'Public records check',
  },
  {
    id: 'ops-commercial-templates',
    track: 'commercial-ops',
    act: 'fundraising',
    title: 'Standardize mutual NDAs and customer contract templates',
    summary: 'Establish liability caps, payment terms, and IP ownership in 04_Commercial_and_Hiring.',
    xpReward: 125,
    deepLink: '/template/',
    deepLinkLabel: 'Open templates',
  },
  {
    id: 'ops-privacy-insurance',
    track: 'commercial-ops',
    act: 'fundraising',
    title: 'Publish privacy notice and bind commercial coverage',
    summary: 'Document public privacy disclosures, terms of service, and D&O or E&O policies.',
    xpReward: 125,
    deepLink: '/documents/',
    deepLinkLabel: 'Commercial folder',
  },
  // 5. Raising Funding
  {
    id: 'fund-diligence-audit',
    track: 'fundraising-round',
    act: 'fundraising',
    title: 'Complete pre-financing data-room clean-up',
    summary: 'Confirm capitalization, charter filings, 83(b) proofs, and IP assignments are complete before opening diligence.',
    xpReward: 150,
    deepLink: '/checklist/',
    deepLinkLabel: 'Diligence readiness',
  },
  {
    id: 'fund-instrument-model',
    track: 'fundraising-round',
    act: 'fundraising',
    title: 'Compare SAFE, convertible note, and priced terms with counsel',
    summary: 'Model valuation caps, discounts, MFN clauses, and pro-rata rights before executing term sheets.',
    xpReward: 150,
    deepLink: '/ask/',
    deepLinkLabel: 'Open Ask',
  },
  {
    id: 'fund-formd-bluesky',
    track: 'fundraising-round',
    act: 'fundraising',
    title: 'Track SEC Form D and state notice deadlines',
    summary: 'Calendar the 15-day Form D filing deadline after first sale and state blue-sky notices.',
    xpReward: 175,
    deepLink: '/checklist/',
    deepLinkLabel: 'Securities items',
  },
  {
    id: 'fund-closing-binder',
    track: 'fundraising-round',
    act: 'fundraising',
    title: 'Archive executed closing set and update cap ledger',
    summary: 'Store signed financing documents in 05_Fundraising and update the stockholder ledger.',
    xpReward: 150,
    deepLink: '/documents/',
    deepLinkLabel: 'Fundraising folder',
  },
  // 6. Litigation & Conflict Room
  {
    id: 'lit-legal-hold',
    track: 'litigation-shield',
    act: 'litigation',
    title: 'Verify Legal Hold workflow and custodian roster readiness',
    summary: 'Know how to initiate a formal preservation hold and log custodian acknowledgments immediately.',
    xpReward: 150,
    deepLink: '/hold/',
    deepLinkLabel: 'Open Legal Hold',
  },
  {
    id: 'lit-privilege-sep',
    track: 'litigation-shield',
    act: 'litigation',
    title: 'Audit privilege and Attorney-Eyes-Only boundaries',
    summary: 'Keep counsel strategy notes inside privileged paths and separate investor room grants.',
    xpReward: 150,
    deepLink: '/documents/',
    deepLinkLabel: 'Check folders',
  },
  {
    id: 'lit-chronology-evidence',
    track: 'litigation-shield',
    act: 'litigation',
    title: 'Maintain dated chronology and Key proof index',
    summary: 'Mark primary communications and executed agreements Key and verify permanent control numbers.',
    xpReward: 150,
    deepLink: '/chronology/',
    deepLinkLabel: 'Open chronology',
  },
  {
    id: 'lit-asof-snapshot',
    track: 'litigation-shield',
    act: 'litigation',
    title: 'Review As-Of room history and complaint proof ledger',
    summary: 'Verify point-in-time disclosure logs and compare disputed points against archived evidence.',
    xpReward: 150,
    deepLink: '/activity/',
    deepLinkLabel: 'Open activity',
  },
];

export const JOURNEY_RUNES: readonly ProcessRuneDef[] = [
  {
    id: 'rune-board-authorization',
    track: 'entity-forge',
    title: 'Board consent before share issuance',
    important: true,
    rule: 'Under corporate statutes, stock issued without prior board approval can be void or require costly ratification before financing.',
    href: '/entity/',
    hrefLabel: 'Compare governance rules',
  },
  {
    id: 'rune-83b-30days',
    track: 'entity-forge',
    title: 'Strict 30-day Section 83(b) window',
    important: true,
    rule: '26 U.S.C. section 83(b) requires postmark within 30 calendar days after transfer; late filings are rejected with no statutory grace period.',
    href: '/checklist/',
    hrefLabel: 'Check 83(b) dates',
  },
  {
    id: 'rune-control-numbering',
    track: 'dataroom-vault',
    title: 'Permanent immutable control numbers',
    important: true,
    rule: 'Keeping permanent control numbers on executed PDFs prevents mismatched versions across investors, auditors, and opposing counsel.',
    href: '/documents/',
    hrefLabel: 'Open documents',
  },
  {
    id: 'rune-provenance-approval',
    track: 'dataroom-vault',
    title: 'Human approval before saving AI drafts',
    important: true,
    rule: 'Review and edit drafted proposals in person with your lawyer before moving them into permanent corporate folders.',
    href: '/proposals/',
    hrefLabel: 'Review proposals',
  },
  {
    id: 'rune-hereby-assigns',
    track: 'ip-team',
    title: 'Present-tense IP transfer ("hereby assigns")',
    important: true,
    rule: 'Phrases saying "agrees to assign" only promise a future transfer; "hereby assigns" conveys title at execution.',
    href: '/checklist/',
    hrefLabel: 'Check IP items',
  },
  {
    id: 'rune-vesting-cliff',
    track: 'ip-team',
    title: '4-year vesting with 1-year cliff',
    important: true,
    rule: 'Without reverse vesting, a co-founder who departs early can retain full equity while remaining founders build the company.',
    href: '/checklist/',
    hrefLabel: 'Check vesting items',
  },
  {
    id: 'rune-corporate-shield',
    track: 'commercial-ops',
    title: 'Separate corporate banking and entity records',
    important: true,
    rule: 'Commingled personal funds or delinquent periodic filings invite veil-piercing claims in commercial disputes.',
    href: '/checklist/',
    hrefLabel: 'Check compliance items',
  },
  {
    id: 'rune-liability-cap',
    track: 'commercial-ops',
    title: 'Explicit liability cap and IP carve-out bounds',
    important: true,
    rule: 'Uncapped consequential damages or unlimited indemnities in early enterprise agreements can expose company solvency.',
    href: '/template/',
    hrefLabel: 'Review templates',
  },
  {
    id: 'rune-formd-15days',
    track: 'fundraising-round',
    title: 'SEC Form D 15-day post-sale deadline',
    important: true,
    rule: 'Regulation D notice filings on EDGAR are triggered 15 calendar days after the first irrevocable subscription.',
    href: '/checklist/',
    hrefLabel: 'Check financing dates',
  },
  {
    id: 'rune-postmoney-stacking',
    track: 'fundraising-round',
    title: 'Post-money SAFE cap stacking dilution',
    important: true,
    rule: 'Multiple post-money SAFEs lock investor ownership against common shares individually, compounding founder dilution at conversion.',
    href: '/ask/',
    hrefLabel: 'Model with Ask',
  },
  {
    id: 'rune-litigation-hold',
    track: 'litigation-shield',
    title: 'Duty to preserve triggers at reasonable anticipation',
    important: true,
    rule: 'Once litigation is reasonably anticipated, routine auto-deletion of messages or files risks court spoliation sanctions.',
    href: '/hold/',
    hrefLabel: 'Open Legal Hold',
  },
  {
    id: 'rune-privilege-waiver',
    track: 'litigation-shield',
    title: 'Third-party sharing waives attorney-client privilege',
    important: true,
    rule: 'Placing confidential counsel advice into an external investor data room can waive privilege protection for that record.',
    href: '/documents/',
    hrefLabel: 'Check folder separation',
  },
];

export const FOUNDER_TRIALS: readonly FounderTrialDef[] = [
  {
    id: 'trial-entity-issuance',
    track: 'entity-forge',
    act: 'formation',
    title: 'Trial 1: Pre-incorporation handshake vs board authorization',
    scenario: 'Two co-founders started coding last month and want to issue 50/50 common shares today before signing initial board consents.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Adopt bylaws and initial board consent authorizing shares first, then issue',
        correct: true,
        explanation: 'Corporate statutes require valid board authorization before stock issuance so shares are validly issued and clean for diligence.',
      },
      {
        id: 'b',
        label: 'Sign stock purchase agreements backdated to day one and ratify next year',
        correct: false,
        explanation: 'Backdating corporate execution dates creates securities and tax fraud risk; fix dates cleanly with counsel.',
      },
      {
        id: 'c',
        label: 'Skip written consents until an institutional lead asks during Series A',
        correct: false,
        explanation: 'Missing authorization can render shares defective and trigger expensive statutory ratification.',
      },
    ],
  },
  {
    id: 'trial-entity-83b',
    track: 'entity-forge',
    act: 'formation',
    title: 'Trial 2: Day 29 Section 83(b) filing check',
    scenario: 'A founder received restricted vesting stock 28 days ago and asks whether mailing on Day 35 with a cover apology is acceptable.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Mail immediately tomorrow via certified mail return-receipt before Day 30 expires',
        correct: true,
        explanation: 'Under 26 U.S.C. 83(b), the 30-day statutory deadline is absolute; certified mail postmarked by Day 30 controls.',
      },
      {
        id: 'b',
        label: 'Attach it to the annual tax return next April',
        correct: false,
        explanation: 'Filing with the annual return alone misses the mandatory 30-day statutory window.',
      },
      {
        id: 'c',
        label: 'Wait for a reminder from the payroll provider',
        correct: false,
        explanation: 'Section 83(b) is the taxpayer obligation and payroll providers typically do not mail it.',
      },
    ],
  },
  {
    id: 'trial-dataroom-folders',
    track: 'dataroom-vault',
    act: 'formation',
    title: 'Trial 3: Rapid diligence request overnight',
    scenario: 'An angel syndicate asks tonight for charter, bylaws, cap ledger, IP chain, and prior SAFEs in one structured index.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Organize documents under the 6 numbered starter folders with permanent control numbers',
        correct: true,
        explanation: 'Consistent numbered folders plus permanent control numbers let reviewers cite exact documents with zero confusion.',
      },
      {
        id: 'b',
        label: 'Zip unnumbered laptop drafts and email them to everyone',
        correct: false,
        explanation: 'Emailed attachments lose version tracking, control numbers, and revocation control.',
      },
      {
        id: 'c',
        label: 'Place internal counsel strategy memos into the shared investor folder',
        correct: false,
        explanation: 'Sharing privileged counsel memos with outside third parties risks waiving privilege.',
      },
    ],
  },
  {
    id: 'trial-dataroom-proposals',
    track: 'dataroom-vault',
    act: 'formation',
    title: 'Trial 4: AI-drafted amendment handling',
    scenario: 'Your connected AI drafted an updated advisor agreement referencing an existing room contract.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Inspect sources, have your lawyer review, approve in Proposals, then save to 04_Commercial_and_Hiring',
        correct: true,
        explanation: 'Explicit review and folder saveback keep AI drafts auditable until approved and stored intentionally.',
      },
      {
        id: 'b',
        label: 'Overwrite the executed contract directly with unreviewed draft text',
        correct: false,
        explanation: 'Overwriting executed PDFs destroys historical provenance.',
      },
      {
        id: 'c',
        label: 'Skip recording any provenance metadata',
        correct: false,
        explanation: 'Provenance notes tell reviewers what draft originated where and who approved it.',
      },
    ],
  },
  {
    id: 'trial-ip-contractor',
    track: 'ip-team',
    act: 'formation',
    title: 'Trial 5: Pre-incorporation contractor prototype',
    scenario: 'A freelance designer built the company landing page and core icons before entity formation without a signed written IP transfer.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Obtain a confirmatory present-tense IP assignment transferring all prior work to the company',
        correct: true,
        explanation: 'Independent contractor works do not automatically transfer under copyright without an explicit signed written assignment.',
      },
      {
        id: 'b',
        label: 'Assume paying the Venmo or Stripe invoice automatically transfers copyright',
        correct: false,
        explanation: 'Payment alone grants at most an implied license, leaving clean title with the contractor.',
      },
      {
        id: 'c',
        label: 'Rewrite only the footer and leave the rest undocumented',
        correct: false,
        explanation: 'Unassigned core brand or code assets frequently block financing closings.',
      },
    ],
  },
  {
    id: 'trial-ip-vesting',
    track: 'ip-team',
    act: 'formation',
    title: 'Trial 6: Early co-founder departure',
    scenario: 'A co-founder decides to leave 4 months after incorporation for another opportunity.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Verify reverse vesting and 1-year cliff terms in the signed Stock Purchase Agreement',
        correct: true,
        explanation: 'Standard 4-year vesting with a 1-year cliff protects remaining builders by allowing repurchase of unvested shares at cost.',
      },
      {
        id: 'b',
        label: 'Cancel shares unilaterally on a spreadsheet without reviewing the signed SPA',
        correct: false,
        explanation: 'Share repurchase must follow notice timelines, board minutes, and contract terms.',
      },
      {
        id: 'c',
        label: 'Ignore the departure until Series A',
        correct: false,
        explanation: 'Dead equity on the cap table and missing separation releases create financing stalls later.',
      },
    ],
  },
  {
    id: 'trial-ops-commingling',
    track: 'commercial-ops',
    act: 'fundraising',
    title: 'Trial 7: Customer revenue hitting personal bank account',
    scenario: 'Before the corporate bank account finishes KYC, the first enterprise buyer asks to wire $15,000 immediately.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Hold invoicing for 48 hours until the corporate EIN account opens so corporate funds stay separate',
        correct: true,
        explanation: 'Strict separation of personal and corporate funds preserves the corporate liability shield.',
      },
      {
        id: 'b',
        label: 'Deposit customer wires into a founder personal checking account permanently',
        correct: false,
        explanation: 'Commingling operating revenue is primary evidence cited in alter-ego claims.',
      },
      {
        id: 'c',
        label: 'Take cash and skip issuing a corporate invoice',
        correct: false,
        explanation: 'Unrecorded transactions undermine accounting controls and tax compliance.',
      },
    ],
  },
  {
    id: 'trial-ops-msa',
    track: 'commercial-ops',
    act: 'fundraising',
    title: 'Trial 8: Enterprise vendor redline drops liability cap',
    scenario: 'A large prospect crosses out your 12-month fee liability cap and requests unlimited consequential damages.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Escalate to counsel with clear capped super-cap proposals and confirm E&O/cyber insurance limits',
        correct: true,
        explanation: 'Negotiating bounded caps aligned with actual insurance prevents a single contract dispute from threatening solvency.',
      },
      {
        id: 'b',
        label: 'Accept unlimited liability silently to close faster',
        correct: false,
        explanation: 'Unlimited liability terms create existential balance-sheet exposure highlighted in financing diligence.',
      },
      {
        id: 'c',
        label: 'Delete the entire Limitation of Liability clause',
        correct: false,
        explanation: 'Deleting the clause leaves uncapped statutory contract damages open.',
      },
    ],
  },
  {
    id: 'trial-fund-formd',
    track: 'fundraising-round',
    act: 'fundraising',
    title: 'Trial 9: First seed SAFE wire arrives',
    scenario: 'Your first investor signs a $100,000 post-money SAFE and wires funds on Tuesday.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Confirm investor accreditation records, calendar the 15-day Form D window, and review state notice rules with counsel',
        correct: true,
        explanation: 'Regulation D compliance requires timely SEC Form D notice within 15 days of first sale plus state notice filings.',
      },
      {
        id: 'b',
        label: 'Post public solicitation terms on social media without checking Rule 506(b) vs 506(c) limits',
        correct: false,
        explanation: 'General solicitation disqualifies Rule 506(b) reliance and changes verification duties under 506(c).',
      },
      {
        id: 'c',
        label: 'Wait until the full round closes 9 months later before filing any notice',
        correct: false,
        explanation: 'The Form D 15-day clock starts at the date of first irrevocable sale, not the final closing.',
      },
    ],
  },
  {
    id: 'trial-fund-stacking',
    track: 'fundraising-round',
    act: 'fundraising',
    title: 'Trial 10: Layering multiple SAFE caps',
    scenario: 'After raising $600K on a $6M post-money SAFE, new angels offer $500K at a $10M post-money SAFE.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Model exact combined dilution across both post-money caps before accepting MFN or new SAFEs',
        correct: true,
        explanation: 'Each post-money SAFE grants a fixed percentage floor before the Series A pool, stacking directly against founders.',
      },
      {
        id: 'b',
        label: 'Assume both caps blend automatically to an $8M average',
        correct: false,
        explanation: 'Each SAFE converts under its own cap independently unless amended.',
      },
      {
        id: 'c',
        label: 'Grant unlimited MFN rights without tracking side letters',
        correct: false,
        explanation: 'Untracked side letters can unexpectedly downgrade earlier caps or add governance vetoes.',
      },
    ],
  },
  {
    id: 'trial-lit-hold',
    track: 'litigation-shield',
    act: 'litigation',
    title: 'Trial 11: Competitor threatens trade-secret suit',
    scenario: 'Friday at 5 PM, legal counsel for a competitor emails a cease-and-desist alleging a recent hire brought proprietary scripts.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Start a Legal Hold immediately in /hold/, pause auto-deletion for relevant custodians, and brief outside counsel',
        correct: true,
        explanation: 'Preserving emails, chat logs, and repositories immediately avoids spoliation sanctions while facts are audited.',
      },
      {
        id: 'b',
        label: 'Tell the team to clear Slack history and wipe the employee laptop before Monday',
        correct: false,
        explanation: 'Destroying potentially relevant evidence after a threat creates severe court sanctions and adverse inferences.',
      },
      {
        id: 'c',
        label: 'Forward outside counsel analysis directly to investors in the public channel',
        correct: false,
        explanation: 'Broadcasting confidential counsel communications externally risks waiving attorney-client privilege.',
      },
    ],
  },
  {
    id: 'trial-lit-asof',
    track: 'litigation-shield',
    act: 'litigation',
    title: 'Trial 12: Disputed disclosure date',
    scenario: 'An early counterparty claims a key cap-table amendment was missing from the room they reviewed on a specific date.',
    xpReward: 75,
    options: [
      {
        id: 'a',
        label: 'Query the As-Of room history and audit log to reconstruct exact document visibility at that timestamp',
        correct: true,
        explanation: 'Point-in-time document versions and audit logs establish an objective record of what was visible when.',
      },
      {
        id: 'b',
        label: 'Edit historical timestamps in notes manually',
        correct: false,
        explanation: 'Altering audit records undermines credibility and evidentiary integrity.',
      },
      {
        id: 'c',
        label: 'Delete the prior document version so only today remains',
        correct: false,
        explanation: 'Removing prior versions destroys helpful proof and invites preservation objections.',
      },
    ],
  },
];

export const ENTITY_PATH_OPTIONS: readonly EntityOptionDef[] = [
  { id: 'de_ccorp', label: 'Delaware C corp', note: 'Standard venture structure under 8 Del. C.; annual franchise tax plus home-state qualification.' },
  { id: 'co_pbc', label: 'Colorado PBC / Corp', note: 'Colorado domestic corporation under C.R.S. Title 7; periodic report in Colorado.' },
  { id: 'wy_llc', label: 'Wyoming LLC', note: 'Pass-through membership structure; check institutional investor and ISO constraints.' },
  { id: 'undecided', label: 'Undecided', note: 'Evaluating statutory factors before filing formation charter.' },
];

// Backward-compatible Act I view exports (used by existing tests and deep filters)
export const ACT_I_REGIONS: readonly ActIRegionDef[] = [
  { id: 'entity-forge', order: 1, title: 'Entity Forge', subtitle: 'Jurisdiction, corporate form, and registered agent', deepLink: '/entity/', deepLinkLabel: 'Open Entity choice' },
  { id: 'equity-83b', order: 2, title: 'Founder Stock & 83(b)', subtitle: 'Vesting schedules and the 30-day IRS election clock', deepLink: '/checklist/', deepLinkLabel: 'Open checklist' },
  { id: 'ip-assignment', order: 3, title: 'IP & Inventions', subtitle: 'Present-tense assignment of prior code and assets', deepLink: '/checklist/', deepLinkLabel: 'Open checklist' },
  { id: 'governance-cap', order: 4, title: 'Governance & Cap Table', subtitle: 'Bylaws, organizational consents, and stock ledger', deepLink: '/checklist/', deepLinkLabel: 'Open checklist' },
  { id: 'filings-compliance', order: 5, title: 'EIN & Qualification', subtitle: 'Tax ID, bank separation, and state registrations', deepLink: '/checklist/', deepLinkLabel: 'Open checklist' },
];

const ACT1_LEGACY_REGION: Readonly<Record<string, ActIRegionId>> = {
  'act1-entity-select': 'entity-forge',
  'act1-charter-file': 'entity-forge',
  'act1-founder-stock': 'equity-83b',
  'act1-83b-election': 'equity-83b',
  'act1-piia-assign': 'ip-assignment',
  'act1-domain-repos': 'ip-assignment',
  'act1-board-consent': 'governance-cap',
  'act1-cap-ledger': 'governance-cap',
  'act1-ein-bank': 'filings-compliance',
  'act1-foreign-qual': 'filings-compliance',
};

export const ACT_I_QUESTS: readonly ActIQuestDef[] = PROCESS_QUESTS.filter((q) => q.id in ACT1_LEGACY_REGION).map((q) => ({
  id: q.id,
  region: ACT1_LEGACY_REGION[q.id]!,
  title: q.title,
  summary: q.summary,
  xpReward: q.xpReward,
  deepLink: q.deepLink,
  deepLinkLabel: q.deepLinkLabel,
}));

export const FIGHT_DECIDING_RUNES: readonly ClauseRuneDef[] = [
  { id: 'rune-vesting-cliff', region: 'equity-83b', title: '4-year vesting with 1-year cliff', important: true, rule: JOURNEY_RUNES[5]!.rule, href: '/checklist/', hrefLabel: 'Check vesting items' },
  { id: 'rune-83b-30days', region: 'equity-83b', title: 'Strict 30-day Section 83(b) window', important: true, rule: JOURNEY_RUNES[1]!.rule, href: '/checklist/', hrefLabel: 'Check 83(b) dates' },
  { id: 'rune-hereby-assigns', region: 'ip-assignment', title: 'Present-tense IP transfer ("hereby assigns")', important: true, rule: JOURNEY_RUNES[4]!.rule, href: '/checklist/', hrefLabel: 'Check IP items' },
  { id: 'rune-board-authorization', region: 'governance-cap', title: 'Board consent before share issuance', important: true, rule: JOURNEY_RUNES[0]!.rule, href: '/entity/', hrefLabel: 'Compare governance rules' },
  { id: 'rune-corporate-shield', region: 'filings-compliance', title: 'Separate corporate banking and entity records', important: true, rule: JOURNEY_RUNES[6]!.rule, href: '/checklist/', hrefLabel: 'Check compliance items' },
];

export interface MergedQuest extends ActIQuestDef {
  status: QuestStatus;
  xpEarned: number;
  updatedAt: string | null;
}

export interface RegionProgress {
  region: ActIRegionDef;
  quests: MergedQuest[];
  completed: number;
  total: number;
}

export interface MergedProcessQuest extends ProcessQuestDef {
  status: QuestStatus;
  xpEarned: number;
  updatedAt: string | null;
}

export interface TrackProgress {
  track: ProcessTrackDef;
  quests: MergedProcessQuest[];
  trials: FounderTrialDef[];
  runes: ProcessRuneDef[];
  completed: number;
  total: number;
  trialsSolved: number;
}

const RANK_TITLES = [
  'Founding Scribe',
  'Charter Architect',
  'Vault Keeper',
  'Guild Operator',
  'Venture Strategist',
  'Citadel Commander',
] as const;

export function parseChecklistTelemetry(payload: unknown): { matched: number; total: number } | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as { counts?: { in_place?: unknown }; items?: unknown };
  const inPlace = obj.counts?.in_place;
  if (typeof inPlace !== 'number' || !Array.isArray(obj.items)) return null;
  return { matched: inPlace, total: obj.items.length };
}

export function levelProgress(totalXp: number): { level: number; xpInLevel: number; xpForNext: number; pct: number; rank: string } {
  const safeXp = Math.max(0, Math.floor(totalXp));
  const level = Math.floor(safeXp / ACT_I_XP_PER_LEVEL) + 1;
  const xpInLevel = safeXp % ACT_I_XP_PER_LEVEL;
  const pct = Math.round((xpInLevel / ACT_I_XP_PER_LEVEL) * 100);
  const rank = RANK_TITLES[Math.min(level - 1, RANK_TITLES.length - 1)]!;
  return { level, xpInLevel, xpForNext: ACT_I_XP_PER_LEVEL, pct, rank };
}

export function mergeJourneyState(serverQuests: readonly QuestProgressView[]): TrackProgress[] {
  const byId = new Map(serverQuests.map((q) => [q.id, q]));
  return PROCESS_TRACKS.map((track) => {
    const quests: MergedProcessQuest[] = PROCESS_QUESTS.filter((q) => q.track === track.id).map((def) => {
      const saved = byId.get(def.id);
      const status: QuestStatus = saved ? (saved.status === 'locked' ? 'available' : saved.status) : 'available';
      return {
        ...def,
        status,
        xpEarned: saved?.xp ?? 0,
        updatedAt: saved?.updatedAt ?? null,
      };
    });
    const trials = FOUNDER_TRIALS.filter((t) => t.track === track.id);
    const trialsSolved = trials.filter((t) => byId.get(t.id)?.status === 'complete').length;
    const runes = JOURNEY_RUNES.filter((r) => r.track === track.id);
    const completed = quests.filter((q) => q.status === 'complete').length;
    return { track, quests, trials, runes, completed, total: quests.length, trialsSolved };
  });
}

export function mergeActIState(serverQuests: readonly QuestProgressView[]): RegionProgress[] {
  const byId = new Map(serverQuests.map((q) => [q.id, q]));
  return ACT_I_REGIONS.map((region) => {
    const quests: MergedQuest[] = ACT_I_QUESTS.filter((q) => q.region === region.id).map((def) => {
      const saved = byId.get(def.id);
      const status: QuestStatus = saved ? (saved.status === 'locked' ? 'available' : saved.status) : 'available';
      return {
        ...def,
        status,
        xpEarned: saved?.xp ?? 0,
        updatedAt: saved?.updatedAt ?? null,
      };
    });
    const completed = quests.filter((q) => q.status === 'complete').length;
    return { region, quests, completed, total: quests.length };
  });
}

export function formatEmberClock(entity: EntityDecisionView | null): {
  status: EmberStatus;
  badgeText: string;
  headline: string;
  detail: string;
} {
  if (!entity) {
    return {
      status: 'unscheduled',
      badgeText: 'Not scheduled',
      headline: 'Set incorporation date in Entity Forge',
      detail: 'Recording the incorporation or stock transfer date starts the 30-day calendar countdown.',
    };
  }
  if (entity.election83bFiled) {
    return {
      status: 'filed',
      badgeText: 'Filed',
      headline: entity.election83bDue ? `Recorded filed (due ${entity.election83bDue})` : 'Recorded as filed',
      detail: 'Keep the signed election, certified mail receipt, and company copy in 02_Equity_and_Cap_Table.',
    };
  }
  if (entity.daysLeft === null || !entity.election83bDue) {
    return {
      status: 'unscheduled',
      badgeText: 'No transfer date',
      headline: 'Add incorporation or transfer date',
      detail: 'Once a date is recorded, the 30-day Section 83(b) deadline is computed automatically.',
    };
  }
  if (entity.daysLeft < 0) {
    const past = Math.abs(entity.daysLeft);
    return {
      status: 'overdue',
      badgeText: `${past}d overdue`,
      headline: `Due date passed (${entity.election83bDue})`,
      detail: 'The 30-day window calculated from that date has passed. Consult a licensed tax professional immediately.',
    };
  }
  if (entity.daysLeft <= 10) {
    return {
      status: 'urgent',
      badgeText: `${entity.daysLeft}d left`,
      headline: `Urgent: due ${entity.election83bDue}`,
      detail: 'Mail early with return-receipt tracking; postmark determines timely filing.',
    };
  }
  return {
    status: 'open',
    badgeText: `${entity.daysLeft}d left`,
    headline: `Due ${entity.election83bDue}`,
    detail: '30 calendar days from incorporation or stock grant transfer date.',
  };
}
