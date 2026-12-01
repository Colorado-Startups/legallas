// SPDX-License-Identifier: Apache-2.0
// Wires the 6-process Founder Journey HUD (/adventure/) to D1 quests, live room telemetry, starter data-room folders,
// playable Founder Trials, and 3D beacon state/celebrations.
import { openAsk } from '../ask-drawer.ts';
import { assistantName } from '../room-names.ts';
import type { StageController, TrackVisualState } from './boot.ts';
import {
  FOUNDER_TRIALS,
  PROCESS_TRACKS,
  formatEmberClock,
  levelProgress,
  mergeJourneyState,
  parseChecklistTelemetry,
  type EntityDecisionView,
  type FounderTrialDef,
  type MergedProcessQuest,
  type ProcessTrackId,
  type QuestsSummaryResponse,
} from './quests-model.ts';

interface TelemetryState {
  foldersReady: number;
  foldersTotal: number;
  starterInitialized: boolean;
  totalDocuments: number;
  checklistMatched: number | null;
  checklistTotal: number | null;
  pendingProposals: number | null;
  holdActive: boolean | null;
  holdCustodians: number;
  starterFolders: { id: string; title: string; guidePresent: boolean; fileCount: number }[];
}

let selectedTrack: ProcessTrackId = 'entity-forge';
let cachedQuests: QuestsSummaryResponse = { quests: [], recentEvents: [], totalXp: 0, level: 1, entity: null };
let telemetry: TelemetryState = {
  foldersReady: 0,
  foldersTotal: 6,
  starterInitialized: false,
  totalDocuments: 0,
  checklistMatched: null,
  checklistTotal: null,
  pendingProposals: null,
  holdActive: null,
  holdCustodians: 0,
  starterFolders: [],
};
const trialFeedback = new Map<string, { selectedId: string; correct: boolean; explanation: string }>();
const savingTrials = new Set<string>();

function syncBeacons(controller: StageController | null, tracks: ReturnType<typeof mergeJourneyState>): void {
  if (!controller?.setTrackStates) return;
  const states: Record<string, TrackVisualState> = {};
  for (const item of tracks) {
    if (item.completed >= item.total && item.total > 0) states[item.track.id] = 'complete';
    else if (item.track.id === selectedTrack) states[item.track.id] = 'active';
    else states[item.track.id] = 'idle';
  }
  controller.setTrackStates(states);
}

function renderTelemetry(doc: Document): void {
  const docsEl = doc.querySelector<HTMLElement>('[data-tel-docs]');
  const checkEl = doc.querySelector<HTMLElement>('[data-tel-checklist]');
  const propEl = doc.querySelector<HTMLElement>('[data-tel-proposals]');
  const holdEl = doc.querySelector<HTMLElement>('[data-tel-hold]');
  if (docsEl) {
    docsEl.textContent = `${telemetry.foldersReady}/${telemetry.foldersTotal} folders · ${telemetry.totalDocuments} docs`;
  }
  if (checkEl) {
    checkEl.textContent =
      telemetry.checklistMatched !== null && telemetry.checklistTotal !== null
        ? `${telemetry.checklistMatched}/${telemetry.checklistTotal} matched`
        : 'Checklist view';
  }
  if (propEl) {
    propEl.textContent = telemetry.pendingProposals !== null ? `${telemetry.pendingProposals} pending` : 'Proposals';
  }
  if (holdEl) {
    holdEl.textContent =
      telemetry.holdActive === true
        ? `Hold ON (${telemetry.holdCustodians})`
        : telemetry.holdActive === false
          ? 'Standby (none active)'
          : 'Hold status';
  }
}

