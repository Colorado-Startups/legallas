// SPDX-License-Identifier: Apache-2.0
// Starter data-room folders, planning record saveback, and approved-proposal saveback (W3.2 / #114).
// room.ts has already verified Access, loaded the member row, and enforced same-origin headers on writes.
//
//   GET  /api/dataroom/starter   live counts and guide status for the 6 founder data-room folders (view)
//   POST /api/dataroom/starter   idempotently creates missing CLAUDE.md folder guides in R2 + D1 (setCompany: owner only)
//   POST /api/dataroom/artifact  stores a working Markdown planning record in a starter folder with provenance (setCompany: owner only)
import { canPerform } from '../auth.ts';
import { readLimited } from '../comments.ts';
import type { RequestContext } from '../env.ts';
import { NEXT_CONTROL_SEQ_SQL, NOT_HIDDEN_SQL } from '../files-catalog.ts';
import { sanitizeUploadName } from '../files-upload.ts';
import { errorJson, json } from '../http.ts';
import { holdsPrintedNumber } from '../printed-number.ts';
import { privilegeFilter } from '../privilege.ts';
import type { Route } from '../router.ts';

const MARKDOWN = 'text/markdown; charset=utf-8';

export interface StarterFolderDef {
  id: string;
  title: string;
  guide: string;
}

export const STARTER_FOLDERS: readonly StarterFolderDef[] = [
  {
    id: '01_Formation',
    title: 'Formation',
    guide: '# 01_Formation\n\nCharter, bylaws, registered agent, EIN and initial organizational consents.',
  },
  {
    id: '02_Equity_and_Cap_Table',
    title: 'Equity & Cap Table',
    guide: '# 02_Equity_and_Cap_Table\n\nFounder stock purchase agreements, Section 83(b) election records, option plan and stock ledger.',
  },
  {
    id: '03_IP_and_Inventions',
    title: 'IP & Inventions',
    guide: '# 03_IP_and_Inventions\n\nInvention assignments, contractor IP transfers, trademarks, domain records and open-source inventory.',
  },
  {
    id: '04_Commercial_and_Hiring',
    title: 'Commercial & Hiring',
    guide: '# 04_Commercial_and_Hiring\n\nOffer letters, advisor agreements, mutual NDAs, customer agreements, privacy notices and insurance policies.',
  },
  {
    id: '05_Fundraising',
    title: 'Fundraising',
    guide: '# 05_Fundraising\n\nSAFEs, convertible notes, priced round agreements, Form D filings and closing binders.',
  },
  {
    id: '06_Disputes_and_Compliance',
    title: 'Disputes & Compliance',
    guide: '# 06_Disputes_and_Compliance\n\nState periodic reports, foreign qualifications, legal hold notices, correspondence and privilege records.',
  },
];

export const STARTER_FOLDER_IDS: readonly string[] = STARTER_FOLDERS.map((f) => f.id);

export interface StarterFolderSummary {
  id: string;
  title: string;
  guidePresent: boolean;
  fileCount: number;
}

