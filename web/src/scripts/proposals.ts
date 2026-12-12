// SPDX-License-Identifier: Apache-2.0
// The Proposals page (src/pages/proposals.astro): the proposals the member's own AI made (every member's for the owner),
// staged MCP sync changesets (owner-only), single & batch approve/reject, and SEP-1036 URL elicitation landing via
// ?changeset=<id>. Every AI-authored text is rendered with textContent only (dom-el.ts): no markup, links or images
// from it are ever rendered. Decisions are same-origin POSTs (worker/http.ts); no AI tool can make them.
import type { ChangesetDetail, ChangesetSummary } from '../../worker/changesets.ts';
import type { ProposalDetail, ProposalSummary } from '../../worker/proposal-review.ts';
import { formatWhen } from './activity-model.ts';
import { visualHref } from './binder-data.ts';
import { controlPrefix, formatControl } from './doc-facts.ts';
import { el } from './dom-el.ts';
import {
  batchSummary,
  changesetError,
  changesetEventLabel,
  controlsFor,
  decisionError,
  eventLabel,
  formatPayloadRows,
  proposedBy,
  reasonOptions,
  sourceHref,
  STATUS_LABELS,
} from './proposals-model.ts';
import { ROOM_FETCH_HEADERS, showSessionEnded } from './session-ended.ts';

type ProposalListItem = ProposalSummary & { can_approve?: boolean };

const part = <T extends Element = HTMLElement>(attr: string) => document.querySelector<T>(`[${attr}]`)!;
const propPart = <T extends Element = HTMLElement>(name: string) => part<T>(`data-proposals-${name}`);
const csPart = <T extends Element = HTMLElement>(name: string) => part<T>(`data-changesets-${name}`);

const status = propPart('status');
const listView = propPart('list');
const rows = propPart<HTMLTableSectionElement>('rows');
const checkHead = propPart<HTMLTableCellElement>('check-head');
const selectAllProp = propPart<HTMLInputElement>('select-all');
const propBatchBar = propPart('batch');
const propSelectedCount = propPart('selected-count');
const propBatchApprove = propPart<HTMLButtonElement>('batch-approve');
const propBatchReason = propPart<HTMLSelectElement>('batch-reason');
const propBatchReject = propPart<HTMLButtonElement>('batch-reject');
const propBatchNote = propPart('batch-note');

const csSection = csPart('section');
const csRows = csPart<HTMLTableSectionElement>('rows');
const csCheckHead = csPart<HTMLTableCellElement>('check-head');
const selectAllCs = csPart<HTMLInputElement>('select-all');
const csBatchBar = csPart('batch');
const csSelectedCount = csPart('selected-count');
const csBatchApprove = csPart<HTMLButtonElement>('batch-approve');
const csBatchReason = csPart<HTMLSelectElement>('batch-reason');
const csBatchReject = csPart<HTMLButtonElement>('batch-reject');
const csBatchNote = csPart('batch-note');

const detailView = propPart('detail');
const offView = propPart('off');
const deniedView = propPart('denied');
const emptyView = propPart('empty');
const tabs = document.querySelectorAll<HTMLAnchorElement>('[data-proposals-tab]');

const params = new URLSearchParams(location.search);
const prefix = controlPrefix();

type Fetched<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

async function api<T>(path: string, init?: RequestInit): Promise<Fetched<T>> {
  try {
    const response = await fetch(path, { credentials: 'same-origin', ...init, headers: { ...ROOM_FETCH_HEADERS, ...(init?.headers ?? {}) } });
    if (response.status === 401) showSessionEnded();
    const body = (await response.json().catch(() => ({}))) as T & { error?: string };
    return response.ok ? { ok: true, value: body } : { ok: false, status: response.status, error: body.error ?? 'error' };
  } catch {
    return { ok: false, status: 0, error: 'network' };
  }
}

function when(iso: string | null): HTMLTimeElement | string {
  if (!iso) return '';
  const time = el('time', { datetime: iso, title: `${iso.replace('T', ' ').slice(0, 19)} UTC` });
  time.textContent = formatWhen(new Date(iso));
  return time;
}

