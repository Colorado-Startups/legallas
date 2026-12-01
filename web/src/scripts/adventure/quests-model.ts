// SPDX-License-Identifier: Apache-2.0
// Living 3D War Room domain model: computes real company readiness directly from D1/R2 state (entity decision,
// 83(b) Ember Clock, starter data-room folders, checklist item statuses, and Legal Hold), powers interactive calculators
// and Markdown artifact generators, and retains backward-compatible Act I helpers.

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
export type TrackVisualState = 'idle' | 'active' | 'complete';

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

export interface StarterFolderLite {
  id: string;
  title: string;
  guidePresent: boolean;
  fileCount: number;
}

export interface ChecklistMatchLite {
  id: string;
  documentId: string;
  where: string;
  href: string | null;
  control: number | null;
  signed: string | null;
}

export interface ChecklistItemLite {
  id: string;
  title: string;
  status: string;
  stage?: string;
  relationship?: string;
  dates?: readonly { date: string; state: string; basis?: string }[];
  matches?: readonly ChecklistMatchLite[];
}

export interface ProposalLite {
  id: string;
  kind: string;
  status: string;
  title: string;
  visual?: boolean;
}

export interface RoomSnapshot {
  entity: EntityDecisionView | null;
  starterInitialized: boolean;
  foldersReady: number;
  totalDocuments: number;
  starterFolders: readonly StarterFolderLite[];
  checklistItems: readonly ChecklistItemLite[];
  pendingProposals: number;
  saveableProposals: readonly ProposalLite[];
  holdActive: boolean | null;
  holdCustodians: number;
}

export interface TrackReadiness {
  trackId: ProcessTrackId;
  pct: number;
  badgeText: string;
  nextAction: string;
  state: TrackVisualState;
  checklistSlice: ChecklistItemLite[];
}

export interface RealReadinessSummary {
  overallPct: number;
  tier: string;
  byTrack: Record<ProcessTrackId, TrackReadiness>;
  folderFileCounts: number[];
}

export type FounderMissionId = 'launch' | 'fundraise' | 'conflict';

export interface FounderMissionDef {
  id: FounderMissionId;
  label: string;
  title: string;
  summary: string;
  tracks: readonly ProcessTrackId[];
  defaultTrack: ProcessTrackId;
}

export const FOUNDER_MISSIONS: readonly FounderMissionDef[] = [
  {
    id: 'launch',
    label: 'Launch & Docs',
    title: 'Launch & Clean Docs',
    summary: 'Lock entity choice, start the 83(b) clock, forge 6 starter folders, and attach signed founder IP proofs.',
    tracks: ['entity-forge', 'dataroom-vault', 'ip-team', 'commercial-ops'],
    defaultTrack: 'entity-forge',
  },
  {
    id: 'fundraise',
    label: 'Raise Capital',
    title: 'Raise Capital Sprint',
    summary: 'Prepare clean folders and IP chain, model SAFE cap dilution, and upload financing proof to 05_Fundraising.',
    tracks: ['dataroom-vault', 'ip-team', 'fundraising-round', 'entity-forge'],
    defaultTrack: 'fundraising-round',
  },
  {
    id: 'conflict',
    label: 'Conflict Shield',
    title: 'Conflict & Legal Hold',
    summary: 'Confirm active legal hold custody, file dispute records, and isolate privileged counsel materials.',
    tracks: ['litigation-shield', 'dataroom-vault', 'commercial-ops'],
    defaultTrack: 'litigation-shield',
  },
];

export const TRACK_DEFAULT_FOLDER: Readonly<Record<ProcessTrackId, string>> = {
  'entity-forge': '01_Formation',
  'dataroom-vault': '01_Formation',
  'ip-team': '03_IP_and_Inventions',
  'commercial-ops': '04_Commercial_and_Hiring',
  'fundraising-round': '05_Fundraising',
  'litigation-shield': '06_Disputes_and_Compliance',
};

