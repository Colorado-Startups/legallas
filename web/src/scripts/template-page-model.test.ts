// SPDX-License-Identifier: Apache-2.0
// Pure-Node checks for all 81 non-README templates across founders/, raise/ (including raise/venture-debt/), and investors/(angels|fights|funds|groups)/,
// asset copying & symlink/traversal/README rejection (integrations/template-assets.mjs), and the Issue #188 Delaware slug bridge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copyTemplateAssets, isAllowedTemplatePath } from '../../integrations/template-assets.mjs';
import { resolveSltTemplatesDir } from '../../scripts/legal-templates-pkg.ts';
import { BASELINE } from '../../worker/checklist-baseline.ts';
import { TEMPLATES } from '../../worker/templates.generated.ts';
import {
  canonicalEntityType,
  fileHref,
  pageHref,
  splitTemplate,
  templateEntitySlug,
  templateMatchesEntity,
  templatePath,
  templatesForEntity,
  templateTier,
} from './template-page-model.ts';

const TEMPLATES_DIR = resolveSltTemplatesDir();
const FOUNDERS = path.join(TEMPLATES_DIR, 'founders');

function walkFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${name.name}` : name.name;
    if (name.isDirectory()) out.push(...walkFiles(path.join(dir, name.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

test('all three tiers open cleanly and READMEs, nested dirs, held-back, and traversal are rejected', () => {
  for (const valid of [
    'founders/advisor-agreement.md',
    'raise/safe.md',
    'raise/venture-debt/term-sheet-comparison.md',
    'raise/venture-debt/board-consent-debt-warrant.md',
    'investors/angels/side-letter.md',
    'investors/fights/before-the-fight.md',
    'investors/funds/fund-formation.md',
    'investors/groups/carried-interest.md',
  ]) {
    assert.equal(templatePath(valid), valid, valid);
    assert.equal(isAllowedTemplatePath(valid), true, valid);
  }

  assert.equal(templateTier('founders/advisor-agreement.md'), 'founders');
  assert.equal(templateTier('raise/safe.md'), 'raise');
  assert.equal(templateTier('raise/venture-debt/term-sheet-comparison.md'), 'raise');
  assert.equal(templateTier('investors/angels/side-letter.md'), 'investors');
  assert.equal(templateTier('investors/README.md'), null);

  for (const bad of [
    null,
    '',
    'README.md',
    'bundled-forms.md',
    'founders/README.md',
    'raise/README.md',
    'investors/README.md',
    'investors/angels/README.md',
    'investors/other/x.md',
    'investors/x.md',
    'held-back/equity-incentive-plan.md',
    '../secrets.md',
    'founders/../x.md',
    'raise/../founders/x.md',
    'founders\\x.md',
    'founders/x.html',
    '/templates/founders/x.md',
    'founders/sub/x.md',
    'raise/sub/x.md',
    'raise/venture-debt/README.md',
    'raise/venture-debt/sub/x.md',
    'investors/funds/sub/x.md',
    'founders/X.md',
  ]) {
    assert.equal(templatePath(bad), null, String(bad));
    if (bad !== null) assert.equal(isAllowedTemplatePath(bad), false, bad);
  }

  assert.equal(pageHref('raise/safe.md'), '/template/?path=raise%2Fsafe.md');
  assert.equal(fileHref('investors/angels/side-letter.md'), '/templates/investors/angels/side-letter.md');
});

test('all 81 non-README templates in package match TEMPLATES and split cleanly without leaving front matter', () => {
  const onDisk = walkFiles(TEMPLATES_DIR);
  const allowed = onDisk.filter((rel) => templatePath(rel) !== null);
  const excluded = onDisk.filter((rel) => templatePath(rel) === null);

  assert.equal(allowed.filter((p) => p.startsWith('founders/')).length, 38);
  assert.equal(allowed.filter((p) => p.startsWith('raise/')).length, 22);
  assert.equal(allowed.filter((p) => p.startsWith('investors/')).length, 21);
  assert.equal(allowed.length, 81);
  assert.deepEqual(excluded, ['LICENSE', 'README.md', 'investors/README.md']);
  assert.deepEqual(
    allowed,
    TEMPLATES.map((t) => t.path).sort(),
    'allowed templates match worker/templates.generated.ts',
  );

  for (const rel of allowed) {
    assert.equal(isAllowedTemplatePath(rel), true, rel);
    const { meta, body } = splitTemplate(readFileSync(path.join(TEMPLATES_DIR, rel), 'utf8'));
    assert.ok(meta.title, `${rel} has a title`);
    assert.doesNotMatch(body.slice(0, 200), /^---|^id: /m, `${rel}: front matter is stripped`);
  }
});

test('template-assets copies only the three allowed tiers and rejects symlinks, READMEs, and nested subdirs', () => {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'legallas-templates-'));
  try {
    const src = path.join(sandbox, 'src');
    const dest = path.join(sandbox, 'dest');
    for (const dir of [
      'founders',
      'founders/sub',
      'raise',
      'raise/venture-debt',
      'raise/sub',
      'investors/angels',
      'investors/fights',
      'investors/funds',
      'investors/groups',
      'investors/extra',
      'held-back',
    ]) {
      mkdirSync(path.join(src, dir), { recursive: true });
    }
    writeFileSync(path.join(src, 'README.md'), '# root');
    writeFileSync(path.join(src, 'bundled-forms.md'), '# bundled');
    writeFileSync(path.join(src, 'founders', 'ok.md'), '# founder');
    writeFileSync(path.join(src, 'founders', 'sub', 'nested.md'), '# nested');
    writeFileSync(path.join(src, 'raise', 'safe.md'), '# safe');
    writeFileSync(path.join(src, 'raise', 'venture-debt', 'term.md'), '# debt');
    writeFileSync(path.join(src, 'raise', 'sub', 'bad.md'), '# nested raise');
    writeFileSync(path.join(src, 'investors', 'README.md'), '# readme');
    writeFileSync(path.join(src, 'investors', 'angels', 'note.md'), '# angel');
    writeFileSync(path.join(src, 'investors', 'extra', 'bad.md'), '# bad');
    writeFileSync(path.join(src, 'held-back', 'draft.md'), '# held');

    const count = copyTemplateAssets(src, dest);
    assert.equal(count, 4);
    assert.equal(existsSync(path.join(dest, 'founders', 'ok.md')), true);
    assert.equal(existsSync(path.join(dest, 'raise', 'safe.md')), true);
    assert.equal(existsSync(path.join(dest, 'raise', 'venture-debt', 'term.md')), true);
    assert.equal(existsSync(path.join(dest, 'raise', 'sub', 'bad.md')), false);
    assert.equal(existsSync(path.join(dest, 'investors', 'angels', 'note.md')), true);
    assert.equal(existsSync(path.join(dest, 'investors', 'README.md')), false);
    assert.equal(existsSync(path.join(dest, 'founders', 'sub', 'nested.md')), false);
    assert.equal(existsSync(path.join(dest, 'investors', 'extra', 'bad.md')), false);
    assert.equal(existsSync(path.join(dest, 'held-back', 'draft.md')), false);

    // Symlink anywhere in the tree must stop the copy.
    symlinkSync(path.join(src, 'README.md'), path.join(src, 'founders', 'link.md'));
    assert.throws(() => copyTemplateAssets(src, path.join(sandbox, 'dest2')), /is a link/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('Issue #188: bridges delaware-c-corporation and delaware-corporation slugs cleanly', () => {
  assert.equal(canonicalEntityType('delaware-corporation'), 'delaware-c-corporation');
  assert.equal(canonicalEntityType('delaware-c-corporation'), 'delaware-c-corporation');
  assert.equal(canonicalEntityType('colorado-llc'), 'colorado-llc');

  assert.equal(templateEntitySlug('delaware-c-corporation'), 'delaware-corporation');
  assert.equal(templateEntitySlug('delaware-corporation'), 'delaware-corporation');
  assert.equal(templateEntitySlug('colorado-llc'), 'colorado-llc');

  assert.equal(templateMatchesEntity(['delaware-corporation'], 'delaware-c-corporation'), true);
  assert.equal(templateMatchesEntity(['delaware-c-corporation'], 'delaware-corporation'), true);
  assert.equal(templateMatchesEntity(['colorado-llc'], 'delaware-c-corporation'), false);
  assert.equal(templateMatchesEntity(['colorado-llc'], 'undecided'), true);
  assert.equal(templateMatchesEntity(['colorado-llc'], null), true);

  const delawareTemplates = templatesForEntity(TEMPLATES, 'delaware-c-corporation');
  const paths = new Set(delawareTemplates.map((t) => t.path));
  assert.equal(paths.has('founders/delaware-corporation-certificate.md'), true);
  assert.equal(paths.has('founders/delaware-corporation-bylaws.md'), true);
  assert.equal(paths.has('raise/series-seed-delaware.md'), true);
  assert.equal(paths.has('founders/colorado-llc-articles.md'), false);
  assert.equal(paths.has('raise/series-seed-colorado.md'), false);
});

test('every template the checklist links opens on the page, with its title and no front matter left in the text', () => {
  const linked = new Set(BASELINE.items.flatMap((item) => (item.templates ?? []).map((template) => template.path)));
  assert.ok(linked.size > 0);
  for (const file of linked) {
    assert.equal(templatePath(file), file, file);
    const { meta, body } = splitTemplate(readFileSync(path.join(FOUNDERS, file.slice('founders/'.length)), 'utf8'));
    assert.ok(meta.title, `${file} has a title`);
    assert.doesNotMatch(body.slice(0, 200), /^---|^id: /m, `${file}: the front matter is gone from the text`);
  }
  assert.ok(readdirSync(FOUNDERS).length >= linked.size);
});

test('front matter: scalars kept, lists left out, text untouched', () => {
  const { meta, body } = splitTemplate('---\ntitle: "Advisor Agreement"\nlevel: [colorado, delaware]\nstatutes:\n  - C.R.S. 8-2-113\ndate_checked: 2026-11-02\n---\n# Advisor Agreement\n\nText.\n');
  assert.deepEqual(meta, { title: 'Advisor Agreement', date_checked: '2026-11-02' });
  assert.equal(body, '# Advisor Agreement\n\nText.\n');
  assert.deepEqual(splitTemplate('# No front matter\n'), { meta: {}, body: '# No front matter\n' });
});
