// SPDX-License-Identifier: Apache-2.0
// Pure Ocarina-style RPG domain layer for the Living 3D War Room (/adventure/):
// - Maps real D1/R2 company readiness into Shield Hearts, Statutory Clock Elixir, and Experience points
// - Models 6 Shadow Threat bosses (with Weak Point real actions and Bait Trap warnings) + 6 Table Relics
// - Runs live 4-meter Diligence Chest readiness scoring, 3-note War-Horn macros, and Hookshot proof routing
// Keeps zero DOM/Three.js dependencies so Node unit tests verify every rule without external packages.
import {
  TRACK_DEFAULT_FOLDER,
  type ChecklistItemLite,
  type ProcessTrackId,
  type RealReadinessSummary,
  type RoomSnapshot,
} from './quests-model.ts';

export const SHIELD_MAX = 5;

export type BossMoveActionKind =
  | 'focus-entity'
  | 'forge-folders'
  | 'upload-proof'
  | 'save-artifact'
  | 'open-hold'
  | 'bait-trap';

export interface BossMoveDef {
  id: string;
  label: string;
  hpDelta: number;
  heartDelta: number;
  trap: boolean;
  actionKind: BossMoveActionKind;
  feedback: string;
}

export interface RiskBossDef {
  trackId: ProcessTrackId;
  name: string;
  summary: string;
  relicTitle: string;
  moves: readonly [BossMoveDef, BossMoveDef, BossMoveDef];
}

export interface BossEncounterView {
  trackId: ProcessTrackId;
  name: string;
  summary: string;
  relicTitle: string;
  hp: number;
  defeated: boolean;
  moves: readonly [BossMoveDef, BossMoveDef, BossMoveDef];
}

export interface RelicDef {
  trackId: ProcessTrackId;
  title: string;
  unlocked: boolean;
}

export interface HeroVitals {
  shieldHearts: number;
  maxHearts: number;
  elixirLabel: string;
  elixirUrgent: boolean;
  xp: number;
  defeatedTracks: ProcessTrackId[];
  relics: RelicDef[];
}

export interface DiligenceMeter {
  label: string;
  trackId: ProcessTrackId;
  pct: number;
}

export interface DiligenceChestReport {
  score: number;
  verdict: 'ready' | 'tighten' | 'danger';
  headline: string;
  weakestTrackId: ProcessTrackId;
  meters: readonly DiligenceMeter[];
}

export type WarHornNoteId = 'C4' | 'D4' | 'E4' | 'G4' | 'A4';
export type WarHornChordId = 'song-founding' | 'song-vaults' | 'song-shielding';

export interface WarHornNoteDef {
  id: WarHornNoteId;
  label: string;
  freqHz: number;
}

export interface WarHornChordDef {
  id: WarHornChordId;
  notes: readonly [WarHornNoteId, WarHornNoteId, WarHornNoteId];
  title: string;
  summary: string;
  targetTrack: ProcessTrackId;
}

export interface HookshotSuggestion {
  trackId: ProcessTrackId;
  folder: string;
  suggestedItemId: string | null;
  reason: string;
}

export interface OutcomeLedgerEntry {
  kind: 'relic' | 'event';
  title: string;
  detail: string;
  unlocked: boolean;
}

export interface OutcomeLedgerState {
  unlockedCount: number;
  totalRelics: number;
  summaryText: string;
  entries: OutcomeLedgerEntry[];
}