export const PROCESS_TRACKS: readonly ProcessTrackDef[] = [
  {
    id: 'entity-forge',
    order: 1,
    act: 'formation',
    title: 'Entity Forge',
    shortTitle: '1. Entity',
    subtitle: 'Set entity form, incorporation date, registered agent, and Section 83(b) filing proof.',
    guideSummary: 'Lock in entity choice and incorporation date first so your Section 83(b) deadline and state checklist synchronize.',
    deepLink: '/entity/',
    deepLinkLabel: 'Compare structures',
    askPrompts: [
      { label: 'Compare LLC vs C corp', question: 'Compare a Delaware C corp, a Colorado PBC, and a Wyoming LLC for this company with statutes.' },
      { label: 'Formation sequence', question: 'Which formation filings and initial consents come before issuing initial founder shares?' },
      { label: '83(b) deadline rules', question: 'How is the 30-calendar-day Section 83(b) postmark deadline counted after restricted stock transfer?' },
    ],
  },
  {
    id: 'dataroom-vault',
    order: 2,
    act: 'formation',
    title: 'Data Room Vault',
    shortTitle: '2. Data Room',
    subtitle: 'Initialize 01_Formation through 06_Disputes_and_Compliance and save approved drafts into control-numbered folders.',
    guideSummary: 'Forge your 6 starter data-room folders once, upload executed PDFs, and move approved AI drafts into permanent folders.',
    deepLink: '/documents/',
    deepLinkLabel: 'Open data room',
    askPrompts: [
      { label: 'Folder layout', question: 'Which core documents belong in each of the 6 starter data-room folders?' },
      { label: 'Missing records', question: 'Based on the current data room and checklist, which gaps should we close next?' },
      { label: 'Pending proposals', question: 'Summarize pending AI draft proposals waiting for review and where each belongs.' },
    ],
  },
  {
    id: 'ip-team',
    order: 3,
    act: 'formation',
    title: 'Team, Equity & IP',
    shortTitle: '3. Team & IP',
    subtitle: 'Verify present-tense PIIAs, equity vesting parameters, and generate a founder equity blueprint.',
    guideSummary: 'Protect code and cap-table hygiene by matching signed PIIAs and saving a working founder equity blueprint.',
    deepLink: '/checklist/',
    deepLinkLabel: 'Open IP checklist',
    askPrompts: [
      { label: 'Audit IP chain', question: 'Which PIIAs, contractor IP transfers, and domain records are present vs missing today?' },
      { label: 'Vesting mechanics', question: 'What standard reverse-vesting terms appear in startup founder stock purchase agreements?' },
      { label: 'Cap table review', question: 'Review stock ledger and option incentive pool items currently tracked in our checklist.' },
    ],
  },
  {
    id: 'commercial-ops',
    order: 4,
    act: 'fundraising',
    title: 'Commercial & Tax Ops',
    shortTitle: '4. Operations',
    subtitle: 'Track EIN, state periodic filings, commercial liability caps, and save customer contract guardrails.',
    guideSummary: 'Separate corporate funds, keep periodic reports current, and document MSA liability cap guardrails before enterprise sales.',
    deepLink: '/template/',
    deepLinkLabel: 'Browse templates',
    askPrompts: [
      { label: 'State compliance', question: 'Which state periodic report dates and foreign qualifications apply to this company?' },
      { label: 'Contract guardrails', question: 'Which liability caps, IP indemnities, and payment terms should we check in customer contracts?' },
      { label: 'Public records check', question: 'Which state filings or public records entries should we check for our company?' },
    ],
  },
  {
    id: 'fundraising-round',
    order: 5,
    act: 'fundraising',
    title: 'Raising Funding',
    shortTitle: '5. Fundraise',
    subtitle: 'Model post-money SAFE dilution caps alongside option pools and save the round memo straight to 05_Fundraising.',
    guideSummary: 'Model post-money dilution accurately, save working scenario notes to 05_Fundraising, and track 15-day Form D rules.',
    deepLink: '/documents/',
    deepLinkLabel: 'Fundraising folder',
    askPrompts: [
      { label: 'SAFE vs priced equity', question: 'Compare post-money SAFE valuation caps, convertible notes, and priced preferred equity.' },
      { label: 'Form D timing', question: 'When does SEC Form D become due after first sale under Regulation D Rule 506(b) or 506(c)?' },
      { label: 'Diligence check', question: 'Compare what our data room holds today against a seed-round diligence checklist.' },
    ],
  },
  {
    id: 'litigation-shield',
    order: 6,
    act: 'litigation',
    title: 'Litigation & Conflict',
    shortTitle: '6. Conflict',
    subtitle: 'Monitor live Legal Hold status, separate privileged materials, and save incident preservation briefs.',
    guideSummary: 'Watch active hold custodians, preserve evidence on demand, and keep privileged counsel materials outside external folders.',
    deepLink: '/hold/',
    deepLinkLabel: 'Legal Hold control',
    askPrompts: [
      { label: 'Hold readiness', question: 'Which custodians are tracked under an active legal hold and what triggers preservation duties?' },
      { label: 'Privilege hygiene', question: 'How does the room keep privileged counsel records separate from investor views?' },
      { label: 'Conflict triage', question: 'List immediate record-preservation and chronology steps after receiving a legal demand.' },
    ],
  },
];

