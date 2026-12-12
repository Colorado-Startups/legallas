// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TIER_SPECS, type AtelierStarterFolder } from './atelier-model.ts';
import { mountAtelier } from './atelier-ui.ts';

class FakeText {
  textContent: string;
  constructor(text: string) {
    this.textContent = text;
  }
}

class FakeElement {
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly attrs = new Map<string, string>();
  readonly children: Array<FakeElement | FakeText> = [];
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  readonly dataset: Record<string, string | undefined>;
  hidden = false;
  disabled = false;
  value = '';
  checked = false;
  href = '';
  private _elements: Array<FakeElement> | null = null;

  constructor(tagName: string, namespaceURI: string | null = null) {
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
    const attrs = this.attrs;
    this.dataset = new Proxy(
      {},
      {
        get(_t, prop: string) {
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          return attrs.get(`data-${kebab}`);
        },
        set(_t, prop: string, val: string | undefined) {
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          if (val === undefined) attrs.delete(`data-${kebab}`);
          else attrs.set(`data-${kebab}`, String(val));
          return true;
        },
      },
    );
  }

  get className(): string {
    return this.attrs.get('class') ?? '';
  }

  set className(val: string) {
    this.attrs.set('class', val);
  }

  get textContent(): string {
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this.children.length = 0;
    if (val) this.children.push(new FakeText(val));
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  append(...nodes: Array<FakeElement | FakeText | string>): void {
    for (const node of nodes) {
      this.children.push(typeof node === 'string' ? new FakeText(node) : node);
    }
  }

  replaceChildren(...nodes: Array<FakeElement | FakeText | string>): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  async dispatchEvent(type: string, extra: Record<string, unknown> = {}): Promise<void> {
    const event = {
      type,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    for (const fn of this.listeners.get(type) ?? []) {
      await fn(event);
    }
  }

  get elements(): Array<FakeElement> & { namedItem: (name: string) => FakeElement | null } {
    if (!this._elements) {
      const list = this.querySelectorAll('input,select,button') as Array<FakeElement> & {
        namedItem: (name: string) => FakeElement | null;
      };
      list.namedItem = (name: string) => list.find((el) => el.getAttribute('name') === name) ?? null;
      this._elements = list;
    }
    return this._elements as Array<FakeElement> & { namedItem: (name: string) => FakeElement | null };
  }

  private matchesSimple(selector: string): boolean {
    const parts = selector.split(',').map((s) => s.trim());
    return parts.some((part) => {
      const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(part);
      if (attrMatch) {
        const val = this.attrs.get(attrMatch[1]!);
        return attrMatch[2] !== undefined ? val === attrMatch[2] : val !== undefined;
      }
      if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1));
      return this.tagName.toLowerCase() === part.toLowerCase();
    });
  }

  querySelectorAll<T = FakeElement>(selector: string): T[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child instanceof FakeElement) {
          if (child.matchesSimple(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out as unknown as T[];
  }

  querySelector<T = FakeElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }
}

class FakeDocument {
  readonly body = new FakeElement('body');

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  createElementNS(ns: string, tag: string): FakeElement {
    return new FakeElement(tag, ns);
  }

  createTextNode(text: string): FakeText {
    return new FakeText(text);
  }

  querySelector<T = FakeElement>(selector: string): T | null {
    return this.body.querySelector<T>(selector);
  }

