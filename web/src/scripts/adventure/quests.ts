// SPDX-License-Identifier: Apache-2.0
// Wires the Living 3D War Room (/adventure/) to real D1/R2 room state:
//   GET  /api/quests, /api/dataroom/starter, /api/checklist, /api/proposals?view=all, /api/hold
//   PUT  /api/quests/entity, /api/checklist/company, /api/checklist/items/:id/applies, /api/dataroom/upload
//   POST /api/dataroom/starter, /api/dataroom/artifact, /api/proposals/:id/save-to-room, /api/checklist/matches
//   DELETE /api/checklist/matches/:id
import { openAsk } from '../ask-drawer.ts';
import { assistantName } from '../room-names.ts';
import { MISSION_STORAGE_KEY, type StageController } from './boot.ts';
import {
  ENTITY_TO_CHECKLIST_TYPE,
  FOUNDER_MISSIONS,
  PROCESS_TRACKS,
  TRACK_DEFAULT_FOLDER,
  buildCommercialPlaybook,
  buildConflictBrief,
  buildEquityBlueprint,
  calculateSafeModel,
  computeMissionProgress,
  computeRealReadiness,
  formatEmberClock,
  guideSpeechFor,
  parseChecklistTelemetry,
  type ChecklistItemLite,
  type EntityDecisionView,
  type EntityPath,
  type FounderMissionId,
  type MissionActionKind,
  type ProcessTrackId,
  type ProposalLite,
  type QuestsSummaryResponse,
  type RoomSnapshot,
  type TrackVisualState,
} from './quests-model.ts';

let selectedMission: FounderMissionId = 'launch';
let selectedTrack: ProcessTrackId = 'entity-forge';
let folderSyncedTrack: ProcessTrackId | null = null;
let lastUploadedDoc: { id: string; path: string; controlSeq: number | null } | null = null;
let lastMatchedItemId: string | null = null;
let pendingChecklistMatch: { itemId: string; folder: string } | null = null;
let nextActionKind: MissionActionKind = 'focus-station';
let nextActionTrack: ProcessTrackId = 'entity-forge';
const snapshot: RoomSnapshot = {
  entity: null,
  starterInitialized: false,
  foldersReady: 0,
  totalDocuments: 0,
  starterFolders: [],
  checklistItems: [],
  pendingProposals: 0,
  saveableProposals: [],
  holdActive: null,
  holdCustodians: 0,
};

function isMissionId(value: string | null): value is FounderMissionId {
  return FOUNDER_MISSIONS.some((m) => m.id === value);
}

function readInitialMission(): FounderMissionId {
  try {
    const param = new URLSearchParams(window.location.search).get('mission');
    if (isMissionId(param)) return param;
    const saved = window.localStorage.getItem(MISSION_STORAGE_KEY);
    if (isMissionId(saved)) return saved;
  } catch {
    // Storage may be unavailable under restricted browsing modes.
  }
  return 'launch';
}

function writeMissionChoice(id: FounderMissionId): void {
  try {
    window.localStorage.setItem(MISSION_STORAGE_KEY, id);
  } catch {
    // Ignore storage failures.
  }
}

function uploadErrorMessage(status: number, bodyText: string): string {
  let code = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown; field?: unknown };
    if (typeof parsed.error === 'string') code = parsed.error;
  } catch {
    // Fallback to HTTP status text below.
  }
  if (status === 403) return 'Only the room owner can upload directly to War Room folders.';
  if (status === 413 || code === 'too_large') return 'File exceeds the 95 MB upload limit.';
  if (code === 'type_not_allowed') return 'Supported formats: PDF, DOCX, XLSX, PPTX, PNG, JPG, TXT, CSV, MD, ZIP.';
  if (code === 'content_mismatch') return 'File contents do not match its extension.';
  if (code === 'active_content') return 'Upload blocked because executable or embedded script content was detected.';
  if (code === 'pii_in_name' || code === 'pii_in_file') return 'Blocked upload containing a Social Security Number.';
  if (code === 'bad_name') return 'Choose a clean filename other than CLAUDE.md.';
  return 'Could not upload file into the data room.';
}

async function runChecklistMutation(
  doc: Document,
  controller: StageController | null,
  url: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body: Record<string, unknown> | undefined,
  statusTarget: HTMLElement | null,
  successText: string,
): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      if (statusTarget) {
        statusTarget.textContent = res.status === 403 ? 'Your role cannot change checklist matches.' : 'Could not update checklist status.';
      }
      return false;
    }
    if (method !== 'DELETE') controller?.celebrate?.(selectedTrack);
    await refreshAll(doc, controller);
    if (statusTarget) statusTarget.textContent = successText;
    return true;
  } catch {
    if (statusTarget) statusTarget.textContent = 'Network error updating checklist.';
    return false;
  }
}

async function matchDocumentToChecklist(
  doc: Document,
  controller: StageController | null,
  itemId: string,
  documentId: string,
  statusTarget: HTMLElement | null,
  successMessage: string,
  restoreUploaded: { id: string; path: string; controlSeq: number | null } | null,
): Promise<boolean> {
  const prevMatchedId = lastMatchedItemId;
  lastUploadedDoc = null;
  lastMatchedItemId = itemId;
  const ok = await runChecklistMutation(
    doc,
    controller,
    '/api/checklist/matches',
    'POST',
    { itemId, documentId, signed: 'yes' },
    statusTarget,
    successMessage,
  );
  if (!ok) {
    lastUploadedDoc = restoreUploaded;
    lastMatchedItemId = prevMatchedId;
    renderAll(doc, controller);
  }
  return ok;
}