export const BOSS_CATALOG: Readonly<Record<ProcessTrackId, RiskBossDef>> = {
  'entity-forge': {
    trackId: 'entity-forge',
    name: 'Uncorporated Chaos',
    summary: 'Personal liability and missed Section 83(b) deadlines linger until entity choices and charter dates lock.',
    relicTitle: 'Golden Charter Seal',
    moves: [
      {
        id: 'weak-entity',
        label: 'Record entity and 83(b) date (-65 HP)',
        hpDelta: -65,
        heartDelta: 0,
        trap: false,
        actionKind: 'focus-entity',
        feedback: 'Direct hit. Lock your structure and incorporation date in Entity Forge to start the 30-day clock.',
      },
      {
        id: 'counter-charter',
        label: 'Upload signed charter (-35 HP)',
        hpDelta: -35,
        heartDelta: 0,
        trap: false,
        actionKind: 'upload-proof',
        feedback: 'Solid counter. File the stamped certificate into 01_Formation and link the formation checklist item.',
      },
      {
        id: 'trap-83b',
        label: 'Wait past 30 days on 83(b) (-10 HP, -1 Shield Trap)',
        hpDelta: -10,
        heartDelta: -1,
        trap: true,
        actionKind: 'bait-trap',
        feedback: 'Bait trap: Missing the 30-day Section 83(b) postmark window triggers ordinary income taxes on vesting.',
      },
    ],
  },
  'dataroom-vault': {
    trackId: 'dataroom-vault',
    name: 'Empty Vault Wraith',
    summary: 'Unorganized documents slow diligence reviews and hide missing statutory records.',
    relicTitle: 'Obsidian Vault Chest',
    moves: [
      {
        id: 'weak-folders',
        label: 'Forge 6 starter folders (-65 HP)',
        hpDelta: -65,
        heartDelta: 0,
        trap: false,
        actionKind: 'forge-folders',
        feedback: 'Weak point struck. Forging 01_Formation through 06_Disputes_and_Compliance anchors every record.',
      },
      {
        id: 'counter-upload',
        label: 'Upload proof file into room (-35 HP)',
        hpDelta: -35,
        heartDelta: 0,
        trap: false,
        actionKind: 'upload-proof',
        feedback: 'Clean strike. Every indexed PDF assigns a permanent control number for clean provenance.',
      },
      {
        id: 'trap-inbox',
        label: 'Keep signed PDFs in personal inbox (-10 HP, -1 Shield Trap)',
        hpDelta: -10,
        heartDelta: -1,
        trap: true,
        actionKind: 'bait-trap',
        feedback: 'Bait trap: Scattered files without control sequences stall financing closes and lose chain of custody.',
      },
    ],
  },
  'ip-team': {
    trackId: 'ip-team',
    name: 'Phantom IP Claim',
    summary: 'Unassigned founder or contractor code threatens clean corporate title during investor diligence.',
    relicTitle: 'Invention Star-Blade',
    moves: [
      {
        id: 'weak-piia',
        label: 'Upload signed PIIA proof (-65 HP)',
        hpDelta: -65,
        heartDelta: 0,
        trap: false,
        actionKind: 'upload-proof',
        feedback: 'Weak point struck. Match present-tense invention assignments ("hereby assigns") inside 03_IP_and_Inventions.',
      },
      {
        id: 'counter-equity',
        label: 'Save Equity and IP blueprint (-35 HP)',
        hpDelta: -35,
        heartDelta: 0,
        trap: false,
        actionKind: 'save-artifact',
        feedback: 'Good defense. Archiving vesting, option pool, and assignment status locks the 02_Equity_and_Cap_Table record.',
      },
      {
        id: 'trap-no-piia',
        label: 'Ship code without present-tense IP assignment (-10 HP, -1 Shield Trap)',
        hpDelta: -10,
        heartDelta: -1,
        trap: true,
        actionKind: 'bait-trap',
        feedback: 'Bait trap: Investors flag missing present-tense IP grants as a blocking diligence defect.',
      },
    ],
  },
  'commercial-ops': {
    trackId: 'commercial-ops',
    name: 'Liability Troll',
    summary: 'Uncapped customer indemnities and loose payment clauses expose operating runway.',
    relicTitle: 'Merchant Ledger',
    moves: [
      {
        id: 'weak-playbook',
        label: 'Save commercial guardrails playbook (-65 HP)',
        hpDelta: -65,
        heartDelta: 0,
        trap: false,
        actionKind: 'save-artifact',
        feedback: 'Weak point struck. Written liability caps and governing law boundaries belong in 04_Commercial_and_Hiring.',
      },
      {
        id: 'counter-msa',
        label: 'Upload signed customer MSA (-35 HP)',
        hpDelta: -35,
        heartDelta: 0,
        trap: false,
        actionKind: 'upload-proof',
        feedback: 'Strong block. Centralizing countersigned MSAs keeps renewals and risk terms inspectable.',
      },
      {
        id: 'trap-indemnity',
        label: 'Accept unlimited customer indemnity (-10 HP, -1 Shield Trap)',
        hpDelta: -10,
        heartDelta: -1,
        trap: true,
        actionKind: 'bait-trap',
        feedback: 'Bait trap: Uncapped consequential damages can wipe out seed capital in a single vendor dispute.',
      },
    ],
  },
  'fundraising-round': {
    trackId: 'fundraising-round',
    name: 'Dilution Kraken',
    summary: 'Untracked SAFEs, side letters, and missed Form D windows create hidden founder dilution.',
    relicTitle: 'Valuation Crown',
    moves: [
      {
        id: 'weak-safe',
        label: 'Model cap and save SAFE memo (-65 HP)',
        hpDelta: -65,
        heartDelta: 0,
        trap: false,
        actionKind: 'save-artifact',
        feedback: 'Weak point struck. Running pro forma math before signing keeps dilution transparent in 05_Fundraising.',
      },
      {
        id: 'counter-formd',
        label: 'Upload executed SAFE or Form D (-35 HP)',
        hpDelta: -35,
        heartDelta: 0,
        trap: false,
        actionKind: 'upload-proof',
        feedback: 'Solid strike. Executed instruments and EDGAR Form D notices protect exemption compliance.',
      },
      {
        id: 'trap-sideletter',
        label: 'Sign uncapped side letters without tracking (-10 HP, -1 Shield Trap)',
        hpDelta: -10,
        heartDelta: -1,
        trap: true,
        actionKind: 'bait-trap',
        feedback: 'Bait trap: Stacked MFN clauses and untracked discounts trigger surprise repricing at equity close.',
      },
    ],
  },
  'litigation-shield': {
    trackId: 'litigation-shield',
    name: 'Spoliation Golem',
    summary: 'Deleting dispute threads or mixing privileged advice risks sanctions and privilege waiver.',
    relicTitle: 'Aegis Shield Dome',
    moves: [
      {
        id: 'weak-hold',
        label: 'Open Legal Hold and custodian notice (-65 HP)',
        hpDelta: -65,
        heartDelta: 0,
        trap: false,
        actionKind: 'open-hold',
        feedback: 'Weak point struck. Activating Legal Hold preserves auto-expiring chat, email, and repository logs.',
      },
      {
        id: 'counter-brief',
        label: 'Save conflict preservation brief (-35 HP)',
        hpDelta: -35,
        heartDelta: 0,
        trap: false,
        actionKind: 'save-artifact',
        feedback: 'Clean ward. Recording timeline facts and custodians keeps privilege boundaries intact.',
      },
      {
        id: 'trap-purge',
        label: 'Delete old threads after dispute notice (-10 HP, -1 Shield Trap)',
        hpDelta: -10,
        heartDelta: -1,
        trap: true,
        actionKind: 'bait-trap',
        feedback: 'Bait trap: Deleting records once a dispute is reasonably anticipated invites court spoliation sanctions.',
      },
    ],
  },
};

