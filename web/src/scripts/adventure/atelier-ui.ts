// SPDX-License-Identifier: Apache-2.0
// Lazy-loaded Chambers Atelier controller (/adventure/).
// Hydrates the 6-wing SVG blueprint, Tiers I-VI progression, statutory clocks, 10-card Clause Deck,
// Seed VC Diligence Audit, and Founder-Dispute Stress Test from live room APIs using strict DOM helpers (no HTML string parsing).

import { el } from '../dom-el.ts';
import { ROOM_FETCH_HEADERS, showSessionEnded } from '../session-ended.ts';
import { pageHref } from '../template-page-model.ts';
import {
  ENTITY_LABELS,
  computeAtelierProgress,
  type AtelierChecklistItem,
  type AtelierClauseDecision,
  type AtelierProgress,
  type AtelierRoomSummary,
  type AtelierSnapshot,
  type AtelierStarterFolder,
  type EinStatus,
  type StartupEntityType,
  type StartupProfile,
  type StatutoryClock,
  type TierId,
} from './atelier-model.ts';
import {
  runFounderDisputeStressTest,
  runSeedVcDiligenceAudit,
  type DiligenceStamp,
  type DisputeStamp,
} from './audit-sim.ts';
import {
  buildAtelierBlueprintSvgDescriptor,
  type SvgPrimitive,
  type WingId,
} from './blueprint-svg.ts';
import type { AtelierDioramaHandle } from './atelier-3d.ts';
import {
  CLAUSE_DECK,
  evaluateClauseSelection,
  summarizeClauseDeckProgress,
  type ClauseCard,
  type ClauseStage,
} from './clause-deck.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface ProfileApiResponse {
  profile: StartupProfile & {
    details?: Record<string, unknown>;
  };
  clauses: AtelierClauseDecision[];
  editable: boolean;
}

interface StarterApiResponse {
  initialized: boolean;
  totalDocuments: number;
  folders: AtelierStarterFolder[];
}

interface StarterPostApiResponse {
  created?: string[];
  existing?: string[];
  summary?: StarterApiResponse;
  folders?: AtelierStarterFolder[];
  initialized?: boolean;
}

interface ChecklistApiResponse {
  today?: string;
  items?: AtelierChecklistItem[];
}

interface HoldApiResponse {
  hold: { started_at: string; started_by: string; case_number: string | null } | null;
  custodians: unknown[];
}

interface ManagedRoomsApiResponse {
  rooms?: Array<{
    id: string;
    name: string;
    kind: string;
    archivedAt: string | null;
    invites?: Array<{ status: string }>;
  }>;
}

interface LitigationStatusApiResponse {
  converted?: boolean;
  hold?: { active?: boolean; custodians?: number };
  impact?: { matterRooms?: number };
}

interface AtelierState {
  snapshot: AtelierSnapshot;
  editable: boolean;
  starterInitialized: boolean;
  today: string;
  selectedWingId: WingId;
  stageFilter: 'all' | ClauseStage;
  selectedClauseId: string;
  auditTab: 'vc' | 'dispute';
}

const TIER_TO_WING: Readonly<Record<TierId, WingId>> = {
  blueprint: 'wing-entity',
  chartered: 'wing-equity',
  'founder-locked': 'wing-ip',
  'operating-vault': 'wing-vault',
  'investor-ready': 'wing-raise',
  'litigation-armored': 'wing-shield',
};

const CLOCK_STATE_LABELS: Readonly<Record<StatutoryClock['state'], string>> = {
  filed: 'Filed',
  active: 'Active',
  open: 'Open',
  urgent: 'Urgent',
  overdue: 'Overdue',
  unscheduled: 'Unscheduled',
  'not-applicable': 'Not applicable',
};

function svgEl(
  doc: Pick<Document, 'createElementNS' | 'createTextNode'>,
  tag: string,
  attrs: Record<string, string | number> = {},
  ...children: Array<Node | string | false | null | undefined>
): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child !== false && child !== null && child !== undefined) {
      node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
    }
  }
  return node;
}

function renderPrimitives(
  doc: Pick<Document, 'createElementNS' | 'createTextNode'>,
  primitives: readonly SvgPrimitive[],
): SVGElement[] {
  return primitives.map((p) => svgEl(doc, p.tag, { ...p.attrs }));
}

