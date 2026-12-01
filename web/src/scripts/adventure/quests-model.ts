// SPDX-License-Identifier: Apache-2.0
// Pure Act I (Formation) campaign catalog, 5-region map, Fight-Deciding Clause Runes, and 83(b) Ember Clock helpers.
// Wired to GET /api/quests, POST /api/quests/:id/progress, and PUT /api/quests/entity (worker/routes/quests.ts).

export const ACT_I_XP_PER_LEVEL = 250;

export type ActIRegionId =
  | 'entity-forge'
  | 'equity-83b'
  | 'ip-assignment'
  | 'governance-cap'
  | 'filings-compliance';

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

export interface EntityOptionDef {
  id: EntityPath;
  label: string;
  note: string;
}

export const ACT_I_REGIONS: readonly ActIRegionDef[] = [
  {
    id: 'entity-forge',
    order: 1,
    title: 'Entity Forge',
    subtitle: 'Jurisdiction, corporate form, and registered agent',
    deepLink: '/entity/',
    deepLinkLabel: 'Open Entity choice',
  },
  {
    id: 'equity-83b',
    order: 2,
    title: 'Founder Stock & 83(b)',
    subtitle: 'Vesting schedules and the 30-day IRS election clock',
    deepLink: '/checklist/',
    deepLinkLabel: 'Open checklist',
  },
  {
    id: 'ip-assignment',
    order: 3,
    title: 'IP & Inventions',
    subtitle: 'Present-tense assignment of prior code and assets',
    deepLink: '/checklist/',
    deepLinkLabel: 'Open checklist',
  },
  {
    id: 'governance-cap',
    order: 4,
    title: 'Governance & Cap Table',
    subtitle: 'Bylaws, organizational consents, and stock ledger',
    deepLink: '/checklist/',
    deepLinkLabel: 'Open checklist',
  },
  {
    id: 'filings-compliance',
    order: 5,
    title: 'EIN & Qualification',
    subtitle: 'Tax ID, bank separation, and state registrations',
    deepLink: '/checklist/',
    deepLinkLabel: 'Open checklist',
  },
];

