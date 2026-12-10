// SPDX-License-Identifier: Apache-2.0
// The interactive /rooms/ hub. Data and mutations come only from worker/routes/rooms-owner.ts; every server value is
// inserted as text, never markup.
export {};

type Invite = { id: string; email: string; role: string; name: string | null; expiresAt: string; status: string; endingSoon: boolean };
type ManagedRoom = {
  id: string; name: string; kind: 'deal' | 'matter'; archivedAt: string | null; versionHistoryAt: string | null; folders: string[]; invites: Invite[];
  activity: { views: number; downloads: number; comments: number; lastActivityAt: string | null };
};
type Manage = { rooms: ManagedRoom[]; availableFolders: string[]; seats: { used: number; free: number; warning: boolean }; warningCount: number };
type InviteResult = { email: string; inviteMessage: string; accessSteps: string[] };

const el = (name: string, attrs: Record<string, string | boolean> = {}, ...children: (Node | string)[]) => {
  const node = document.createElement(name);
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === 'boolean') { if (value) node.setAttribute(key, ''); } else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
};
const text = (value: string) => document.createTextNode(value);
const fmt = new Intl.NumberFormat('en-US');
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : 'Never');

async function api<T>(path: string, method = 'GET', value?: unknown): Promise<{ ok: true; value: T } | { ok: false; status: number; error: string }> {
  try {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      ...(value === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }),
    });
    const body = (await response.json().catch(() => ({}))) as T & { error?: string };
    return response.ok ? { ok: true, value: body } : { ok: false, status: response.status, error: body.error ?? 'request_failed' };
  } catch {
    return { ok: false, status: 0, error: 'network' };
  }
}

function badge(label: string, tone = '') {
  return el('span', { class: `hub-badge${tone ? ` hub-badge--${tone}` : ''}` }, label);
}

function stat(label: string, value: number | string) {
  return el('span', { class: 'hub-metric' }, el('strong', { class: 'u-num' }, String(value)), text(` ${label}`));
}

async function copyText(button: HTMLButtonElement, value: string) {
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = 'Copied';
    window.setTimeout(() => { button.textContent = 'Copy invitation'; }, 1600);
  } catch {
    button.textContent = 'Select and copy the text';
  }
}