function iconCheck(doc: Pick<Document, 'createElementNS' | 'createTextNode'>, complete: boolean): SVGElement {
  const path = complete
    ? svgEl(doc, 'path', { d: 'M5 10.2 8.5 13.5 15 6.8' })
    : svgEl(doc, 'circle', { cx: 10, cy: 10, r: 5.5, 'stroke-dasharray': '2.5 2.5' });
  return svgEl(
    doc,
    'svg',
    {
      class: 'atl-milestone__icon',
      viewBox: '0 0 20 20',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    path,
  );
}

async function fetchJsonOptional<T>(doc: Document, url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', headers: ROOM_FETCH_HEADERS });
    if (res.status === 401) {
      showSessionEnded(doc as unknown as Parameters<typeof showSessionEnded>[0]);
      return null;
    }
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function sendJson<T>(doc: Document, url: string, method: 'PUT' | 'POST', body: unknown): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  try {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { ...ROOM_FETCH_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 401) {
      showSessionEnded(doc as unknown as Parameters<typeof showSessionEnded>[0]);
      return { ok: false, message: 'Session ended. Reload to sign in.' };
    }
    const payload = (await res.json().catch(() => ({}))) as { error?: string; field?: string };
    if (!res.ok) {
      if (payload.error === 'pii_detected') {
        return { ok: false, message: `Do not enter tax IDs, SSNs, or account numbers (${payload.field ?? 'field'}).` };
      }
      return { ok: false, message: payload.error ? `Save refused (${payload.error}).` : `Request failed (${res.status}).` };
    }
    return { ok: true, data: payload as T };
  } catch {
    return { ok: false, message: 'Network error while saving.' };
  }
}

function normalizeProfileFromApi(raw: ProfileApiResponse['profile'] | undefined): StartupProfile {
  const details = raw?.details ?? {};
  return {
    companyName: raw?.companyName ?? null,
    entityType: (raw?.entityType as StartupEntityType | undefined) ?? 'undecided',
    formationDate: raw?.formationDate ?? null,
    reportMonth: raw?.reportMonth ?? null,
    registeredAgentName: raw?.registeredAgentName ?? null,
    einStatus: (raw?.einStatus as EinStatus | undefined) ?? 'not_applied',
    election83bDue: raw?.election83bDue ?? null,
    election83bFiled: Boolean(raw?.election83bFiled),
    firstSaleDate: typeof details.firstSaleDate === 'string' ? details.firstSaleDate : null,
    formDFiled: details.formDFiled === true,
    transactsInColorado: details.transactsInColorado === true,
    details,
  };
}

function buildRoomsFromApis(
  managed: ManagedRoomsApiResponse | null,
  litigation: LitigationStatusApiResponse | null,
): AtelierRoomSummary[] {
  const rooms: AtelierRoomSummary[] = [];
  for (const room of managed?.rooms ?? []) {
    if (room.archivedAt !== null) continue;
    const externalShared = (room.invites ?? []).some((inv) => inv.status === 'active' || inv.status === 'invited');
    rooms.push({
      id: room.id,
      kind: room.kind === 'matter' ? 'case' : room.kind,
      name: room.name,
      active: true,
      externalShared,
      privilegedIsolated: true,
    });
  }
  if ((litigation?.converted || (litigation?.impact?.matterRooms ?? 0) > 0) && !rooms.some((r) => r.kind === 'case')) {
    rooms.push({
      id: 'litigation-matter',
      kind: 'case',
      active: true,
      externalShared: false,
      privilegedIsolated: true,
    });
  }
  return rooms;
}

function formatClockTiming(clock: StatutoryClock): string {
  if (clock.state === 'filed') return clock.dueDate ? `Filed (due date ${clock.dueDate})` : 'Filed and logged';
  if (clock.state === 'not-applicable') return 'Not applicable to selected entity or election path';
  if (clock.state === 'active') return 'Active preservation duty';
  if (!clock.dueDate) return 'No trigger date recorded yet';
  if (clock.daysRemaining === null) return `Due ${clock.dueDate}`;
  if (clock.daysRemaining < 0) return `Due ${clock.dueDate} (${Math.abs(clock.daysRemaining)} days past due)`;
  if (clock.daysRemaining === 0) return `Due today (${clock.dueDate})`;
  return `Due ${clock.dueDate} (${clock.daysRemaining} days left)`;
}

function chipToneClassForStamp(stamp: DiligenceStamp | DisputeStamp): string {
  if (stamp === 'SEALED' || stamp === 'ARMORED') return 'c-chip atl-chip--forest';
  if (stamp === 'EXPOSED' || stamp === 'VULNERABLE') return 'c-chip atl-chip--oxblood';
  return 'c-chip atl-chip--brass';
}

function chipToneClassForClock(state: StatutoryClock['state']): string {
  if (state === 'filed' || state === 'active') return 'c-chip atl-chip--forest';
  if (state === 'urgent' || state === 'overdue') return 'c-chip atl-chip--oxblood';
  if (state === 'open') return 'c-chip atl-chip--brass';
  return 'c-chip';
}

function renderProgressionArc(root: HTMLElement, progress: AtelierProgress, selectedWingId: WingId): void {
  const tierHeading = root.querySelector<HTMLElement>('[data-atl-tier-heading]');
  const endowedEl = root.querySelector<HTMLElement>('[data-atl-endowed]');
  const pctEl = root.querySelector<HTMLElement>('[data-atl-pct]');
  const arcPipsEl = root.querySelector<HTMLElement>('[data-atl-arc-pips]');
  const arcLabelEl = root.querySelector<HTMLElement>('[data-atl-arc-label]');
  const entityChip = root.querySelector<HTMLElement>('[data-atl-entity-chip]');

  if (tierHeading) tierHeading.textContent = `Tier ${progress.currentTier.roman}: ${progress.currentTier.name}`;
  if (endowedEl) endowedEl.textContent = progress.endowedStepLabel;
  if (pctEl) pctEl.textContent = `${progress.progressPct}%`;
  if (entityChip) entityChip.textContent = ENTITY_LABELS[progress.entityType];

  if (arcPipsEl) {
    const pipCount = 18;
    const filled = Math.max(1, Math.round((progress.completedMilestones / Math.max(progress.totalMilestones, 1)) * pipCount));
    arcPipsEl.replaceChildren(
      ...Array.from({ length: pipCount }, (_, i) =>
        el('span', { class: 'c-meter__pip', 'data-strength': i < filled ? 'direct' : 'gap' }),
      ),
    );
  }
  if (arcLabelEl) {
    arcLabelEl.textContent = `${progress.completedMilestones} of ${progress.totalMilestones} milestones secured`;
  }

  for (const tier of progress.tiers) {
    const btn = root.querySelector<HTMLButtonElement>(`[data-atl-tier-btn="${tier.id}"]`);
    const countEl = root.querySelector<HTMLElement>(`[data-atl-tier-count="${tier.id}"]`);
    const pipsEl = root.querySelector<HTMLElement>(`[data-atl-tier-pips="${tier.id}"]`);
    const wingMatches = TIER_TO_WING[tier.id] === selectedWingId;

    if (btn) {
      btn.setAttribute('aria-selected', String(wingMatches));
      btn.dataset.tierStatus = tier.status;
    }
    if (countEl) countEl.textContent = `${tier.completedCount}/${tier.totalCount}`;
    if (pipsEl) {
      pipsEl.replaceChildren(
        ...tier.milestones.map((m) =>
          el('span', { class: 'c-meter__pip', 'data-strength': m.complete ? 'direct' : 'gap' }),
        ),
      );
    }
  }
}

function renderBlueprint(
  doc: Pick<Document, 'createElementNS' | 'createTextNode'>,
  root: HTMLElement,
  progress: AtelierProgress,
  selectedWingId: WingId,
  onSelectWing: (wingId: WingId) => void,
): void {
  const host = root.querySelector<HTMLElement>('[data-atl-blueprint]');
  if (!host) return;
  const desc = buildAtelierBlueprintSvgDescriptor(progress, selectedWingId);

  const svg = svgEl(doc, 'svg', {
    class: desc.className,
    viewBox: desc.viewBox,
    role: 'img',
    'aria-label': desc.ariaLabel,
  });

  // Connectors between sequential wings
  for (const conn of desc.connectors) {
    svg.append(
      svgEl(doc, 'path', {
        d: conn.d,
        class: conn.className,
        'aria-hidden': 'true',
      }),
    );
  }

  // Central hub: compute dash metrics from the actual rendered ring radius (desc.hub.radius - 8)
  const ringRadius = desc.hub.radius - 8;
  const ringCircumference = Number((2 * Math.PI * ringRadius).toFixed(2));
  const clampedPct = Math.max(1, Math.min(100, desc.hub.progressPct));
  const ringDashOffset = Number((ringCircumference * (1 - clampedPct / 100)).toFixed(2));

  const hubGroup = svgEl(doc, 'g', { class: desc.hub.className });
  hubGroup.append(
    svgEl(doc, 'circle', { class: 'atelier-hub__bg', cx: desc.hub.cx, cy: desc.hub.cy, r: desc.hub.radius }),
    svgEl(doc, 'circle', { class: 'atelier-hub__ring-bg', cx: desc.hub.cx, cy: desc.hub.cy, r: ringRadius }),
    svgEl(doc, 'circle', {
      class: 'atelier-hub__ring',
      cx: desc.hub.cx,
      cy: desc.hub.cy,
      r: ringRadius,
      transform: `rotate(-90 ${desc.hub.cx} ${desc.hub.cy})`,
      'stroke-dasharray': ringCircumference,
      'stroke-dashoffset': ringDashOffset,
    }),
    svgEl(doc, 'text', { class: 'atelier-hub__title', x: desc.hub.cx, y: desc.hub.cy - 22, 'text-anchor': 'middle' }, 'PRIVATE ROOM'),
    svgEl(doc, 'text', { class: 'atelier-hub__pct', x: desc.hub.cx, y: desc.hub.cy + 8, 'text-anchor': 'middle' }, `${desc.hub.progressPct}%`),
    svgEl(doc, 'text', { class: 'atelier-hub__tier', x: desc.hub.cx, y: desc.hub.cy + 30, 'text-anchor': 'middle' }, `Tier ${desc.hub.tierRoman} · ${desc.hub.tierName}`),
  );
  svg.append(hubGroup);

  // Six interactive wings
  for (const wing of desc.wings) {
    const group = svgEl(doc, 'g', {
      class: wing.className,
      role: 'button',
      tabindex: '0',
      'aria-pressed': String(wing.selected),
      'aria-label': `Wing ${wing.wingNumber}: ${wing.title}, ${wing.pct}% complete`,
      'data-wing-id': wing.id,
    });

    const box = svgEl(doc, 'rect', {
      class: 'atelier-wing__box',
      x: wing.x,
      y: wing.y,
      width: wing.width,
      height: wing.height,
      rx: 6,
    });

    const shapeSvg = svgEl(
      doc,
      'svg',
      {
        x: wing.x + 14,
        y: wing.y + 14,
        width: 14,
        height: 14,
        viewBox: wing.shape.viewBox,
        class: wing.shape.className,
        'data-side': wing.shape.dataSide,
        'aria-hidden': 'true',
      },
      svgEl(doc, wing.shape.primitive.tag, { ...wing.shape.primitive.attrs }),
    );

    const kicker = svgEl(
      doc,
      'text',
      { class: 'atelier-wing__kicker', x: wing.x + 34, y: wing.y + 25 },
      `WING ${wing.wingNumber} · TIER ${wing.tierRoman}`,
    );

    const proofSvg = svgEl(
      doc,
      'svg',
      {
        x: wing.x + wing.width - 36,
        y: wing.y + 10,
        width: 22,
        height: 22,
        viewBox: wing.proofRing.viewBox,
        class: wing.proofRing.className,
        'data-strength': wing.proofRing.dataStrength,
        'aria-hidden': 'true',
      },
      ...wing.proofRing.primitives.map((p, idx) =>
        svgEl(doc, p.tag, {
          ...p.attrs,
          class: idx === 2 ? 'c-proof__core' : 'c-proof__ring',
        }),
      ),
    );

    const iconSvg = svgEl(
      doc,
      'svg',
      {
        x: wing.x + 14,
        y: wing.y + 44,
        width: 20,
        height: 20,
        viewBox: wing.lineIcon.viewBox,
        class: 'atelier-wing__icon',
        fill: wing.lineIcon.fill,
        stroke: wing.lineIcon.stroke,
        'stroke-width': wing.lineIcon.strokeWidth,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
      },
      ...renderPrimitives(doc, wing.lineIcon.primitives),
    );

    const title = svgEl(doc, 'text', { class: 'atelier-wing__title', x: wing.x + 42, y: wing.y + 59 }, wing.title);
    const subtitle = svgEl(doc, 'text', { class: 'atelier-wing__sub', x: wing.x + 14, y: wing.y + 88 }, wing.subtitle);
    const pct = svgEl(doc, 'text', { class: 'atelier-wing__pct', x: wing.x + 14, y: wing.y + 108 }, `${wing.pct}% secured`);

    group.append(box, shapeSvg, kicker, proofSvg, iconSvg, title, subtitle, pct);
    group.addEventListener('click', () => onSelectWing(wing.id));
    group.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onSelectWing(wing.id);
      }
    });
    svg.append(group);
  }

  host.replaceChildren(svg);
}

