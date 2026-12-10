// SPDX-License-Identifier: Apache-2.0
// Setup packet route tests over real SQLite + in-memory R2 without requiring npm packages locally.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { chunkPacketItems } from '../../src/scripts/template-filler.ts';
import type { RequestContext } from '../env.ts';
import { matchRoute } from '../router.ts';
import { testDb } from '../sqlite-d1.ts';

// auth.ts needs jose for JWTs; direct handler tests use only its real permission table.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'jose') {
      return {
        url: 'data:text/javascript,export const createRemoteJWKSet = () => {}; export const jwtVerify = () => {};',
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { routes } = await import('./setup.ts');
const HOST = 'http://localhost:8789';
const OWNER = 'founder@example.test';
const COUNSEL = 'counsel@example.test';

function setup() {
  const { db, sqlite } = testDb();
  const objects = new Map<string, Uint8Array>();
  const FILES = {
    put: async (key: string, value: Uint8Array | ArrayBuffer | string) => {
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      objects.set(key, bytes);
      return { etag: 'test-etag' };
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
  };
  const call = (email: string, method: string, path: string, body?: unknown) => {
    const url = new URL(path, HOST);
    const match = matchRoute(routes, method, url.pathname);
    assert.equal(match.kind, 'found');
    if (match.kind !== 'found') throw new Error('route missing');
    const request = new Request(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return match.route.handler({
      request,
      url,
      env: { DB: db, FILES, TIME_ZONE: 'UTC' },
      ctx: {},
      member: { email, role: email === OWNER ? 'owner' : 'counsel', name: null },
      params: match.params,
    } as unknown as RequestContext);
  };
  return { call, sqlite, objects };
}

test('POST /api/setup/packet is owner-only, validates templates/folders/PII, and writes via storeRoomMarkdown', async () => {
  const { call, sqlite, objects } = setup();
  const payload = {
    items: [
      {
        folder: '01_Formation',
        filename: 'delaware-corporation-certificate.md',
        title: 'Certificate of Incorporation (Delaware corporation)',
        templatePath: 'founders/delaware-corporation-certificate.md',
        markdown: '# Certificate of Incorporation\n\nThe name of the corporation is Harbor Labs, Inc.\n',
      },
      {
        folder: '05_Fundraising',
        filename: 'safe.md',
        title: 'Simple Agreement for Future Equity',
        templatePath: 'raise/safe.md',
        markdown: '**SAFE**\n\nHarbor Labs, Inc.\n',
      },
    ],
  };

  assert.equal((await call(COUNSEL, 'POST', '/api/setup/packet', payload)).status, 403);

  assert.equal(
    (
      await call(OWNER, 'POST', '/api/setup/packet', {
        items: [{ ...payload.items[0]!, folder: '99_Nope' }],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(OWNER, 'POST', '/api/setup/packet', {
        items: [{ ...payload.items[0]!, templatePath: 'investors/README.md' }],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(OWNER, 'POST', '/api/setup/packet', {
        items: [{ ...payload.items[0]!, templatePath: 'held-back/equity-incentive-plan.md' }],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(OWNER, 'POST', '/api/setup/packet', {
        items: [{ ...payload.items[0]!, filename: 'CLAUDE.md' }],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(OWNER, 'POST', '/api/setup/packet', {
        items: [{ ...payload.items[0]!, markdown: 'Taxpayer ID 123-45-6789' }],
      })
    ).status,
    422,
  );
  assert.equal(objects.size, 0);

  const res = await call(OWNER, 'POST', '/api/setup/packet', payload);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    saved: Array<{ documentId: string; path: string; folder: string; name: string; controlSeq: number | null; alreadySaved: boolean; title: string }>;
  };
  assert.equal(body.saved.length, 2);
  assert.equal(body.saved[0]!.path, '01_Formation/delaware-corporation-certificate.md');
  assert.equal(body.saved[0]!.alreadySaved, false);
  assert.ok(Number.isInteger(body.saved[0]!.controlSeq));
  assert.equal(body.saved[1]!.path, '05_Fundraising/safe.md');
  assert.equal(objects.size, 2);

  const row = sqlite.prepare('SELECT r2_key FROM documents WHERE id = ?').get(body.saved[0]!.documentId) as { r2_key: string };
  const stored = new TextDecoder().decode(objects.get(row.r2_key));
  assert.match(stored, /^> Draft filled from founders\/delaware-corporation-certificate\.md by founder@example\.test/);
  assert.match(stored, /Have your own lawyer review before you sign, file or rely on anything\./);
  assert.match(stored, /Harbor Labs, Inc\./);

  // Re-submitting identical markdown deduplicates via SHA-256 without creating duplicate R2 objects.
  const replay = await call(OWNER, 'POST', '/api/setup/packet', payload);
  assert.equal(replay.status, 200);
  const replayBody = (await replay.json()) as { saved: Array<{ documentId: string; alreadySaved: boolean }> };
  assert.equal(replayBody.saved[0]!.documentId, body.saved[0]!.documentId);
  assert.equal(replayBody.saved[0]!.alreadySaved, true);
  assert.equal(objects.size, 2);
});

test('POST /api/setup/packet handles >25 items (36 items) cleanly when chunked via chunkPacketItems', async () => {
  const { call, objects } = setup();
  const items = Array.from({ length: 36 }, (_, idx) => ({
    folder: '01_Formation',
    filename: `formation-doc-${idx + 1}.md`,
    title: `Formation Document ${idx + 1}`,
    templatePath: 'founders/incorporator-action.md',
    markdown: `# Formation Document ${idx + 1}\n\nHarbor Labs, Inc.\n`,
  }));

  const chunks = chunkPacketItems(items);
  assert.equal(chunks.length, 2);
  const allSaved = [];
  for (const chunk of chunks) {
    const res = await call(OWNER, 'POST', '/api/setup/packet', { items: chunk });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { saved: Array<{ documentId: string; path: string }> };
    allSaved.push(...body.saved);
  }
  assert.equal(allSaved.length, 36);
  assert.equal(objects.size, 36);
});
