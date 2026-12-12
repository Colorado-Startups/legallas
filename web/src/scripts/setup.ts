// SPDX-License-Identifier: Apache-2.0
// Formation Packet controller (/setup/): syncs Startup Profile facts via /api/profile, browses and filters all 76
// templates across founders/, raise/, and investors/, fills placeholders live, downloads combined packets, and saves
// filled drafts to Data Room starter folders via POST /api/setup/packet.
import { TEMPLATES, type TemplateEntry } from '../../worker/templates.generated.ts';
import type { EmberStatus, StartupEntityType, StartupFounder, StartupProfileView } from '../../worker/startup-profile.ts';
import { el } from './dom-el.ts';
import { sanitizeInto } from './safe-html.ts';
import { ROOM_FETCH_HEADERS, showSessionEnded } from './session-ended.ts';
import { SETUP_FAILED } from './setup-boot.ts';
import {
  chunkPacketItems,
  extractFillableBody,
  extractPlaceholders,
  fillTemplateText,
  isCoreFormationTemplate,
  packetEntriesForEntity,
  parseFrontMatterList,
  resolveFieldDefaults,
  targetFolderForTemplate,
} from './template-filler.ts';
import { fileHref, pageHref, splitTemplate, templateTier } from './template-page-model.ts';

interface ProfilePayload {
  profile: StartupProfileView;
  editable: boolean;
  fieldMap: Record<string, string>;
}

interface PacketSaveResponse {
  saved?: Array<{
    documentId: string;
    path: string;
    folder: string;
    name: string;
    controlSeq: number | null;
    alreadySaved: boolean;
    title: string;
  }>;
  error?: string;
}

type TierFilter = 'recommended' | 'founders' | 'raise' | 'investors' | 'all';

const root =
  typeof document !== 'undefined'
    ? document.querySelector<HTMLElement>('[data-setup]')!
    : ({ querySelector: () => null } as unknown as HTMLElement);
const statusEl = root.querySelector<HTMLElement>('[data-setup-status]')!;
const viewEl = root.querySelector<HTMLElement>('[data-setup-view]')!;
const formEl = root.querySelector<HTMLFormElement>('[data-stp-form]')!;
const profileStatusEl = root.querySelector<HTMLElement>('[data-stp-profile-status]')!;
const profileSaveBtn = root.querySelector<HTMLButtonElement>('[data-stp-save-profile]')!;
const readonlyNote = root.querySelector<HTMLElement>('[data-stp-readonly]')!;
const emberEl = root.querySelector<HTMLElement>('[data-stp-ember]')!;
const profilePipsEl = root.querySelector<HTMLElement>('[data-stp-profile-pips]')!;
const profileMeterLabel = root.querySelector<HTMLElement>('[data-stp-profile-label]')!;
const packetCountEl = root.querySelector<HTMLElement>('[data-stp-packet-count]')!;
const packetPipsEl = root.querySelector<HTMLElement>('[data-stp-packet-pips]')!;
const packetMeterLabel = root.querySelector<HTMLElement>('[data-stp-packet-label]')!;
const packetListEl = root.querySelector<HTMLElement>('[data-stp-list]')!;
const packetStatusEl = root.querySelector<HTMLElement>('[data-stp-packet-status]')!;
const savedBoxEl = root.querySelector<HTMLElement>('[data-stp-saved]')!;
const savePacketBtn = root.querySelector<HTMLButtonElement>('[data-stp-save-packet]')!;
const downloadPacketBtn = root.querySelector<HTMLButtonElement>('[data-stp-download-packet]')!;
const searchInput = root.querySelector<HTMLInputElement>('[data-stp-search]')!;
const previewEl = root.querySelector<HTMLElement>('[data-stp-preview]')!;
const previewTitleEl = root.querySelector<HTMLElement>('[data-stp-preview-title]')!;
const previewMetaEl = root.querySelector<HTMLElement>('[data-stp-preview-meta]')!;
const previewBodyEl = root.querySelector<HTMLElement>('[data-stp-preview-body]')!;