function renderWingInspector(
  doc: Pick<Document, 'createElementNS' | 'createTextNode'>,
  root: HTMLElement,
  progress: AtelierProgress,
  selectedWingId: WingId,
): void {
  const desc = buildAtelierBlueprintSvgDescriptor(progress, selectedWingId);
  const wing = desc.wings.find((w) => w.id === selectedWingId) ?? desc.wings[0]!;
  const tier = progress.tiers.find((t) => t.id === wing.tierId) ?? progress.tiers[0]!;

  const kickerEl = root.querySelector<HTMLElement>('[data-atl-wing-kicker]');
  const titleEl = root.querySelector<HTMLElement>('[data-atl-wing-title]');
  const pctEl = root.querySelector<HTMLElement>('[data-atl-wing-pct]');
  const subEl = root.querySelector<HTMLElement>('[data-atl-wing-subtitle]');
  const listEl = root.querySelector<HTMLElement>('[data-atl-wing-milestones]');
  const routeEl = root.querySelector<HTMLAnchorElement>('[data-atl-wing-route]');

  if (kickerEl) kickerEl.textContent = `Wing ${wing.wingNumber} · Tier ${wing.tierRoman}`;
  if (titleEl) titleEl.textContent = wing.title;
  if (pctEl) pctEl.textContent = `${tier.pct}%`;
  if (subEl) subEl.textContent = tier.subtitle;
  if (routeEl) {
    routeEl.href = wing.route;
    routeEl.textContent = `Open ${wing.route}`;
  }
  if (listEl) {
    listEl.replaceChildren(
      ...tier.milestones.map((m) =>
        el(
          'li',
          { class: 'atl-milestone', 'data-complete': String(m.complete) },
          iconCheck(doc, m.complete),
          el(
            'div',
            { class: 'atl-milestone__body' },
            el('span', { class: 't-small' }, m.label),
            el('span', { class: 't-caption atl-muted' }, m.source),
          ),
        ),
      ),
    );
  }
}