function renderContextCards(doc: Document): void {
  const map: Record<string, ProcessTrackId[]> = {
    'entity-forge': ['entity-forge'],
    'dataroom-vault': ['dataroom-vault'],
    'litigation-shield': ['litigation-shield'],
    'ops-brief': ['ip-team', 'commercial-ops', 'fundraising-round'],
  };
  for (const panel of doc.querySelectorAll<HTMLElement>('[data-context-panel]')) {
    const key = panel.dataset.contextPanel ?? '';
    const allowed = map[key] ?? [];
    panel.hidden = !allowed.includes(selectedTrack);
  }

  const starterList = doc.querySelector<HTMLElement>('[data-starter-folders]');
  const starterBtn = doc.querySelector<HTMLButtonElement>('[data-starter-init]');
  const starterStatus = doc.querySelector<HTMLElement>('[data-starter-status]');
  if (starterList) {
    const nodes = telemetry.starterFolders.map((folder) => {
      const li = doc.createElement('li');
      li.className = 'hud-folder-row';
      const label = doc.createElement('span');
      label.className = 'u-mono t-small';
      label.textContent = folder.id;
      const badge = doc.createElement('span');
      badge.className = folder.guidePresent ? 'c-chip hud-chip-done' : 'c-chip';
      badge.textContent = folder.guidePresent ? `Ready (${folder.fileCount} files)` : 'Not created';
      li.append(label, badge);
      return li;
    });
    starterList.replaceChildren(...nodes);
  }
  if (starterBtn) {
    starterBtn.textContent = telemetry.starterInitialized ? 'Verify 6 starter folders' : 'Initialize 6 starter folders';
  }
  if (starterStatus && telemetry.starterInitialized && !starterStatus.textContent) {
    starterStatus.textContent = 'All 6 starter folders are initialized in the data room.';
  }

  const holdSummary = doc.querySelector<HTMLElement>('[data-hold-summary]');
  if (holdSummary) {
    holdSummary.textContent =
      telemetry.holdActive === true
        ? `Legal hold active with ${telemetry.holdCustodians} tracked custodian entries.`
        : telemetry.holdActive === false
          ? 'No legal hold is currently active. Open /hold/ immediately if dispute risk arises.'
          : 'Open /hold/ to manage custodian preservation notices and acknowledgments.';
  }

  const opsTitle = doc.querySelector<HTMLElement>('[data-ops-title]');
  const opsBody = doc.querySelector<HTMLElement>('[data-ops-body]');
  const opsPrimary = doc.querySelector<HTMLAnchorElement>('[data-ops-primary]');
  const opsSecondary = doc.querySelector<HTMLAnchorElement>('[data-ops-secondary]');
  const activeDef = PROCESS_TRACKS.find((t) => t.id === selectedTrack);
  if (activeDef && opsTitle && opsBody && opsPrimary && opsSecondary) {
    opsTitle.textContent = `${activeDef.title} workspace`;
    opsBody.textContent = activeDef.guideSummary;
    opsPrimary.href = activeDef.deepLink;
    opsPrimary.textContent = activeDef.deepLinkLabel;
    opsSecondary.href = selectedTrack === 'fundraising-round' ? '/proposals/' : '/checklist/';
    opsSecondary.textContent = selectedTrack === 'fundraising-round' ? 'Open proposals' : 'Open checklist';
  }
}

function renderGuideConsole(doc: Document, trackDef: (typeof PROCESS_TRACKS)[number]): void {
  const guideName = assistantName();
  const titleEl = doc.querySelector<HTMLElement>('[data-guide-console-title]');
  const briefEl = doc.querySelector<HTMLElement>('[data-guide-console-brief]');
  const promptsEl = doc.querySelector<HTMLElement>('[data-guide-console-prompts]');
  if (titleEl) titleEl.textContent = `${guideName} Mission Briefing: ${trackDef.title}`;
  if (briefEl) briefEl.textContent = trackDef.guideSummary;
  if (promptsEl) {
    const buttons = trackDef.askPrompts.map((prompt) => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'c-button c-button--quiet';
      btn.textContent = prompt.label;
      btn.addEventListener('click', () => {
        openAsk(prompt.question, btn);
      });
      return btn;
    });
    promptsEl.replaceChildren(...buttons);
  }
}