const TRACK_ORDER: readonly ProcessTrackId[] = [
  'entity-forge',
  'dataroom-vault',
  'ip-team',
  'commercial-ops',
  'fundraising-round',
  'litigation-shield',
];

export const WAR_HORN_NOTES: readonly WarHornNoteDef[] = [
  { id: 'C4', label: 'C Up', freqHz: 523.25 },
  { id: 'D4', label: 'D Right', freqHz: 587.33 },
  { id: 'E4', label: 'E Left', freqHz: 659.25 },
  { id: 'G4', label: 'G Down', freqHz: 783.99 },
  { id: 'A4', label: 'A Crown', freqHz: 880.0 },
];

export const WAR_HORN_CHORDS: readonly WarHornChordDef[] = [
  {
    id: 'song-founding',
    notes: ['C4', 'E4', 'G4'],
    title: 'Song of Founding',
    summary: 'Focus Entity Forge to lock structure and start the 30-day Section 83(b) timer.',
    targetTrack: 'entity-forge',
  },
  {
    id: 'song-vaults',
    notes: ['D4', 'G4', 'A4'],
    title: 'Song of Vaults',
    summary: 'Forge all 6 starter folders across R2 and D1 with numbered provenance.',
    targetTrack: 'dataroom-vault',
  },
  {
    id: 'song-shielding',
    notes: ['E4', 'G4', 'A4'],
    title: 'Song of Shielding',
    summary: 'Focus Litigation Shield and inspect Legal Hold custodian preservation.',
    targetTrack: 'litigation-shield',
  },
];