function hydrateProfileForm(root: HTMLElement, state: AtelierState): void {
  const form = root.querySelector<HTMLFormElement>('[data-atl-profile-form]');
  const readonlyEl = root.querySelector<HTMLElement>('[data-atl-readonly]');
  const saveBtn = root.querySelector<HTMLButtonElement>('[data-atl-save-profile]');
  const initVaultBtn = root.querySelector<HTMLButtonElement>('[data-atl-init-vault]');
  if (!form) return;

  const { profile } = state.snapshot;
  const setVal = (name: string, val: string | number | null | undefined) => {
    const field = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
    if (field) field.value = val === null || val === undefined ? '' : String(val);
  };
  const setChecked = (name: string, val: boolean | undefined) => {
    const field = form.elements.namedItem(name) as HTMLInputElement | null;
    if (field) field.checked = Boolean(val);
  };

  setVal('entityType', profile.entityType ?? 'undecided');
  setVal('formationDate', profile.formationDate);
  setVal('reportMonth', profile.reportMonth);
  setVal('registeredAgentName', profile.registeredAgentName);
  setVal('einStatus', profile.einStatus ?? 'not_applied');
  setVal('firstSaleDate', profile.firstSaleDate);
  setChecked('election83bFiled', profile.election83bFiled);
  setChecked('formDFiled', profile.formDFiled);
  setChecked('transactsInColorado', profile.transactsInColorado);

  if (readonlyEl) readonlyEl.hidden = state.editable;
  for (const ctrl of Array.from(form.elements as unknown as Array<{ disabled?: boolean; tagName?: string }>)) {
    const tag = ctrl.tagName?.toUpperCase();
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON') {
      ctrl.disabled = !state.editable;
    }
  }
  if (saveBtn) saveBtn.disabled = !state.editable;
  if (initVaultBtn) {
    initVaultBtn.disabled = !state.editable || state.starterInitialized;
    initVaultBtn.textContent = state.starterInitialized ? '6 starter folders active' : 'Initialize 6 starter folders';
  }
}

function renderClocks(root: HTMLElement, clocks: readonly StatutoryClock[]): void {
  const grid = root.querySelector<HTMLElement>('[data-atl-clocks-grid]');
  const summaryEl = root.querySelector<HTMLElement>('[data-atl-clocks-summary]');
  if (!grid) return;

  const urgentCount = clocks.filter((c) => c.state === 'urgent' || c.state === 'overdue').length;
  if (summaryEl) {
    summaryEl.className = urgentCount > 0 ? 'c-chip atl-chip--oxblood' : 'c-chip atl-chip--forest';
    summaryEl.textContent = urgentCount > 0 ? `${urgentCount} urgent or overdue` : `${clocks.length} clocks tracked`;
  }

  grid.replaceChildren(
    ...clocks.map((clock) =>
      el(
        'article',
        { class: 'atl-clock', 'data-clock-id': clock.id, 'data-clock-state': clock.state },
        el(
          'div',
          { class: 'atl-clock__head' },
          el('h3', { class: 't-ui-strong atl-clock__title' }, clock.title),
          el('span', { class: chipToneClassForClock(clock.state) }, CLOCK_STATE_LABELS[clock.state]),
        ),
        el('p', { class: 't-cite' }, clock.statute),
        el('p', { class: 't-small u-mono atl-clock__dates' }, formatClockTiming(clock)),
        el('p', { class: 't-caption atl-clock__basis' }, clock.basis),
      ),
    ),
  );
}