async function uploadRoomFile(
  doc: Document,
  controller: StageController | null,
  file: File,
  folder: string,
  autoMatchItemId?: string,
): Promise<void> {
  const statusEl = doc.querySelector<HTMLElement>('[data-upload-status]');
  const progressEl = doc.querySelector<HTMLProgressElement>('[data-upload-progress]');
  const browseBtn = doc.querySelector<HTMLButtonElement>('[data-upload-browse]');

  if (file.size === 0) {
    if (statusEl) statusEl.textContent = 'File is empty and cannot be uploaded.';
    return;
  }
  if (file.size > 95 * 1024 * 1024) {
    if (statusEl) statusEl.textContent = 'File exceeds the 95 MB upload limit.';
    return;
  }

  if (browseBtn) browseBtn.disabled = true;
  if (progressEl) {
    progressEl.hidden = false;
    progressEl.value = 0;
  }
  if (statusEl) statusEl.textContent = `Uploading ${file.name} into ${folder}...`;

  const result = await new Promise<{ ok: true; data: { id: string; path: string; controlSeq: number | null; alreadySaved: boolean } } | { ok: false; status: number; bodyText: string }>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', '/api/dataroom/upload');
    xhr.setRequestHeader('X-Upload-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Upload-Folder', folder);
    xhr.upload.addEventListener('progress', (event) => {
      if (progressEl && event.lengthComputable && event.total > 0) {
        progressEl.value = Math.round((event.loaded / event.total) * 100);
      }
    });
    xhr.addEventListener('load', () => {
      if (xhr.status === 200 || xhr.status === 201) {
        try {
          const data = JSON.parse(xhr.responseText) as { id: string; path: string; controlSeq: number | null; alreadySaved: boolean };
          resolve({ ok: true, data });
          return;
        } catch {
          resolve({ ok: false, status: xhr.status, bodyText: '' });
          return;
        }
      }
      resolve({ ok: false, status: xhr.status, bodyText: xhr.responseText });
    });
    xhr.addEventListener('error', () => resolve({ ok: false, status: 0, bodyText: '' }));
    xhr.send(file);
  });

  if (browseBtn) browseBtn.disabled = false;
  if (progressEl) progressEl.hidden = true;

  if (!result.ok) {
    if (statusEl) statusEl.textContent = uploadErrorMessage(result.status, result.bodyText);
    return;
  }

  const uploaded = result.data;
  if (autoMatchItemId) {
    await matchDocumentToChecklist(
      doc,
      controller,
      autoMatchItemId,
      uploaded.id,
      statusEl,
      `Uploaded ${uploaded.path}${uploaded.controlSeq ? ` (#${uploaded.controlSeq})` : ''} and marked checklist item In place.`,
      null,
    );
    return;
  }

  lastUploadedDoc = { id: uploaded.id, path: uploaded.path, controlSeq: uploaded.controlSeq };
  controller?.celebrate?.(selectedTrack);
  await refreshAll(doc, controller);
  if (statusEl) {
    const tag = uploaded.controlSeq ? ` (#${uploaded.controlSeq})` : '';
    statusEl.textContent = uploaded.alreadySaved
      ? `Matched existing ${uploaded.path}${tag} in the room.`
      : `Uploaded ${uploaded.path}${tag}. Link it below or pick another file.`;
  }
}

function renderSafeSimulator(doc: Document): ReturnType<typeof calculateSafeModel> | null {
  const form = doc.querySelector<HTMLFormElement>('[data-safe-form]');
  if (!form) return null;
  const data = new FormData(form);
  const instrumentRaw = String(data.get('instrument') || 'post_money_safe');
  const instrument =
    instrumentRaw === 'pre_money_safe' || instrumentRaw === 'priced_equity' ? instrumentRaw : 'post_money_safe';
  const model = calculateSafeModel({
    raiseUsd: Number(data.get('raiseUsd') || 1_000_000),
    capUsd: Number(data.get('capUsd') || 10_000_000),
    optionPoolPct: Number(data.get('optionPoolPct') || 10),
    instrument,
  });

  const barFounders = doc.querySelector<HTMLElement>('[data-bar-founders]');
  const barInvestors = doc.querySelector<HTMLElement>('[data-bar-investors]');
  const barPool = doc.querySelector<HTMLElement>('[data-bar-pool]');
  const readout = doc.querySelector<HTMLElement>('[data-safe-readout]');
  if (barFounders) barFounders.style.width = `${model.foundersPct}%`;
  if (barInvestors) barInvestors.style.width = `${model.investorPct}%`;
  if (barPool) barPool.style.width = `${model.optionPoolPct}%`;
  if (readout) {
    readout.textContent = `Founders ${model.foundersPct.toFixed(1)}% · Investors ${model.investorPct.toFixed(1)}% · Pool ${model.optionPoolPct.toFixed(1)}%`;
  }
  return model;
}

const CHKL_PRIORITY: Readonly<Record<string, number>> = {
  missing: 0,
  if_applies: 1,
  check: 2,
  in_place: 3,
  not_applicable: 4,
};