export function startRoomsHub(): void {
  const root = document.querySelector<HTMLElement>('[data-rooms-hub]');
  if (!root) return;
  const need = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-hub-${name}]`) ?? root.querySelector<T>(`[data-${name}]`);
  const roomsNode = need<HTMLElement>('rooms')!;
  const statusNode = need<HTMLElement>('status')!;
  const emptyNode = need<HTMLElement>('empty')!;
  const deniedNode = need<HTMLElement>('denied')!;
  const createForm = root.querySelector<HTMLFormElement>('[data-create-form]')!;
  const createFolders = root.querySelector<HTMLElement>('[data-create-folders]')!;
  const createStatus = root.querySelector<HTMLElement>('[data-create-status]')!;
  let manage: Manage | null = null;
  const inviteResults = new Map<string, InviteResult>();

  const reload = () => void load();

  async function mutate(path: string, method: string, value: unknown, status: HTMLElement, doing: string): Promise<boolean> {
    status.textContent = doing;
    const result = await api<unknown>(path, method, value);
    if (!result.ok) {
      status.textContent = result.error === 'already_member' ? 'That person is already a member and sees every shared folder.' : 'The change did not save. Check the fields and try again.';
      return false;
    }
    status.textContent = '';
    reload();
    return true;
  }

  function renderCreateFolders(folders: string[]) {
    const signature = folders.join("\n");
    if (createFolders.dataset.folders === signature) return;
    createFolders.dataset.folders = signature;
    createFolders.replaceChildren(...folders.map((folder) => {
      const input = el('input', { type: 'checkbox', name: 'folder', value: folder }) as HTMLInputElement;
      input.defaultChecked = /^0[1-5]_/.test(folder);
      input.checked = input.defaultChecked;
      return el('label', { class: 'hub-check' }, input, el('span', {}, folder));
    }));
  }

  function updateScoreboard(data: Manage) {
    const active = data.rooms.filter((room) => room.archivedAt === null);
    const guests = active.reduce((n, room) => n + room.invites.filter((invite) => invite.status === 'active' || invite.status === 'invited').length, 0);
    need<HTMLElement>('active')!.textContent = fmt.format(active.length);
    need<HTMLElement>('guests')!.textContent = fmt.format(guests);
    need<HTMLElement>('seats')!.textContent = fmt.format(data.seats.used);
    need<HTMLElement>('seats-card')?.classList.toggle('hub-stat--warn', data.seats.warning);
  }

  function folderEditor(room: ManagedRoom, status: HTMLElement) {
    const wrap = el('section', { class: 'hub-room-section' }, el('h3', { class: 't-h3' }, 'Shared folders'));
    const list = el('ul', { class: 'hub-folder-list' });
    for (const folder of room.folders) {
      const remove = el('button', { type: 'button', class: 'c-button c-button--quiet hub-small' }, 'Remove') as HTMLButtonElement;
      remove.addEventListener('click', () => void mutate(`/api/rooms/${room.id}/folders`, 'DELETE', { folder }, status, 'Removing the folder.'));
      list.append(el('li', {}, el('code', {}, folder), remove));
    }
    wrap.append(list);
    const form = el('form', { class: 'hub-inline' }) as HTMLFormElement;
    const input = el('input', { class: 'c-input', type: 'text', name: 'folder', placeholder: '05_Fundraising', list: `folders-${room.id}`, required: true }) as HTMLInputElement;
    const data = el('datalist', { id: `folders-${room.id}` }, ...(manage?.availableFolders ?? []).map((folder) => el('option', { value: folder })));
    form.append(input, data, el('button', { type: 'submit', class: 'c-button' }, 'Add folder'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void mutate(`/api/rooms/${room.id}/folders`, 'POST', { folder: input.value }, status, 'Adding the folder.');
    });
    wrap.append(form);
    return wrap;
  }

  function inviteResultView(result: InviteResult) {
    const box = el('section', { class: 'hub-invite-result' }, el('h4', { class: 't-h3' }, `Invitation for ${result.email}`));
    const message = el('textarea', { class: 'c-input hub-message', readonly: true, rows: '9' }) as HTMLTextAreaElement;
    message.value = result.inviteMessage;
    const copy = el('button', { type: 'button', class: 'c-button c-button--primary' }, 'Copy invitation') as HTMLButtonElement;
    copy.addEventListener('click', () => void copyText(copy, result.inviteMessage));
    box.append(message, copy, el('ol', { class: 'hub-steps' }, ...result.accessSteps.map((step) => el('li', {}, step))));
    return box;
  }

  function inviteEditor(room: ManagedRoom, status: HTMLElement) {
    const wrap = el('section', { class: 'hub-room-section' }, el('h3', { class: 't-h3' }, room.kind === 'deal' ? 'Invite an investor' : 'Invite counsel'));
    const form = el('form', { class: 'hub-invite-form' }) as HTMLFormElement;
    const email = el('input', { class: 'c-input', type: 'email', name: 'email', placeholder: 'name@fund.example', required: true }) as HTMLInputElement;
    const name = el('input', { class: 'c-input', type: 'text', name: 'name', placeholder: 'Name, optional', maxlength: '120' }) as HTMLInputElement;
    const days = el('input', { class: 'c-input hub-days', type: 'number', name: 'days', min: '1', max: '730', value: '120', required: true, 'aria-label': 'Days' }) as HTMLInputElement;
    form.append(email, name, days, el('button', { type: 'submit', class: 'c-button c-button--primary' }, 'Invite'));
    const output = el('div', { class: 'hub-invite-output' });
    const saved = inviteResults.get(room.id);
    if (saved) output.append(inviteResultView(saved));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      status.textContent = 'Writing the invitation.';
      void api<InviteResult>(`/api/rooms/${room.id}/invites`, 'POST', { email: email.value, name: name.value || null, days: Number(days.value) }).then((result) => {
        if (!result.ok) {
          status.textContent = result.error === 'already_member' ? 'That person is already a member and sees every shared folder.' : 'The invitation was not written. Check the email and days.';
          return;
        }
        status.textContent = '';
        form.reset();
        days.value = '120';
        inviteResults.set(room.id, result.value);
        output.replaceChildren(inviteResultView(result.value));
        reload();
      });
    });
    wrap.append(form, output);
    return wrap;
  }

  function inviteTable(room: ManagedRoom, status: HTMLElement) {
    const wrap = el('section', { class: 'hub-room-section' }, el('h3', { class: 't-h3' }, 'Invitations'));
    if (room.invites.length === 0) {
      wrap.append(el('p', { class: 't-small hub-note' }, 'No invitations yet.'));
      return wrap;
    }
    const body = el('tbody');
    for (const invite of room.invites) {
      const revoke = el('button', { type: 'button', class: 'c-button c-button--quiet hub-small' }, 'Revoke') as HTMLButtonElement;
      revoke.disabled = invite.status === 'revoked' || room.archivedAt !== null;
      revoke.addEventListener('click', () => {
        if (window.confirm(`Revoke ${invite.email} from ${room.name}?`)) void mutate(`/api/rooms/${room.id}/revoke`, 'POST', { email: invite.email }, status, 'Revoking the invitation.');
      });
      body.append(el('tr', {},
        el('td', {}, invite.email),
        el('td', {}, invite.name ?? ''),
        el('td', {}, badge(invite.status, invite.endingSoon ? 'warn' : invite.status)),
        el('td', { class: 'u-num' }, day(invite.expiresAt)),
        el('td', {}, revoke),
      ));
    }
    wrap.append(el('div', { class: 'c-table-wrap' }, el('table', { class: 'c-table hub-table' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Guest'), el('th', { scope: 'col' }, 'Name'), el('th', { scope: 'col' }, 'Status'), el('th', { scope: 'col' }, 'Ends'), el('th', { scope: 'col' }, 'Action'))), body)));
    return wrap;
  }

  function previewPanel(room: ManagedRoom) {
    const panel = el('div', { class: 'hub-preview', hidden: true });
    const buttonLabel = room.kind === 'deal' ? 'Preview as investor' : 'Preview as counsel';
    const button = el('button', { type: 'button', class: 'c-button', 'aria-expanded': 'false' }, buttonLabel) as HTMLButtonElement;
    button.addEventListener('click', () => {
      if (!panel.hidden) {
        panel.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        return;
      }
      panel.hidden = false;
      panel.replaceChildren(el('p', { class: 't-small hub-note' }, 'Opening the preview.'));
      button.setAttribute('aria-expanded', 'true');
      void api<{ documents: { name: string; folder: string }[] }>(`/api/rooms/${room.id}/preview`).then((result) => {
        if (!result.ok) {
          panel.replaceChildren(el('p', { class: 't-small hub-note' }, 'The preview is unavailable.'));
          return;
        }
        const docs = result.value.documents;
        panel.replaceChildren(
          el('p', { class: 't-label' }, `${docs.length} visible document${docs.length === 1 ? '' : 's'}`),
          el('ul', { class: 'hub-preview-list' }, ...docs.slice(0, 12).map((doc) => el('li', {}, `${doc.folder}/${doc.name}`))),
        );
      });
    });
    return el('div', { class: 'hub-preview-wrap' }, button, panel);
  }

  function roomCard(room: ManagedRoom) {
    const status = el('p', { class: 't-caption hub-status', role: 'status' });
    const archived = room.archivedAt !== null;
    const card = el('article', { class: `hub-room${archived ? ' hub-room--archived' : ''}` });
    const versions = el('input', { type: 'checkbox' }) as HTMLInputElement;
    versions.checked = room.versionHistoryAt !== null;
    versions.disabled = archived || room.kind !== 'deal';
    versions.addEventListener('change', () => void mutate(`/api/rooms/${room.id}/versions`, 'PUT', { on: versions.checked }, status, 'Saving version history.'));
    const archive = el('button', { type: 'button', class: 'c-button c-button--quiet' }, 'Archive') as HTMLButtonElement;
    archive.disabled = archived;
    archive.addEventListener('click', () => {
      if (window.confirm(`Archive ${room.name}? Guests lose access at their next request.`)) void mutate(`/api/rooms/${room.id}/archive`, 'POST', {}, status, 'Archiving the room.');
    });
    card.append(
      el('header', { class: 'hub-room__head' },
        el('div', {}, el('p', { class: 't-label' }, room.kind === 'deal' ? 'Deal room' : 'Matter room'), el('h2', { class: 't-h2' }, room.name)),
        el('div', { class: 'hub-badges' }, badge(archived ? 'archived' : 'active', archived ? 'muted' : 'active'), ...(room.invites.some((i) => i.endingSoon) ? [badge('ending soon', 'warn')] : []))),
      el('div', { class: 'hub-metrics' },
        stat('views', fmt.format(room.activity.views)), stat('downloads', fmt.format(room.activity.downloads)), stat('questions', fmt.format(room.activity.comments)), stat('last activity', day(room.activity.lastActivityAt))),
      el('div', { class: 'hub-room-actions' }, previewPanel(room), el('label', { class: 'hub-check' }, versions, el('span', {}, 'Version history')), archive),
      status,
    );
    if (!archived) card.append(el('div', { class: 'hub-room-grid' }, folderEditor(room, status), inviteEditor(room, status)));
    card.append(inviteTable(room, status));
    return card;
  }

  function render(data: Manage) {
    manage = data;
    updateScoreboard(data);
    renderCreateFolders(data.availableFolders);
    emptyNode.hidden = data.rooms.length > 0;
    roomsNode.replaceChildren(...data.rooms.map(roomCard));
  }

  async function load() {
    statusNode.textContent = 'Loading rooms.';
    const result = await api<Manage>('/api/rooms/manage');
    if (!result.ok) {
      statusNode.textContent = result.status === 403 ? '' : 'Rooms did not load. Reload the page to try again.';
      deniedNode.hidden = result.status !== 403;
      roomsNode.replaceChildren();
      return;
    }
    statusNode.textContent = '';
    deniedNode.hidden = true;
    render(result.value);
  }

  createForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(createForm);
    const folders = data.getAll('folder').map(String);
    createStatus.textContent = 'Creating the room.';
    void api<unknown>('/api/rooms/manage', 'POST', { name: data.get('name'), kind: data.get('kind'), folders }).then((result) => {
      if (!result.ok) {
        createStatus.textContent = result.error === 'privileged_folder' ? 'A folder marked privileged by you can never be shared.' : 'The room was not created. Check the name and folders.';
        return;
      }
      createStatus.textContent = '';
      createForm.reset();
      renderCreateFolders(manage?.availableFolders ?? []);
      reload();
    });
  });

  reload();
}