function renderClauseDeck(
  root: HTMLElement,
  state: AtelierState,
  onSelectCard: (cardId: string) => void,
  onChooseOption: (card: ClauseCard, optionKey: string) => void,
  onSaveRationale: (card: ClauseCard, rationale: string) => void,
): void {
  const clauseMap: Record<string, string> = {};
  const rationaleMap: Record<string, string> = {};
  for (const d of state.snapshot.clauseDecisions) {
    if (d.clauseId && d.optionKey) {
      clauseMap[d.clauseId] = d.optionKey;
      if (d.rationale) rationaleMap[d.clauseId] = d.rationale;
    }
  }

  const summary = summarizeClauseDeckProgress(clauseMap);
  const countEl = root.querySelector<HTMLElement>('[data-atl-deck-count]');
  const flagsEl = root.querySelector<HTMLElement>('[data-atl-deck-flags]');
  if (countEl) countEl.textContent = `${summary.decidedCount} of ${summary.totalCards} decided`;
  if (flagsEl) {
    flagsEl.className = summary.flaggedSelections.length > 0 ? 'c-chip atl-chip--oxblood' : 'c-chip';
    flagsEl.textContent = `${summary.flaggedSelections.length} flagged`;
  }

  for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-atl-stage]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.atlStage === state.stageFilter));
  }

  const visibleCards =
    state.stageFilter === 'all' ? CLAUSE_DECK : CLAUSE_DECK.filter((c) => c.stage === state.stageFilter);
  if (!visibleCards.some((c) => c.id === state.selectedClauseId) && visibleCards[0]) {
    state.selectedClauseId = visibleCards[0].id;
  }

  const listEl = root.querySelector<HTMLElement>('[data-atl-clause-list]');
  if (listEl) {
    listEl.replaceChildren(
      ...visibleCards.map((card) => {
        const chosenKey = clauseMap[card.id];
        const chosenOpt = chosenKey ? card.options.find((o) => o.key === chosenKey) : undefined;
        let badge = el('span', { class: 'c-chip' }, 'Undecided');
        if (chosenOpt) {
          const badgeClass =
            chosenOpt.riskFlag === 'statutory-trap'
              ? 'c-chip atl-chip--oxblood'
              : chosenOpt.riskFlag === 'elevated'
                ? 'c-chip atl-chip--brass'
                : 'c-chip atl-chip--forest';
          badge = el('span', { class: badgeClass }, chosenOpt.label);
        }

        const btn = el(
          'button',
          {
            type: 'button',
            class: 'atl-clause-item c-select',
            'data-atl-clause-btn': card.id,
            'aria-selected': String(card.id === state.selectedClauseId),
          },
          el(
            'div',
            { class: 'atl-clause-item__top' },
            el('span', { class: 't-mono t-caption' }, `${String(card.order).padStart(2, '0')} · ${card.stage}`),
            badge,
          ),
          el('span', { class: 't-ui-strong' }, card.title),
        );
        btn.addEventListener('click', () => onSelectCard(card.id));
        return el('li', {}, btn);
      }),
    );
  }

  const detailEl = root.querySelector<HTMLElement>('[data-atl-clause-detail]');
  const activeCard = visibleCards.find((c) => c.id === state.selectedClauseId) ?? visibleCards[0];
  if (!detailEl || !activeCard) return;

  const chosenKey = clauseMap[activeCard.id] ?? null;
  const chosenOptionNodes = activeCard.options.map((opt) => {
    const isChosen = chosenKey === opt.key;
    const evaluation = evaluateClauseSelection(activeCard.id, opt.key, state.snapshot.profile.entityType);
    const riskFlag = evaluation?.riskFlag ?? opt.riskFlag ?? 'none';

    const tags: HTMLElement[] = [el('span', { class: 'c-chip' }, opt.shortTag)];
    if (opt.customary) tags.push(el('span', { class: 'c-chip atl-chip--forest' }, 'Customary'));
    if (riskFlag === 'statutory-trap') tags.push(el('span', { class: 'c-chip atl-chip--oxblood' }, 'Statutory trap'));
    else if (riskFlag === 'elevated') tags.push(el('span', { class: 'c-chip atl-chip--brass' }, 'Check fit'));

    const optBtn = el(
      'button',
      {
        type: 'button',
        class: 'atl-option c-select',
        role: 'radio',
        'aria-checked': String(isChosen),
        'data-risk': riskFlag,
      },
      el(
        'div',
        { class: 'atl-option__head' },
        el('span', { class: 't-ui-strong' }, opt.label),
        el('div', { class: 'atl-option__tags' }, ...tags),
      ),
      el('p', { class: 't-small' }, opt.summary),
      el('p', { class: 't-caption atl-muted' }, `Tradeoffs: ${opt.tradeoffs}`),
      el('p', { class: 't-caption atl-muted' }, `Law effect: ${evaluation?.statutoryEffect ?? opt.statutoryEffect}`),
    );
    optBtn.disabled = !state.editable;
    optBtn.addEventListener('click', () => onChooseOption(activeCard, opt.key));
    return optBtn;
  });

  const rationaleInput = el('input', {
    class: 'c-input',
    type: 'text',
    maxlength: '500',
    placeholder: 'Optional note on why your team chose this clause',
    'data-atl-clause-rationale': '',
  });
  rationaleInput.value = rationaleMap[activeCard.id] ?? '';
  rationaleInput.disabled = !state.editable || !chosenKey;

  const saveNoteBtn = el(
    'button',
    { type: 'button', class: 'c-button', 'data-atl-clause-save-note': '' },
    'Save note',
  );
  saveNoteBtn.disabled = !state.editable || !chosenKey;
  saveNoteBtn.addEventListener('click', () => onSaveRationale(activeCard, rationaleInput.value));

  const statusNode = el('p', { class: 't-caption atl-status', 'data-atl-clause-status': '', role: 'status' });
  if (!state.editable) statusNode.textContent = 'Read-only view: only the room owner can save clause decisions.';

  detailEl.replaceChildren(
    el(
      'div',
      { class: 'atl-clause-detail__head' },
      el('h3', { class: 't-h3' }, `${String(activeCard.order).padStart(2, '0')}. ${activeCard.title}`),
      el('span', { class: 'c-chip' }, activeCard.stage),
    ),
    el('p', { class: 't-small' }, activeCard.fightImpact),
    el(
      'div',
      { class: 'atl-statutes' },
      ...activeCard.statutes.map((s) => el('span', { class: 't-cite' }, s)),
    ),
    el('p', { class: 'c-callout t-caption' }, activeCard.allOptionsNotice),
    el('div', { class: 'atl-options', role: 'radiogroup', 'aria-label': activeCard.promptQuestion }, ...chosenOptionNodes),
    el('div', { class: 'atl-rationale-row' }, rationaleInput, saveNoteBtn),
    statusNode,
    el(
      'div',
      { class: 'atl-templates' },
      el('span', { class: 't-caption atl-muted' }, 'Templates:'),
      ...activeCard.templatePaths.map((rel) =>
        el('a', { class: 'c-button c-button--quiet', href: pageHref(rel) }, rel),
      ),
    ),
    el('p', { class: 't-caption atl-muted' }, activeCard.reviewNotice),
  );
}

