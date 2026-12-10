// SPDX-License-Identifier: Apache-2.0
// The template page (src/pages/template.astro): fetches one template under /templates/, fills placeholders from
// /api/profile, updates the sanitized Markdown preview live, and supports download or owner Data Room saveback.
import { ROOM_FETCH_HEADERS, showSessionEnded } from './session-ended.ts';
import { fileHref, splitTemplate, templatePath } from './template-page-model.ts';

interface ProfileResponse {
  editable?: boolean;
  fieldMap?: Record<string, string>;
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

const root = document.querySelector<HTMLElement>('[data-template]')!; // safe: template.astro renders it
const status = root.querySelector<HTMLElement>('[data-template-status]')!;

function fail(message: string): void {
  status.textContent = message;
}

function downloadMarkdown(filename: string, text: string): void {
  const blob = new Blob([text.endsWith('\n') ? text : `${text}\n`], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadProfile(): Promise<ProfileResponse> {
  try {
    const res = await fetch('/api/profile', { credentials: 'same-origin', headers: ROOM_FETCH_HEADERS });
    if (res.status === 401) {
      showSessionEnded();
      return {};
    }
    if (!res.ok) return {};
    return (await res.json()) as ProfileResponse;
  } catch {
    return {};
  }
}

async function show(): Promise<void> {
  const path = templatePath(new URLSearchParams(location.search).get('path'));
  if (!path) return fail('No such template. Open one from the company checklist or Formation Packet.');

  const [response, markdownMod, sanitizeMod, fillerMod, domMod] = await Promise.all([
    fetch(fileHref(path), { credentials: 'same-origin', headers: ROOM_FETCH_HEADERS }),
    import('./markdown.ts'),
    import('./safe-html.ts'),
    import('./template-filler.ts'),
    import('./dom-el.ts'),
  ]);
  if (response.status === 401) {
    showSessionEnded();
    return fail('Your session ended. Reload to sign in.');
  }
  if (!response.ok) return fail('This template could not be loaded.');

  const rawText = await response.text();
  const profileData = await loadProfile();
  const { meta, body } = splitTemplate(rawText);
  const { el } = domMod;
  const {
    extractFillableBody,
    extractOptionGroups,
    extractPlaceholders,
    fieldLabel,
    fillTemplateText,
    parseFrontMatterList,
    resolveFieldDefaults,
    targetFolderForTemplate,
  } = fillerMod;

  if (meta.title) {
    root.querySelector<HTMLElement>('[data-template-title]')!.textContent = meta.title;
    document.title = `${meta.title} | ${document.title.split(' | ').slice(1).join(' | ') || document.title}`;
  }
  const facts = [meta.source ? `Source: ${meta.source}` : null, meta.date_checked ? `Law checked: ${meta.date_checked}` : null].filter(Boolean);
  root.querySelector<HTMLElement>('[data-template-facts]')!.textContent = facts.join(' · ');

  const baseName = path.slice(path.lastIndexOf('/') + 1);
  const download = root.querySelector<HTMLAnchorElement>('[data-template-download]')!;
  download.href = fileHref(path);
  download.download = baseName;

  const declaredFields = parseFrontMatterList(rawText, 'fields');
  const fillable = extractFillableBody(body);
  const placeholders = extractPlaceholders(fillable.text, declaredFields);
  const optionGroups = extractOptionGroups(fillable.text);
  const values: Record<string, string> = resolveFieldDefaults(placeholders, profileData.fieldMap ?? {});
  const optionChoices: Record<string, string> = {};

  const fillerPanel = root.querySelector<HTMLElement>('[data-template-filler]')!;
  const pipsEl = root.querySelector<HTMLElement>('[data-tp-pips]')!;
  const meterLabel = root.querySelector<HTMLElement>('[data-tp-meter-label]')!;
  const optionsWrap = root.querySelector<HTMLElement>('[data-tp-options]')!;
  const fieldsWrap = root.querySelector<HTMLElement>('[data-tp-fields]')!;
  const mdHost = root.querySelector<HTMLElement>('[data-md]')!;
  const actionStatus = root.querySelector<HTMLElement>('[data-tp-action-status]')!;
  const savedBox = root.querySelector<HTMLElement>('[data-tp-saved]')!;
  const folderWrap = root.querySelector<HTMLElement>('[data-tp-folder-wrap]')!;
  const folderSelect = root.querySelector<HTMLSelectElement>('[data-tp-folder]')!;
  const saveBtn = root.querySelector<HTMLButtonElement>('[data-tp-save]')!;

  folderSelect.value = targetFolderForTemplate(path);
  const editable = Boolean(profileData.editable);
  if (editable) {
    folderWrap.hidden = false;
    saveBtn.hidden = false;
  }

  function renderView(): string {
    const previewFilled = fillTemplateText(body, values, optionChoices);
    const exportFilled = fillTemplateText(fillable.text, values, optionChoices);
    sanitizeMod.sanitizeInto(mdHost, markdownMod.renderUnderPageTitle(previewFilled.markdown));

    const total = exportFilled.totalKeys;
    const filled = exportFilled.filledKeys.length;
    if (total > 0) {
      const pipCount = Math.min(total, 20);
      const filledPips = Math.round((filled / total) * pipCount);
      pipsEl.replaceChildren(
        ...Array.from({ length: pipCount }, (_, i) =>
          el('span', { class: 'c-meter__pip', 'data-strength': i < filledPips ? 'direct' : 'gap' }),
        ),
      );
      meterLabel.textContent = `${filled} of ${total} fields filled`;
    } else {
      pipsEl.replaceChildren(el('span', { class: 'c-meter__pip', 'data-strength': 'direct' }));
      meterLabel.textContent = 'Reference template (no fill-in fields)';
    }
    return exportFilled.markdown;
  }

  if (optionGroups.length > 0) {
    optionsWrap.hidden = false;
    optionsWrap.replaceChildren(
      ...optionGroups.map((group, idx) => {
        const select = el(
          'select',
          { class: 'c-input' },
          el('option', { value: 'all' }, 'Keep all options in draft'),
          ...group.options.map((opt) => el('option', { value: opt.key }, `Option ${opt.key}: ${opt.label}`)),
        );
        select.addEventListener('change', () => {
          optionChoices[group.id] = select.value;
          renderView();
        });
        return el('label', { class: 'tp-field' }, el('span', { class: 't-caption tp-field__label' }, `Clause choice ${idx + 1}`), select);
      }),
    );
  }

  fieldsWrap.replaceChildren(
    ...placeholders.map((key) => {
      const input = el('input', {
        class: 'c-input',
        type: 'text',
        placeholder: `{{${key}}}`,
      });
      input.value = values[key] ?? '';
      input.addEventListener('input', () => {
        values[key] = input.value;
        renderView();
      });
      return el('label', { class: 'tp-field' }, el('span', { class: 't-caption tp-field__label' }, fieldLabel(key)), input);
    }),
  );

  root.querySelector<HTMLButtonElement>('[data-tp-download-filled]')!.addEventListener('click', () => {
    const filledMarkdown = renderView();
    const stem = baseName.replace(/\.md$/, '');
    downloadMarkdown(`${stem}-filled.md`, filledMarkdown);
    actionStatus.textContent = `Downloaded ${stem}-filled.md.`;
  });

  root.querySelector<HTMLButtonElement>('[data-tp-copy]')!.addEventListener('click', async () => {
    const filledMarkdown = renderView();
    try {
      await navigator.clipboard.writeText(filledMarkdown);
      actionStatus.textContent = 'Copied filled Markdown.';
    } catch {
      actionStatus.textContent = 'Clipboard unavailable. Use Download filled Markdown.';
    }
  });

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    savedBox.hidden = true;
    actionStatus.textContent = 'Saving draft to Data Room.';
    try {
      const filledMarkdown = renderView();
      const res = await fetch('/api/setup/packet', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...ROOM_FETCH_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            {
              folder: folderSelect.value,
              filename: baseName,
              title: meta.title || baseName.replace(/\.md$/, ''),
              templatePath: path,
              markdown: filledMarkdown,
            },
          ],
        }),
      });
      if (res.status === 401) {
        showSessionEnded();
        actionStatus.textContent = 'Your session ended. Reload to sign in.';
        return;
      }
      const bodyJson = (await res.json()) as PacketSaveResponse;
      if (!res.ok) {
        actionStatus.textContent =
          res.status === 422
            ? 'Blocked: remove printed IDs or tax numbers before saving.'
            : 'Save failed. Check your fields and try again.';
        return;
      }
      const saved = bodyJson.saved?.[0];
      if (saved) {
        actionStatus.textContent = saved.alreadySaved ? 'Already in Data Room.' : 'Saved to Data Room.';
        savedBox.className = 'tp-saved';
        savedBox.replaceChildren(
          el(
            'p',
            { class: 't-small' },
            `Saved to ${saved.path}${saved.controlSeq !== null ? ` (Control #${saved.controlSeq})` : ''}. `,
            el('a', { href: `/doc/?id=${encodeURIComponent(saved.documentId)}` }, 'Open in Documents'),
          ),
        );
        savedBox.hidden = false;
      }
    } catch {
      actionStatus.textContent = 'Save failed. Reload and try again.';
    } finally {
      saveBtn.disabled = false;
    }
  });

  if (placeholders.length > 0 || optionGroups.length > 0 || editable) {
    fillerPanel.hidden = false;
  }

  renderView();
  root.querySelector<HTMLElement>('[data-template-view]')!.hidden = false;
  status.hidden = true;
}

show().catch(() => fail('This template could not be loaded.'));
