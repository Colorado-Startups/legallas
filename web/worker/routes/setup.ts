// SPDX-License-Identifier: Apache-2.0
// Formation Packet and template saveback route (POST /api/setup/packet). Owner-only (setCompany).
// room.ts has already verified Access, loaded the member row, and enforced same-origin headers on writes.
import { canPerform } from '../auth.ts';
import { readLimited } from '../comments.ts';
import type { RequestContext } from '../env.ts';
import { sanitizeUploadName } from '../files-upload.ts';
import { errorJson, json } from '../http.ts';
import { holdsPrintedNumber } from '../printed-number.ts';
import type { Route } from '../router.ts';
import { templatePath as allowTemplatePath } from '../../src/scripts/template-page-model.ts';
import { STARTER_FOLDER_IDS, storeRoomMarkdown } from './dataroom.ts';

const MAX_PACKET_BYTES = 512 * 1024;
const MAX_PACKET_ITEMS = 25;
const MAX_TITLE_CHARS = 160;
const MAX_MARKDOWN_CHARS = 131_072;

interface ValidatedPacketItem {
  folder: string;
  filename: string;
  title: string;
  templatePath: string | null;
  markdown: string;
}

function validatePacketItems(rawItems: unknown): { ok: true; items: ValidatedPacketItem[] } | { ok: false; status: 400 | 422; error: string; field?: string } {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > MAX_PACKET_ITEMS) {
    return { ok: false, status: 400, error: 'invalid_request', field: 'items' };
  }
  const items: ValidatedPacketItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, status: 400, error: 'invalid_request', field: 'items' };
    }
    const record = entry as Record<string, unknown>;
    const folder = typeof record.folder === 'string' ? record.folder : '';
    if (!STARTER_FOLDER_IDS.includes(folder)) {
      return { ok: false, status: 400, error: 'invalid_request', field: 'folder' };
    }

    const rawTitle = typeof record.title === 'string' ? record.title.replace(/\s+/g, ' ').trim() : '';
    if (rawTitle.length < 1 || rawTitle.length > MAX_TITLE_CHARS) {
      return { ok: false, status: 400, error: 'invalid_request', field: 'title' };
    }

    const rawFilename = typeof record.filename === 'string' ? record.filename.trim() : '';
    const withExt = rawFilename && !rawFilename.toLowerCase().endsWith('.md') ? `${rawFilename}.md` : rawFilename;
    const safeName = sanitizeUploadName(withExt);
    if (!safeName || !safeName.toLowerCase().endsWith('.md') || safeName === 'CLAUDE.md') {
      return { ok: false, status: 400, error: 'invalid_request', field: 'filename' };
    }

    let sourceTemplate: string | null = null;
    if (record.templatePath !== undefined && record.templatePath !== null) {
      if (typeof record.templatePath !== 'string') {
        return { ok: false, status: 400, error: 'invalid_request', field: 'templatePath' };
      }
      sourceTemplate = allowTemplatePath(record.templatePath);
      if (sourceTemplate === null) {
        return { ok: false, status: 400, error: 'invalid_request', field: 'templatePath' };
      }
    }

    const rawMarkdown = typeof record.markdown === 'string' ? record.markdown.replace(/\r\n?/g, '\n').trim() : '';
    if (rawMarkdown.length < 1 || rawMarkdown.length > MAX_MARKDOWN_CHARS) {
      return { ok: false, status: 400, error: 'invalid_request', field: 'markdown' };
    }

    if (holdsPrintedNumber(safeName) || holdsPrintedNumber(rawTitle) || holdsPrintedNumber(rawMarkdown)) {
      return { ok: false, status: 422, error: 'pii_detected' };
    }

    items.push({
      folder,
      filename: safeName,
      title: rawTitle,
      templatePath: sourceTemplate,
      markdown: rawMarkdown,
    });
  }
  return { ok: true, items };
}

async function postSetupPacket(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'setCompany')) return errorJson('forbidden', 403);
  if (!/^application\/json\s*(;|$)/i.test(c.request.headers.get('Content-Type') ?? '')) {
    return errorJson('unsupported_media_type', 415);
  }
  const raw = await readLimited(c.request, MAX_PACKET_BYTES);
  if (raw === null) return errorJson('payload_too_large', 413);

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorJson('invalid_json', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return errorJson('invalid_request', 400);
  }

  const parsed = validatePacketItems((body as Record<string, unknown>).items);
  if (!parsed.ok) {
    return parsed.field ? json({ error: parsed.error, field: parsed.field }, parsed.status) : errorJson(parsed.error, parsed.status);
  }

  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const saved = [];
  for (const item of parsed.items) {
    const sourceLabel = item.templatePath ?? item.filename;
    const provenance =
      `> Draft filled from ${sourceLabel} by ${c.member.email} on ${day}. ` +
      "Not a lawyer or law firm. Using it creates no attorney-client relationship. Have your own lawyer review before you sign, file or rely on anything.";
    const hasHeading = item.markdown.startsWith('# ') || item.markdown.startsWith('**');
    const fullMarkdown = hasHeading ? `${provenance}\n\n${item.markdown}\n` : `${provenance}\n\n# ${item.title}\n\n${item.markdown}\n`;
    const result = await storeRoomMarkdown(c.env, {
      folder: item.folder,
      name: item.filename,
      markdown: fullMarkdown,
      uploadedBy: c.member.email,
      now,
    });
    saved.push({ ...result, title: item.title });
  }

  return json({ saved });
}

export const routes: Route[] = [{ method: 'POST', path: '/api/setup/packet', handler: postSetupPacket }];