function renderAuditSimulator(root: HTMLElement, state: AtelierState): void {
  const summaryEl = root.querySelector<HTMLElement>('[data-atl-audit-summary]');
  const listEl = root.querySelector<HTMLElement>('[data-atl-audit-list]');
  const noticeEl = root.querySelector<HTMLElement>('[data-atl-audit-notice]');

  for (const tabBtn of root.querySelectorAll<HTMLButtonElement>('[data-atl-audit-tab]')) {
    tabBtn.setAttribute('aria-selected', String(tabBtn.dataset.atlAuditTab === state.auditTab));
  }

  if (state.auditTab === 'vc') {
    const report = runSeedVcDiligenceAudit(state.snapshot, state.today);
    if (summaryEl) {
      summaryEl.replaceChildren(
        el(
          'div',
          { class: 'atl-audit-score' },
          el('strong', { class: 't-stat u-num' }, `${report.readinessPct}%`),
          el('span', { class: 't-small' }, report.headline),
        ),
        el(
          'div',
          { class: 'atl-arc__chips' },
          el('span', { class: 'c-chip atl-chip--forest u-mono' }, `SEALED ${report.counts.SEALED}`),
          el('span', { class: 'c-chip atl-chip--brass u-mono' }, `GAP ${report.counts.GAP}`),
          el('span', { class: 'c-chip atl-chip--brass u-mono' }, `CLOCK ${report.counts.CLOCK}`),
          el('span', { class: 'c-chip atl-chip--oxblood u-mono' }, `EXPOSED ${report.counts.EXPOSED}`),
        ),
      );
    }
    if (listEl) {
      listEl.replaceChildren(
        ...report.items.map((item) =>
          el(
            'li',
            { class: 'atl-audit-row', 'data-stamp': item.stamp },
            el(
              'div',
              { class: 'atl-audit-row__body' },
              el(
                'div',
                { class: 'atl-audit-row__meta' },
                el('span', { class: chipToneClassForStamp(item.stamp) }, item.stamp),
                el('span', { class: 't-label' }, item.category),
                el('span', { class: 't-cite' }, item.statuteOrBasis),
              ),
              el('h3', { class: 't-ui-strong atl-audit-row__title' }, item.title),
              el('p', { class: 't-small atl-audit-row__detail' }, item.detail),
            ),
            el(
              'a',
              {
                class: 'c-button',
                href: item.templatePath ? pageHref(item.templatePath) : item.fixRoute,
              },
              item.fixLabel,
            ),
          ),
        ),
      );
    }
    if (noticeEl) noticeEl.textContent = report.reviewNotice;
    return;
  }

  const report = runFounderDisputeStressTest(state.snapshot);
  if (summaryEl) {
    summaryEl.replaceChildren(
      el(
        'div',
        { class: 'atl-audit-score' },
        el('strong', { class: 't-stat u-num' }, `${report.resiliencePct}%`),
        el('span', { class: 't-small' }, report.headline),
      ),
      el(
        'div',
        { class: 'atl-arc__chips' },
        el('span', { class: 'c-chip atl-chip--forest u-mono' }, `ARMORED ${report.counts.ARMORED}`),
        el('span', { class: 'c-chip atl-chip--brass u-mono' }, `WATCH ${report.counts.WATCH}`),
        el('span', { class: 'c-chip atl-chip--oxblood u-mono' }, `VULNERABLE ${report.counts.VULNERABLE}`),
      ),
    );
  }
  if (listEl) {
    listEl.replaceChildren(
      ...report.items.map((item) =>
        el(
          'li',
          { class: 'atl-audit-row', 'data-stamp': item.stamp },
          el(
            'div',
            { class: 'atl-audit-row__body' },
            el(
              'div',
              { class: 'atl-audit-row__meta' },
              el('span', { class: chipToneClassForStamp(item.stamp) }, item.stamp),
              el('span', { class: 't-label' }, item.scenario),
              el('span', { class: 't-cite' }, item.statuteOrBasis),
            ),
            el('h3', { class: 't-ui-strong atl-audit-row__title' }, item.title),
            el('p', { class: 't-small atl-audit-row__detail' }, item.detail),
          ),
          el(
            'a',
            {
              class: 'c-button',
              href: item.templatePath ? pageHref(item.templatePath) : item.fixRoute,
            },
            item.fixLabel,
          ),
        ),
      ),
    );
  }
  if (noticeEl) noticeEl.textContent = report.reviewNotice;
}

function supportsWebGl(doc: Document): boolean {
  try {
    if (typeof WebGLRenderingContext === 'undefined') return false;
    const canvas = doc.createElement('canvas') as unknown as { getContext?: (id: string, o?: object) => unknown };
    return typeof canvas?.getContext === 'function' && Boolean(canvas.getContext('webgl2', { antialias: true }) || canvas.getContext('webgl', { antialias: true }));
  } catch { return false; }
}

