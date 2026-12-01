// SPDX-License-Identifier: Apache-2.0
// Starter data-room folders and approved proposal saveback (worker/routes/dataroom.ts, worker/routes/proposals.ts) over real SQLite.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASELINE } from '../checklist-baseline.ts';
import '../digest-fixtures.ts';
import type { Env, Member } from '../env.ts';
import { createChecklistProposal } from '../proposal-checklist.ts';
import { createDraftProposal } from '../proposals.ts';
import { handle } from '../room.ts';
import { COUNSEL, HOST, OWNER, roomsDb, roomsEnv, SAME_ORIGIN, STRANGER } from '../rooms-fixtures.ts';
import { STARTER_FOLDER_IDS, storeRoomMarkdown } from './dataroom.ts';

if (!('FixedLengthStream' in globalThis)) {
  (globalThis as Record<string, unknown>).FixedLengthStream = class {
    constructor(size: number) {
      let seen = 0;
      return new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          seen += chunk.byteLength;
          if (seen > size) controller.error(new Error('too long'));
          else controller.enqueue(chunk);
        },
        flush(controller) {
          if (seen !== size) controller.error(new Error('too short'));
        },
      });
    }
  };
}

const OWNER_MEMBER: Member = { email: OWNER, role: 'owner', name: 'Founder' };
const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;