export interface StarterSummary {
  initialized: boolean;
  totalDocuments: number;
  folders: StarterFolderSummary[];
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function storeRoomMarkdown(
  env: { DB: D1Database; FILES: R2Bucket },
  opts: { folder: string; name: string; markdown: string; uploadedBy: string; now: Date },
): Promise<{ documentId: string; path: string; folder: string; name: string; controlSeq: number | null; alreadySaved: boolean }> {
  const folder = opts.folder.replace(/^\/+|\/+$/g, '');
  const bytes = new TextEncoder().encode(opts.markdown.endsWith('\n') ? opts.markdown : `${opts.markdown}\n`);
  const hash = await sha256Hex(bytes);

  const exactPath = folder ? `${folder}/${opts.name}` : opts.name;
  const existing = await env.DB.prepare(
    'SELECT id, path, folder, name, control_seq, sha256 FROM documents WHERE path = ?1 AND removed_at IS NULL',
  )
    .bind(exactPath)
    .first<{ id: string; path: string; folder: string; name: string; control_seq: number | null; sha256: string | null }>();

  if (existing && existing.sha256 === hash) {
    return {
      documentId: existing.id,
      path: existing.path,
      folder: existing.folder,
      name: existing.name,
      controlSeq: existing.control_seq,
      alreadySaved: true,
    };
  }

  let finalName = opts.name;
  if (existing) {
    const dot = opts.name.lastIndexOf('.');
    const stem = dot > 0 ? opts.name.slice(0, dot) : opts.name;
    const ext = dot > 0 ? opts.name.slice(dot) : '';
    finalName = `${stem}-${hash.slice(0, 8)}${ext}`;
  }
  const finalPath = folder ? `${folder}/${finalName}` : finalName;

  const conflict = await env.DB.prepare(
    'SELECT id, path, folder, name, control_seq FROM documents WHERE path = ?1 AND removed_at IS NULL',
  )
    .bind(finalPath)
    .first<{ id: string; path: string; folder: string; name: string; control_seq: number | null }>();
  if (conflict) {
    return {
      documentId: conflict.id,
      path: conflict.path,
      folder: conflict.folder,
      name: conflict.name,
      controlSeq: conflict.control_seq,
      alreadySaved: true,
    };
  }

  const docId = crypto.randomUUID();
  const r2Key = crypto.randomUUID();
  await env.FILES.put(r2Key, bytes, { httpMetadata: { contentType: MARKDOWN } });
  try {
    await env.DB.prepare(
      'INSERT INTO documents (id, path, folder, name, kind, content_type, size, sha256, pages, r2_key, source, uploaded_by, updated_at, control_seq) ' +
        `VALUES (?1, ?2, ?3, ?4, 'markdown', ?5, ?6, ?7, NULL, ?8, 'mirror', ?9, ?10, ${NEXT_CONTROL_SEQ_SQL})`,
    )
      .bind(docId, finalPath, folder, finalName, MARKDOWN, bytes.byteLength, hash, r2Key, opts.uploadedBy, opts.now.toISOString())
      .run();
  } catch (error) {
    await env.FILES.delete(r2Key);
    throw error;
  }

  const inserted = await env.DB.prepare('SELECT control_seq FROM documents WHERE id = ?1').bind(docId).first<{ control_seq: number | null }>();
  return {
    documentId: docId,
    path: finalPath,
    folder,
    name: finalName,
    controlSeq: inserted?.control_seq ?? null,
    alreadySaved: false,
  };
}

export async function readStarterSummary(db: D1Database, role: Parameters<typeof canPerform>[0]): Promise<StarterSummary> {
  const { results } = await db
    .prepare(
      `SELECT folder, name FROM documents WHERE removed_at IS NULL AND source = 'mirror' AND ${NOT_HIDDEN_SQL}${privilegeFilter(role)}`,
    )
    .all<{ folder: string; name: string }>();

  const folders = STARTER_FOLDERS.map((def): StarterFolderSummary => {
    let guidePresent = false;
    let fileCount = 0;
    for (const row of results) {
      if (row.folder === def.id && row.name === 'CLAUDE.md') {
        guidePresent = true;
      } else if (row.folder === def.id || row.folder.startsWith(`${def.id}/`)) {
        fileCount += 1;
      }
    }
    return { id: def.id, title: def.title, guidePresent, fileCount };
  });

  const initialized = folders.every((f) => f.guidePresent);
  return { initialized, totalDocuments: results.length, folders };
}

async function getStarter(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'view')) return errorJson('forbidden', 403);
  return json(await readStarterSummary(c.env.DB, c.member.role));
}