  querySelectorAll<T = FakeElement>(selector: string): T[] {
    return this.body.querySelectorAll<T>(selector);
  }
}

function buildAtelierDom(): FakeDocument {
  const doc = new FakeDocument();
  const root = doc.createElement('div');
  root.setAttribute('data-atelier-root', '');
  doc.body.append(root);

  const addHook = (tag: string, attr: string, val?: string) => {
    const node = doc.createElement(tag);
    node.setAttribute(attr, val ?? '');
    root.append(node);
    return node;
  };

  addHook('h2', 'data-atl-tier-heading');
  addHook('span', 'data-atl-endowed');
  addHook('span', 'data-atl-pct');
  addHook('div', 'data-atl-arc-pips');
  addHook('span', 'data-atl-arc-label');
  addHook('span', 'data-atl-entity-chip');
  addHook('p', 'data-atelier-status');
  addHook('div', 'data-atl-blueprint');
  addHook('p', 'data-atl-wing-kicker');
  addHook('h2', 'data-atl-wing-title');
  addHook('span', 'data-atl-wing-pct');
  addHook('p', 'data-atl-wing-subtitle');
  addHook('ul', 'data-atl-wing-milestones');
  addHook('a', 'data-atl-wing-route');
  addHook('button', 'data-atl-init-vault');
  addHook('p', 'data-atl-readonly');
  addHook('span', 'data-atl-clocks-summary');
  addHook('div', 'data-atl-clocks-grid');
  addHook('span', 'data-atl-deck-count');
  addHook('span', 'data-atl-deck-flags');
  addHook('ul', 'data-atl-clause-list');
  addHook('div', 'data-atl-clause-detail');
  addHook('div', 'data-atl-audit-summary');
  addHook('ul', 'data-atl-audit-list');
  addHook('p', 'data-atl-audit-notice');

  for (const spec of TIER_SPECS) {
    addHook('button', 'data-atl-tier-btn', spec.id);
    addHook('span', 'data-atl-tier-count', spec.id);
    addHook('span', 'data-atl-tier-pips', spec.id);
  }
  for (const stage of ['all', 'formation', 'raise', 'operations']) {
    addHook('button', 'data-atl-stage', stage);
  }
  for (const tab of ['vc', 'dispute']) {
    addHook('button', 'data-atl-audit-tab', tab);
  }

  const form = addHook('form', 'data-atl-profile-form');
  const addControl = (tag: 'input' | 'select', name: string) => {
    const ctrl = doc.createElement(tag);
    ctrl.setAttribute('name', name);
    form.append(ctrl);
    return ctrl;
  };
  addControl('select', 'entityType');
  addControl('input', 'formationDate');
  addControl('select', 'reportMonth');
  addControl('input', 'registeredAgentName');
  addControl('select', 'einStatus');
  addControl('input', 'firstSaleDate');
  addControl('input', 'election83bFiled');
  addControl('input', 'formDFiled');
  addControl('input', 'transactsInColorado');
  const saveBtn = doc.createElement('button');
  saveBtn.setAttribute('data-atl-save-profile', '');
  form.append(saveBtn);
  const profileStatus = doc.createElement('span');
  profileStatus.setAttribute('data-atl-profile-status', '');
  form.append(profileStatus);

  return doc;
}

function makeFolders(initialized: boolean): AtelierStarterFolder[] {
  const ids = [
    '01_Formation',
    '02_Equity_and_Cap_Table',
    '03_IP_and_Inventions',
    '04_Commercial_and_Hiring',
    '05_Fundraising',
    '06_Disputes_and_Compliance',
  ];
  return ids.map((id) => ({ id, title: id, guidePresent: initialized, fileCount: 0 }));
}

test('mountAtelier hydrates live APIs, aligns SVG ring math, unwraps POST /api/dataroom/starter, and saves profile/clauses', async () => {
  const doc = buildAtelierDom();
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;

  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  let currentProfile = {
    companyName: null as string | null,
    entityType: 'undecided',
    formationDate: null as string | null,
    reportMonth: null as number | null,
    registeredAgentName: null as string | null,
    einStatus: 'not_applied',
    election83bDue: null as string | null,
    election83bFiled: false,
    details: {} as Record<string, unknown>,
  };
  let currentClauses: Array<{ clauseId: string; optionKey: string; rationale: string | null }> = [];

  globalThis.document = doc as unknown as Document;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });

    const jsonRes = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