function setup(propsOn = true) {
  const { db, sqlite } = roomsDb();
  const objects = new Map<string, Uint8Array>();
  const deletedKeys: string[] = [];
  const FILES = {
    put: async (key: string, value: Uint8Array | ArrayBuffer | string | ReadableStream<Uint8Array>) => {
      const bytes =
        value instanceof ReadableStream
          ? new Uint8Array(await new Response(value).arrayBuffer())
          : typeof value === 'string'
            ? new TextEncoder().encode(value)
            : value instanceof Uint8Array
              ? value
              : new Uint8Array(value);
      objects.set(key, bytes);
      return { etag: 'test-etag' };
    },
    delete: async (key: string) => {
      deletedKeys.push(key);
      objects.delete(key);
    },
    get: async (key: string) => {
      const hit = objects.get(key);
      return hit ? { arrayBuffer: async () => hit.buffer.slice(hit.byteOffset, hit.byteOffset + hit.byteLength) } : null;
    },
  };
  const call = (email: string, method: string, path: string, body?: unknown) =>
    handle(
      new Request(`${HOST}${path}`, {
        method,
        headers: {
          ...SAME_ORIGIN,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      {
        ...roomsEnv(db, email).env,
        FILES,
        ...(propsOn ? { PROPOSALS_ENABLED: '1' } : {}),
      } as unknown as Env,
      ctx,
    );
  const callRaw = (email: string, method: string, path: string, body: string | Uint8Array, headers: Record<string, string>) => {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    return handle(
      new Request(`${HOST}${path}`, {
        method,
        headers: {
          ...SAME_ORIGIN,
          'Content-Length': String(bytes.byteLength),
          ...headers,
        },
        body: bytes,
      }),
      {
        ...roomsEnv(db, email).env,
        FILES,
        ...(propsOn ? { PROPOSALS_ENABLED: '1' } : {}),
      } as unknown as Env,
      ctx,
    );
  };
  return { db, sqlite, objects, deletedKeys, FILES, call, callRaw };
}

test('POST /api/dataroom/starter is owner-only, counsel can GET, and initialization is idempotent', async () => {
  const { objects, call, sqlite } = setup();

  assert.equal((await call(STRANGER, 'GET', '/api/dataroom/starter')).status, 403);
  assert.equal((await call(COUNSEL, 'GET', '/api/dataroom/starter')).status, 200);
  assert.equal((await call(COUNSEL, 'POST', '/api/dataroom/starter', {})).status, 403);

  const before = (await (await call(OWNER, 'GET', '/api/dataroom/starter')).json()) as {
    initialized: boolean;
    folders: { id: string; guidePresent: boolean }[];
  };
  assert.equal(before.initialized, false);
  assert.equal(before.folders.length, 6);

  const first = await call(OWNER, 'POST', '/api/dataroom/starter', {});
  assert.equal(first.status, 200);
  const firstJson = (await first.json()) as {
    created: string[];
    existing: string[];
    summary: { initialized: boolean; folders: { id: string; guidePresent: boolean; fileCount: number }[] };
  };
  assert.deepEqual(firstJson.created, STARTER_FOLDER_IDS);
  assert.deepEqual(firstJson.existing, []);
  assert.equal(firstJson.summary.initialized, true);
  assert.ok(firstJson.summary.folders.every((f) => f.guidePresent === true));

  const docRows = sqlite
    .prepare("SELECT folder, name, source, control_seq FROM documents WHERE name = 'CLAUDE.md' ORDER BY folder")
    .all() as { folder: string; name: string; source: string; control_seq: number }[];
  assert.equal(docRows.length, 6);
  assert.ok(docRows.every((r) => r.source === 'mirror' && Number.isInteger(r.control_seq)));
  assert.equal(objects.size, 6);

  const second = await call(OWNER, 'POST', '/api/dataroom/starter', {});
  assert.equal(second.status, 200);
  const secondJson = (await second.json()) as { created: string[]; existing: string[] };
  assert.deepEqual(secondJson.created, []);
  assert.deepEqual(secondJson.existing, STARTER_FOLDER_IDS);
  assert.equal(objects.size, 6);
});

test('POST /api/proposals/:id/save-to-room saves an approved draft with provenance and refuses rejected, visual, or checklist proposals', async () => {
  const { db, sqlite, objects, call } = setup(true);
  await call(OWNER, 'POST', '/api/dataroom/starter', {});

  const created = await createDraftProposal(
    db,
    { member: OWNER_MEMBER, via: 'Claude', clientKind: 'claude' },
    {
      title: 'SAFE Post-Money Side Letter',
      why: 'Requested for seed closing.',
      body: 'Draft side letter text for owner review.',
      sources: [],
    },
    new Date(),
  );
  assert.ok(created.ok);

  const pendingSave = await call(OWNER, 'POST', `/api/proposals/${created.id}/save-to-room`, { folder: '05_Fundraising' });
  assert.equal(pendingSave.status, 409);
  assert.deepEqual(await pendingSave.json(), { error: 'not_approved' });

  const approved = await call(OWNER, 'POST', `/api/proposals/${created.id}/approve`, {});
  assert.equal(approved.status, 200);

  assert.equal((await call(COUNSEL, 'POST', `/api/proposals/${created.id}/save-to-room`, { folder: '05_Fundraising' })).status, 403);
  assert.equal((await call(OWNER, 'POST', `/api/proposals/${created.id}/save-to-room`, { folder: '../bad' })).status, 400);

  const savedRes = await call(OWNER, 'POST', `/api/proposals/${created.id}/save-to-room`, { folder: '05_Fundraising' });
  assert.equal(savedRes.status, 200);
  const savedJson = (await savedRes.json()) as {
    documentId: string;
    path: string;
    folder: string;
    name: string;
    controlSeq: number;
    alreadySaved: boolean;
  };
  assert.equal(savedJson.folder, '05_Fundraising');
  assert.equal(savedJson.name, 'SAFE Post-Money Side Letter.md');
  assert.equal(savedJson.path, '05_Fundraising/SAFE Post-Money Side Letter.md');
  assert.equal(savedJson.alreadySaved, false);
  assert.ok(Number.isInteger(savedJson.controlSeq));
  assert.equal(objects.size, 7);

  const savedRow = sqlite.prepare('SELECT r2_key FROM documents WHERE id = ?').get(savedJson.documentId) as { r2_key: string };
  const storedMarkdown = new TextDecoder().decode(objects.get(savedRow.r2_key));
  assert.match(storedMarkdown, /^> Draft proposed through Claude as founder@example\.test/);
  assert.match(storedMarkdown, /You aren't receiving legal advice from a licensed lawyer\./);
  assert.match(storedMarkdown, /# SAFE Post-Money Side Letter\n\nDraft side letter text for owner review\./);

  const replayRes = await call(OWNER, 'POST', `/api/proposals/${created.id}/save-to-room`, { folder: '05_Fundraising' });
  assert.equal(replayRes.status, 200);
  const replayJson = (await replayRes.json()) as { documentId: string; alreadySaved: boolean };
  assert.equal(replayJson.documentId, savedJson.documentId);
  assert.equal(replayJson.alreadySaved, true);
  assert.equal(objects.size, 7);

  // Rejected draft -> 409 not_approved
  const toReject = await createDraftProposal(
    db,
    { member: OWNER_MEMBER, via: 'Claude', clientKind: 'claude' },
    { title: 'Draft to reject', why: 'Not needed.', body: 'Body text.', sources: [] },
    new Date(),
  );
  assert.ok(toReject.ok);
  assert.equal((await call(OWNER, 'POST', `/api/proposals/${toReject.id}/reject`, { reason: 'not_needed' })).status, 200);
  const rejectedSave = await call(OWNER, 'POST', `/api/proposals/${toReject.id}/save-to-room`, {});
  assert.equal(rejectedSave.status, 409);
  assert.deepEqual(await rejectedSave.json(), { error: 'not_approved' });

  // Approved visual -> 409 not_draft
  const visualProposal = await createDraftProposal(
    db,
    { member: OWNER_MEMBER, via: 'Claude', clientKind: 'claude' },
    {
      title: 'Cap visual',
      why: 'Chart.',
      body: '<body><p>Chart</p></body>',
      sources: [],
      visual: { privileged: false },
    },
    new Date(),
  );
  assert.ok(visualProposal.ok);
  assert.equal((await call(OWNER, 'POST', `/api/proposals/${visualProposal.id}/approve`, {})).status, 200);
  const visualSave = await call(OWNER, 'POST', `/api/proposals/${visualProposal.id}/save-to-room`, {});
  assert.equal(visualSave.status, 409);
  assert.deepEqual(await visualSave.json(), { error: 'not_draft' });

  // Approved checklist_update -> 409 not_draft
  const item = BASELINE.items[0]!;
  const checklistProposal = await createChecklistProposal(
    db,
    { member: OWNER_MEMBER, via: 'Claude', clientKind: 'claude' },
    { itemId: item.id, applies: false },
    'Not applicable.',
    new Date(),
  );
  assert.ok(checklistProposal.ok);
  assert.equal((await call(OWNER, 'POST', `/api/proposals/${checklistProposal.id}/approve`, {})).status, 200);
  const checklistSave = await call(OWNER, 'POST', `/api/proposals/${checklistProposal.id}/save-to-room`, {});
  assert.equal(checklistSave.status, 409);
  assert.deepEqual(await checklistSave.json(), { error: 'not_draft' });
});

test('storeRoomMarkdown deletes the R2 object if the D1 document insert fails', async () => {
  const { db, sqlite, objects, deletedKeys, FILES } = setup();
  sqlite.exec("CREATE TRIGGER abort_doc_insert BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'simulated_insert_failure'); END;");

  await assert.rejects(
    storeRoomMarkdown(
      { DB: db, FILES: FILES as unknown as R2Bucket },
      { folder: '01_Formation', name: 'CLAUDE.md', markdown: '# Guide', uploadedBy: OWNER, now: new Date() },
    ),
    /simulated_insert_failure/,
  );

  assert.equal(objects.size, 0);
  assert.equal(deletedKeys.length, 1);
});

test('POST /api/dataroom/artifact is owner-only, validates inputs, blocks printed SSNs, and writes control-numbered Markdown', async () => {
  const { call, sqlite, objects } = setup();
  const payload = {
    folder: '05_Fundraising',
    filename: 'seed-safe-model.md',
    title: 'Seed Post-Money SAFE Model',
    markdown: '- Raise: $1,000,000\n- Valuation cap: $8,000,000\n',
  };

  assert.equal((await call(STRANGER, 'POST', '/api/dataroom/artifact', payload)).status, 403);
  assert.equal((await call(COUNSEL, 'POST', '/api/dataroom/artifact', payload)).status, 403);
  assert.equal((await call(OWNER, 'POST', '/api/dataroom/artifact', { ...payload, folder: '99_Nope' })).status, 400);
  assert.equal((await call(OWNER, 'POST', '/api/dataroom/artifact', { ...payload, filename: 'CLAUDE.md' })).status, 400);
  assert.equal(
    (await call(OWNER, 'POST', '/api/dataroom/artifact', { ...payload, markdown: 'Tax ID 123-45-6789 included' })).status,
    422,
  );

  const res = await call(OWNER, 'POST', '/api/dataroom/artifact', payload);
  assert.equal(res.status, 200);
  const saved = (await res.json()) as { documentId: string; path: string; folder: string; name: string; controlSeq: number };
  assert.equal(saved.folder, '05_Fundraising');
  assert.equal(saved.name, 'seed-safe-model.md');
  assert.equal(saved.path, '05_Fundraising/seed-safe-model.md');
  assert.ok(Number.isInteger(saved.controlSeq));

  const row = sqlite.prepare('SELECT r2_key FROM documents WHERE id = ?').get(saved.documentId) as { r2_key: string };
  const text = new TextDecoder().decode(objects.get(row.r2_key));
  assert.match(text, /Working planning record created by founder@example\.test/);
  assert.match(text, /You aren't receiving legal advice from a licensed lawyer\./);
  assert.match(text, /# Seed Post-Money SAFE Model/);

  const summary = (await (await call(OWNER, 'GET', '/api/dataroom/starter')).json()) as {
    folders: { id: string; fileCount: number }[];
  };
  assert.equal(summary.folders.find((f) => f.id === '05_Fundraising')?.fileCount, 1);
});

test('PUT /api/dataroom/upload is owner-only, streams verified files into starter folders, and deduplicates by SHA-256', async () => {
  const { call, callRaw, objects, deletedKeys } = setup();
  const pdfOne = '%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n';
  const pdfTwo = '%PDF-1.7\n2 0 obj<<>>endobj\n%%EOF\n';

  assert.equal(
    (await callRaw(STRANGER, 'PUT', '/api/dataroom/upload', pdfOne, { 'X-Upload-Folder': '01_Formation', 'X-Upload-Name': 'charter.pdf' })).status,
    403,
  );
  assert.equal(
    (await callRaw(COUNSEL, 'PUT', '/api/dataroom/upload', pdfOne, { 'X-Upload-Folder': '01_Formation', 'X-Upload-Name': 'charter.pdf' })).status,
    403,
  );
  assert.equal(
    (await callRaw(OWNER, 'PUT', '/api/dataroom/upload', pdfOne, { 'X-Upload-Folder': '99_Nope', 'X-Upload-Name': 'charter.pdf' })).status,
    400,
  );
  assert.equal(
    (await callRaw(OWNER, 'PUT', '/api/dataroom/upload', '# Guide', { 'X-Upload-Folder': '01_Formation', 'X-Upload-Name': 'CLAUDE.md' })).status,
    400,
  );
  assert.equal(
    (await callRaw(OWNER, 'PUT', '/api/dataroom/upload', '<html/>', { 'X-Upload-Folder': '01_Formation', 'X-Upload-Name': 'evil.html' })).status,
    415,
  );
  assert.equal(
    (await callRaw(OWNER, 'PUT', '/api/dataroom/upload', 'not a pdf', { 'X-Upload-Folder': '01_Formation', 'X-Upload-Name': 'fake.pdf' })).status,
    415,
  );
  assert.equal(
    (await callRaw(OWNER, 'PUT', '/api/dataroom/upload', 'Tax ID 123-45-6789', { 'X-Upload-Folder': '01_Formation', 'X-Upload-Name': 'ssn.txt' })).status,
    422,
  );
  assert.equal(objects.size, 0);
  assert.equal(deletedKeys.length, 1);

  const first = await callRaw(OWNER, 'PUT', '/api/dataroom/upload', pdfOne, {
    'X-Upload-Folder': '01_Formation',
    'X-Upload-Name': 'charter.pdf',
  });
  assert.equal(first.status, 201);
  const firstJson = (await first.json()) as { id: string; path: string; controlSeq: number; alreadySaved: boolean };
  assert.equal(firstJson.path, '01_Formation/charter.pdf');
  assert.equal(firstJson.alreadySaved, false);
  assert.ok(Number.isInteger(firstJson.controlSeq));
  assert.equal(objects.size, 1);

  // Re-uploading the exact same bytes returns alreadySaved: true and drops the duplicate R2 object
  const dup = await callRaw(OWNER, 'PUT', '/api/dataroom/upload', pdfOne, {
    'X-Upload-Folder': '01_Formation',
    'X-Upload-Name': 'charter.pdf',
  });
  assert.equal(dup.status, 200);
  const dupJson = (await dup.json()) as { id: string; alreadySaved: boolean };
  assert.equal(dupJson.alreadySaved, true);
  assert.equal(dupJson.id, firstJson.id);
  assert.equal(objects.size, 1);
  assert.equal(deletedKeys.length, 2);

  // Different bytes under the same name receive a content-hash suffix
  const collision = await callRaw(OWNER, 'PUT', '/api/dataroom/upload', pdfTwo, {
    'X-Upload-Folder': '01_Formation',
    'X-Upload-Name': 'charter.pdf',
  });
  assert.equal(collision.status, 201);
  const colJson = (await collision.json()) as { path: string; alreadySaved: boolean };
  assert.match(colJson.path, /^01_Formation\/charter-[0-9a-f]{8}\.pdf$/);
  assert.equal(colJson.alreadySaved, false);

  const summary = (await (await call(OWNER, 'GET', '/api/dataroom/starter')).json()) as {
    folders: { id: string; fileCount: number }[];
  };
  assert.equal(summary.folders.find((f) => f.id === '01_Formation')?.fileCount, 2);
});