export const PROCESS_QUESTS: readonly ProcessQuestDef[] = [
  { id: 'act1-entity-select', track: 'entity-forge', act: 'formation', title: 'Compare entity structures and record choice', summary: 'Select corporate structure.', xpReward: 100, deepLink: '/entity/', deepLinkLabel: 'Compare entities' },
  { id: 'act1-charter-file', track: 'entity-forge', act: 'formation', title: 'Record incorporation date and agent', summary: 'Track incorporation dates.', xpReward: 150, deepLink: '/checklist/', deepLinkLabel: 'Open checklist' },
  { id: 'act1-founder-stock', track: 'entity-forge', act: 'formation', title: 'Execute founder stock purchase agreements', summary: 'Document share issuances.', xpReward: 125, deepLink: '/checklist/', deepLinkLabel: 'Stock checklist' },
  { id: 'act1-83b-election', track: 'entity-forge', act: 'formation', title: 'Mail Section 83(b) election within 30 days', summary: 'Archive certified receipt.', xpReward: 200, deepLink: '/template/', deepLinkLabel: 'View 83(b) template' },
  { id: 'act2-starter-folders', track: 'dataroom-vault', act: 'formation', title: 'Initialize the 6 starter folders', summary: 'Create 01_Formation..06_Disputes.', xpReward: 125, deepLink: '/documents/', deepLinkLabel: 'View folders' },
  { id: 'act2-upload-charter', track: 'dataroom-vault', act: 'formation', title: 'Store signed formation documents', summary: 'Keep control-numbered PDFs.', xpReward: 125, deepLink: '/documents/', deepLinkLabel: 'Upload documents' },
  { id: 'act2-match-checklist', track: 'dataroom-vault', act: 'formation', title: 'Match uploaded files to checklist items', summary: 'Resolve missing checklist proof.', xpReward: 150, deepLink: '/checklist/', deepLinkLabel: 'Match items' },
  { id: 'act2-save-proposal', track: 'dataroom-vault', act: 'formation', title: 'Save approved AI proposals to folders', summary: 'Archive reviewed drafts.', xpReward: 125, deepLink: '/proposals/', deepLinkLabel: 'Review proposals' },
  { id: 'act1-piia-assign', track: 'ip-team', act: 'formation', title: 'Execute present-tense PIIAs', summary: 'Bind every builder to IP transfer.', xpReward: 150, deepLink: '/checklist/', deepLinkLabel: 'Check IP items' },
  { id: 'act1-domain-repos', track: 'ip-team', act: 'formation', title: 'Consolidate repositories and marks', summary: 'Keep entity ownership clear.', xpReward: 125, deepLink: '/documents/', deepLinkLabel: 'Inspect records' },
  { id: 'act1-board-consent', track: 'ip-team', act: 'formation', title: 'Adopt bylaws and initial board consent', summary: 'Authorize shares before issuance.', xpReward: 125, deepLink: '/checklist/', deepLinkLabel: 'Check governance' },
  { id: 'act1-cap-ledger', track: 'ip-team', act: 'formation', title: 'Initialize stock ledger and option pool', summary: 'Save working equity blueprint.', xpReward: 125, deepLink: '/checklist/', deepLinkLabel: 'Stock ledger' },
  { id: 'act1-ein-bank', track: 'commercial-ops', act: 'fundraising', title: 'Separate corporate banking and EIN', summary: 'Avoid commingling personal funds.', xpReward: 100, deepLink: '/checklist/', deepLinkLabel: 'Banking check' },
  { id: 'act1-foreign-qual', track: 'commercial-ops', act: 'fundraising', title: 'Maintain state qualifications and reports', summary: 'Meet state periodic deadlines.', xpReward: 125, deepLink: '/checks/', deepLinkLabel: 'Public records check' },
  { id: 'ops-commercial-templates', track: 'commercial-ops', act: 'fundraising', title: 'Set NDA and MSA liability guardrails', summary: 'Save commercial playbook.', xpReward: 125, deepLink: '/template/', deepLinkLabel: 'Open templates' },
  { id: 'ops-privacy-insurance', track: 'commercial-ops', act: 'fundraising', title: 'Publish privacy notice and coverage', summary: 'Document policies and insurance.', xpReward: 125, deepLink: '/documents/', deepLinkLabel: 'Commercial folder' },
  { id: 'fund-diligence-audit', track: 'fundraising-round', act: 'fundraising', title: 'Complete pre-financing diligence check', summary: 'Clear formation & IP prerequisites.', xpReward: 150, deepLink: '/checklist/', deepLinkLabel: 'Diligence readiness' },
  { id: 'fund-instrument-model', track: 'fundraising-round', act: 'fundraising', title: 'Model financing caps and pool dilution', summary: 'Save round model in 05_Fundraising.', xpReward: 150, deepLink: '/ask/', deepLinkLabel: 'Open Ask' },
  { id: 'fund-formd-bluesky', track: 'fundraising-round', act: 'fundraising', title: 'Track Form D and state notice deadlines', summary: 'Calendar 15-day post-sale notice.', xpReward: 175, deepLink: '/checklist/', deepLinkLabel: 'Securities items' },
  { id: 'fund-closing-binder', track: 'fundraising-round', act: 'fundraising', title: 'Archive executed closing documents', summary: 'Store signed SAFEs or closing set.', xpReward: 150, deepLink: '/documents/', deepLinkLabel: 'Fundraising folder' },
  { id: 'lit-legal-hold', track: 'litigation-shield', act: 'litigation', title: 'Verify Legal Hold custodian workflow', summary: 'Confirm hold standby or active notices.', xpReward: 150, deepLink: '/hold/', deepLinkLabel: 'Open Legal Hold' },
  { id: 'lit-privilege-sep', track: 'litigation-shield', act: 'litigation', title: 'Audit privilege folder separation', summary: 'Keep external investor grants clean.', xpReward: 150, deepLink: '/documents/', deepLinkLabel: 'Check folders' },
  { id: 'lit-chronology-evidence', track: 'litigation-shield', act: 'litigation', title: 'Save conflict preservation brief', summary: 'Document dispute facts and custodians.', xpReward: 150, deepLink: '/chronology/', deepLinkLabel: 'Open chronology' },
  { id: 'lit-asof-snapshot', track: 'litigation-shield', act: 'litigation', title: 'Review As-Of room history', summary: 'Inspect audit log visibility.', xpReward: 150, deepLink: '/activity/', deepLinkLabel: 'Open activity' },
];