const EMBER_LABELS: Readonly<Record<EmberStatus, string>> = {
  unscheduled: '83(b) unscheduled',
  open: '83(b) open',
  urgent: '83(b) urgent',
  overdue: '83(b) overdue',
  filed: '83(b) filed',
};

let currentPayload: ProfilePayload | null = null;
let currentTier: TierFilter = 'recommended';
let searchQuery = '';
const selectedPaths = new Set<string>();
const templateCache = new Map<string, string>();

function setMeter(pipsHost: HTMLElement, labelHost: HTMLElement, filled: number, total: number, suffix: string): void {
  const safeTotal = Math.max(total, 1);
  const pipCount = Math.min(safeTotal, 18);
  const lit = Math.round((filled / safeTotal) * pipCount);
  pipsHost.replaceChildren(
    ...Array.from({ length: pipCount }, (_, i) =>
      el('span', { class: 'c-meter__pip', 'data-strength': i < lit ? 'direct' : 'gap' }),
    ),
  );
  labelHost.textContent = `${filled} of ${total} ${suffix}`;
}

export function founderNamesText(profile: StartupProfileView): string {
  const founders: unknown = profile.details?.founders ?? profile.details?.founderNames;
  if (typeof founders === 'string') return founders.trim();
  if (!Array.isArray(founders)) return '';
  return founders
    .map((f: unknown) => {
      if (typeof f === 'string') return f.trim();
      if (typeof f === 'object' && f !== null && 'name' in f && typeof f.name === 'string') return f.name.trim();
      return '';
    })
    .filter(Boolean)
    .join(', ');
}

function hydrateForm(payload: ProfilePayload): void {
  const { profile, editable } = payload;
  const setVal = (name: string, value: string | number | null | undefined) => {
    const ctrl = formEl.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
    if (ctrl) ctrl.value = value === null || value === undefined ? '' : String(value);
  };
  setVal('companyName', profile.companyName);
  setVal('entityType', profile.entityType);
  setVal('formationDate', profile.formationDate);
  setVal('authorizedShares', profile.authorizedShares);
  setVal('registeredAgentName', profile.registeredAgentName);
  setVal('registeredAgentStreet', profile.registeredAgentStreet);
  setVal('principalStreet', profile.principalStreet);
  setVal('principalMailing', profile.principalMailing);
  setVal('incorporatorName', profile.details.incorporatorName as string | null | undefined);
  setVal('governingState', profile.details.governingState as string | null | undefined);
  setVal('founders', founderNamesText(profile));
  setVal('vestingYears', profile.details.vestingYears as number | string | null | undefined);
  setVal('cliffMonths', profile.details.cliffMonths as number | string | null | undefined);
  setVal('optionPoolPct', profile.details.optionPoolPct as number | string | null | undefined);
  setVal('targetRaiseUsd', profile.details.targetRaiseUsd as number | string | null | undefined);
  setVal('valuationCapUsd', profile.details.valuationCapUsd as number | string | null | undefined);

  const filedBox = formEl.elements.namedItem('election83bFiled') as HTMLInputElement | null;
  if (filedBox) filedBox.checked = profile.election83bFiled;

  emberEl.setAttribute('data-ember', profile.emberStatus);
  const dueNote = profile.election83bDue && !profile.election83bFiled ? ` (due ${profile.election83bDue})` : '';
  emberEl.textContent = `${EMBER_LABELS[profile.emberStatus]}${dueNote}`;

  const coreValues = [
    profile.companyName,
    profile.entityType !== 'undecided' ? profile.entityType : null,
    profile.formationDate,
    profile.registeredAgentName,
    profile.principalStreet,
    profile.authorizedShares,
    founderNamesText(profile) || null,
  ];
  const coreFilled = coreValues.filter((v) => v !== null && String(v).trim() !== '').length;
  setMeter(profilePipsEl, profileMeterLabel, coreFilled, coreValues.length, 'core facts set');

  readonlyNote.hidden = editable;
  profileSaveBtn.disabled = !editable;
  savePacketBtn.disabled = !editable;
}