function renderTrials(
  doc: Document,
  trials: readonly FounderTrialDef[],
  solvedIds: ReadonlySet<string>,
  controller: StageController | null,
): void {
  const wrap = doc.querySelector<HTMLElement>('[data-trial-list]');
  if (!wrap) return;
  const items = trials.map((trial) => {
    const solved = solvedIds.has(trial.id);
    const li = doc.createElement('li');
    li.className = 'hud-trial';
    li.dataset.trialSolved = solved ? 'true' : 'false';

    const head = doc.createElement('div');
    head.className = 'hud-quest__head';
    const title = doc.createElement('strong');
    title.textContent = trial.title;
    const badge = doc.createElement('span');
    badge.className = solved ? 'c-chip hud-chip-done u-mono' : 'c-chip u-mono';
    badge.textContent = solved ? `Cleared (+${trial.xpReward} XP)` : `+${trial.xpReward} XP Trial`;
    head.append(title, badge);

    const scenario = doc.createElement('p');
    scenario.className = 't-small hud-muted';
    scenario.textContent = trial.scenario;

    const opts = doc.createElement('div');
    opts.className = 'hud-trial__options';
    const feedback = trialFeedback.get(trial.id);

    for (const opt of trial.options) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'c-button hud-trial-btn';
      btn.textContent = opt.label;
      btn.disabled = savingTrials.has(trial.id);
      if (feedback?.selectedId === opt.id) {
        btn.setAttribute('aria-pressed', 'true');
        btn.dataset.trialChoice = opt.correct ? 'right' : 'wrong';
      }
      btn.addEventListener('click', () => {
        void submitTrialAnswer(doc, trial, opt.id, opt.correct, opt.explanation, controller);
      });
      opts.append(btn);
    }

    li.append(head, scenario, opts);

    if (feedback || solved) {
      const note = doc.createElement('p');
      note.className = 't-caption hud-notice';
      const rightOpt = trial.options.find((o) => o.correct);
      note.textContent = feedback ? feedback.explanation : (rightOpt?.explanation ?? 'Recorded in your campaign progress.');
      li.append(note);
    }
    return li;
  });
  wrap.replaceChildren(...items);
}

function buildQuestRow(doc: Document, quest: MergedProcessQuest, controller: StageController | null): HTMLLIElement {
  const li = doc.createElement('li');
  li.className = 'hud-quest';
  li.dataset.questStatus = quest.status;

  const head = doc.createElement('div');
  head.className = 'hud-quest__head';

  const title = doc.createElement('strong');
  title.textContent = quest.title;

  const xp = doc.createElement('span');
  xp.className = 'c-chip u-mono';
  xp.textContent = quest.status === 'complete' ? `Done (+${quest.xpEarned} XP)` : `+${quest.xpReward} XP`;

  head.append(title, xp);

  const summary = doc.createElement('p');
  summary.className = 't-small hud-muted';
  summary.textContent = quest.summary;

  const actions = doc.createElement('div');
  actions.className = 'hud-quest__actions';

  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = quest.status === 'complete' ? 'c-button' : 'c-button c-button--primary';
  btn.textContent = quest.status === 'complete' ? 'Re-open quest' : 'Complete quest';
  btn.addEventListener('click', () => {
    void updateQuestProgress(doc, quest, controller, btn);
  });

  const link = doc.createElement('a');
  link.className = 'c-button c-button--quiet';
  link.href = quest.deepLink;
  link.textContent = quest.deepLinkLabel;

  actions.append(btn, link);
  li.append(head, summary, actions);
  return li;
}