export const JOURNEY_RUNES: readonly ProcessRuneDef[] = [
  { id: 'rune-board-authorization', track: 'entity-forge', title: 'Board consent before share issuance', important: true, rule: 'Stock issued without prior board approval can be void or require statutory ratification before financing.', href: '/entity/', hrefLabel: 'Compare governance rules' },
  { id: 'rune-83b-30days', track: 'entity-forge', title: 'Strict 30-day Section 83(b) window', important: true, rule: '26 U.S.C. section 83(b) requires postmark within 30 calendar days after transfer with no statutory grace period.', href: '/checklist/', hrefLabel: 'Check 83(b) dates' },
  { id: 'rune-control-numbering', track: 'dataroom-vault', title: 'Permanent immutable control numbers', important: true, rule: 'Keeping permanent control numbers on executed PDFs prevents version confusion across financing or dispute reviews.', href: '/documents/', hrefLabel: 'Open documents' },
  { id: 'rune-provenance-approval', track: 'dataroom-vault', title: 'Human review before saving AI drafts', important: true, rule: 'Review and edit drafted proposals with your lawyer before moving them into permanent corporate folders.', href: '/proposals/', hrefLabel: 'Review proposals' },
  { id: 'rune-hereby-assigns', track: 'ip-team', title: 'Present-tense IP transfer ("hereby assigns")', important: true, rule: 'Words saying "agrees to assign" only promise a future transfer; "hereby assigns" conveys present ownership at execution.', href: '/checklist/', hrefLabel: 'Check IP items' },
  { id: 'rune-vesting-cliff', track: 'ip-team', title: '4-year vesting with 1-year cliff', important: true, rule: 'Reverse vesting protects remaining builders if a co-founder departs during the first year.', href: '/checklist/', hrefLabel: 'Check vesting items' },
  { id: 'rune-corporate-shield', track: 'commercial-ops', title: 'Separate corporate banking and entity records', important: true, rule: 'Commingled personal funds or missed periodic reports create veil-piercing arguments in disputes.', href: '/checklist/', hrefLabel: 'Check compliance items' },
  { id: 'rune-liability-cap', track: 'commercial-ops', title: 'Bounded liability cap and IP indemnity', important: true, rule: 'Uncapped consequential damages or unlimited indemnities in customer contracts expose company solvency.', href: '/template/', hrefLabel: 'Review templates' },
  { id: 'rune-formd-15days', track: 'fundraising-round', title: 'SEC Form D 15-day post-sale deadline', important: true, rule: 'Regulation D notice filings on EDGAR are triggered 15 calendar days after the first irrevocable sale.', href: '/checklist/', hrefLabel: 'Check financing dates' },
  { id: 'rune-postmoney-stacking', track: 'fundraising-round', title: 'Post-money SAFE cap stacking dilution', important: true, rule: 'Each post-money SAFE reserves a separate fixed share of post-SAFE ownership, stacking against founders.', href: '/ask/', hrefLabel: 'Model with Ask' },
  { id: 'rune-litigation-hold', track: 'litigation-shield', title: 'Preservation triggers at reasonable anticipation', important: true, rule: 'Once a dispute is reasonably anticipated, failing to pause routine deletion risks court spoliation sanctions.', href: '/hold/', hrefLabel: 'Open Legal Hold' },
  { id: 'rune-privilege-waiver', track: 'litigation-shield', title: 'External sharing waives attorney-client privilege', important: true, rule: 'Placing confidential counsel communications into an investor room can waive privilege protection.', href: '/documents/', hrefLabel: 'Check folder separation' },
];

export const ENTITY_PATH_OPTIONS: readonly EntityOptionDef[] = [
  { id: 'de_ccorp', label: 'Delaware C corp', note: 'Venture standard under 8 Del. C.; annual franchise tax plus home-state qualification.' },
  { id: 'co_pbc', label: 'Colorado PBC / Corp', note: 'Domestic Colorado corporation under C.R.S. Title 7; periodic report in Colorado.' },
  { id: 'wy_llc', label: 'Wyoming LLC', note: 'Pass-through membership structure; check institutional investor and ISO limits.' },
  { id: 'undecided', label: 'Undecided', note: 'Comparing statutory factors before filing charter.' },
];