function selectRecommended(entityType: StartupEntityType): void {
  selectedPaths.clear();
  for (const entry of packetEntriesForEntity(TEMPLATES, entityType)) {
    if (isCoreFormationTemplate(entry.path)) selectedPaths.add(entry.path);
  }
}

function visibleTemplates(): TemplateEntry[] {
  const entityType = currentPayload?.profile.entityType ?? 'undecided';
  let list: TemplateEntry[];
  if (currentTier === 'recommended') {
    list = packetEntriesForEntity(TEMPLATES, entityType);
  } else if (currentTier === 'all') {
    list = [...TEMPLATES];
  } else {
    list = TEMPLATES.filter((entry) => templateTier(entry.path) === currentTier);
  }
  const q = searchQuery.trim().toLowerCase();
  if (!q) return list;
  return list.filter((entry) => entry.title.toLowerCase().includes(q) || entry.path.toLowerCase().includes(q));
}

function updateSelectionCounts(shown: readonly TemplateEntry[]): void {
  packetCountEl.textContent = `${selectedPaths.size} selected`;
  const recommended = packetEntriesForEntity(TEMPLATES, currentPayload?.profile.entityType ?? 'undecided').filter((e) =>
    isCoreFormationTemplate(e.path),
  );
  const readyCount = recommended.filter((e) => selectedPaths.has(e.path)).length;
  setMeter(
    packetPipsEl,
    packetMeterLabel,
    readyCount,
    recommended.length,
    `recommended formation templates selected (${shown.length} shown)`,
  );
}

async function fetchTemplateRaw(path: string): Promise<string> {
  const cached = templateCache.get(path);
  if (cached !== undefined) return cached;
  const res = await fetch(fileHref(path), { credentials: 'same-origin', headers: ROOM_FETCH_HEADERS });
  if (res.status === 401) {
    showSessionEnded();
    throw new Error('session_ended');
  }
  if (!res.ok) throw new Error(`fetch_failed:${path}`);
  const text = await res.text();
  templateCache.set(path, text);
  return text;
}

export function fillEntry(_entry: TemplateEntry, rawText: string, fieldMap: Readonly<Record<string, string>>) {
  const { body } = splitTemplate(rawText);
  const declared = parseFrontMatterList(rawText, 'fields');
  const fillable = extractFillableBody(body);
  const keys = extractPlaceholders(fillable.text, declared);
  const defaults = resolveFieldDefaults(keys, fieldMap);
  return fillTemplateText(fillable.text, defaults);
}

