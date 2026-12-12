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
let formBaseline: FormBaseline | null = null;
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

export interface FormBaseline {
  fields: Record<string, string | number | null>;
  details: Record<string, string | number | null>;
  election83bFiled: boolean;
  foundersText: string;
  founders: string[];
}

const FIELD_SPECS = [
  { key: 'companyName', section: 'top', parse: normalizeText },
  { key: 'entityType', section: 'top', parse: normalizeEntity },
  { key: 'formationDate', section: 'top', parse: normalizeText },
  { key: 'authorizedShares', section: 'top', parse: normalizeNum },
  { key: 'registeredAgentName', section: 'top', parse: normalizeText },
  { key: 'registeredAgentStreet', section: 'top', parse: normalizeText },
  { key: 'principalStreet', section: 'top', parse: normalizeText },
  { key: 'principalMailing', section: 'top', parse: normalizeText },
  { key: 'incorporatorName', section: 'details', parse: normalizeText },
  { key: 'governingState', section: 'details', parse: normalizeText },
  { key: 'vestingYears', section: 'details', parse: normalizeNum },
  { key: 'cliffMonths', section: 'details', parse: normalizeNum },
  { key: 'optionPoolPct', section: 'details', parse: normalizeNum },
  { key: 'targetRaiseUsd', section: 'details', parse: normalizeNum },
  { key: 'valuationCapUsd', section: 'details', parse: normalizeNum },
] as const;

function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function normalizeNum(value: unknown): number | string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : trimmed;
}

function normalizeEntity(value: unknown): string {
  return normalizeText(value) ?? 'undecided';
}

export function founderNameList(profile: StartupProfileView): string[] {
  const founders: unknown = profile.details?.founders ?? profile.details?.founderNames;
  if (typeof founders === 'string') {
    return founders.split(',').map((name) => name.trim()).filter(Boolean);
  }
  if (!Array.isArray(founders)) return [];
  return founders
    .map((f: unknown) => {
      if (typeof f === 'string') return f.trim();
      if (typeof f === 'object' && f !== null && 'name' in f && typeof f.name === 'string') return f.name.trim();
      return '';
    })
    .filter(Boolean);
}

export function founderNamesText(profile: StartupProfileView): string {
  const founders: unknown = profile.details?.founders ?? profile.details?.founderNames;
  if (typeof founders === 'string') return founders.trim();
  return founderNameList(profile).join(', ');
}

export function baselineFromProfile(profile: StartupProfileView): FormBaseline {
  const fields: Record<string, string | number | null> = {};
  const details: Record<string, string | number | null> = {};
  const rawProfile = profile as unknown as Record<string, unknown>;
  const rawDetails = profile.details ?? {};
  for (const spec of FIELD_SPECS) {
    if (spec.section === 'top') fields[spec.key] = spec.parse(rawProfile[spec.key]);
    else details[spec.key] = spec.parse(rawDetails[spec.key]);
  }
  return {
    fields,
    details,
    election83bFiled: Boolean(profile.election83bFiled),
    foundersText: founderNamesText(profile),
    founders: founderNameList(profile),
  };
}

function captureFormBaseline(profile: StartupProfileView, filedBox: HTMLInputElement | null): FormBaseline {
  const baseline = baselineFromProfile(profile);
  if (typeof FormData !== 'undefined' && typeof HTMLFormElement !== 'undefined' && formEl instanceof HTMLFormElement) {
    const rendered = new FormData(formEl);
    for (const spec of FIELD_SPECS) {
      const raw = rendered.get(spec.key);
      if (raw === null) continue;
      if (spec.section === 'top') baseline.fields[spec.key] = spec.parse(raw);
      else baseline.details[spec.key] = spec.parse(raw);
    }
    if (filedBox) baseline.election83bFiled = Boolean(filedBox.checked);
  }
  return baseline;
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
  formBaseline = captureFormBaseline(profile, filedBox);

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

function normalizeNameTokens(raw: string): string[] {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const curr = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr.push(Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost));
    }
    prev = curr;
  }
  return prev[n]!;
}

function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if ((a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b))) return 0.7;
  if (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))) {
    return Math.min(a.length, b.length) / Math.max(a.length, b.length);
  }
  const maxLen = Math.max(a.length, b.length);
  const sim = 1 - editDistance(a, b) / maxLen;
  return sim >= 0.5 ? sim : 0;
}

function isOrderedSubsequence(shorter: readonly string[], longer: readonly string[]): number {
  let j = 0;
  let sum = 0;
  for (const tok of shorter) {
    let matched = 0;
    while (j < longer.length) {
      const sim = tokenSimilarity(tok, longer[j]!);
      j += 1;
      if (sim > 0) {
        matched = sim;
        break;
      }
    }
    if (matched === 0) return 0;
    sum += matched;
  }
  return (sum / shorter.length) * (0.8 + 0.2 * (shorter.length / longer.length));
}

function alignedTokenSimilarity(ta: readonly string[], tb: readonly string[]): number {
  if (ta.length !== tb.length) return 0;
  let sum = 0;
  for (let i = 0; i < ta.length; i += 1) {
    const sim = tokenSimilarity(ta[i]!, tb[i]!);
    if (sim === 0) return 0;
    sum += sim;
  }
  return sum / ta.length;
}