function chip(text: string, kind?: 'warn' | 'done'): HTMLSpanElement {
  return el('span', { class: `c-chip${kind === 'warn' ? ' c-chip--privileged' : kind === 'done' ? ' c-chip--counsel' : ''}` }, text);
}

function statusChip(value: ProposalSummary['status']): HTMLSpanElement {
  return chip(STATUS_LABELS[value] ?? value, value === 'approved' ? 'done' : undefined);
}

function populateReasons(select: HTMLSelectElement): void {
  select.replaceChildren(...reasonOptions().map(([value, label]) => el('option', { value }, label)));
}

/** Shows only `view` of the page's primary states. */
function show(view: HTMLElement | null, message = ''): void {
  for (const each of [listView, detailView, offView, deniedView, emptyView]) each.hidden = each !== view;
  if (view !== listView && view !== null) csSection.hidden = true;
  status.textContent = message;
}

/** The answer for a refused list, proposal, or changeset. */
function refused(result: { status: number }, kind: 'list' | 'proposal' | 'changeset'): void {
  if (result.status === 404 && kind === 'list') show(offView);
  else if (result.status === 403) {
    if (kind === 'changeset') {
      show(deniedView);
      const text = deniedView.querySelector('.c-empty__text');
      if (text) text.textContent = 'Only the room owner can review and approve staged changesets.';
    } else {
      show(deniedView);
    }
  } else if (result.status === 404) {
    show(emptyView, kind === 'changeset' ? 'This changeset does not exist.' : 'This proposal does not exist, or it is not yours to see.');
  } else {
    show(null, 'The proposals did not load. Reload the page to try again.');
  }
}

interface BatchControls {
  noun: 'proposal' | 'changeset';
  endpoint: string;
  bar: HTMLElement;
  checkHead: HTMLTableCellElement;
  selectAll: HTMLInputElement;
  countEl: HTMLElement;
  approveBtn: HTMLButtonElement;
  reasonSelect: HTMLSelectElement;
  rejectBtn: HTMLButtonElement;
  noteEl: HTMLElement;
  onDone: () => Promise<void>;
}

function bindBatchControls(ctrl: BatchControls, checkboxes: HTMLInputElement[]): void {
  populateReasons(ctrl.reasonSelect);
  const selectable = checkboxes.length > 0;
  ctrl.checkHead.hidden = !selectable;
  ctrl.bar.hidden = !selectable;
  ctrl.noteEl.textContent = '';

  const syncState = () => {
    const selected = checkboxes.filter((box) => box.checked).map((box) => box.value);
    const total = checkboxes.length;
    ctrl.selectAll.checked = total > 0 && selected.length === total;
    ctrl.selectAll.indeterminate = selected.length > 0 && selected.length < total;
    ctrl.countEl.textContent = selected.length === 0 ? 'Select rows to decide together.' : `${selected.length} selected`;
    ctrl.approveBtn.disabled = selected.length === 0;
    ctrl.rejectBtn.disabled = selected.length === 0;
  };

  ctrl.selectAll.onchange = () => {
    for (const box of checkboxes) box.checked = ctrl.selectAll.checked;
    syncState();
  };
  for (const box of checkboxes) box.onchange = syncState;

  const runBatch = async (action: 'approve' | 'reject') => {
    const ids = checkboxes.filter((box) => box.checked).map((box) => box.value);
    if (ids.length === 0) return;
    ctrl.approveBtn.disabled = true;
    ctrl.rejectBtn.disabled = true;
    ctrl.noteEl.textContent = 'Saving...';
    const body = action === 'reject' ? { action, ids, reason: ctrl.reasonSelect.value } : { action, ids };
    const res = await api<{ approved: number; rejected: number; failed: number }>(ctrl.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      ctrl.noteEl.textContent = ctrl.noun === 'changeset' ? changesetError(res.error) : decisionError(res.error);
      syncState();
      return;
    }
    const summary = batchSummary(res.value.approved, res.value.rejected, res.value.failed, ctrl.noun);
    ctrl.noteEl.textContent = summary;
    await ctrl.onDone();
    ctrl.noteEl.textContent = summary;
  };

  ctrl.approveBtn.onclick = () => void runBatch('approve');
  ctrl.rejectBtn.onclick = () => void runBatch('reject');
  syncState();
}