    if (url === '/api/profile' && method === 'GET') {
      return jsonRes({ profile: currentProfile, clauses: currentClauses, editable: true });
    }
    if (url === '/api/profile' && method === 'PUT') {
      const patch = body as Record<string, unknown> & { details?: Record<string, unknown> };
      currentProfile = {
        ...currentProfile,
        ...patch,
        details: { ...currentProfile.details, ...(patch.details ?? {}) },
      };
      return jsonRes({ profile: currentProfile, clauses: currentClauses, editable: true });
    }
    if (url.startsWith('/api/profile/clauses/') && method === 'PUT') {
      const clauseId = decodeURIComponent(url.slice('/api/profile/clauses/'.length));
      const payload = body as { optionKey: string; rationale: string | null };
      currentClauses = [
        ...currentClauses.filter((c) => c.clauseId !== clauseId),
        { clauseId, optionKey: payload.optionKey, rationale: payload.rationale ?? null },
      ];
      return jsonRes({ clause: currentClauses.at(-1), clauses: currentClauses });
    }
    if (url === '/api/dataroom/starter' && method === 'GET') {
      return jsonRes({ initialized: false, totalDocuments: 0, folders: makeFolders(false) });
    }
    if (url === '/api/dataroom/starter' && method === 'POST') {
      const folders = makeFolders(true);
      return jsonRes({
        created: folders.map((f) => f.id),
        existing: [],
        summary: { initialized: true, totalDocuments: 6, folders },
      });
    }
    if (url === '/api/checklist') {
      return jsonRes({ today: '2026-11-10', items: [] });
    }
    if (url === '/api/hold') {
      return jsonRes({ hold: null, custodians: [] });
    }
    if (url === '/api/rooms/manage') {
      return jsonRes({ rooms: [] });
    }
    if (url === '/api/litigation/status') {
      return jsonRes({ converted: false, hold: { active: false, custodians: 0 }, impact: { matterRooms: 0 } });
    }
    return jsonRes({ error: 'not_found' }, 404);
  }) as typeof fetch;

  try {
    await mountAtelier(doc as unknown as Document);

    // Verify SVG ring uses actual rendered radius (74 - 8 = 66) so circumference is 414.69
    const ring = doc.querySelector('.atelier-hub__ring');
    assert.ok(ring, 'hub progress ring rendered');
    const expectedCirc = Number((2 * Math.PI * 66).toFixed(2));
    assert.equal(ring.getAttribute('r'), '66');
    assert.equal(ring.getAttribute('stroke-dasharray'), String(expectedCirc));
    const pctText = doc.querySelector('[data-atl-pct]')?.textContent ?? '';
    const pctNum = Number(pctText.replace('%', ''));
    const expectedOffset = Number((expectedCirc * (1 - pctNum / 100)).toFixed(2));
    assert.equal(ring.getAttribute('stroke-dashoffset'), String(expectedOffset));

    // Verify POST /api/dataroom/starter unwraps { created, existing, summary }
    const initBtn = doc.querySelector('[data-atl-init-vault]');
    assert.ok(initBtn, 'init vault button present');
    assert.equal(initBtn.disabled, false);
    assert.equal(initBtn.textContent, 'Initialize 6 starter folders');
    await initBtn.dispatchEvent('click');

    assert.equal(initBtn.disabled, true);
    assert.equal(initBtn.textContent, '6 starter folders active');
    assert.equal(doc.querySelector('[data-atl-profile-status]')?.textContent, 'Six starter folders initialized.');

    // Verify PUT /api/profile updates statutory clocks, entity chip, and progression
    const form = doc.querySelector('[data-atl-profile-form]');
    assert.ok(form, 'profile form present');
    const setField = (name: string, value: string) => {
      const ctrl = form.elements.namedItem(name);
      assert.ok(ctrl, `missing field ${name}`);
      ctrl.value = value;
    };
    const setChecked = (name: string, checked: boolean) => {
      const ctrl = form.elements.namedItem(name);
      assert.ok(ctrl, `missing checkbox ${name}`);
      ctrl.checked = checked;
    };
    setField('entityType', 'delaware-c-corporation');
    setField('formationDate', '2026-11-01');
    setField('registeredAgentName', 'Harbor Agent Services');
    setField('einStatus', 'received');
    setField('firstSaleDate', '2026-11-05');
    setChecked('transactsInColorado', true);
    await form.dispatchEvent('submit');

    const putProfileCall = calls.find((c) => c.method === 'PUT' && c.url === '/api/profile');
    assert.ok(putProfileCall, 'PUT /api/profile called');
    assert.equal(doc.querySelector('[data-atl-entity-chip]')?.textContent, 'Delaware C corporation');
    const clock83b = doc.querySelector('[data-clock-id="section-83b"]');
    assert.ok(clock83b, 'Section 83(b) clock rendered');
    // Formation date alone leaves Section 83(b) unscheduled until an equity transfer/purchase/issuance date or override is set (#229).
    assert.equal(clock83b.getAttribute('data-clock-state'), 'unscheduled');
    assert.doesNotMatch(clock83b.textContent, /2026-12-01/);
    assert.match(clock83b.textContent, /Waiting on an equity transfer, purchase, or issuance date/);
    assert.ok(doc.querySelector('[data-clock-id="de-corp-franchise-tax"]'), 'Delaware Corp franchise tax clock rendered');

    // When profile includes an explicit equity transfer date, Section 83(b) clock shows its deadline and equity event basis.
    currentProfile = {
      ...currentProfile,
      formationDate: '2026-10-15',
      election83bDue: '2026-12-01',
      details: { ...currentProfile.details, transferDate: '2026-11-01' },
    };
    setField('formationDate', '2026-10-15');
    await form.dispatchEvent('submit');
    const scheduledClock83b = doc.querySelector('[data-clock-id="section-83b"]');
    assert.ok(scheduledClock83b);
    assert.equal(scheduledClock83b.getAttribute('data-clock-state'), 'open');
    assert.match(scheduledClock83b.textContent, /2026-12-01/);
    assert.match(scheduledClock83b.textContent, /equity transfer date 2026-11-01/);
    assert.doesNotMatch(scheduledClock83b.textContent, /2026-10-15/);

    // Verify PUT /api/profile/clauses/:id persists choice and updates deck count
    const clauseDetail = doc.querySelector('[data-atl-clause-detail]');
    assert.ok(clauseDetail, 'clause detail present');
    const optionBtns = clauseDetail.querySelectorAll('[role="radio"]');
    assert.equal(optionBtns.length, 4, 'all 4 entity options shown first');
    const deCorpOption = optionBtns[3];
    assert.ok(deCorpOption, 'Delaware C-Corp option present');
    await deCorpOption.dispatchEvent('click');

    const clauseCall = calls.find((c) => c.method === 'PUT' && c.url === '/api/profile/clauses/entity-jurisdiction');
    assert.ok(clauseCall, 'PUT /api/profile/clauses/entity-jurisdiction called');
    assert.equal((clauseCall.body as { optionKey: string }).optionKey, 'delaware-c-corporation');
    assert.equal(doc.querySelector('[data-atl-deck-count]')?.textContent, '1 of 10 decided');

    // Verify audit simulator tab switch renders Founder-Dispute Stress Test
    const disputeTab = doc.querySelector('[data-atl-audit-tab="dispute"]');
    assert.ok(disputeTab, 'dispute tab present');
    await disputeTab.dispatchEvent('click');
    assert.match(doc.querySelector('[data-atl-audit-summary]')?.textContent ?? '', /ARMORED/);
    assert.equal(doc.querySelector('[data-atl-audit-list]')?.children.length, 6);
  } finally {
    globalThis.document = prevDocument;
    globalThis.fetch = prevFetch;
  }
});