function renderStationChecklist(
  doc: Document,
  controller: StageController | null,
  trackId: Exclude<ProcessTrackId, 'dataroom-vault'>,
  items: readonly ChecklistItemLite[],
): void {
  const list = doc.querySelector<HTMLElement>(`[data-station-checklist="${trackId}"]`);
  if (!list) return;
  const prio = (item: ChecklistItemLite) => (item.id === lastMatchedItemId ? -1 : (CHKL_PRIORITY[item.status] ?? 9));
  const visible = items
    .filter((i) => i.status !== 'not_yet')
    .sort((a, b) => prio(a) - prio(b));
  if (visible.length === 0) {
    const empty = doc.createElement('li');
    empty.className = 't-caption hud-muted';
    empty.textContent = 'Set Entity Forge or upload room proofs to unlock and track items here.';
    list.replaceChildren(empty);
    return;
  }
  const statusEl = doc.querySelector<HTMLElement>('[data-upload-status]');
  const rows = visible.slice(0, 10).map((item) => {
    const li = doc.createElement('li');
    li.className = 'hud-mini-row';
    li.dataset.checklistItemId = item.id;

    const meta = doc.createElement('div');
    meta.className = 'hud-mini-meta';
    const title = doc.createElement('span');
    title.className = 't-small';
    title.textContent = item.title;
    const chip = doc.createElement('span');
    chip.className = item.status === 'in_place' ? 'c-chip hud-chip-done' : 'c-chip';
    chip.textContent =
      item.status === 'in_place'
        ? 'In place'
        : item.status === 'check'
          ? 'Check'
          : item.status === 'not_applicable'
            ? 'N/A'
            : 'Open';
    meta.append(title, chip);
    li.appendChild(meta);

    const actions = doc.createElement('div');
    actions.className = 'hud-mini-actions';

    for (const match of item.matches ?? []) {
      const tagWrap = doc.createElement('span');
      tagWrap.className = 'hud-mini-actions';
      if (match.href) {
        const link = doc.createElement('a');
        link.className = 't-caption u-mono';
        link.href = match.href;
        link.textContent = match.control ? `${match.where} (#${match.control})` : match.where;
        tagWrap.appendChild(link);
      } else {
        const span = doc.createElement('span');
        span.className = 't-caption u-mono hud-muted';
        span.textContent = match.where;
        tagWrap.appendChild(span);
      }
      const unlinkBtn = doc.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.className = 'c-button c-button--quiet';
      unlinkBtn.textContent = 'Unlink';
      unlinkBtn.addEventListener('click', () => {
        unlinkBtn.disabled = true;
        void runChecklistMutation(
          doc,
          controller,
          `/api/checklist/matches/${encodeURIComponent(match.id)}`,
          'DELETE',
          undefined,
          statusEl,
          `Removed link from "${item.title}".`,
        );
      });
      tagWrap.appendChild(unlinkBtn);
      actions.appendChild(tagWrap);
    }

    if (item.status === 'not_applicable') {
      const restoreBtn = doc.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'c-button c-button--quiet';
      restoreBtn.textContent = 'Restore';
      restoreBtn.addEventListener('click', () => {
        restoreBtn.disabled = true;
        void runChecklistMutation(
          doc,
          controller,
          `/api/checklist/items/${encodeURIComponent(item.id)}/applies`,
          'PUT',
          { applies: true },
          statusEl,
          `Restored "${item.title}" to active checklist.`,
        );
      });
      actions.appendChild(restoreBtn);
    } else if (item.status !== 'in_place') {
      const uploadBtn = doc.createElement('button');
      uploadBtn.type = 'button';
      uploadBtn.className = 'c-button';
      uploadBtn.textContent = 'Upload proof';
      uploadBtn.addEventListener('click', () => {
        const picker = doc.querySelector<HTMLInputElement>('[data-checklist-upload-input]');
        if (!picker) return;
        pendingChecklistMatch = { itemId: item.id, folder: TRACK_DEFAULT_FOLDER[trackId] };
        picker.value = '';
        picker.click();
      });
      const naBtn = doc.createElement('button');
      naBtn.type = 'button';
      naBtn.className = 'c-button c-button--quiet';
      naBtn.textContent = 'N/A';
      naBtn.addEventListener('click', () => {
        naBtn.disabled = true;
        void runChecklistMutation(
          doc,
          controller,
          `/api/checklist/items/${encodeURIComponent(item.id)}/applies`,
          'PUT',
          { applies: false },
          statusEl,
          `Marked "${item.title}" N/A.`,
        );
      });
      actions.append(uploadBtn, naBtn);
    }

    if (actions.childElementCount > 0) li.appendChild(actions);
    return li;
  });
  list.replaceChildren(...rows);
}