export const ACT_I_QUESTS: readonly ActIQuestDef[] = [
  {
    id: 'act1-entity-select',
    region: 'entity-forge',
    title: 'Compare entity structures and record choice',
    summary: 'Review statutory differences across LLC, PBC, and C corp options before filing.',
    xpReward: 100,
    deepLink: '/entity/',
    deepLinkLabel: 'Compare entities',
  },
  {
    id: 'act1-charter-file',
    region: 'entity-forge',
    title: 'File formation charter and appoint registered agent',
    summary: 'Record incorporation date and registered agent so downstream clocks calculate accurately.',
    xpReward: 150,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
  {
    id: 'act1-founder-stock',
    region: 'equity-83b',
    title: 'Execute founder stock purchase agreements',
    summary: 'Document par-value consideration, reverse vesting, and repurchase triggers.',
    xpReward: 125,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
  {
    id: 'act1-83b-election',
    region: 'equity-83b',
    title: 'Mail Section 83(b) election and retain proof',
    summary: 'Complete signed mailing within 30 calendar days of restricted stock transfer and store receipts.',
    xpReward: 200,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
  {
    id: 'act1-piia-assign',
    region: 'ip-assignment',
    title: 'Execute proprietary information and invention assignments',
    summary: 'Ensure every founder and contributor executes a present-tense IP assignment to the entity.',
    xpReward: 125,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
  {
    id: 'act1-domain-repos',
    region: 'ip-assignment',
    title: 'Consolidate code repositories, domains, and marks',
    summary: 'Verify entity ownership of primary source repositories, domains, and brand assets.',
    xpReward: 100,
    deepLink: '/documents/',
    deepLinkLabel: 'Room documents',
  },
  {
    id: 'act1-board-consent',
    region: 'governance-cap',
    title: 'Adopt bylaws and initial organizational board consent',
    summary: 'Approve officer appointments, banking resolutions, and share authorizations before issuance.',
    xpReward: 125,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
  {
    id: 'act1-cap-ledger',
    region: 'governance-cap',
    title: 'Initialize stock ledger and equity incentive pool',
    summary: 'Track issued shares, vesting start dates, and reserved option shares in one ledger.',
    xpReward: 100,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
  {
    id: 'act1-ein-bank',
    region: 'filings-compliance',
    title: 'Obtain federal EIN and open corporate bank account',
    summary: 'Keep corporate funds strictly separate from founder personal accounts from day one.',
    xpReward: 100,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
  {
    id: 'act1-foreign-qual',
    region: 'filings-compliance',
    title: 'Check foreign qualification and state periodic reports',
    summary: 'File authority to transact business in states where founders or offices operate.',
    xpReward: 125,
    deepLink: '/checklist/',
    deepLinkLabel: 'Checklist item',
  },
];

export const FIGHT_DECIDING_RUNES: readonly ClauseRuneDef[] = [
  {
    id: 'rune-vesting-cliff',
    region: 'equity-83b',
    title: '4-year vesting with 1-year cliff',
    important: true,
    rule: 'Without reverse vesting, a co-founder who departs early can retain full ownership while remaining founders build the company.',
    href: '/checklist/',
    hrefLabel: 'Check vesting items',
  },
  {
    id: 'rune-83b-30days',
    region: 'equity-83b',
    title: 'Strict 30-day Section 83(b) window',
    important: true,
    rule: '26 U.S.C. section 83(b) requires postmark within 30 calendar days after transfer; late filings are rejected with no statutory grace period.',
    href: '/checklist/',
    hrefLabel: 'Check 83(b) dates',
  },
  {
    id: 'rune-hereby-assigns',
    region: 'ip-assignment',
    title: 'Present-tense IP transfer ("hereby assigns")',
    important: true,
    rule: 'Contract phrases saying "agrees to assign" only promise a future transfer; "hereby assigns" conveys title at execution.',
    href: '/checklist/',
    hrefLabel: 'Check IP items',
  },
  {
    id: 'rune-board-authorization',
    region: 'governance-cap',
    title: 'Board consent before share issuance',
    important: true,
    rule: 'Under corporate statutes, stock issued without prior board approval can be void or require costly ratification before financing.',
    href: '/entity/',
    hrefLabel: 'Compare governance rules',
  },
  {
    id: 'rune-corporate-shield',
    region: 'filings-compliance',
    title: 'Separate corporate banking and entity records',
    important: true,
    rule: 'Commingled personal funds or missing annual reports create veil-piercing arguments in commercial disputes.',
    href: '/checklist/',
    hrefLabel: 'Check compliance items',
  },
];

export const ENTITY_PATH_OPTIONS: readonly EntityOptionDef[] = [
  { id: 'de_ccorp', label: 'Delaware C corp', note: 'Standard venture structure under 8 Del. C.; annual franchise tax plus home-state qualification.' },
  { id: 'co_pbc', label: 'Colorado PBC / Corp', note: 'Colorado domestic corporation under C.R.S. Title 7; periodic report in Colorado.' },
  { id: 'wy_llc', label: 'Wyoming LLC', note: 'Pass-through membership structure; check institutional investor and ISO constraints.' },
  { id: 'undecided', label: 'Undecided', note: 'Evaluating statutory factors before filing formation charter.' },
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

export function levelProgress(totalXp: number): { level: number; xpInLevel: number; xpForNext: number; pct: number } {
  const safeXp = Math.max(0, Math.floor(totalXp));
  const level = Math.floor(safeXp / ACT_I_XP_PER_LEVEL) + 1;
  const xpInLevel = safeXp % ACT_I_XP_PER_LEVEL;
  const pct = Math.round((xpInLevel / ACT_I_XP_PER_LEVEL) * 100);
  return { level, xpInLevel, xpForNext: ACT_I_XP_PER_LEVEL, pct };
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
      detail: 'Keep the signed election, certified mail receipt, and company copy in your formation folder.',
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