export const ENTITY_TO_CHECKLIST_TYPE: Readonly<Record<EntityPath, string | null>> = {
  de_ccorp: 'delaware-c-corporation',
  co_pbc: 'colorado-corporation',
  wy_llc: null,
  undecided: null,
};

// Backward-compatible Act I view exports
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

const RANK_TITLES = [
  'Founding Scribe',
  'Charter Architect',
  'Vault Keeper',
  'Guild Operator',
  'Venture Strategist',
  'Citadel Commander',
] as const;

export function parseChecklistTelemetry(payload: unknown): { matched: number; total: number; items: ChecklistItemLite[] } | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as { counts?: { in_place?: unknown }; items?: unknown };
  const inPlace = obj.counts?.in_place;
  if (typeof inPlace !== 'number' || !Array.isArray(obj.items)) return null;
  const items: ChecklistItemLite[] = [];
  for (const raw of obj.items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.status !== 'string') continue;
    const matches: ChecklistMatchLite[] = Array.isArray(item.matches)
      ? item.matches
          .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
          .map((m) => ({
            id: typeof m.id === 'string' ? m.id : '',
            documentId: typeof m.documentId === 'string' ? m.documentId : '',
            where: typeof m.where === 'string' ? m.where : 'Document',
            href: typeof m.href === 'string' ? m.href : null,
            control: typeof m.control === 'number' ? m.control : null,
            signed: typeof m.signed === 'string' ? m.signed : null,
          }))
          .filter((m) => Boolean(m.id) && Boolean(m.documentId))
      : [];
    items.push({
      id: item.id,
      title: typeof item.title === 'string' ? item.title : item.id,
      status: item.status,
      ...(typeof item.stage === 'string' ? { stage: item.stage } : {}),
      ...(typeof item.relationship === 'string' ? { relationship: item.relationship } : {}),
      ...(Array.isArray(item.dates) ? { dates: item.dates as ChecklistItemLite['dates'] } : {}),
      matches,
    });
  }
  return { matched: inPlace, total: obj.items.length, items };
}