async function openPreview(entry: TemplateEntry): Promise<void> {
  previewTitleEl.textContent = entry.title;
  previewMetaEl.textContent = 'Loading template preview.';
  previewBodyEl.replaceChildren();
  previewEl.hidden = false;
  try {
    const raw = await fetchTemplateRaw(entry.path);
    const result = fillEntry(entry, raw, currentPayload?.fieldMap ?? {});
    const remainingText =
      result.remainingKeys.length > 0
        ? `Remaining blanks (${result.remainingKeys.length}): ${result.remainingKeys.slice(0, 6).join(', ')}${result.remainingKeys.length > 6 ? '...' : ''}`
        : 'All placeholders filled from Startup Profile.';
    previewMetaEl.textContent = `${entry.path} · ${result.filledKeys.length} of ${result.totalKeys} fields filled · ${remainingText}`;
    const { renderUnderPageTitle } = await import('./markdown.ts');
    sanitizeInto(previewBodyEl, renderUnderPageTitle(result.markdown));
    previewEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch {
    previewMetaEl.textContent = 'Template preview could not be loaded.';
  }
}

function renderList(): void {
  const shown = visibleTemplates();
  updateSelectionCounts(shown);
  if (shown.length === 0) {
    packetListEl.replaceChildren(el('li', { class: 't-small' }, 'No templates match that filter.'));
    return;
  }

  packetListEl.replaceChildren(
    ...shown.map((entry) => {
      const checkbox = el('input', {
        class: 'stp-row__select',
        type: 'checkbox',
        'aria-label': `Select ${entry.title}`,
      });
      checkbox.checked = selectedPaths.has(entry.path);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedPaths.add(entry.path);
        else selectedPaths.delete(entry.path);
        updateSelectionCounts(shown);
      });

      const previewBtn = el('button', { type: 'button', class: 'c-button c-button--quiet' }, 'Preview');
      previewBtn.addEventListener('click', () => void openPreview(entry));

      const filename = entry.path.slice(entry.path.lastIndexOf('/') + 1);
      const tier = templateTier(entry.path) ?? 'founders';
      const folder = targetFolderForTemplate(entry.path);

      return el(
        'li',
        { class: 'stp-row' },
        checkbox,
        el(
          'div',
          { class: 'stp-row__body' },
          el('p', { class: 't-ui-strong stp-row__title' }, entry.title),
          el(
            'div',
            { class: 'stp-row__meta t-caption' },
            el('span', { class: 'c-chip' }, tier),
            el('span', { class: 'u-mono' }, folder),
            el('span', { class: 'u-mono' }, entry.path),
          ),
        ),
        el(
          'div',
          { class: 'stp-row__links' },
          el('a', { class: 'c-button', href: pageHref(entry.path) }, 'Open & fill'),
          previewBtn,
          el('a', { class: 'c-button c-button--quiet', href: fileHref(entry.path), download: filename }, 'Download'),
        ),
      );
    }),
  );
}

function foundersPayload(foundersRaw: string, currentProfile?: StartupProfileView | null): StartupFounder[] | undefined {
  if (currentProfile && foundersRaw === founderNamesText(currentProfile)) return undefined;
  const names = foundersRaw.split(',').map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) return [];
  const existing: readonly unknown[] = Array.isArray(currentProfile?.details?.founders) ? currentProfile.details.founders : [];
  const used = new Set<number>();
  return names.map((name) => {
    const key = name.toLowerCase();
    const idx = existing.findIndex((c, i) => {
      if (used.has(i)) return false;
      const candidateName =
        typeof c === 'string' ? c.trim() : typeof c === 'object' && c !== null && 'name' in c && typeof c.name === 'string' ? c.name.trim() : '';
      return candidateName.toLowerCase() === key;
    });
    if (idx < 0) return { name };
    used.add(idx);
    const prev = existing[idx];
    return typeof prev === 'object' && prev !== null && !Array.isArray(prev) ? { ...(prev as StartupFounder), name } : { name };
  });
}