function renderVaultPanel(doc: Document, controller: StageController | null): void {
  const starterList = doc.querySelector<HTMLElement>('[data-starter-folders]');
  const starterBtn = doc.querySelector<HTMLButtonElement>('[data-starter-init]');
  const starterStatus = doc.querySelector<HTMLElement>('[data-starter-status]');

  if (starterList) {
    const nodes = snapshot.starterFolders.map((folder) => {
      const li = doc.createElement('li');
      li.className = 'hud-folder-row';
      const label = doc.createElement('span');
      label.className = 'u-mono t-small';
      label.textContent = folder.id;
      const badge = doc.createElement('span');
      badge.className = folder.guidePresent && folder.fileCount > 0 ? 'c-chip hud-chip-done' : 'c-chip';
      badge.textContent = folder.guidePresent ? `Guide · ${folder.fileCount} files` : 'Missing';
      li.append(label, badge);
      return li;
    });
    starterList.replaceChildren(...nodes);
  }
  if (starterBtn) {
    starterBtn.textContent = snapshot.starterInitialized ? 'Verify 6 starter folders' : 'Forge 6 starter folders';
  }
  if (starterStatus && snapshot.starterInitialized && !starterStatus.textContent) {
    starterStatus.textContent = `All 6 starter folders are live (${snapshot.totalDocuments} room docs).`;
  }

  const propCount = doc.querySelector<HTMLElement>('[data-proposals-count]');
  if (propCount) propCount.textContent = `${snapshot.pendingProposals} pending · Open Proposals`;

  const propList = doc.querySelector<HTMLElement>('[data-proposal-save-list]');
  if (propList) {
    if (snapshot.saveableProposals.length === 0) {
      const empty = doc.createElement('li');
      empty.className = 't-caption hud-muted';
      empty.textContent = 'No approved unfiled AI drafts right now. Approve a draft in Proposals to archive it into a starter folder.';
      propList.replaceChildren(empty);
    } else {
      const nodes = snapshot.saveableProposals.slice(0, 4).map((p) => {
        const li = doc.createElement('li');
        li.className = 'hud-folder-row';
        const title = doc.createElement('span');
        title.className = 't-small';
        title.textContent = p.title;
        const saveBtn = doc.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'c-button c-button--quiet';
        saveBtn.textContent = 'Archive to 01_Formation';
        saveBtn.addEventListener('click', () => {
          void archiveProposal(doc, controller, p.id, saveBtn);
        });
        li.append(title, saveBtn);
        return li;
      });
      propList.replaceChildren(...nodes);
    }
  }
}

async function archiveProposal(doc: Document, controller: StageController | null, proposalId: string, btn: HTMLButtonElement): Promise<void> {
  const starterStatus = doc.querySelector<HTMLElement>('[data-starter-status]');
  btn.disabled = true;
  try {
    const res = await fetch(`/api/proposals/${encodeURIComponent(proposalId)}/save-to-room`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: '01_Formation' }),
    });
    if (!res.ok) {
      if (starterStatus) starterStatus.textContent = res.status === 403 ? 'Only the owner can save proposals to folders.' : 'Could not archive proposal.';
      return;
    }
    const saved = (await res.json()) as { path: string; controlSeq: number | null };
    controller?.celebrate?.('dataroom-vault');
    await refreshAll(doc, controller);
    if (starterStatus) {
      starterStatus.textContent = `Archived ${saved.path}${saved.controlSeq ? ` (#${saved.controlSeq})` : ''}.`;
    }
  } catch {
    if (starterStatus) starterStatus.textContent = 'Network error archiving proposal.';
  } finally {
    btn.disabled = false;
  }
}

function syncUploadControls(
  doc: Document,
  controller: StageController | null,
  readiness: ReturnType<typeof computeRealReadiness>,
): void {
  const folderSelect = doc.querySelector<HTMLSelectElement>('[data-upload-folder]');
  if (folderSelect && folderSyncedTrack !== selectedTrack) {
    folderSelect.value = TRACK_DEFAULT_FOLDER[selectedTrack];
    folderSyncedTrack = selectedTrack;
  }

  const matchBar = doc.querySelector<HTMLElement>('[data-upload-match-bar]');
  const matchSelect = doc.querySelector<HTMLSelectElement>('[data-upload-match-select]');
  const matchBtn = doc.querySelector<HTMLButtonElement>('[data-upload-match-btn]');
  if (!matchBar || !matchSelect || !matchBtn) return;

  if (!lastUploadedDoc) {
    matchBar.hidden = true;
    return;
  }

  const openItems = readiness.byTrack[selectedTrack].checklistSlice.filter((i) => i.status !== 'not_applicable' && i.status !== 'not_yet');
  const candidateItems =
    openItems.length > 0
      ? openItems
      : snapshot.checklistItems.filter((i) => i.status === 'missing' || i.status === 'if_applies' || i.status === 'check');

  if (candidateItems.length === 0) {
    matchBar.hidden = true;
    return;
  }

  const options = candidateItems.slice(0, 20).map((item) => {
    const opt = doc.createElement('option');
    opt.value = item.id;
    opt.textContent = item.title;
    return opt;
  });
  matchSelect.replaceChildren(...options);
  matchBar.hidden = false;
  void controller;
}