function renderBoard(doc: Document, controller: StageController | null): void {
  const tracks = mergeJourneyState(cachedQuests.quests);
  const { level, xpInLevel, xpForNext, rank } = levelProgress(cachedQuests.totalXp);
  const totalDone = tracks.reduce((sum, t) => sum + t.completed, 0);
  const totalQuests = tracks.reduce((sum, t) => sum + t.total, 0);

  const levelEl = doc.querySelector<HTMLElement>('[data-hud-level]');
  const rankEl = doc.querySelector<HTMLElement>('[data-hud-rank]');
  const xpEl = doc.querySelector<HTMLElement>('[data-hud-xp]');
  const barEl = doc.querySelector<HTMLProgressElement>('[data-hud-xp-bar]');
  if (levelEl) levelEl.textContent = `Level ${level}`;
  if (rankEl) rankEl.textContent = `${rank} (${totalDone}/${totalQuests})`;
  if (xpEl) xpEl.textContent = `${cachedQuests.totalXp} XP (${xpInLevel}/${xpForNext} next)`;
  if (barEl) {
    barEl.max = xpForNext;
    barEl.value = xpInLevel;
  }

  for (const item of tracks) {
    const btn = doc.querySelector<HTMLButtonElement>(`[data-region-btn="${item.track.id}"]`);
    const countEl = doc.querySelector<HTMLElement>(`[data-region-count="${item.track.id}"]`);
    if (btn) btn.setAttribute('aria-pressed', String(item.track.id === selectedTrack));
    if (countEl) countEl.textContent = `${item.completed}/${item.total}`;
  }

  const active = tracks.find((t) => t.track.id === selectedTrack) ?? tracks[0]!;
  const boardTitle = doc.querySelector<HTMLElement>('[data-board-title]');
  const boardSub = doc.querySelector<HTMLElement>('[data-board-subtitle]');
  const boardLink = doc.querySelector<HTMLAnchorElement>('[data-board-link]');
  if (boardTitle) boardTitle.textContent = active.track.title;
  if (boardSub) boardSub.textContent = active.track.subtitle;
  if (boardLink) {
    boardLink.href = active.track.deepLink;
    boardLink.textContent = active.track.deepLinkLabel;
  }

  const list = doc.querySelector<HTMLElement>('[data-quest-list]');
  if (list) list.replaceChildren(...active.quests.map((q) => buildQuestRow(doc, q, controller)));

  const solvedIds = new Set(cachedQuests.quests.filter((q) => q.status === 'complete').map((q) => q.id));
  renderTrials(doc, active.trials, solvedIds, controller);
  renderGuideConsole(doc, active.track);
  renderContextCards(doc);
  renderTelemetry(doc);

  for (const runeEl of doc.querySelectorAll<HTMLElement>('[data-rune-region]')) {
    runeEl.dataset.active = runeEl.dataset.runeRegion === selectedTrack ? 'true' : 'false';
  }
  syncBeacons(controller, tracks);
}

function renderEmberAndForge(doc: Document, entity: EntityDecisionView | null): void {
  const clock = formatEmberClock(entity);
  const card = doc.querySelector<HTMLElement>('[data-ember-card]');
  const badge = doc.querySelector<HTMLElement>('[data-ember-badge]');
  const headline = doc.querySelector<HTMLElement>('[data-ember-headline]');
  const detail = doc.querySelector<HTMLElement>('[data-ember-detail]');
  if (card) card.dataset.emberStatus = clock.status;
  if (badge) badge.textContent = clock.badgeText;
  if (headline) headline.textContent = clock.headline;
  if (detail) detail.textContent = clock.detail;

  const form = doc.querySelector<HTMLFormElement>('[data-entity-forge]');
  if (!form || !entity) return;
  const radio = form.querySelector<HTMLInputElement>(`input[name="entityPath"][value="${entity.entityPath}"]`);
  if (radio) radio.checked = true;
  const dateInput = form.querySelector<HTMLInputElement>('[data-forge-date]');
  if (dateInput) dateInput.value = entity.incorporationDate ?? '';
  const agentInput = form.querySelector<HTMLInputElement>('[data-forge-agent]');
  if (agentInput) agentInput.value = entity.registeredAgent ?? '';
  const filedInput = form.querySelector<HTMLInputElement>('[data-forge-filed]');
  if (filedInput) filedInput.checked = entity.election83bFiled;
}

async function submitTrialAnswer(
  doc: Document,
  trial: FounderTrialDef,
  optionId: string,
  correct: boolean,
  explanation: string,
  controller: StageController | null,
): Promise<void> {
  if (savingTrials.has(trial.id)) return;
  trialFeedback.set(trial.id, { selectedId: optionId, correct, explanation });
  const statusEl = doc.querySelector<HTMLElement>('[data-hud-status]');
  if (!correct) {
    renderBoard(doc, controller);
    if (statusEl) statusEl.textContent = `${trial.title}: review the rule note and choose the sound approach.`;
    return;
  }

  const saved = cachedQuests.quests.find((q) => q.id === trial.id);
  const alreadyXp = (saved?.xp ?? 0) > 0;
  savingTrials.add(trial.id);
  renderBoard(doc, controller);
  try {
    const res = await fetch(`/api/quests/${encodeURIComponent(trial.id)}/progress`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        act: trial.act,
        region: trial.track,
        status: 'complete',
        eventType: 'rune_earned',
        xpDelta: alreadyXp ? 0 : trial.xpReward,
        detail: `Cleared ${trial.id}`,
      }),
    });
    if (res.ok) {
      controller?.celebrate?.(trial.track);
      await refreshQuests(doc, controller);
      if (statusEl) statusEl.textContent = `Cleared "${trial.title}"${alreadyXp ? '' : ` (+${trial.xpReward} XP)`}.`;
      return;
    }
    if (statusEl) {
      statusEl.textContent =
        res.status === 403 ? 'Read-only role: trial feedback shown locally.' : 'Could not save trial progress.';
    }
  } catch {
    if (statusEl) statusEl.textContent = 'Network error while saving trial progress.';
  } finally {
    savingTrials.delete(trial.id);
    renderBoard(doc, controller);
  }
}