export function readFormPayload(
  data: Pick<FormData, 'get'> = new FormData(formEl),
  election83bFiled = Boolean((formEl.elements.namedItem('election83bFiled') as HTMLInputElement | null)?.checked),
  currentProfile: StartupProfileView | null | undefined = currentPayload?.profile,
): Record<string, unknown> {
  const str = (key: string) => {
    const val = data.get(key);
    return typeof val === 'string' ? val.trim() : '';
  };
  const numOrNull = (key: string) => {
    const raw = str(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : raw;
  };
  const founders = foundersPayload(str('founders'), currentProfile);
  return {
    companyName: str('companyName') || null,
    entityType: str('entityType') || 'undecided',
    formationDate: str('formationDate') || null,
    authorizedShares: numOrNull('authorizedShares'),
    registeredAgentName: str('registeredAgentName') || null,
    registeredAgentStreet: str('registeredAgentStreet') || null,
    principalStreet: str('principalStreet') || null,
    principalMailing: str('principalMailing') || null,
    election83bFiled,
    details: {
      incorporatorName: str('incorporatorName') || null,
      governingState: str('governingState') || null,
      ...(founders === undefined ? {} : { founders }),
      vestingYears: numOrNull('vestingYears'),
      cliffMonths: numOrNull('cliffMonths'),
      optionPoolPct: numOrNull('optionPoolPct'),
      targetRaiseUsd: numOrNull('targetRaiseUsd'),
      valuationCapUsd: numOrNull('valuationCapUsd'),
    },
  };
}

async function saveProfile(event: Event): Promise<void> {
  event.preventDefault();
  if (!currentPayload?.editable) return;
  profileSaveBtn.disabled = true;
  profileStatusEl.textContent = 'Saving Startup Profile.';
  try {
    const res = await fetch('/api/profile', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { ...ROOM_FETCH_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify(readFormPayload()),
    });
    if (res.status === 401) {
      showSessionEnded();
      return;
    }
    const body = (await res.json()) as ProfilePayload & { error?: string; field?: string };
    if (!res.ok) {
      profileStatusEl.textContent =
        res.status === 422
          ? 'Blocked: remove printed IDs or tax numbers before saving.'
          : `Could not save (${body.field ?? body.error ?? 'invalid input'}).`;
      return;
    }
    currentPayload = body;
    hydrateForm(body);
    selectRecommended(body.profile.entityType);
    renderList();
    profileStatusEl.textContent = 'Profile saved and synced to checklist and packet fields.';
  } catch {
    profileStatusEl.textContent = 'Profile save failed. Reload and try again.';
  } finally {
    if (currentPayload?.editable) profileSaveBtn.disabled = false;
  }
}

async function buildSelectedDocuments(): Promise<Array<{ entry: TemplateEntry; folder: string; filename: string; markdown: string }>> {
  const fieldMap = currentPayload?.fieldMap ?? {};
  const entries = TEMPLATES.filter((entry) => selectedPaths.has(entry.path));
  const texts = await Promise.all(entries.map((entry) => fetchTemplateRaw(entry.path)));
  return entries.map((entry, idx) => {
    const result = fillEntry(entry, texts[idx]!, fieldMap);
    return {
      entry,
      folder: targetFolderForTemplate(entry.path),
      filename: entry.path.slice(entry.path.lastIndexOf('/') + 1),
      markdown: result.markdown,
    };
  });
}

async function saveSelectedPacket(): Promise<void> {
  if (!currentPayload?.editable) return;
  if (selectedPaths.size === 0) {
    packetStatusEl.textContent = 'Select at least one template first.';
    return;
  }
  savePacketBtn.disabled = true;
  savedBoxEl.hidden = true;
  packetStatusEl.textContent = 'Filling and saving selected templates to Data Room.';
  try {
    const docs = await buildSelectedDocuments();
    const payloadItems = docs.map((d) => ({
      folder: d.folder,
      filename: d.filename,
      title: d.entry.title,
      templatePath: d.entry.path,
      markdown: d.markdown,
    }));
    const chunks = chunkPacketItems(payloadItems);
    const allSaved: NonNullable<PacketSaveResponse['saved']> = [];

    for (let idx = 0; idx < chunks.length; idx += 1) {
      if (chunks.length > 1) {
        packetStatusEl.textContent = `Saving packet batch ${idx + 1} of ${chunks.length} to Data Room.`;
      }
      const res = await fetch('/api/setup/packet', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...ROOM_FETCH_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: chunks[idx] }),
      });
      if (res.status === 401) {
        showSessionEnded();
        return;
      }
      const body = (await res.json()) as PacketSaveResponse;
      if (!res.ok) {
        packetStatusEl.textContent =
          res.status === 422
            ? 'Blocked: remove printed IDs or tax numbers before saving.'
            : 'Could not save packet. Check selection and try again.';
        return;
      }
      if (body.saved) allSaved.push(...body.saved);
    }

    packetStatusEl.textContent = `Saved ${allSaved.length} document${allSaved.length === 1 ? '' : 's'} to Data Room.`;
    savedBoxEl.replaceChildren(
      el('p', { class: 't-ui-strong' }, 'Saved to Data Room starter folders'),
      el(
        'ul',
        { class: 'stp-saved__list t-small' },
        ...allSaved.map((item) =>
          el(
            'li',
            {},
            `${item.path}${item.controlSeq !== null ? ` (Control #${item.controlSeq})` : ''}${item.alreadySaved ? ' [unchanged]' : ''} · `,
            el('a', { href: `/doc/?id=${encodeURIComponent(item.documentId)}` }, 'Open'),
          ),
        ),
      ),
    );
    savedBoxEl.hidden = false;
  } catch {
    packetStatusEl.textContent = 'Packet save failed. Reload and try again.';
  } finally {
    if (currentPayload?.editable) savePacketBtn.disabled = false;
  }
}