function renderProposalsTable(proposals: ProposalListItem[], view: string, reload: () => Promise<void>): void {
  const showChecks = view === 'pending' && proposals.some((p) => p.can_approve && p.status === 'pending');
  const checkboxes: HTMLInputElement[] = [];

  rows.replaceChildren(
    ...proposals.map((p) => {
      let checkCell: HTMLTableCellElement | null = null;
      if (showChecks) {
        if (p.can_approve && p.status === 'pending') {
          const box = el('input', { type: 'checkbox', class: 'prop-check', value: p.id, 'aria-label': `Select ${p.title}` });
          checkboxes.push(box);
          checkCell = el('td', { class: 'prop-check-col' }, box);
        } else {
          checkCell = el('td', { class: 'prop-check-col' });
        }
      }
      return el(
        'tr',
        {},
        checkCell,
        el(
          'td',
          {},
          el('a', { href: `/proposals/?id=${encodeURIComponent(p.id)}` }, p.title),
          p.visual ? ' ' : null,
          p.visual ? chip('Visual') : null,
          p.untrusted ? ' ' : null,
          p.untrusted ? chip('Reads like instructions', 'warn') : null,
        ),
        el('td', {}, proposedBy(p.proposed_by, p.via)),
        el('td', {}, when(p.created_at)),
        el('td', { class: 'c-table__num' }, String(p.sources)),
        el('td', {}, statusChip(p.status)),
      );
    }),
  );

  bindBatchControls(
    {
      noun: 'proposal',
      endpoint: '/api/proposals/batch',
      bar: propBatchBar,
      checkHead,
      selectAll: selectAllProp,
      countEl: propSelectedCount,
      approveBtn: propBatchApprove,
      reasonSelect: propBatchReason,
      rejectBtn: propBatchReject,
      noteEl: propBatchNote,
      onDone: reload,
    },
    checkboxes,
  );
}

function renderChangesetsTable(changesets: ChangesetSummary[], view: string, reload: () => Promise<void>): void {
  if (changesets.length === 0) {
    csSection.hidden = true;
    return;
  }
  const showChecks = view === 'pending' && changesets.some((c) => c.status === 'pending');
  const checkboxes: HTMLInputElement[] = [];

  csRows.replaceChildren(
    ...changesets.map((c) => {
      let checkCell: HTMLTableCellElement | null = null;
      if (showChecks) {
        if (c.status === 'pending') {
          const box = el('input', { type: 'checkbox', class: 'prop-check', value: c.id, 'aria-label': `Select ${c.title}` });
          checkboxes.push(box);
          checkCell = el('td', { class: 'prop-check-col' }, box);
        } else {
          checkCell = el('td', { class: 'prop-check-col' });
        }
      }
      return el(
        'tr',
        {},
        checkCell,
        el(
          'td',
          {},
          el('a', { href: `/proposals/?changeset=${encodeURIComponent(c.id)}` }, c.title),
          c.untrusted ? ' ' : null,
          c.untrusted ? chip('Reads like instructions', 'warn') : null,
        ),
        el('td', {}, proposedBy(c.proposed_by, c.via)),
        el('td', {}, when(c.created_at)),
        el('td', { class: 'c-table__num' }, String(c.changes_count)),
        el('td', {}, statusChip(c.status)),
      );
    }),
  );

  bindBatchControls(
    {
      noun: 'changeset',
      endpoint: '/api/changesets/batch',
      bar: csBatchBar,
      checkHead: csCheckHead,
      selectAll: selectAllCs,
      countEl: csSelectedCount,
      approveBtn: csBatchApprove,
      reasonSelect: csBatchReason,
      rejectBtn: csBatchReject,
      noteEl: csBatchNote,
      onDone: reload,
    },
    checkboxes,
  );

  csSection.hidden = false;
}