function renderAll(doc: Document, controller: StageController | null): void {
  const readiness = computeRealReadiness(snapshot, selectedTrack);
  const missionState = computeMissionProgress(selectedMission, readiness, snapshot);
  const activeTrack = PROCESS_TRACKS.find((t) => t.id === selectedTrack) ?? PROCESS_TRACKS[0]!;
  const guideName = assistantName();

  for (const btn of doc.querySelectorAll<HTMLButtonElement>('[data-mission-btn]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.missionBtn === missionState.mission.id));
  }
  const missionSummaryEl = doc.querySelector<HTMLElement>('[data-mission-summary]');
  if (missionSummaryEl) {
    missionSummaryEl.textContent = `${missionState.mission.title} (${missionState.pct}%): ${missionState.mission.summary}`;
  }

  const rankEl = doc.querySelector<HTMLElement>('[data-hud-rank]');
  const barEl = doc.querySelector<HTMLProgressElement>('[data-hud-xp-bar]');
  if (rankEl) rankEl.textContent = `${readiness.tier} · ${readiness.overallPct}%`;
  if (barEl) {
    barEl.max = 100;
    barEl.value = readiness.overallPct;
  }

  for (const track of PROCESS_TRACKS) {
    const tr = readiness.byTrack[track.id];
    const btn = doc.querySelector<HTMLButtonElement>(`[data-region-btn="${track.id}"]`);
    const badge = doc.querySelector<HTMLElement>(`[data-region-count="${track.id}"]`);
    if (btn) {
      btn.setAttribute('aria-pressed', String(track.id === selectedTrack));
      btn.dataset.inMission = missionState.mission.tracks.includes(track.id) ? 'true' : 'false';
    }
    if (badge) badge.textContent = tr.badgeText;
  }

  const boardTitle = doc.querySelector<HTMLElement>('[data-board-title]');
  const boardSub = doc.querySelector<HTMLElement>('[data-board-subtitle]');
  const boardLink = doc.querySelector<HTMLAnchorElement>('[data-board-link]');
  if (boardTitle) boardTitle.textContent = activeTrack.title;
  if (boardSub) boardSub.textContent = activeTrack.subtitle;
  if (boardLink) {
    boardLink.href = activeTrack.deepLink;
    boardLink.textContent = activeTrack.deepLinkLabel;
  }

  // Show only the selected station's real action panel
  for (const panel of doc.querySelectorAll<HTMLElement>('[data-station-panel]')) {
    panel.hidden = panel.dataset.stationPanel !== selectedTrack;
  }

  // Live interactive station checklists + shared upload controls
  renderStationChecklist(doc, controller, 'entity-forge', readiness.byTrack['entity-forge'].checklistSlice);
  renderStationChecklist(doc, controller, 'ip-team', readiness.byTrack['ip-team'].checklistSlice);
  renderStationChecklist(doc, controller, 'commercial-ops', readiness.byTrack['commercial-ops'].checklistSlice);
  renderStationChecklist(doc, controller, 'fundraising-round', readiness.byTrack['fundraising-round'].checklistSlice);
  renderStationChecklist(doc, controller, 'litigation-shield', readiness.byTrack['litigation-shield'].checklistSlice);
  syncUploadControls(doc, controller, readiness);
  renderVaultPanel(doc, controller);
  renderSafeSimulator(doc);

  const holdSummary = doc.querySelector<HTMLElement>('[data-hold-summary]');
  if (holdSummary) {
    holdSummary.textContent =
      snapshot.holdActive === true
        ? `ACTIVE LEGAL HOLD: ${snapshot.holdCustodians} custodian row(s) recorded in /hold/.`
        : snapshot.holdActive === false
          ? 'Standby: no legal hold active. Use /hold/ immediately if dispute risk arises.'
          : 'Open /hold/ to manage legal holds and custodian notices.';
  }

  // Filter Clause Runes to active station
  for (const runeEl of doc.querySelectorAll<HTMLElement>('[data-rune-region]')) {
    runeEl.dataset.active = runeEl.dataset.runeRegion === selectedTrack ? 'true' : 'false';
  }

  // Update in-stage RPG Dialogue Bar & 1-click next step action
  const speechEl = doc.querySelector<HTMLElement>('[data-guide-speech]');
  const promptsEl = doc.querySelector<HTMLElement>('[data-guide-prompts]');
  const nextBtn = doc.querySelector<HTMLButtonElement>('[data-guide-next-btn]');
  if (speechEl) speechEl.textContent = guideSpeechFor(selectedTrack, guideName, readiness, snapshot);
  nextActionKind = missionState.nextActionKind;
  nextActionTrack = missionState.nextTrackId;
  if (nextBtn) {
    nextBtn.hidden = false;
    nextBtn.textContent = missionState.nextActionLabel;
  }
  if (promptsEl) {
    const buttons = activeTrack.askPrompts.map((p) => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'c-button c-button--quiet adv-prompt-btn';
      btn.textContent = p.label;
      btn.addEventListener('click', () => {
        openAsk(p.question, btn);
      });
      return btn;
    });
    promptsEl.replaceChildren(...buttons);
  }

  // Push real world state into the 3D citadel monuments & projected pins
  if (controller?.setWorldState) {
    const trackStates: Record<string, TrackVisualState> = {};
    const trackPcts: Record<string, number> = {};
    const trackBadges: Record<string, string> = {};
    for (const track of PROCESS_TRACKS) {
      const tr = readiness.byTrack[track.id];
      trackStates[track.id] = tr.state;
      trackPcts[track.id] = tr.pct;
      trackBadges[track.id] = tr.badgeText;
    }
    controller.setWorldState({
      activeTrackId: selectedTrack,
      trackStates,
      trackPcts,
      trackBadges,
      folderFileCounts: readiness.folderFileCounts,
      emberStatus: snapshot.entity?.emberStatus ?? 'unscheduled',
      holdActive: snapshot.holdActive,
      missionTracks: missionState.mission.tracks,
    });
  }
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

async function fetchJsonSafe<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function refreshAll(doc: Document, controller: StageController | null): Promise<void> {
  const statusEl = doc.querySelector<HTMLElement>('[data-hud-status]');
  const [questsRes, starter, checklist, pendingRes, decidedRes, hold] = await Promise.all([
    fetchJsonSafe<QuestsSummaryResponse>('/api/quests'),
    fetchJsonSafe<{
      initialized: boolean;
      totalDocuments: number;
      folders: { id: string; title: string; guidePresent: boolean; fileCount: number }[];
    }>('/api/dataroom/starter'),
    fetchJsonSafe<unknown>('/api/checklist'),
    fetchJsonSafe<{ proposals?: ProposalLite[] }>('/api/proposals?view=pending'),
    fetchJsonSafe<{ proposals?: ProposalLite[] }>('/api/proposals?view=decided'),
    fetchJsonSafe<{ hold: unknown | null; custodians: unknown[] }>('/api/hold'),
  ]);

  if (questsRes) {
    snapshot.entity = questsRes.entity;
    renderEmberAndForge(doc, questsRes.entity);
  }
  if (starter) {
    snapshot.starterFolders = starter.folders;
    snapshot.foldersReady = starter.folders.filter((f) => f.guidePresent).length;
    snapshot.starterInitialized = starter.initialized;
    snapshot.totalDocuments = starter.totalDocuments;
  }
  const check = parseChecklistTelemetry(checklist);
  if (check) {
    snapshot.checklistItems = check.items;
  }
  if (pendingRes?.proposals) {
    snapshot.pendingProposals = pendingRes.proposals.length;
  }
  if (decidedRes?.proposals) {
    snapshot.saveableProposals = decidedRes.proposals.filter(
      (p) => p.status === 'approved' && !p.visual && p.kind !== 'checklist_update',
    );
  }
  if (hold) {
    snapshot.holdActive = hold.hold !== null;
    snapshot.holdCustodians = Array.isArray(hold.custodians) ? hold.custodians.length : 0;
  }

  renderAll(doc, controller);
  if (statusEl) {
    statusEl.textContent = questsRes
      ? `Synced live room metrics (${snapshot.totalDocuments} docs).`
      : 'Offline or read-only room view.';
  }
}

async function saveRoomArtifact(
  doc: Document,
  controller: StageController | null,
  statusEl: HTMLElement | null,
  btn: HTMLButtonElement | null,
  trackId: ProcessTrackId,
  payload: { folder: string; filename: string; title: string; markdown: string },
): Promise<void> {
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = `Saving ${payload.filename} to ${payload.folder}...`;
  try {
    const res = await fetch('/api/dataroom/artifact', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      if (statusEl) {
        statusEl.textContent =
          res.status === 403
            ? 'Only the room owner can save records directly to folders.'
            : res.status === 422
              ? 'Blocked potential Social Security Number in text.'
              : 'Could not save record to data room.';
      }
      return;
    }
    const saved = (await res.json()) as { path: string; controlSeq: number | null; alreadySaved: boolean };
    controller?.celebrate?.(trackId);
    await refreshAll(doc, controller);
    if (statusEl) {
      statusEl.textContent = saved.alreadySaved
        ? `Matched existing ${saved.path}${saved.controlSeq ? ` (#${saved.controlSeq})` : ''}.`
        : `Saved ${saved.path}${saved.controlSeq ? ` (#${saved.controlSeq})` : ''} into the room.`;
    }
  } catch {
    if (statusEl) statusEl.textContent = 'Network error saving record to data room.';
  } finally {
    if (btn) btn.disabled = false;
  }
}

function selectTrack(doc: Document, controller: StageController | null, trackId: ProcessTrackId): void {
  selectedTrack = trackId;
  renderAll(doc, controller);
  controller?.focusRegion?.(trackId);
}

export function selectTrackFromStage(doc: Document, controller: StageController | null, trackId: string): void {
  if (!PROCESS_TRACKS.some((t) => t.id === trackId)) return;
  selectTrack(doc, controller, trackId as ProcessTrackId);
}

function wireDropTarget(
  target: HTMLElement | null,
  onActive: (over: boolean) => void,
  onFile: (file: File) => void,
): void {
  if (!target) return;
  let depth = 0;
  target.addEventListener('dragenter', (event) => {
    event.preventDefault();
    depth += 1;
    onActive(true);
  });
  target.addEventListener('dragover', (event) => {
    event.preventDefault();
    onActive(true);
  });
  target.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) onActive(false);
  });
  target.addEventListener('drop', (event) => {
    event.preventDefault();
    depth = 0;
    onActive(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) onFile(file);
  });
}

