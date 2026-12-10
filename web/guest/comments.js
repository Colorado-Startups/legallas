// SPDX-License-Identifier: Apache-2.0
// Inline questions on a guest document page. Every server value is written with textContent or as a text node:
// this file never writes markup, and comments stay plain text.
const root = document.getElementById('guest-comments');

const el = (name, text = '', attrs = {}) => {
  const node = document.createElement(name);
  if (text) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== false && value !== null && value !== undefined) node.setAttribute(key, value === true ? '' : String(value));
  }
  return node;
};

const when = (iso) => {
  const node = el('time', new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), { datetime: iso, title: `${iso.replace('T', ' ').slice(0, 19)} UTC` });
  return node;
};

async function call(url, init) {
  try {
    const response = await fetch(url, { credentials: 'same-origin', ...init });
    const value = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, value } : { ok: false, error: value.error || 'request_failed' };
  } catch {
    return { ok: false, error: 'network' };
  }
}

function post(url, body) {
  return call(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

function commentNode(comment, reply) {
  const item = el('article', '', { class: reply ? 'guest-comment guest-reply' : 'guest-comment' });
  const head = el('p', '', { class: 'guest-comment-head' });
  head.append(el('strong', comment.mine ? 'You' : 'Room team'), document.createTextNode(' '), when(comment.created_at));
  if (comment.page) head.append(document.createTextNode(`, page ${comment.page}`));
  if (comment.resolved) head.append(document.createTextNode(' · resolved'));
  item.append(head, el('p', comment.body, { class: 'guest-comment-body' }));
  return item;
}

function threadsOf(comments) {
  const heads = [];
  const replies = new Map();
  for (const comment of comments) {
    if (comment.parent_id) replies.set(comment.parent_id, [...(replies.get(comment.parent_id) || []), comment]);
    else heads.push(comment);
  }
  return heads.map((head) => ({ head, replies: replies.get(head.id) || [] }));
}

function composer(label, send) {
  const form = el('form', '', { class: 'guest-comment-form' });
  const field = el('textarea', '', { rows: '4', maxlength: '10000', required: true, 'aria-label': label });
  const button = el('button', label, { type: 'submit', class: 'door-button' });
  const status = el('p', '', { class: 'door-help', role: 'status' });
  form.append(field, button, status);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const body = field.value.trim();
    if (!body) {
      status.textContent = 'Write something before posting.';
      return;
    }
    button.disabled = true;
    status.textContent = 'Posting.';
    void send(body).then((result) => {
      button.disabled = false;
      if (!result.ok) {
        status.textContent = result.error === 'invalid_parent' ? 'That thread is no longer open for replies.' : 'The question was not posted. Reload the page to try again.';
        return;
      }
      field.value = '';
      status.textContent = '';
      void load();
    });
  });
  return form;
}

async function load() {
  if (!root || !root.dataset.src) return;
  root.replaceChildren(el('h2', 'Questions', { class: 'door-title door-title-small' }), el('p', 'Opening questions.', { class: 'door-help' }));
  const result = await call(root.dataset.src);
  if (!result.ok) {
    root.replaceChildren(el('h2', 'Questions', { class: 'door-title door-title-small' }), el('p', 'Questions are unavailable for now.', { class: 'door-help' }));
    return;
  }
  const comments = Array.isArray(result.value.comments) ? result.value.comments : [];
  const canComment = root.dataset.canComment === '1' && result.value.can?.comment === true;
  const nodes = [el('h2', 'Questions', { class: 'door-title door-title-small' })];
  const list = el('div', '', { class: 'guest-thread-list' });
  const threads = threadsOf(comments);
  if (threads.length === 0) list.append(el('p', 'No questions yet.', { class: 'door-help' }));
  for (const thread of threads) {
    const card = el('section', '', { class: 'guest-thread' });
    card.append(commentNode(thread.head, false));
    for (const reply of thread.replies) card.append(commentNode(reply, true));
    if (canComment && !thread.head.resolved) {
      const details = el('details');
      details.append(el('summary', 'Reply'), composer('Post reply', (body) => post(root.dataset.src, { body, parentId: thread.head.id })));
      card.append(details);
    }
    list.append(card);
  }
  nodes.push(list);
  if (canComment) nodes.push(el('h3', 'Ask a question', { class: 'door-title door-title-small' }), composer('Post question', (body) => post(root.dataset.src, { body })));
  root.replaceChildren(...nodes);
}

if (root) void load();