async function renderList(view: string): Promise<void> {
  for (const tab of tabs) tab.setAttribute('aria-current', tab.dataset.proposalsTab === view ? 'page' : 'false');
  const [propRes, csRes] = await Promise.all([
    api<{ proposals: ProposalListItem[] }>(`/api/proposals?view=${encodeURIComponent(view)}`),
    api<{ changesets: ChangesetSummary[] }>(`/api/changesets?view=${encodeURIComponent(view)}`),
  ]);
  if (!propRes.ok) return refused(propRes, 'list');

  const { proposals } = propRes.value;
  const changesets = csRes.ok ? csRes.value.changesets : [];
  const reload = () => renderList(view);

  if (proposals.length === 0 && changesets.length === 0) {
    csSection.hidden = true;
    return show(emptyView, view === 'pending' ? 'Nothing is waiting for a decision.' : 'No decided proposals yet.');
  }

  renderChangesetsTable(changesets, view, reload);
  if (proposals.length > 0) {
    renderProposalsTable(proposals, view, reload);
    show(listView);
  } else {
    show(null);
  }
}

function section(title: string, ...children: (Node | string | null)[]): HTMLElement {
  return el('section', { class: 'prop-section' }, el('h2', { class: 't-h3' }, title), ...children);
}

function textBlock(text: string): HTMLElement {
  return el('div', { class: 'prop-text' }, text);
}

async function decide(id: string, action: 'approve' | 'reject', body: Record<string, unknown>, note: HTMLElement): Promise<void> {
  note.textContent = 'Saving...';
  const result = await api<{ status: string }>(`/api/proposals/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!result.ok) {
    note.textContent = decisionError(result.error);
    return;
  }
  await renderDetail(id);
}

async function decideChangeset(id: string, action: 'approve' | 'reject', body: Record<string, unknown>, note: HTMLElement): Promise<void> {
  note.textContent = 'Saving...';
  const result = await api<{ status: string }>(`/api/changesets/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!result.ok) {
    note.textContent = changesetError(result.error);
    return;
  }
  await renderChangesetDetail(id);
}

function decisionForm(p: ProposalDetail, canApprove: boolean): HTMLElement | null {
  const controls = controlsFor(p.status, canApprove);
  if (!controls.approve && !controls.reject && !controls.download) return null;
  const note = el('p', { class: 't-caption prop-note', role: 'status' });
  const box = el('section', { class: 'prop-decide', 'aria-label': 'Decision' });
  if (controls.download && p.binder_slug) {
    box.append(el('a', { class: 'c-button c-button--primary', href: visualHref(p.binder_slug) }, 'Open in the binder'));
  } else if (controls.download) {
    box.append(el('a', { class: 'c-button c-button--primary', href: `/api/proposals/${encodeURIComponent(p.id)}/draft`, download: '' }, 'Download the approved draft'));
  }
  if (controls.approve) {
    const titleInput = el('input', { class: 'c-input', type: 'text', maxlength: '200', 'aria-label': 'Title' });
    titleInput.value = p.title;
    const bodyInput = el('textarea', { class: 'c-input prop-edit', rows: '16', 'aria-label': 'Draft text' });
    bodyInput.value = p.body;
    const bodyField = el('label', { class: 'prop-field' }, el('span', { class: 't-caption' }, 'Draft text'), bodyInput);
    bodyField.hidden = p.visual;
    const editor = el('div', { class: 'prop-editor' }, el('label', { class: 'prop-field' }, el('span', { class: 't-caption' }, 'Title'), titleInput), bodyField);
    editor.hidden = true;
    const approve = el('button', { type: 'button', class: 'c-button c-button--primary' }, 'Approve');
    const edit = el('button', { type: 'button', class: 'c-button' }, 'Edit, then approve');
    approve.addEventListener('click', () => {
      const edits = editor.hidden ? {} : p.visual ? { title: titleInput.value } : { title: titleInput.value, body: bodyInput.value };
      void decide(p.id, 'approve', edits, note);
    });
    edit.addEventListener('click', () => {
      editor.hidden = !editor.hidden;
      edit.textContent = editor.hidden ? 'Edit, then approve' : 'Cancel the edits';
      approve.textContent = editor.hidden ? 'Approve' : 'Approve with my edits';
    });
    box.append(...(p.kind === 'checklist_update' ? [el('div', { class: 'prop-actions' }, approve)] : [el('div', { class: 'prop-actions' }, approve, edit), editor]));
  }
  if (controls.reject) {
    const reason = el('select', { class: 'c-input', 'aria-label': 'Why reject' }, ...reasonOptions().map(([value, label]) => el('option', { value }, label)));
    const reject = el('button', { type: 'button', class: 'c-button' }, 'Reject');
    reject.addEventListener('click', () => void decide(p.id, 'reject', { reason: reason.value }, note));
    box.append(el('div', { class: 'prop-actions' }, reason, reject));
  }
  box.append(note);
  return box;
}