export async function mountFormationHud(doc: Document = document, controller: StageController | null = null): Promise<void> {
  const root = doc.querySelector<HTMLElement>('[data-quest-hud]');
  if (!root) return;

  selectedMission = readInitialMission();
  const initialMissionDef = FOUNDER_MISSIONS.find((m) => m.id === selectedMission) ?? FOUNDER_MISSIONS[0]!;
  selectedTrack = initialMissionDef.defaultTrack;

  for (const m of FOUNDER_MISSIONS) {
    const btn = doc.querySelector<HTMLButtonElement>(`[data-mission-btn="${m.id}"]`);
    btn?.addEventListener('click', () => {
      selectedMission = m.id;
      writeMissionChoice(m.id);
      const nextTrack = m.tracks.includes(selectedTrack) ? selectedTrack : m.defaultTrack;
      selectTrack(doc, controller, nextTrack);
    });
  }

  for (const track of PROCESS_TRACKS) {
    const btn = doc.querySelector<HTMLButtonElement>(`[data-region-btn="${track.id}"]`);
    btn?.addEventListener('click', () => {
      selectTrack(doc, controller, track.id);
    });
  }

  const uploadInput = doc.querySelector<HTMLInputElement>('[data-upload-input]');
  const checklistUploadInput = doc.querySelector<HTMLInputElement>('[data-checklist-upload-input]');
  const folderSelect = doc.querySelector<HTMLSelectElement>('[data-upload-folder]');
  const activeUploadFolder = () => folderSelect?.value || TRACK_DEFAULT_FOLDER[selectedTrack];

  doc.querySelector<HTMLButtonElement>('[data-upload-browse]')?.addEventListener('click', () => {
    if (!uploadInput) return;
    uploadInput.value = '';
    uploadInput.click();
  });

  uploadInput?.addEventListener('change', () => {
    const file = uploadInput.files?.[0];
    if (file) void uploadRoomFile(doc, controller, file, activeUploadFolder());
  });

  checklistUploadInput?.addEventListener('change', () => {
    const file = checklistUploadInput.files?.[0];
    const pending = pendingChecklistMatch;
    pendingChecklistMatch = null;
    if (file && pending) void uploadRoomFile(doc, controller, file, pending.folder, pending.itemId);
  });

  const stageDropOverlay = doc.querySelector<HTMLElement>('[data-stage-drop-overlay]');
  const stageDropLabel = doc.querySelector<HTMLElement>('[data-stage-drop-label]');
  wireDropTarget(
    doc.querySelector<HTMLElement>('.adv-stage__viewport'),
    (over) => {
      if (stageDropOverlay) stageDropOverlay.hidden = !over;
      if (over && stageDropLabel) {
        stageDropLabel.textContent = `Drop file to upload into ${activeUploadFolder()}`;
      }
    },
    (file) => {
      void uploadRoomFile(doc, controller, file, activeUploadFolder());
    },
  );

  const consoleDropzone = doc.querySelector<HTMLElement>('[data-station-dropzone]');
  wireDropTarget(
    consoleDropzone,
    (over) => {
      if (consoleDropzone) consoleDropzone.dataset.dragActive = over ? 'true' : 'false';
    },
    (file) => {
      void uploadRoomFile(doc, controller, file, activeUploadFolder());
    },
  );

  doc.querySelector<HTMLButtonElement>('[data-upload-match-btn]')?.addEventListener('click', () => {
    const matchSelect = doc.querySelector<HTMLSelectElement>('[data-upload-match-select]');
    const matchBtn = doc.querySelector<HTMLButtonElement>('[data-upload-match-btn]');
    const statusEl = doc.querySelector<HTMLElement>('[data-upload-status]');
    const itemId = matchSelect?.value || '';
    const uploaded = lastUploadedDoc;
    if (!uploaded || !itemId) return;
    void (async () => {
      if (matchBtn) matchBtn.disabled = true;
      await matchDocumentToChecklist(
        doc,
        controller,
        itemId,
        uploaded.id,
        statusEl,
        `Matched ${uploaded.path} to checklist item.`,
        uploaded,
      );
      if (matchBtn) matchBtn.disabled = false;
    })();
  });

  doc.querySelector<HTMLButtonElement>('[data-guide-next-btn]')?.addEventListener('click', () => {
    if (nextActionKind === 'forge-folders') {
      selectTrack(doc, controller, 'dataroom-vault');
      doc.querySelector<HTMLButtonElement>('[data-starter-init]')?.click();
      return;
    }
    if (nextActionKind === 'open-hold') {
      if (selectedTrack !== 'litigation-shield') {
        selectTrack(doc, controller, 'litigation-shield');
      } else {
        window.location.assign('/hold/');
      }
      return;
    }
    if (nextActionKind === 'upload-doc') {
      if (selectedTrack !== nextActionTrack) selectTrack(doc, controller, nextActionTrack);
      if (uploadInput) {
        uploadInput.value = '';
        uploadInput.click();
      }
      return;
    }
    selectTrack(doc, controller, nextActionTrack);
  });

  doc.querySelector<HTMLButtonElement>('[data-guide-ask-btn]')?.addEventListener('click', (event) => {
    const active = PROCESS_TRACKS.find((t) => t.id === selectedTrack) ?? PROCESS_TRACKS[0]!;
    openAsk(active.askPrompts[0]?.question, event.currentTarget as HTMLElement);
  });

  // 1. Entity Forge + Checklist sync
  const forgeForm = doc.querySelector<HTMLFormElement>('[data-entity-forge]');
  const forgeStatus = doc.querySelector<HTMLElement>('[data-forge-status]');
  forgeForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      const submitBtn = forgeForm.querySelector<HTMLButtonElement>('[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      const data = new FormData(forgeForm);
      const entityPath = String(data.get('entityPath') || 'undecided') as EntityPath;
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
          if (forgeStatus) forgeStatus.textContent = res.status === 403 ? 'Only the room owner can save Entity Forge.' : 'Could not save Entity Forge.';
          return;
        }
        // Best-effort sync to /api/checklist/company for matching baseline entity types
        const mappedType = ENTITY_TO_CHECKLIST_TYPE[entityPath];
        if (mappedType) {
          await fetch('/api/checklist/company', {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entityType: mappedType, ...(rawDate ? { formationDate: rawDate } : {}) }),
          }).catch(() => undefined);
        }
        controller?.celebrate?.('entity-forge');
        await refreshAll(doc, controller);
        if (forgeStatus) forgeStatus.textContent = 'Saved Entity Forge, 83(b) Ember Clock, and Company Checklist.';
      } catch {
        if (forgeStatus) forgeStatus.textContent = 'Network error saving Entity Forge.';
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    })();
  });

  // 2. Starter Data Room Folders
  const starterBtn = doc.querySelector<HTMLButtonElement>('[data-starter-init]');
  const starterStatus = doc.querySelector<HTMLElement>('[data-starter-status]');
  starterBtn?.addEventListener('click', () => {
    void (async () => {
      starterBtn.disabled = true;
      if (starterStatus) starterStatus.textContent = 'Forging 6 starter folders...';
      try {
        const res = await fetch('/api/dataroom/starter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (!res.ok) {
          if (starterStatus) starterStatus.textContent = res.status === 403 ? 'Only the room owner can forge starter folders.' : 'Could not initialize starter folders.';
          return;
        }
        const json = (await res.json()) as { created: string[] };
        controller?.celebrate?.('dataroom-vault');
        await refreshAll(doc, controller);
        if (starterStatus) {
          starterStatus.textContent = json.created.length > 0 ? `Created ${json.created.length} starter folders in the data room.` : 'All 6 starter folders already exist.';
        }
      } catch {
        if (starterStatus) starterStatus.textContent = 'Network error initializing starter folders.';
      } finally {
        starterBtn.disabled = false;
      }
    })();
  });

  // 3. Equity & IP Blueprint Save
  const equityForm = doc.querySelector<HTMLFormElement>('[data-equity-form]');
  equityForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const d = new FormData(equityForm);
    const md = buildEquityBlueprint({
      founderCount: Number(d.get('founderCount') || 2),
      vestingYears: Number(d.get('vestingYears') || 4),
      cliffMonths: Number(d.get('cliffMonths') || 12),
      optionPoolPct: Number(d.get('optionPoolPct') || 10),
      allPiiaSigned: d.get('allPiiaSigned') === 'on',
    });
    void saveRoomArtifact(
      doc,
      controller,
      doc.querySelector('[data-equity-status]'),
      doc.querySelector<HTMLButtonElement>('[data-equity-save]'),
      'ip-team',
      {
        folder: '02_Equity_and_Cap_Table',
        filename: 'founder-equity-blueprint.md',
        title: 'Founder Equity & IP Allocation Blueprint',
        markdown: md,
      },
    );
  });

  // 4. Commercial Guardrails Save
  const opsForm = doc.querySelector<HTMLFormElement>('[data-ops-form]');
  opsForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const d = new FormData(opsForm);
    const md = buildCommercialPlaybook({
      governingState: String(d.get('governingState') || 'Delaware'),
      liabilityMonths: Number(d.get('liabilityMonths') || 12),
      paymentDays: Number(d.get('paymentDays') || 30),
    });
    void saveRoomArtifact(
      doc,
      controller,
      doc.querySelector('[data-ops-status]'),
      doc.querySelector<HTMLButtonElement>('[data-ops-save]'),
      'commercial-ops',
      {
        folder: '04_Commercial_and_Hiring',
        filename: 'commercial-guardrails-playbook.md',
        title: 'Commercial & Contract Risk Guardrails Playbook',
        markdown: md,
      },
    );
  });

  // 5. SAFE Dilution Live Calculator & Save + Stress-Test Ask
  const safeForm = doc.querySelector<HTMLFormElement>('[data-safe-form]');
  safeForm?.addEventListener('input', () => {
    renderSafeSimulator(doc);
  });
  safeForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const model = renderSafeSimulator(doc);
    if (!model) return;
    void saveRoomArtifact(
      doc,
      controller,
      doc.querySelector('[data-safe-status]'),
      doc.querySelector<HTMLButtonElement>('[data-safe-save]'),
      'fundraising-round',
      {
        folder: '05_Fundraising',
        filename: 'financing-round-model.md',
        title: 'Financing Round Dilution Model',
        markdown: model.summaryMarkdown,
      },
    );
  });
  doc.querySelector<HTMLButtonElement>('[data-safe-stress]')?.addEventListener('click', (event) => {
    const model = renderSafeSimulator(doc);
    const prompt = model
      ? `Stress-test a $${model.raiseUsd.toLocaleString('en-US')} raise at a $${model.capUsd.toLocaleString('en-US')} cap with ${model.optionPoolPct}% option pool (${model.investorPct}% investor slice) against SEC Form D rules and side-letter MFN risks.`
      : 'Compare post-money SAFE dilution caps versus convertible notes and priced preferred equity.';
    openAsk(prompt, event.currentTarget as HTMLElement);
  });

  // 6. Conflict & Preservation Brief Save
  const conflictForm = doc.querySelector<HTMLFormElement>('[data-conflict-form]');
  conflictForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const d = new FormData(conflictForm);
    const label = String(d.get('matterLabel') || 'Dispute triage').trim();
    const md = buildConflictBrief({
      matterLabel: label,
      counterparty: String(d.get('counterparty') || ''),
      custodians: String(d.get('custodians') || ''),
      notes: String(d.get('notes') || ''),
    });
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'dispute-triage';
    void saveRoomArtifact(
      doc,
      controller,
      doc.querySelector('[data-conflict-status]'),
      doc.querySelector<HTMLButtonElement>('[data-conflict-save]'),
      'litigation-shield',
      {
        folder: '06_Disputes_and_Compliance',
        filename: `preservation-${slug}.md`,
        title: `Preservation Brief: ${label}`,
        markdown: md,
      },
    );
  });

  renderAll(doc, controller);
  renderEmberAndForge(doc, null);
  await refreshAll(doc, controller);
}