export async function mountAtelier(doc: Document = document): Promise<void> {
  const root = doc.querySelector<HTMLElement>('[data-atelier-root]');
  if (!root) return;
  const statusEl = root.querySelector<HTMLElement>('[data-atelier-status]');
  const dioramaHost = root.querySelector<HTMLElement>('[data-atl-diorama]');
  const blueprintHost = root.querySelector<HTMLElement>('[data-atl-blueprint]');
  const viewToggle = root.querySelector<HTMLButtonElement>('[data-atl-view-toggle]');
  let diorama: AtelierDioramaHandle | null = null;
  let show2d = false;
  const syncBlueprintView = () => {
    const has3d = diorama !== null;
    if (dioramaHost) dioramaHost.hidden = !has3d || show2d;
    if (blueprintHost) blueprintHost.hidden = has3d && !show2d;
    if (viewToggle) {
      viewToggle.hidden = !has3d;
      viewToggle.setAttribute('aria-pressed', String(show2d));
      viewToggle.textContent = show2d ? '3D diorama' : '2D blueprint';
    }
  };
  const setStatus = (text: string) => { if (statusEl) statusEl.textContent = text; };

  const todayFallback = new Date().toISOString().slice(0, 10);
  const state: AtelierState = {
    snapshot: {
      profile: {
        entityType: 'undecided',
        formationDate: null,
        reportMonth: null,
        registeredAgentName: null,
        einStatus: 'not_applied',
        election83bFiled: false,
        firstSaleDate: null,
        formDFiled: false,
        transactsInColorado: false,
      },
      clauseDecisions: [],
      starterFolders: [],
      checklistItems: [],
      legalHoldActive: null,
      holdCustodians: 0,
      rooms: [],
    },
    editable: false,
    starterInitialized: false,
    today: todayFallback,
    selectedWingId: 'wing-entity',
    stageFilter: 'all',
    selectedClauseId: CLAUSE_DECK[0]!.id,
    auditTab: 'vc',
  };

  const renderAll = () => {
    const progress = computeAtelierProgress(state.snapshot, state.today);
    renderProgressionArc(root, progress, state.selectedWingId);
    renderBlueprint(doc, root, progress, state.selectedWingId, (wingId) => {
      state.selectedWingId = wingId;
      renderAll();
    });
    diorama?.update(progress, state.selectedWingId);
    renderWingInspector(doc, root, progress, state.selectedWingId);
    hydrateProfileForm(root, state);
    renderClocks(root, progress.clocks);
    renderClauseDeck(
      root,
      state,
      (cardId) => {
        state.selectedClauseId = cardId;
        renderAll();
      },
      async (card, optionKey) => {
        if (!state.editable) return;
        const clauseStatus = root.querySelector<HTMLElement>('[data-atl-clause-status]');
        const rationaleInput = root.querySelector<HTMLInputElement>('[data-atl-clause-rationale]');
        if (clauseStatus) clauseStatus.textContent = `Saving ${card.title}.`;
        const res = await sendJson<{ clauses: AtelierClauseDecision[] }>(
          doc,
          `/api/profile/clauses/${encodeURIComponent(card.id)}`,
          'PUT',
          { optionKey, rationale: rationaleInput?.value.trim() || null },
        );
        if (!res.ok) {
          if (clauseStatus) clauseStatus.textContent = res.message;
          return;
        }
        state.snapshot.clauseDecisions = res.data.clauses;
        renderAll();
        const nextStatus = root.querySelector<HTMLElement>('[data-atl-clause-status]');
        if (nextStatus) nextStatus.textContent = `Saved choice for ${card.title}.`;
      },
      async (card, rationale) => {
        if (!state.editable) return;
        const chosen = state.snapshot.clauseDecisions.find((d) => d.clauseId === card.id);
        if (!chosen) return;
        const clauseStatus = root.querySelector<HTMLElement>('[data-atl-clause-status]');
        if (clauseStatus) clauseStatus.textContent = 'Saving note.';
        const res = await sendJson<{ clauses: AtelierClauseDecision[] }>(
          doc,
          `/api/profile/clauses/${encodeURIComponent(card.id)}`,
          'PUT',
          { optionKey: chosen.optionKey, rationale: rationale.trim() || null },
        );
        if (!res.ok) {
          if (clauseStatus) clauseStatus.textContent = res.message;
          return;
        }
        state.snapshot.clauseDecisions = res.data.clauses;
        renderAll();
        const nextStatus = root.querySelector<HTMLElement>('[data-atl-clause-status]');
        if (nextStatus) nextStatus.textContent = 'Note saved.';
      },
    );
    renderAuditSimulator(root, state);
  };

  // Wire static controls once
  for (const tierBtn of root.querySelectorAll<HTMLButtonElement>('[data-atl-tier-btn]')) {
    tierBtn.addEventListener('click', () => {
      const tierId = tierBtn.dataset.atlTierBtn as TierId | undefined;
      if (tierId && TIER_TO_WING[tierId]) {
        state.selectedWingId = TIER_TO_WING[tierId];
        renderAll();
      }
    });
  }

  for (const stageBtn of root.querySelectorAll<HTMLButtonElement>('[data-atl-stage]')) {
    stageBtn.addEventListener('click', () => {
      const next = stageBtn.dataset.atlStage as AtelierState['stageFilter'] | undefined;
      if (next) {
        state.stageFilter = next;
        renderAll();
      }
    });
  }

  for (const tabBtn of root.querySelectorAll<HTMLButtonElement>('[data-atl-audit-tab]')) {
    tabBtn.addEventListener('click', () => {
      const next = tabBtn.dataset.atlAuditTab as AtelierState['auditTab'] | undefined;
      if (next) {
        state.auditTab = next;
        renderAuditSimulator(root, state);
      }
    });
  }

  const profileForm = root.querySelector<HTMLFormElement>('[data-atl-profile-form]');
  profileForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!state.editable) return;
    const profileStatus = root.querySelector<HTMLElement>('[data-atl-profile-status]');
    if (profileStatus) profileStatus.textContent = 'Saving startup profile.';

    const readVal = (name: string): string => {
      const ctrl = profileForm.elements.namedItem(name) as { value?: string } | null;
      return typeof ctrl?.value === 'string' ? ctrl.value.trim() : '';
    };
    const readChecked = (name: string): boolean => {
      const ctrl = profileForm.elements.namedItem(name) as { checked?: boolean } | null;
      return Boolean(ctrl?.checked);
    };

    const reportMonthRaw = readVal('reportMonth');
    const firstSaleRaw = readVal('firstSaleDate');
    const payload = {
      entityType: readVal('entityType') || 'undecided',
      formationDate: readVal('formationDate') || null,
      reportMonth: reportMonthRaw ? Number(reportMonthRaw) : null,
      registeredAgentName: readVal('registeredAgentName') || null,
      einStatus: readVal('einStatus') || 'not_applied',
      election83bFiled: readChecked('election83bFiled'),
      details: {
        ...(state.snapshot.profile.details ?? {}),
        firstSaleDate: firstSaleRaw || null,
        formDFiled: readChecked('formDFiled'),
        transactsInColorado: readChecked('transactsInColorado'),
      },
    };

    const res = await sendJson<ProfileApiResponse>(doc, '/api/profile', 'PUT', payload);
    if (!res.ok) {
      if (profileStatus) profileStatus.textContent = res.message;
      return;
    }
    state.snapshot.profile = normalizeProfileFromApi(res.data.profile);
    state.snapshot.clauseDecisions = res.data.clauses ?? state.snapshot.clauseDecisions;
    state.editable = Boolean(res.data.editable);
    renderAll();
    if (profileStatus) profileStatus.textContent = 'Startup profile saved.';
  });

  const initVaultBtn = root.querySelector<HTMLButtonElement>('[data-atl-init-vault]');
  initVaultBtn?.addEventListener('click', async () => {
    if (!state.editable || state.starterInitialized) return;
    const profileStatus = root.querySelector<HTMLElement>('[data-atl-profile-status]');
    if (profileStatus) profileStatus.textContent = 'Initializing six starter folders.';
    const res = await sendJson<StarterPostApiResponse>(doc, '/api/dataroom/starter', 'POST', {});
    if (!res.ok) {
      if (profileStatus) profileStatus.textContent = res.message;
      return;
    }
    const summary = res.data.summary ?? res.data;
    state.snapshot.starterFolders = summary.folders ?? state.snapshot.starterFolders;
    state.starterInitialized = Boolean(summary.initialized);
    renderAll();
    if (profileStatus) profileStatus.textContent = 'Six starter folders initialized.';
  });

  // Render baseline immediately, then lazily mount pure-light 3D diorama and hydrate live Worker APIs
  viewToggle?.addEventListener('click', () => { show2d = !show2d; syncBlueprintView(); });
  renderAll();
  if (dioramaHost && supportsWebGl(doc)) {
    void import('./atelier-3d.ts').then(({ mountAtelierDiorama }) => {
      diorama = mountAtelierDiorama(dioramaHost, {
        progress: computeAtelierProgress(state.snapshot, state.today),
        selectedWingId: state.selectedWingId,
        onSelectWing: (wingId) => { state.selectedWingId = wingId; renderAll(); },
        onContextLost: () => { diorama?.dispose(); diorama = null; syncBlueprintView(); },
      });
      syncBlueprintView();
    }).catch(() => { diorama = null; syncBlueprintView(); });
  }

  const [profileRes, starterRes, checklistRes, holdRes, roomsRes, litigationRes] = await Promise.all([
    fetchJsonOptional<ProfileApiResponse>(doc, '/api/profile'),
    fetchJsonOptional<StarterApiResponse>(doc, '/api/dataroom/starter'),
    fetchJsonOptional<ChecklistApiResponse>(doc, '/api/checklist'),
    fetchJsonOptional<HoldApiResponse>(doc, '/api/hold'),
    fetchJsonOptional<ManagedRoomsApiResponse>(doc, '/api/rooms/manage'),
    fetchJsonOptional<LitigationStatusApiResponse>(doc, '/api/litigation/status'),
  ]);

  if (profileRes) {
    state.snapshot.profile = normalizeProfileFromApi(profileRes.profile);
    state.snapshot.clauseDecisions = profileRes.clauses ?? [];
    state.editable = Boolean(profileRes.editable);
  }
  if (starterRes) {
    state.snapshot.starterFolders = starterRes.folders ?? [];
    state.starterInitialized = Boolean(starterRes.initialized);
  }
  if (checklistRes) {
    if (typeof checklistRes.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(checklistRes.today)) {
      state.today = checklistRes.today;
    }
    state.snapshot.checklistItems = checklistRes.items ?? [];
  }
  if (holdRes) {
    state.snapshot.legalHoldActive = Boolean(holdRes.hold);
    state.snapshot.holdCustodians = Array.isArray(holdRes.custodians) ? holdRes.custodians.length : 0;
  } else if (litigationRes?.hold) {
    state.snapshot.legalHoldActive = Boolean(litigationRes.hold.active);
    state.snapshot.holdCustodians = litigationRes.hold.custodians ?? 0;
  }
  state.snapshot.rooms = buildRoomsFromApis(roomsRes, litigationRes);

  const initialProgress = computeAtelierProgress(state.snapshot, state.today);
  state.selectedWingId = TIER_TO_WING[initialProgress.currentTier.id] ?? 'wing-entity';
  renderAll();
  setStatus(
    profileRes
      ? `Synced live room records for ${ENTITY_LABELS[initialProgress.entityType]} (Tier ${initialProgress.currentTier.roman}).`
      : 'Showing local baseline until room records load.',
  );
}