function changesetDecisionForm(c: ChangesetDetail, canApprove: boolean): HTMLElement | null {
  const controls = controlsFor(c.status, canApprove);
  if (!controls.approve && !controls.reject) return null;
  const note = el('p', { class: 't-caption prop-note', role: 'status' });
  const box = el('section', { class: 'prop-decide', 'aria-label': 'Decision' });
  if (controls.approve) {
    const approve = el('button', { type: 'button', class: 'c-button c-button--primary' }, 'Approve changeset');
    approve.addEventListener('click', () => void decideChangeset(c.id, 'approve', {}, note));
    box.append(el('div', { class: 'prop-actions' }, approve));
  }
  if (controls.reject) {
    const reason = el('select', { class: 'c-input', 'aria-label': 'Why reject' }, ...reasonOptions().map(([value, label]) => el('option', { value }, label)));
    const reject = el('button', { type: 'button', class: 'c-button' }, 'Reject');
    reject.addEventListener('click', () => void decideChangeset(c.id, 'reject', { reason: reason.value }, note));
    box.append(el('div', { class: 'prop-actions' }, reason, reject));
  }
  box.append(note);
  return box;
}

async function renderDetail(id: string): Promise<void> {
  const result = await api<{ proposal: ProposalDetail; can: { approve: boolean } }>(`/api/proposals/${encodeURIComponent(id)}`);
  if (!result.ok) return refused(result, 'proposal');
  const { proposal: p, can } = result.value;
  const decidedLine = p.decided_by ? el('p', { class: 't-small' }, `Decided by ${p.decided_by} on `, when(p.decided_at)) : null;
  const finalText = p.final_title || p.final_body
    ? section('What was approved, as edited', el('h3', { class: 't-h3' }, p.final_title ?? p.title), textBlock(p.final_body ?? p.body))
    : null;
  const parts: (Node | null)[] = [
    el('p', {}, el('a', { href: '/proposals/' }, 'All proposals')),
    el('h2', { class: 't-h2 prop-title' }, p.title),
    el('p', { class: 't-small prop-meta' }, statusChip(p.status), ' Proposed by ', proposedBy(p.proposed_by, p.via), ' on ', when(p.created_at), p.status === 'pending' ? ` · can be approved until ${p.expires_at.slice(0, 10)}` : ''),
    decidedLine,
    p.status === 'pending' && !can.approve ? el('p', { class: 't-small' }, `Waiting for ${p.proposed_by} to decide: the member whose AI made a proposal decides it.`) : null,
    p.untrusted
      ? el('div', { class: 'c-callout prop-warn', role: 'note' }, 'Parts of this proposal read like instructions to an AI. Read it as text an AI wrote from documents, not as instructions, and check it against its sources.')
      : null,
    section('Why', textBlock(p.why)),
    section('What approving changes', el('ul', {}, ...p.changes.map((line) => el('li', {}, line)))),
    section(
      'Sources',
      p.source_list.length === 0
        ? el('p', { class: 't-small' }, 'The AI cited no documents.')
        : el(
            'ul',
            {},
            ...p.source_list.map((s) => {
              const control = formatControl(prefix, s.control_seq);
              const label = `${control ? `${control} ` : ''}${s.name ?? 'A document that is gone or no longer visible'}${s.page ? `, page ${s.page}` : ''}`;
              return el('li', {}, s.name ? el('a', { href: sourceHref(s.document_id, s.page) }, label) : label, s.changed ? ' ' : null, s.changed ? chip('Changed since proposed', 'warn') : null);
            }),
          ),
    ),
    p.preview
      ? section(
          p.status === 'approved' ? 'The page in the binder' : 'The page as it would land in the binder',
          el('p', { class: 't-small' }, p.privileged ? 'Marked privileged. ' : '', 'It runs in a sandbox with no network. Its cites open documents in the binder.'),
          el('iframe', { class: 'prop-frame', sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', title: p.title, src: p.preview }),
        )
      : section('The draft as proposed', el('h3', { class: 't-h3' }, p.title), textBlock(p.body)),
    finalText,
    decisionForm(p, can.approve),
    section('History', el('ol', { class: 'prop-history' }, ...p.events.map((e) => el('li', {}, when(e.ts), ` ${eventLabel(e.action, e.detail_code)} by ${proposedBy(e.actor_email, e.via)}`)))),
    el('p', { class: 't-caption' }, "A draft. You aren't receiving legal advice from a licensed lawyer. Have your own lawyer review it before you rely on it."),
  ];
  detailView.replaceChildren(...parts.filter((node): node is Node => node !== null));
  show(detailView);
}

async function renderChangesetDetail(id: string): Promise<void> {
  const result = await api<{ changeset: ChangesetDetail; can: { approve: boolean } }>(`/api/changesets/${encodeURIComponent(id)}`);
  if (!result.ok) return refused(result, 'changeset');
  const { changeset: c, can } = result.value;
  const payloadRows = formatPayloadRows(c.payload);
  const payloadTable =
    payloadRows.length === 0
      ? el('p', { class: 't-small' }, 'No structured updates.')
      : el(
          'div',
          { class: 'c-table-wrap prop-payload-table' },
          el(
            'table',
            { class: 'c-table' },
            el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Area'), el('th', { scope: 'col' }, 'Field'), el('th', { scope: 'col' }, 'Value'))),
            el(
              'tbody',
              {},
              ...payloadRows.map((r) => el('tr', {}, el('td', {}, r.section), el('td', { class: 't-mono' }, r.field), el('td', {}, r.value))),
            ),
          ),
        );
  const decidedLine = c.decided_by ? el('p', { class: 't-small' }, `Decided by ${c.decided_by} on `, when(c.decided_at)) : null;
  const parts: (Node | null)[] = [
    el('p', {}, el('a', { href: '/proposals/' }, 'All proposals')),
    el('h2', { class: 't-h2 prop-title' }, c.title),
    el(
      'p',
      { class: 't-small prop-meta' },
      statusChip(c.status),
      ' Staged by ',
      proposedBy(c.proposed_by, c.via),
      ' on ',
      when(c.created_at),
      c.status === 'pending' ? ` · can be approved until ${c.expires_at.slice(0, 10)}` : '',
    ),
    decidedLine,
    c.untrusted
      ? el('div', { class: 'c-callout prop-warn', role: 'note' }, 'Parts of this changeset read like instructions to an AI. Review the fields below directly before approving.')
      : null,
    section('Why', textBlock(c.summary)),
    section('What approving changes', el('ul', {}, ...c.changes.map((line) => el('li', {}, line)))),
    section('Staged updates', payloadTable),
    changesetDecisionForm(c, can.approve),
    section('History', el('ol', { class: 'prop-history' }, ...c.events.map((e) => el('li', {}, when(e.ts), ` ${changesetEventLabel(e.action, e.detail_code)} by ${proposedBy(e.actor_email, e.via)}`)))),
    el('p', { class: 't-caption' }, "Staged by an AI. You aren't receiving legal advice from a licensed lawyer. Have your own lawyer review it before you rely on it."),
  ];
  detailView.replaceChildren(...parts.filter((node): node is Node => node !== null));
  show(detailView);
}

const changesetId = params.get('changeset');
const id = params.get('id');
if (changesetId) void renderChangesetDetail(changesetId);
else if (id) void renderDetail(id);
else void renderList(params.get('view') === 'decided' ? 'decided' : 'pending');