/** Returns true when a station's real D1/R2 readiness clears its Shadow Threat boss. */
export function isBossDefeated(trackId: ProcessTrackId, readiness: RealReadinessSummary, snapshot: RoomSnapshot): boolean {
  if (trackId === 'dataroom-vault') return snapshot.foldersReady >= 6;
  return readiness.byTrack[trackId].pct >= 70;
}

/** Computes Shield Hearts, Statutory Clock Elixir label, XP, and unlocked Table Relics from live room state. */
export function computeHeroVitals(
  readiness: RealReadinessSummary,
  snapshot: RoomSnapshot,
  trapPenalties = 0,
): HeroVitals {
  const defeatedTracks = TRACK_ORDER.filter((tid) => isBossDefeated(tid, readiness, snapshot));
  const relics: RelicDef[] = TRACK_ORDER.map((tid) => ({
    trackId: tid,
    title: BOSS_CATALOG[tid].relicTitle,
    unlocked: defeatedTracks.includes(tid),
  }));

  const overduePenalty = snapshot.entity?.emberStatus === 'overdue' ? 1 : 0;
  const shieldHearts = Math.max(0, Math.min(SHIELD_MAX, SHIELD_MAX - overduePenalty - Math.max(0, Math.round(trapPenalties))));

  const entity = snapshot.entity;
  let elixirLabel = 'Set 83(b) Date';
  let elixirUrgent = false;
  if (entity?.election83bFiled) {
    elixirLabel = '83(b) Filed';
  } else if (entity?.emberStatus === 'overdue') {
    elixirLabel = '83(b) Overdue';
    elixirUrgent = true;
  } else if (typeof entity?.daysLeft === 'number') {
    elixirLabel = `83(b) ${entity.daysLeft}d`;
    elixirUrgent = entity.daysLeft <= 10;
  }

  return {
    shieldHearts,
    maxHearts: SHIELD_MAX,
    elixirLabel,
    elixirUrgent,
    xp: readiness.overallPct * 5 + defeatedTracks.length * 40,
    defeatedTracks,
    relics,
  };
}

/** Builds the active Shadow Threat boss encounter for the selected War Room station. */
export function buildBossEncounter(
  trackId: ProcessTrackId,
  readiness: RealReadinessSummary,
  snapshot: RoomSnapshot,
): BossEncounterView {
  const spec = BOSS_CATALOG[trackId];
  const defeated = isBossDefeated(trackId, readiness, snapshot);
  const hp = defeated ? 0 : Math.max(10, 100 - readiness.byTrack[trackId].pct);
  return {
    trackId,
    name: spec.name,
    summary: spec.summary,
    relicTitle: spec.relicTitle,
    hp,
    defeated,
    moves: spec.moves,
  };
}

