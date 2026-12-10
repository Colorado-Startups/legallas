// SPDX-License-Identifier: Apache-2.0
// Every label is text, never HTML from a director account or a response.
import { CONFIRM_PHRASE } from '../../worker/litigation-convert.ts';
import { ROOM_FETCH_HEADERS, showSessionEnded } from './session-ended.ts';

type Director = { email: string; decision: 'keep' | 'remove' | null; decided_by: string | null };
type Status = {
  converted: boolean;
  conversion: { manifest_sha256: string; finished_at: string | null; investors_out: number | null } | null;
  directors: Director[];
  unresolvedDirectors: string[];
  hold: { active: boolean; caseNumber: string | null; custodians: number; acknowledged: number };
  impact: { documents: number; investorInvitesToEnd: number; matterRooms: number };
  can: { nameDirector: boolean; decideDirector: boolean; convert: boolean };
};

const node = (key: string) => document.querySelector<HTMLElement>(`[data-litigation="${key}"]`)!;
const form = (key: string) => document.querySelector<HTMLFormElement>(`[data-litigation-form="${key}"]`)!;
const say = (key: string, value: string) => { node(key).textContent = value; };
const feedback = (text: string, failed = false) => {
  say('feedback', text);
  node('feedback').classList.toggle('litigation-feedback--error', failed);
};

async function request(path: string, data?: object): Promise<Status> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    headers: { ...ROOM_FETCH_HEADERS, ...(data ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (response.status === 401) {
    showSessionEnded();
    throw new Error('Your session ended. Reload to sign in.');
  }
  const value = await response.json() as Status & { error?: string; emails?: string[] };
  if (!response.ok) {
    const problems: Record<string, string> = {
      forbidden: 'Your role cannot record this step.', invalid_confirmation: 'Type the confirmation phrase exactly.',
      unresolved_directors: `Counsel must decide: ${value.emails?.join(', ') ?? 'all named directors'}.`,
      already_converted: 'This room was already converted.', no_active_hold: 'Start an active legal hold before converting.',
      director_not_pending: 'A decision already exists, or the director was not named.',
      invalid_email: 'Enter an account email.', invalid_decision: 'Select Keep or Remove.',
    };
    throw new Error(problems[value.error ?? ''] ?? 'The room could not record this step. Try again.');
  }
  return value;
}

let canConvert = false;
function render(state: Status): void {
  say('state', state.converted ? 'Litigation Active' : 'Standby');
  say('state-note', state.conversion?.finished_at ? `Sealed ${state.conversion.finished_at.slice(0, 10)}` : 'Waiting for conversion');
  say('hold', state.hold.active ? 'Active' : 'Not Started');
  say('hold-note', `${state.hold.custodians} custodians · ${state.hold.acknowledged} acknowledged`);
  say('hold-detail', state.hold.active
    ? `${state.hold.custodians} custodians, ${state.hold.acknowledged} acknowledged${state.hold.caseNumber ? ` · Case ${state.hold.caseNumber}` : ''}.`
    : 'No legal hold is active. Open the hold page to start one and name custodians.');
  say('documents', String(state.impact.documents));
  say('hash', state.conversion?.manifest_sha256 ? `SHA-256 ${state.conversion.manifest_sha256.slice(0, 12)}…` : 'SHA-256 recorded on conversion');
  say('invites', String(state.impact.investorInvitesToEnd));
  say('impact', `${state.impact.investorInvitesToEnd} investor invites to end · ${state.impact.matterRooms} active matter rooms · ${state.impact.documents} documents unchanged.`);
  const list = node('directors');
  list.replaceChildren();
  for (const director of state.directors) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${director.email} · ${director.decision ? `${director.decision} by ${director.decided_by}` : 'Awaiting counsel decision'}`;
    li.append(label);
    if (!director.decision && state.can.decideDirector && !state.converted) {
      for (const decision of ['keep', 'remove'] as const) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'c-button';
        button.textContent = decision === 'keep' ? 'Keep' : 'Remove';
        button.addEventListener('click', () => void change('/api/litigation/directors/decide', { email: director.email, decision }));
        li.append(button);
      }
    }
    list.append(li);
  }
  if (!state.directors.length) {
    const li = document.createElement('li');
    li.textContent = 'No directors named.';
    list.append(li);
  }
  form('directors').hidden = !state.can.nameDirector || state.converted;
  form('convert').hidden = !state.can.convert || state.converted;
  canConvert = state.can.convert && !state.converted && state.hold.active && state.unresolvedDirectors.length === 0;
  say('block', state.converted ? 'The manifest is sealed. No second conversion is permitted.' : !state.hold.active
    ? 'Start a legal hold in Step 1 before conversion.' : state.unresolvedDirectors.length
      ? `${state.unresolvedDirectors.length} director decisions remain. Counsel must decide before conversion.` : 'All named directors have a decision.');
  say('command', state.converted ? 'Invite outside litigation counsel to a Matter Room, then connect their read-only AI for that room.'
    : 'Matter rooms isolate outside counsel’s read-only AI to their shared folders. These workspaces are also available before conversion.');
  updateConfirm();
}

async function load(): Promise<void> {
  try { render(await request('/api/litigation/status')); feedback('Room state is current.'); }
  catch (error) { feedback(error instanceof Error ? error.message : 'Room status unavailable.', true); }
}

async function change(path: string, data: object): Promise<void> {
  try {
    await request(path, data);
    if (path === '/api/litigation/directors') form('directors').reset();
    if (path === '/api/litigation/convert') form('convert').reset();
    await load();
  } catch (error) {
    feedback(error instanceof Error ? error.message : 'The room could not record this step.', true);
    await loadStatusWithoutClearingFeedback();
  }
}
async function loadStatusWithoutClearingFeedback(): Promise<void> {
  try { render(await request('/api/litigation/status')); } catch { /* Keep the existing error. */ }
}

const confirmation = form('convert').elements.namedItem('confirm') as HTMLInputElement;
let pending = false;
function updateConfirm(): void {
  (form('convert').querySelector('button') as HTMLButtonElement).disabled = pending || !canConvert || confirmation.value !== CONFIRM_PHRASE;
}
confirmation.addEventListener('input', updateConfirm);
form('directors').addEventListener('submit', (event) => {
  event.preventDefault();
  void change('/api/litigation/directors', Object.fromEntries(new FormData(form('directors'))));
});
form('convert').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (confirmation.value !== CONFIRM_PHRASE || pending || !canConvert) return;
  pending = true;
  updateConfirm();
  await change('/api/litigation/convert', { confirm: confirmation.value });
  pending = false;
  updateConfirm();
});
void load();
