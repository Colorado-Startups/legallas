// SPDX-License-Identifier: Apache-2.0
// Wires the Act I Formation Quest HUD (/adventure/) to D1 endpoints:
//   GET /api/quests
//   POST /api/quests/:id/progress
//   PUT /api/quests/entity
import type { StageController } from './boot.ts';
import {
  ACT_I_REGIONS,
  formatEmberClock,
  levelProgress,
  mergeActIState,
  type ActIRegionId,
  type EntityDecisionView,
  type MergedQuest,
  type QuestsSummaryResponse,
} from './quests-model.ts';

let selectedRegion: ActIRegionId = 'entity-forge';
let cachedQuests: QuestsSummaryResponse = { quests: [], recentEvents: [], totalXp: 0, level: 1, entity: null };

function renderBoard(doc: Document, controller: StageController | null): void {
  const regions = mergeActIState(cachedQuests.quests);
  const { level, xpInLevel, xpForNext } = levelProgress(cachedQuests.totalXp);

  const levelEl = doc.querySelector<HTMLElement>('[data-hud-level]');
  const xpEl = doc.querySelector<HTMLElement>('[data-hud-xp]');
  const barEl = doc.querySelector<HTMLProgressElement>('[data-hud-xp-bar]');
  if (levelEl) levelEl.textContent = `Level ${level}`;
  if (xpEl) xpEl.textContent = `${cachedQuests.totalXp} XP (${xpInLevel}/${xpForNext} next)`;
  if (barEl) {
    barEl.max = xpForNext;
    barEl.value = xpInLevel;
  }

  for (const reg of regions) {
    const btn = doc.querySelector<HTMLButtonElement>(`[data-region-btn="${reg.region.id}"]`);
    const countEl = doc.querySelector<HTMLElement>(`[data-region-count="${reg.region.id}"]`);
    if (btn) btn.setAttribute('aria-pressed', String(reg.region.id === selectedRegion));
    if (countEl) countEl.textContent = `${reg.completed}/${reg.total}`;
  }

  const active = regions.find((r) => r.region.id === selectedRegion) ?? regions[0]!;
  const boardTitle = doc.querySelector<HTMLElement>('[data-board-title]');
  const boardSub = doc.querySelector<HTMLElement>('[data-board-subtitle]');
  const boardLink = doc.querySelector<HTMLAnchorElement>('[data-board-link]');
  if (boardTitle) boardTitle.textContent = active.region.title;
  if (boardSub) boardSub.textContent = active.region.subtitle;
  if (boardLink) {
    boardLink.href = active.region.deepLink;
    boardLink.textContent = active.region.deepLinkLabel;
  }

  const list = doc.querySelector<HTMLElement>('[data-quest-list]');
  if (list) {
    list.replaceChildren(...active.quests.map((q) => buildQuestRow(doc, q, controller)));
  }

  for (const runeEl of doc.querySelectorAll<HTMLElement>('[data-rune-region]')) {
    runeEl.dataset.active = runeEl.dataset.runeRegion === selectedRegion ? 'true' : 'false';
  }
}

function buildQuestRow(doc: Document, quest: MergedQuest, controller: StageController | null): HTMLLIElement {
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
  btn.textContent = quest.status === 'complete' ? 'Re-open quest' : quest.status === 'active' ? 'Mark complete' : 'Complete quest';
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

async function updateQuestProgress(
  doc: Document,
  quest: MergedQuest,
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
        act: 'formation',
        region: quest.region,
        status: nextStatus,
        xpDelta,
        detail: nextStatus === 'complete' ? 'Completed in Act I HUD' : 'Reopened in Act I HUD',
      }),
    });
    if (!res.ok) {
      if (statusEl) statusEl.textContent = res.status === 403 ? 'Your role is read-only for quest progress.' : 'Could not save quest update.';
      return;
    }
    await refreshHud(doc, controller);
    if (statusEl) statusEl.textContent = nextStatus === 'complete' ? `Recorded "${quest.title}".` : `Reopened "${quest.title}".`;
  } catch {
    if (statusEl) statusEl.textContent = 'Network error while saving quest progress.';
  } finally {
    btn.disabled = false;
  }
}

async function refreshHud(doc: Document, controller: StageController | null): Promise<void> {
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
    if (statusEl) statusEl.textContent = 'Act I Formation board synced.';
  } catch {
    if (statusEl) statusEl.textContent = 'Could not reach /api/quests.';
  }
}

export async function mountFormationHud(doc: Document = document, controller: StageController | null = null): Promise<void> {
  const root = doc.querySelector<HTMLElement>('[data-quest-hud]');
  if (!root) return;

  for (const region of ACT_I_REGIONS) {
    const btn = doc.querySelector<HTMLButtonElement>(`[data-region-btn="${region.id}"]`);
    btn?.addEventListener('click', () => {
      selectedRegion = region.id;
      renderBoard(doc, controller);
      controller?.focusRegion?.(region.id);
    });
  }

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
        if (forgeStatus) forgeStatus.textContent = 'Saved Entity Forge and updated 83(b) Ember Clock.';
      } catch {
        if (forgeStatus) forgeStatus.textContent = 'Network error while saving Entity Forge.';
      }
    })();
  });

  renderBoard(doc, controller);
  renderEmberAndForge(doc, null);
  await refreshHud(doc, controller);
}