async function updateQuestProgress(
  doc: Document,
  quest: MergedProcessQuest,
  controller: StageController | null,
  btn: HTMLButtonElement,
): Promise<void> {
  const statusEl = doc.querySelector<HTMLElement>('[data-hud-status]');
  const nextStatus = quest.status === 'complete' ? 'active' : 'complete';
  const xpDelta = nextStatus === 'complete' && quest.xpEarned === 0 ? quest.xpReward : 0;
  btn.disabled = true;
  try {
    const res = await fetch(`/api/quests/${encodeURIComponent(quest.id)}/progress`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        act: quest.act,
        region: quest.track,
        status: nextStatus,
        xpDelta,
        detail: nextStatus === 'complete' ? 'Completed in Adventure HUD' : 'Reopened in Adventure HUD',
      }),
    });
    if (!res.ok) {
      if (statusEl) statusEl.textContent = res.status === 403 ? 'Your role is read-only for quest progress.' : 'Could not save quest update.';
      return;
    }
    if (nextStatus === 'complete') controller?.celebrate?.(quest.track);
    await refreshQuests(doc, controller);
    if (statusEl) statusEl.textContent = nextStatus === 'complete' ? `Recorded "${quest.title}".` : `Reopened "${quest.title}".`;
  } catch {
    if (statusEl) statusEl.textContent = 'Network error while saving quest progress.';
  } finally {
    btn.disabled = false;
  }
}

async function fetchJsonSafe<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function refreshTelemetry(doc: Document): Promise<void> {
  const [starter, checklist, proposals, hold] = await Promise.all([
    fetchJsonSafe<{
      initialized: boolean;
      totalDocuments: number;
      folders: { id: string; title: string; guidePresent: boolean; fileCount: number }[];
    }>('/api/dataroom/starter'),
    fetchJsonSafe<unknown>('/api/checklist'),
    fetchJsonSafe<{ proposals?: unknown[] }>('/api/proposals?view=pending'),
    fetchJsonSafe<{ hold: unknown | null; custodians: unknown[] }>('/api/hold'),
  ]);

  if (starter) {
    telemetry.starterFolders = starter.folders;
    telemetry.foldersTotal = starter.folders.length;
    telemetry.foldersReady = starter.folders.filter((f) => f.guidePresent).length;
    telemetry.starterInitialized = starter.initialized;
    telemetry.totalDocuments = starter.totalDocuments;
  }
  const checklistTelemetry = parseChecklistTelemetry(checklist);
  if (checklistTelemetry) {
    telemetry.checklistMatched = checklistTelemetry.matched;
    telemetry.checklistTotal = checklistTelemetry.total;
  }
  if (proposals?.proposals) {
    telemetry.pendingProposals = proposals.proposals.length;
  }
  if (hold) {
    telemetry.holdActive = hold.hold !== null;
    telemetry.holdCustodians = Array.isArray(hold.custodians) ? hold.custodians.length : 0;
  }
  renderContextCards(doc);
  renderTelemetry(doc);
}

async function refreshQuests(doc: Document, controller: StageController | null): Promise<void> {
  const statusEl = doc.querySelector<HTMLElement>('[data-hud-status]');
  try {
    const res = await fetch('/api/quests', { credentials: 'same-origin' });
    if (!res.ok) {
      if (statusEl) statusEl.textContent = 'Could not load quest progress.';
      return;
    }
    cachedQuests = (await res.json()) as QuestsSummaryResponse;
    renderBoard(doc, controller);
    renderEmberAndForge(doc, cachedQuests.entity);
    if (statusEl) statusEl.textContent = 'Startup campaign synced.';
  } catch {
    if (statusEl) statusEl.textContent = 'Could not reach /api/quests.';
  }
}