async function postStarter(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);

  const guidePaths = STARTER_FOLDERS.map((f) => `${f.id}/CLAUDE.md`);
  const placeholders = guidePaths.map((_, idx) => `?${idx + 1}`).join(', ');
  const { results } = await c.env.DB.prepare(
    `SELECT path FROM documents WHERE removed_at IS NULL AND path IN (${placeholders})`,
  )
    .bind(...guidePaths)
    .all<{ path: string }>();
  const existingPaths = new Set(results.map((r) => r.path));

  const created: string[] = [];
  const existing: string[] = [];
  const now = new Date();

  for (const def of STARTER_FOLDERS) {
    const path = `${def.id}/CLAUDE.md`;
    if (existingPaths.has(path)) {
      existing.push(def.id);
      continue;
    }
    await storeRoomMarkdown(c.env, {
      folder: def.id,
      name: 'CLAUDE.md',
      markdown: def.guide,
      uploadedBy: c.member.email,
      now,
    });
    created.push(def.id);
  }

  const summary = await readStarterSummary(c.env.DB, c.member.role);
  return json({ created, existing, summary });
}

const MAX_ARTIFACT_BYTES = 40_960;
const MAX_TITLE_CHARS = 160;
const MAX_MARKDOWN_CHARS = 32_768;

async function postArtifact(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  if (!/^application\/json\s*(;|$)/i.test(c.request.headers.get('Content-Type') ?? '')) {
    return errorJson('unsupported_media_type', 415);
  }
  const raw = await readLimited(c.request, MAX_ARTIFACT_BYTES);
  if (raw === null) return errorJson('payload_too_large', 413);

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorJson('invalid_json', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return errorJson('invalid_request', 400);
  const record = body as Record<string, unknown>;

  const folder = typeof record.folder === 'string' ? record.folder : '';
  if (!STARTER_FOLDER_IDS.includes(folder)) return json({ error: 'invalid_request', field: 'folder' }, 400);

  const rawTitle = typeof record.title === 'string' ? record.title.replace(/\s+/g, ' ').trim() : '';
  if (rawTitle.length < 1 || rawTitle.length > MAX_TITLE_CHARS) {
    return json({ error: 'invalid_request', field: 'title' }, 400);
  }

  const rawFilename = typeof record.filename === 'string' ? record.filename.trim() : '';
  const withExt = rawFilename && !rawFilename.toLowerCase().endsWith('.md') ? `${rawFilename}.md` : rawFilename;
  const safeName = sanitizeUploadName(withExt);
  if (!safeName || !safeName.toLowerCase().endsWith('.md') || safeName === 'CLAUDE.md') {
    return json({ error: 'invalid_request', field: 'filename' }, 400);
  }

  const rawMarkdown = typeof record.markdown === 'string' ? record.markdown.replace(/\r\n?/g, '\n').trim() : '';
  if (rawMarkdown.length < 1 || rawMarkdown.length > MAX_MARKDOWN_CHARS) {
    return json({ error: 'invalid_request', field: 'markdown' }, 400);
  }

  if (holdsPrintedNumber(safeName) || holdsPrintedNumber(rawTitle) || holdsPrintedNumber(rawMarkdown)) {
    return errorJson('pii_detected', 422);
  }

  const now = new Date();
  const provenance =
    `> Working planning record created by ${c.member.email} on ${now.toISOString().slice(0, 10)}. ` +
    "You aren't receiving legal advice from a licensed lawyer. Have your own lawyer review before signing, filing, or relying on it.";
  const fullMarkdown = `${provenance}\n\n# ${rawTitle}\n\n${rawMarkdown}\n`;

  const saved = await storeRoomMarkdown(c.env, {
    folder,
    name: safeName,
    markdown: fullMarkdown,
    uploadedBy: c.member.email,
    now,
  });
  return json(saved);
}

export const routes: Route[] = [
  { method: 'GET', path: '/api/dataroom/starter', handler: getStarter },
  { method: 'POST', path: '/api/dataroom/starter', handler: postStarter },
  { method: 'POST', path: '/api/dataroom/artifact', handler: postArtifact },
];