/** Evaluates 4 diligence meters across live D1/R2 room metrics to power the Diligence Chest modal. */
export function computeDiligenceChest(readiness: RealReadinessSummary, snapshot: RoomSnapshot): DiligenceChestReport {
  const vaultPlusFund = Math.round((readiness.byTrack['dataroom-vault'].pct + readiness.byTrack['fundraising-round'].pct) / 2);
  const meters: DiligenceMeter[] = [
    { label: 'Formation & 83(b)', trackId: 'entity-forge', pct: readiness.byTrack['entity-forge'].pct },
    { label: 'IP & Team Chain', trackId: 'ip-team', pct: readiness.byTrack['ip-team'].pct },
    { label: 'Data Room & SAFE', trackId: 'fundraising-round', pct: vaultPlusFund },
    { label: 'Litigation Shield', trackId: 'litigation-shield', pct: readiness.byTrack['litigation-shield'].pct },
  ];

  const score = Math.round(meters.reduce((sum, m) => sum + m.pct, 0) / meters.length);
  const weakestTrackId = TRACK_ORDER.reduce((lowest, tid) =>
    readiness.byTrack[tid].pct < readiness.byTrack[lowest].pct ? tid : lowest,
  'entity-forge' as ProcessTrackId);

  const verdict: DiligenceChestReport['verdict'] = score >= 75 ? 'ready' : score >= 35 ? 'tighten' : 'danger';
  const headline =
    verdict === 'ready'
      ? `Diligence Chest unlocked (${score}%): core records hold across stations.`
      : verdict === 'tighten'
        ? `Tighten gaps (${score}%): ${readiness.byTrack[weakestTrackId].nextAction}`
        : `High diligence exposure (${score}%): ${snapshot.foldersReady < 6 ? 'forge 6 starter folders and file signed entity proofs.' : readiness.byTrack[weakestTrackId].nextAction}`;

  return { score, verdict, headline, weakestTrackId, meters };
}

/** Matches a 3-note War-Horn input sequence to a registered room macro chord, or null if unmatched. */
export function matchWarHornChord(sequence: readonly string[]): WarHornChordDef | null {
  if (sequence.length < 3) return null;
  const tail = sequence.slice(-3);
  return WAR_HORN_CHORDS.find((c) => c.notes[0] === tail[0] && c.notes[1] === tail[1] && c.notes[2] === tail[2]) ?? null;
}

const HOOKSHOT_RULES: readonly { pattern: RegExp; trackId: ProcessTrackId; keywords: readonly string[]; reason: string }[] = [
  {
    pattern: /charter|incorp|bylaw|consent|83b|ein|formation|entity|certificate|agent/i,
    trackId: 'entity-forge',
    keywords: ['entity', 'charter', 'incorp', 'bylaw', 'formation', '83'],
    reason: 'Matched formation/charter keywords to 01_Formation.',
  },
  {
    pattern: /piia|ciia|invention|assign|vest|equity|cap[_ -]?table|stock|option|founder|ip/i,
    trackId: 'ip-team',
    keywords: ['piia', 'invention', 'ip', 'assign', 'equity', 'stock', 'founder'],
    reason: 'Matched equity/IP assignment keywords to 03_IP_and_Inventions.',
  },
  {
    pattern: /msa|nda|vendor|customer|invoice|employment|offer|contractor|commercial/i,
    trackId: 'commercial-ops',
    keywords: ['msa', 'nda', 'commercial', 'customer', 'contractor', 'agreement'],
    reason: 'Matched commercial/hiring keywords to 04_Commercial_and_Hiring.',
  },
  {
    pattern: /safe|note|form[_ -]?d|seed|investor|financing|round|valuation|term[_ -]?sheet/i,
    trackId: 'fundraising-round',
    keywords: ['safe', 'financing', 'investor', 'form d', 'seed', 'round'],
    reason: 'Matched fundraising/SAFE keywords to 05_Fundraising.',
  },
  {
    pattern: /hold|litigation|subpoena|dispute|preservation|demand|regulator|compliance/i,
    trackId: 'litigation-shield',
    keywords: ['hold', 'preservation', 'dispute', 'compliance', 'litigation'],
    reason: 'Matched conflict/hold keywords to 06_Disputes_and_Compliance.',
  },
];