export function selectTrackFromStage(doc: Document, controller: StageController | null, trackId: string): void {
  if (!PROCESS_TRACKS.some((t) => t.id === trackId)) return;
  selectedTrack = trackId as ProcessTrackId;
  renderBoard(doc, controller);
  controller?.focusRegion?.(selectedTrack);
}

export async function mountFormationHud(doc: Document = document, controller: StageController | null = null): Promise<void> {
  const root = doc.querySelector<HTMLElement>('[data-quest-hud]');
  if (!root) return;

  for (const track of PROCESS_TRACKS) {
    const btn = doc.querySelector<HTMLButtonElement>(`[data-region-btn="${track.id}"]`);
    btn?.addEventListener('click', () => {
      selectedTrack = track.id;
      renderBoard(doc, controller);
      controller?.focusRegion?.(track.id);
    });
  }

  const starterBtn = doc.querySelector<HTMLButtonElement>('[data-starter-init]');
  const starterStatus = doc.querySelector<HTMLElement>('[data-starter-status]');
  starterBtn?.addEventListener('click', () => {
    void (async () => {
      starterBtn.disabled = true;
      if (starterStatus) starterStatus.textContent = 'Creating missing starter folders...';
      try {
        const res = await fetch('/api/dataroom/starter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (!res.ok) {
          if (starterStatus) {
            starterStatus.textContent = res.status === 403 ? 'Only the room owner can initialize starter folders.' : 'Could not initialize starter folders.';
          }
          return;
        }
        const json = (await res.json()) as {
          created: string[];
          existing: string[];
          summary: { initialized: boolean; totalDocuments: number; folders: { id: string; title: string; guidePresent: boolean; fileCount: number }[] };
        };
        telemetry.starterFolders = json.summary.folders;
        telemetry.foldersTotal = json.summary.folders.length;
        telemetry.foldersReady = json.summary.folders.filter((f) => f.guidePresent).length;
        telemetry.starterInitialized = json.summary.initialized;
        telemetry.totalDocuments = json.summary.totalDocuments;
        controller?.celebrate?.('dataroom-vault');
        renderContextCards(doc);
        renderTelemetry(doc);
        if (starterStatus) {
          starterStatus.textContent =
            json.created.length > 0
              ? `Created ${json.created.length} starter folders in the data room.`
              : 'All 6 starter folders already exist.';
        }
      } catch {
        if (starterStatus) starterStatus.textContent = 'Network error while initializing starter folders.';
      } finally {
        starterBtn.disabled = false;
      }
    })();
  });

  const forgeForm = doc.querySelector<HTMLFormElement>('[data-entity-forge]');
  const forgeStatus = doc.querySelector<HTMLElement>('[data-forge-status]');
  forgeForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      const data = new FormData(forgeForm);
      const entityPath = String(data.get('entityPath') || 'undecided');
      const rawDate = String(data.get('incorporationDate') || '').trim();
      const rawAgent = String(data.get('registeredAgent') || '').trim();
      const filed = data.get('election83bFiled') === 'on';
      if (forgeStatus) forgeStatus.textContent = 'Saving Entity Forge...';
      try {
        const res = await fetch('/api/quests/entity', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entityPath,
            incorporationDate: rawDate || null,
            registeredAgent: rawAgent || null,
            election83bFiled: filed,
          }),
        });
        if (!res.ok) {
          if (forgeStatus) {
            forgeStatus.textContent = res.status === 403 ? 'Only the room owner can save Entity Forge settings.' : 'Could not save Entity Forge settings.';
          }
          return;
        }
        const json = (await res.json()) as { entity: EntityDecisionView | null };
        cachedQuests.entity = json.entity;
        renderEmberAndForge(doc, json.entity);
        controller?.celebrate?.('entity-forge');
        if (forgeStatus) forgeStatus.textContent = 'Saved Entity Forge and updated 83(b) Ember Clock.';
      } catch {
        if (forgeStatus) forgeStatus.textContent = 'Network error while saving Entity Forge.';
      }
    })();
  });

  renderBoard(doc, controller);
  renderEmberAndForge(doc, null);
  await Promise.all([refreshQuests(doc, controller), refreshTelemetry(doc)]);
}

// Keep FOUNDER_TRIALS referenced cleanly in test environments
export const TRIAL_COUNT = FOUNDER_TRIALS.length;