function nameEditSimilarity(incomingName: string, baselineName: string): number {
  const ta = normalizeNameTokens(incomingName);
  const tb = normalizeNameTokens(baselineName);
  if (ta.length === 0 || tb.length === 0) return 0;

  const joinedA = ta.join(' ');
  const joinedB = tb.join(' ');
  if (joinedA === joinedB) return 1;

  let best = 0;
  if (ta.length === tb.length) {
    best = Math.max(best, alignedTokenSimilarity(ta, tb));
    best = Math.max(best, alignedTokenSimilarity([...ta].sort(), [...tb].sort()) * 0.95);
  } else {
    const [shorter, longer] = ta.length < tb.length ? [ta, tb] : [tb, ta];
    best = Math.max(best, isOrderedSubsequence(shorter, longer));
  }

  const compactA = ta.join('');
  const compactB = tb.join('');
  const maxLen = Math.max(compactA.length, compactB.length);
  const compactSim = 1 - editDistance(compactA, compactB) / maxLen;
  if (compactSim >= 0.72) best = Math.max(best, compactSim);

  return best;
}

function foundersPayload(
  foundersRaw: string,
  currentProfile?: StartupProfileView | null,
  baseline?: FormBaseline | null,
): StartupFounder[] | undefined {
  const names = foundersRaw.split(',').map((name) => name.trim()).filter(Boolean);
  const baseText = baseline ? baseline.foundersText : currentProfile ? founderNamesText(currentProfile) : null;
  if (baseText !== null && (foundersRaw === baseText || names.join(', ') === baseText)) return undefined;

  const baseNames = baseline ? baseline.founders : currentProfile ? founderNameList(currentProfile) : [];
  if (names.length === 0 || baseNames.length === 0) return names.map((name) => ({ name }));

  const matchedBase = new Array<number>(names.length).fill(-1);
  const usedBase = new Set<number>();

  // Match identical names at the same position first so duplicate names stay aligned.
  for (let i = 0; i < names.length && i < baseNames.length; i += 1) {
    if (names[i]!.toLowerCase() === baseNames[i]!.toLowerCase()) {
      matchedBase[i] = i;
      usedBase.add(i);
    }
  }
  for (let i = 0; i < names.length; i += 1) {
    if (matchedBase[i]! >= 0) continue;
    const lower = names[i]!.toLowerCase();
    const idx = baseNames.findIndex((candidate, j) => !usedBase.has(j) && candidate.toLowerCase() === lower);
    if (idx >= 0) {
      matchedBase[i] = idx;
      usedBase.add(idx);
    }
  }

  const candidates: Array<{ inIdx: number; baseIdx: number; score: number; distance: number }> = [];
  for (let i = 0; i < names.length; i += 1) {
    if (matchedBase[i]! >= 0) continue;
    for (let j = 0; j < baseNames.length; j += 1) {
      if (usedBase.has(j)) continue;
      const score = nameEditSimilarity(names[i]!, baseNames[j]!);
      if (score > 0) candidates.push({ inIdx: i, baseIdx: j, score, distance: Math.abs(i - j) });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.distance - b.distance || a.inIdx - b.inIdx || a.baseIdx - b.baseIdx);

  const renamedFrom = new Map<number, number>();
  for (const c of candidates) {
    if (matchedBase[c.inIdx]! >= 0 || usedBase.has(c.baseIdx)) continue;
    matchedBase[c.inIdx] = c.baseIdx;
    usedBase.add(c.baseIdx);
    renamedFrom.set(c.inIdx, c.baseIdx);
  }

  return names.map((name, i): StartupFounder => {
    const renamedIdx = renamedFrom.get(i);
    if (renamedIdx === undefined) return { name };
    return { name, previousName: baseNames[renamedIdx]!, previousIndex: renamedIdx };
  });
}

export function readFormPayload(
  data: Pick<FormData, 'get'> = new FormData(formEl),
  election83bFiled = Boolean((formEl?.elements?.namedItem('election83bFiled') as HTMLInputElement | null)?.checked),
  currentProfile: StartupProfileView | null | undefined = currentPayload?.profile,
  baseline: FormBaseline | null | undefined = currentProfile && currentProfile === currentPayload?.profile && formBaseline
    ? formBaseline
    : currentProfile
      ? baselineFromProfile(currentProfile)
      : null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const detailsOut: Record<string, unknown> = {};
  for (const spec of FIELD_SPECS) {
    const raw = data.get(spec.key);
    if (raw === null) continue;
    const val = spec.parse(raw);
    const baseVal = spec.section === 'top' ? baseline?.fields[spec.key] : baseline?.details[spec.key];
    if (!baseline || val !== baseVal) {
      if (spec.section === 'top') out[spec.key] = val;
      else detailsOut[spec.key] = val;
    }
  }
  const filed = Boolean(election83bFiled);
  if (!baseline || filed !== baseline.election83bFiled) {
    out.election83bFiled = filed;
  }
  const rawFounders = data.get('founders');
  if (typeof rawFounders === 'string') {
    const founders = foundersPayload(rawFounders.trim(), currentProfile, baseline);
    if (founders !== undefined) detailsOut.founders = founders;
  }
  if (Object.keys(detailsOut).length > 0) out.details = detailsOut;
  return out;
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
          : body.error === 'ambiguous_founders'
            ? 'Cannot match founders with the same name here; update founders in Proposals.'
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