const TRACK_PREFIXES: Readonly<Record<ProcessTrackId, readonly string[]>> = {
  'entity-forge': ['formation'],
  'dataroom-vault': ['formation', 'founders', 'equity', 'intellectual-property', 'commercial', 'financing'],
  'ip-team': ['founders', 'equity', 'intellectual-property'],
  'commercial-ops': ['commercial', 'compliance-and-governance', 'people'],
  'fundraising-round': ['financing'],
  'litigation-shield': ['compliance-and-governance'],
};

/** Classifies a dropped file name to its starter folder and best matching open checklist item (Hookshot intake). */
export function classifyHookshotFile(
  filename: string,
  items: readonly ChecklistItemLite[],
  fallbackTrack: ProcessTrackId,
): HookshotSuggestion {
  const lower = filename.toLowerCase();
  const matched = HOOKSHOT_RULES.find((r) => r.pattern.test(lower));
  const trackId = matched?.trackId ?? fallbackTrack;
  const folder = TRACK_DEFAULT_FOLDER[trackId];
  const prefixes = TRACK_PREFIXES[trackId];

  const openItems = items.filter((item) => {
    const open = item.status === 'missing' || item.status === 'if_applies' || item.status === 'check';
    if (!open) return false;
    if (trackId === 'litigation-shield' && item.relationship === 'disputes-and-regulators') return true;
    const dot = item.id.indexOf('.');
    const prefix = dot === -1 ? item.id : item.id.slice(0, dot);
    return prefixes.includes(prefix);
  });

  let suggestedItemId: string | null = openItems[0]?.id ?? null;
  if (matched && openItems.length > 0) {
    let bestScore = -1;
    for (const item of openItems) {
      const hay = `${item.id} ${item.title}`.toLowerCase();
      const score = matched.keywords.reduce((acc, kw) => (hay.includes(kw) ? acc + (lower.includes(kw.slice(0, 4)) ? 2 : 1) : acc), 0);
      if (score > bestScore) {
        bestScore = score;
        suggestedItemId = item.id;
      }
    }
  }

  return {
    trackId,
    folder,
    suggestedItemId,
    reason: matched?.reason ?? `Routed to active station folder ${folder}.`,
  };
}

/** Combines Table Relic drop progress with recent real room actions into the HUD Outcome Ledger. */
export function buildOutcomeLedger(
  readiness: RealReadinessSummary,
  snapshot: RoomSnapshot,
  vitals: HeroVitals,
  recentEvents: readonly string[],
): OutcomeLedgerState {
  const entries: OutcomeLedgerEntry[] = [
    ...vitals.relics.map((relic) => ({
      kind: 'relic' as const,
      title: relic.title,
      detail: relic.unlocked ? 'Unlocked' : readiness.byTrack[relic.trackId].nextAction,
      unlocked: relic.unlocked,
    })),
    ...recentEvents
      .slice(-5)
      .reverse()
      .map((eventText) => ({
        kind: 'event' as const,
        title: eventText,
        detail: `${snapshot.totalDocuments} room docs · ${snapshot.foldersReady}/6 folders`,
        unlocked: true,
      })),
  ];
  const unlockedCount = vitals.defeatedTracks.length;
  const totalRelics = vitals.relics.length;
  return {
    unlockedCount,
    totalRelics,
    summaryText: `Outcome & Rare Drop Ledger (${unlockedCount}/${totalRelics} Relics)`,
    entries,
  };
}