export function levelProgress(totalXp: number): { level: number; xpInLevel: number; xpForNext: number; pct: number; rank: string } {
  const safeXp = Math.max(0, Math.floor(totalXp));
  const level = Math.floor(safeXp / ACT_I_XP_PER_LEVEL) + 1;
  const xpInLevel = safeXp % ACT_I_XP_PER_LEVEL;
  const pct = Math.round((xpInLevel / ACT_I_XP_PER_LEVEL) * 100);
  const rank = RANK_TITLES[Math.min(level - 1, RANK_TITLES.length - 1)]!;
  return { level, xpInLevel, xpForNext: ACT_I_XP_PER_LEVEL, pct, rank };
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

function itemsInPrefixes(items: readonly ChecklistItemLite[], prefixes: readonly string[]): ChecklistItemLite[] {
  return items.filter((item) => {
    const dot = item.id.indexOf('.');
    const prefix = dot === -1 ? item.id : item.id.slice(0, dot);
    return prefixes.includes(prefix);
  });
}

function matchedRatio(items: readonly ChecklistItemLite[]): number {
  const active = items.filter((i) => i.status !== 'not_applicable' && i.status !== 'not_yet');
  if (active.length === 0) return 0;
  const done = active.filter((i) => i.status === 'in_place').length;
  return done / active.length;
}

function folderFiles(folders: readonly StarterFolderLite[], id: string): number {
  return folders.find((f) => f.id === id)?.fileCount ?? 0;
}

function readinessTier(overallPct: number): string {
  if (overallPct >= 85) return 'Citadel Ready';
  if (overallPct >= 60) return 'Financing Ready';
  if (overallPct >= 35) return 'Diligence Built';
  if (overallPct >= 15) return 'Incorporated Base';
  return 'Pre-Formation';
}

export function computeRealReadiness(snapshot: RoomSnapshot, activeTrack: ProcessTrackId = 'entity-forge'): RealReadinessSummary {
  const formationSlice = itemsInPrefixes(snapshot.checklistItems, ['formation']);
  const ipTeamSlice = itemsInPrefixes(snapshot.checklistItems, ['founders', 'equity', 'intellectual-property']);
  const opsSlice = itemsInPrefixes(snapshot.checklistItems, ['commercial', 'compliance-and-governance', 'people']);
  const fundSlice = itemsInPrefixes(snapshot.checklistItems, ['financing']);
  const disputeSlice = snapshot.checklistItems.filter((i) => i.relationship === 'disputes-and-regulators');

  // 1. Entity Forge (0..100)
  let entityPct = 0;
  if (snapshot.entity && snapshot.entity.entityPath !== 'undecided') entityPct += 35;
  if (snapshot.entity?.incorporationDate) entityPct += 25;
  if (snapshot.entity?.election83bFiled) entityPct += 25;
  else if (snapshot.entity?.election83bDue) entityPct += 10;
  entityPct += Math.round(matchedRatio(formationSlice) * 15);
  entityPct = Math.min(100, entityPct);

  // 2. Data Room Vault (0..100)
  const folderFilesTotal = snapshot.starterFolders.reduce((sum, f) => sum + f.fileCount, 0);
  const overallMatched = matchedRatio(snapshot.checklistItems);
  const vaultPct = Math.min(
    100,
    Math.round((Math.min(snapshot.foldersReady, 6) / 6) * 50 + (Math.min(folderFilesTotal, 6) / 6) * 30 + overallMatched * 20),
  );

  // 3. Team, Equity & IP (0..100)
  const ipFiles = folderFiles(snapshot.starterFolders, '02_Equity_and_Cap_Table') + folderFiles(snapshot.starterFolders, '03_IP_and_Inventions');
  const ipPct = Math.min(100, Math.round(matchedRatio(ipTeamSlice) * 65 + (Math.min(ipFiles, 3) / 3) * 35));

  // 4. Commercial & Tax Ops (0..100)
  const opsFiles = folderFiles(snapshot.starterFolders, '04_Commercial_and_Hiring');
  const opsPct = Math.min(100, Math.round(matchedRatio(opsSlice) * 65 + (Math.min(opsFiles, 3) / 3) * 35));

  // 5. Raising Funding (0..100)
  const fundFiles = folderFiles(snapshot.starterFolders, '05_Fundraising');
  const entityPrereq = entityPct >= 60 ? 20 : entityPct >= 35 ? 10 : 0;
  const fundPct = Math.min(100, Math.round(entityPrereq + (Math.min(fundFiles, 3) / 3) * 50 + matchedRatio(fundSlice) * 30));

  // 6. Litigation & Conflict (0..100)
  const disputeFolderReady = snapshot.starterFolders.find((f) => f.id === '06_Disputes_and_Compliance')?.guidePresent ? 25 : 0;
  const holdEngaged = snapshot.holdActive === true || snapshot.holdCustodians > 0 ? 25 : 0;
  const disputeFiles = folderFiles(snapshot.starterFolders, '06_Disputes_and_Compliance');
  const litPct = Math.min(
    100,
    disputeFolderReady +
      holdEngaged +
      Math.min(50, Math.round((Math.min(disputeFiles + snapshot.holdCustodians, 2) / 2) * 35 + matchedRatio(disputeSlice) * 15)),
  );

  const stateFor = (id: ProcessTrackId, pct: number): TrackVisualState =>
    pct >= 80 ? 'complete' : id === activeTrack ? 'active' : 'idle';

  const byTrack: Record<ProcessTrackId, TrackReadiness> = {
    'entity-forge': {
      trackId: 'entity-forge',
      pct: entityPct,
      badgeText: `${entityPct}%`,
      nextAction: !snapshot.entity || snapshot.entity.entityPath === 'undecided'
        ? 'Select an entity structure and save Entity Forge.'
        : !snapshot.entity.incorporationDate
          ? 'Record incorporation date to start the 30-day 83(b) clock.'
          : !snapshot.entity.election83bFiled
            ? 'Mail and confirm Section 83(b) filing within 30 days.'
            : 'Entity formation and 83(b) record saved.',
      state: stateFor('entity-forge', entityPct),
      checklistSlice: formationSlice,
    },
    'dataroom-vault': {
      trackId: 'dataroom-vault',
      pct: vaultPct,
      badgeText: `${snapshot.foldersReady}/6`,
      nextAction: snapshot.foldersReady < 6
        ? 'Forge the 6 starter data-room folders in one click.'
        : folderFilesTotal === 0
          ? 'Upload signed files or save a planning blueprint to populate folders.'
          : snapshot.pendingProposals > 0
            ? `Review ${snapshot.pendingProposals} pending AI proposal(s) in Proposals.`
            : 'All 6 starter folders ready and holding room records.',
      state: stateFor('dataroom-vault', vaultPct),
      checklistSlice: [],
    },
    'ip-team': {
      trackId: 'ip-team',
      pct: ipPct,
      badgeText: `${ipPct}%`,
      nextAction: ipFiles === 0
        ? 'Save a Founder Equity Blueprint to 02_Equity_and_Cap_Table and match signed PIIAs.'
        : 'Match any missing IP assignment or stock ledger items on Checklist.',
      state: stateFor('ip-team', ipPct),
      checklistSlice: ipTeamSlice,
    },
    'commercial-ops': {
      trackId: 'commercial-ops',
      pct: opsPct,
      badgeText: `${opsPct}%`,
      nextAction: opsFiles === 0
        ? 'Generate and save your Commercial Guardrails Playbook to 04_Commercial_and_Hiring.'
        : 'Review periodic report dates and commercial contract items on Checklist.',
      state: stateFor('commercial-ops', opsPct),
      checklistSlice: opsSlice,
    },
    'fundraising-round': {
      trackId: 'fundraising-round',
      pct: fundPct,
      badgeText: `${fundPct}%`,
      nextAction: fundFiles === 0
        ? 'Model SAFE/pool dilution parameters and save the round memo to 05_Fundraising.'
        : 'Confirm SEC Form D 15-day timing rules and investor diligence proofs.',
      state: stateFor('fundraising-round', fundPct),
      checklistSlice: fundSlice,
    },
    'litigation-shield': {
      trackId: 'litigation-shield',
      pct: litPct,
      badgeText: snapshot.holdActive ? 'HOLD ON' : `${litPct}%`,
      nextAction: snapshot.holdActive
        ? `Active Legal Hold (${snapshot.holdCustodians} custodian rows): track acknowledgments in /hold/.`
        : 'Legal Hold stands ready. Document dispute triage briefs in 06_Disputes_and_Compliance.',
      state: stateFor('litigation-shield', litPct),
      checklistSlice: disputeSlice,
    },
  };

  const overallPct = Math.round((entityPct + vaultPct + ipPct + opsPct + fundPct + litPct) / 6);
  return {
    overallPct,
    tier: readinessTier(overallPct),
    byTrack,
    folderFileCounts: snapshot.starterFolders.map((f) => f.fileCount),
  };
}

export function guideSpeechFor(
  trackId: ProcessTrackId,
  guideName: string,
  readiness: RealReadinessSummary,
  snapshot: RoomSnapshot,
): string {
  const tr = readiness.byTrack[trackId];
  if (trackId === 'entity-forge' && snapshot.entity?.emberStatus === 'urgent' && snapshot.entity.daysLeft !== null) {
    return `${guideName}: ${snapshot.entity.daysLeft} days remain on your Section 83(b) window (due ${snapshot.entity.election83bDue}). Mail early with certified receipt.`;
  }
  if (trackId === 'entity-forge' && snapshot.entity?.emberStatus === 'overdue') {
    return `${guideName}: The 30-day 83(b) window from that date passed. Consult a licensed tax professional promptly.`;
  }
  return `${guideName} (${tr.badgeText}): ${tr.nextAction}`;
}

export interface SafeModelInput {
  raiseUsd: number;
  capUsd: number;
  optionPoolPct: number;
  instrument: 'post_money_safe' | 'pre_money_safe' | 'priced_equity';
}

export interface SafeModelOutput {
  raiseUsd: number;
  capUsd: number;
  optionPoolPct: number;
  investorPct: number;
  foundersPct: number;
  impliedPostMoney: number;
  summaryMarkdown: string;
}

export function calculateSafeModel(input: SafeModelInput): SafeModelOutput {
  const raiseUsd = Math.max(10_000, Math.min(100_000_000, Math.round(input.raiseUsd)));
  const capUsd = Math.max(100_000, Math.min(1_000_000_000, Math.round(input.capUsd)));
  const optionPoolPct = Math.max(0, Math.min(40, Number(input.optionPoolPct.toFixed(1))));

  const rawInv =
    input.instrument === 'pre_money_safe'
      ? (raiseUsd / (capUsd + raiseUsd)) * 100
      : (raiseUsd / capUsd) * 100;
  const investorPct = Number(Math.min(95, rawInv).toFixed(2));
  const foundersPct = Number(Math.max(0, 100 - investorPct - optionPoolPct).toFixed(2));
  const impliedPostMoney = input.instrument === 'pre_money_safe' ? capUsd + raiseUsd : capUsd;

  const instrumentLabel =
    input.instrument === 'post_money_safe'
      ? 'Post-Money Valuation Cap SAFE'
      : input.instrument === 'pre_money_safe'
        ? 'Pre-Money Valuation Cap SAFE'
        : 'Priced Seed Equity (Pro Forma)';

  const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;
  const summaryMarkdown = [
    `## Financing Parameters (${instrumentLabel})`,
    '',
    `- **Target raise:** ${fmt(raiseUsd)}`,
    `- **Valuation cap / valuation:** ${fmt(capUsd)}`,
    `- **Post-round option pool target:** ${optionPoolPct}%`,
    `- **Implied investor conversion slice:** ${investorPct}%`,
    `- **Remaining founder / existing common slice:** ${foundersPct}%`,
    `- **Implied conversion post-money basis:** ${fmt(impliedPostMoney)}`,
    '',
    '## Statutory & Filing Reminders',
    '',
    '- Confirm accredited investor status before closing under Regulation D Rule 506(b) or 506(c).',
    '- Calendar SEC Form D on EDGAR within 15 calendar days after first irrevocable sale, alongside state notice filings.',
    '- Track side letters and MFN clauses in one table so later SAFEs do not unintentionally reset earlier caps.',
  ].join('\n');

  return { raiseUsd, capUsd, optionPoolPct, investorPct, foundersPct, impliedPostMoney, summaryMarkdown };
}

export function buildEquityBlueprint(input: {
  founderCount: number;
  vestingYears: number;
  cliffMonths: number;
  optionPoolPct: number;
  allPiiaSigned: boolean;
}): string {
  const founders = Math.max(1, Math.min(10, Math.round(input.founderCount)));
  const years = Math.max(1, Math.min(6, Math.round(input.vestingYears)));
  const cliff = Math.max(0, Math.min(24, Math.round(input.cliffMonths)));
  const pool = Math.max(0, Math.min(35, Number(input.optionPoolPct.toFixed(1))));
  const piiaText = input.allPiiaSigned
    ? 'Confirmed signed with present-tense assignment ("hereby assigns")'
    : 'Action open: collect signed present-tense PIIA from every founder and contributor';

  return [
    '## Founder Equity & IP Allocation Record',
    '',
    `- **Founders included:** ${founders}`,
    `- **Reverse vesting term:** ${years} years monthly, ${cliff}-month initial cliff`,
    `- **Reserved employee option pool:** ${pool}%`,
    `- **Invention assignment (PIIA) status:** ${piiaText}`,
    '',
    '## Governance Checks Before Share Issuance',
    '',
    '1. Adopt corporate bylaws and initial written consent of directors before executing founder stock purchase agreements.',
    '2. Record fair market value par consideration paid by check or traceable transfer.',
    '3. Postmark Section 83(b) elections within 30 calendar days after stock transfer date and archive certified mail receipts.',
  ].join('\n');
}

export function buildCommercialPlaybook(input: {
  governingState: string;
  liabilityMonths: number;
  paymentDays: number;
}): string {
  const state = input.governingState.trim().slice(0, 60) || 'Delaware';
  const months = Math.max(1, Math.min(60, Math.round(input.liabilityMonths)));
  const days = Math.max(0, Math.min(120, Math.round(input.paymentDays)));

  return [
    '## Commercial & Contract Risk Guardrails',
    '',
    `- **Preferred governing law & venue:** ${state}`,
    `- **Standard direct liability cap:** ${months} months of fees paid`,
    `- **Invoice payment terms:** Net ${days} days`,
    '',
    '## Operational Boundaries',
    '',
    '- Exclude consequential and indirect damages bilaterally in customer MSAs.',
    '- Keep mutual confidentiality agreements current before sharing product source or customer pricing.',
    '- Maintain separate corporate bank accounts and up-to-date foreign qualification registrations.',
  ].join('\n');
}

export function buildConflictBrief(input: {
  matterLabel: string;
  counterparty: string;
  custodians: string;
  notes: string;
}): string {
  const matter = input.matterLabel.trim().slice(0, 120) || 'Untitled dispute triage';
  const party = input.counterparty.trim().slice(0, 120) || 'Unspecified counterparty';
  const cust = input.custodians.trim().slice(0, 500) || 'Pending custodian roster';
  const summary = input.notes.trim().slice(0, 4000) || 'Initial preservation assessment recorded.';

  return [
    `## Conflict & Preservation Record: ${matter}`,
    '',
    `- **Counterparty / Notice source:** ${party}`,
    `- **Custodians to preserve:** ${cust}`,
    '',
    '## Factual Summary & Immediate Steps',
    '',
    summary,
    '',
    '## Preservation Checklist',
    '',
    '1. Open Legal Hold in `/hold/` and suspend auto-deletion across email, chat, and code repositories for listed custodians.',
    '2. Keep counsel analysis inside privileged folders separated from external investor rooms.',
    '3. Log key communications and dates on `/chronology/` with permanent control numbers.',
  ].join('\n');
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

export type MissionActionKind = 'focus-station' | 'forge-folders' | 'upload-doc' | 'open-hold';

export interface MissionProgressSummary {
  mission: FounderMissionDef;
  pct: number;
  nextTrackId: ProcessTrackId;
  nextActionLabel: string;
  nextActionKind: MissionActionKind;
}

export function computeMissionProgress(
  missionId: FounderMissionId,
  readiness: RealReadinessSummary,
  snapshot: RoomSnapshot,
): MissionProgressSummary {
  const mission = FOUNDER_MISSIONS.find((m) => m.id === missionId) ?? FOUNDER_MISSIONS[0]!;
  const sum = mission.tracks.reduce((acc, tid) => acc + readiness.byTrack[tid].pct, 0);
  const pct = mission.tracks.length > 0 ? Math.round(sum / mission.tracks.length) : 0;
  const nextTrackId = mission.tracks.find((tid) => readiness.byTrack[tid].pct < 80) ?? mission.defaultTrack;
  const openItems = readiness.byTrack[nextTrackId].checklistSlice.filter(
    (item) => item.status === 'missing' || item.status === 'if_applies' || item.status === 'check',
  );

  let nextActionLabel = 'Go to next step';
  let nextActionKind: MissionActionKind = 'focus-station';
  if (nextTrackId === 'dataroom-vault' && snapshot.foldersReady < 6) {
    nextActionLabel = 'Forge 6 folders';
    nextActionKind = 'forge-folders';
  } else if (nextTrackId === 'litigation-shield' && snapshot.holdActive !== true) {
    nextActionLabel = 'Open Legal Hold';
    nextActionKind = 'open-hold';
  } else if (openItems.length > 0) {
    nextActionLabel = 'Upload proof';
    nextActionKind = 'upload-doc';
  }

  return { mission, pct, nextTrackId, nextActionLabel, nextActionKind };
}