async function downloadCombinedPacket(): Promise<void> {
  if (selectedPaths.size === 0) {
    packetStatusEl.textContent = 'Select at least one template first.';
    return;
  }
  downloadPacketBtn.disabled = true;
  packetStatusEl.textContent = 'Building combined Markdown packet.';
  try {
    const docs = await buildSelectedDocuments();
    const company = currentPayload?.profile.companyName || 'Startup';
    const header = [
      `# ${company} Formation Packet`,
      '',
      '> Not a lawyer or law firm. Using it creates no attorney-client relationship. Have your own lawyer review before you sign, file or rely on anything.',
      '',
    ].join('\n');
    const sections = docs.map((d) => `---\n\n<!-- ${d.entry.path} -> ${d.folder}/${d.filename} -->\n\n${d.markdown}`).join('\n\n');
    const slug = company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'startup';
    const blob = new Blob([`${header}${sections}\n`], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug}-formation-packet.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    packetStatusEl.textContent = `Downloaded ${docs.length} template${docs.length === 1 ? '' : 's'} as ${slug}-formation-packet.md.`;
  } catch {
    packetStatusEl.textContent = 'Packet download failed. Reload and try again.';
  } finally {
    downloadPacketBtn.disabled = false;
  }
}

async function init(): Promise<void> {
  const res = await fetch('/api/profile', { credentials: 'same-origin', headers: ROOM_FETCH_HEADERS });
  if (res.status === 401) {
    showSessionEnded();
    statusEl.textContent = 'Your session ended. Reload to sign in.';
    return;
  }
  if (!res.ok) throw new Error('profile_load_failed');
  currentPayload = (await res.json()) as ProfilePayload;
  hydrateForm(currentPayload);
  selectRecommended(currentPayload.profile.entityType);
  renderList();

  formEl.addEventListener('submit', (e) => void saveProfile(e));
  savePacketBtn.addEventListener('click', () => void saveSelectedPacket());
  downloadPacketBtn.addEventListener('click', () => void downloadCombinedPacket());
  root.querySelector<HTMLButtonElement>('[data-stp-select-recommended]')!.addEventListener('click', () => {
    selectRecommended(currentPayload?.profile.entityType ?? 'undecided');
    renderList();
  });
  root.querySelector<HTMLButtonElement>('[data-stp-clear-selection]')!.addEventListener('click', () => {
    selectedPaths.clear();
    renderList();
  });
  root.querySelector<HTMLButtonElement>('[data-stp-preview-close]')!.addEventListener('click', () => {
    previewEl.hidden = true;
  });
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderList();
  });
  const tierButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-stp-tier]'));
  for (const btn of tierButtons) {
    btn.addEventListener('click', () => {
      currentTier = (btn.dataset.stpTier as TierFilter) ?? 'recommended';
      for (const other of tierButtons) other.setAttribute('aria-pressed', String(other === btn));
      renderList();
    });
  }

  statusEl.hidden = true;
  viewEl.hidden = false;
}

if (typeof document !== 'undefined') {
  init().catch(() => {
    statusEl.textContent = SETUP_FAILED;
  });
}
