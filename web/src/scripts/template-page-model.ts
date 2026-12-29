// SPDX-License-Identifier: Apache-2.0
// The pure half of the template page (src/pages/template.astro, src/scripts/template-page.ts): which file a link may open,
// entity slug bridging (Issue #188: delaware-c-corporation <-> delaware-corporation), and a template file's front matter
// split from its text. No DOM and no Node imports, so both browser bundles and node --test load it directly.

/** Founders (38) and raise (22, including 5 under raise/venture-debt/) templates. */
const FOUNDER_OR_RAISE = /^(?:founders\/|raise\/(?:venture-debt\/)?)[a-z0-9][a-z0-9-]{0,80}\.md$/;
/** Investor templates (21) directly under one of the four allowed subcategories. */
const INVESTOR_TIER = /^investors\/(?:angels|fights|funds|groups)\/[a-z0-9][a-z0-9-]{0,80}\.md$/;

export type TemplateTier = 'founders' | 'raise' | 'investors';

/** Maps template front-matter entity slugs to canonical startup-profile / checklist slugs (Issue #188). */
export const ENTITY_SLUG_ALIASES: Readonly<Record<string, string>> = {
  'delaware-corporation': 'delaware-c-corporation',
};

/** Normalizes a template front-matter entity slug to the canonical startup-profile / baseline.toml slug. */
export function canonicalEntityType(slug: string): string {
  const clean = slug.trim();
  return ENTITY_SLUG_ALIASES[clean] ?? clean;
}

/** Maps a canonical startup-profile entity slug to the slug used in template front matter (`templates.generated.ts`). */
export function templateEntitySlug(slug: string): string {
  const clean = slug.trim();
  return clean === 'delaware-c-corporation' ? 'delaware-corporation' : clean;
}

/** True when a template's `entity` list applies to the given startup entity type (bridging Delaware C-corp slugs). */
export function templateMatchesEntity(
  templateEntities: readonly string[],
  entityType: string | null | undefined,
): boolean {
  if (!entityType || entityType === 'undecided') return true;
  const target = canonicalEntityType(entityType);
  return templateEntities.some((entry) => canonicalEntityType(entry) === target);
}

/** Filters template catalog entries for a startup entity type, bridging `delaware-c-corporation` <-> `delaware-corporation`. */
export function templatesForEntity<T extends { entity: readonly string[] }>(
  entries: readonly T[],
  entityType: string | null | undefined,
): T[] {
  return entries.filter((entry) => templateMatchesEntity(entry.entity, entityType));
}

/** Returns the template tier for an allowed path, or null otherwise. */
export function templateTier(path: string): TemplateTier | null {
  if (templatePath(path) === null) return null;
  if (path.startsWith('founders/')) return 'founders';
  if (path.startsWith('raise/')) return 'raise';
  if (path.startsWith('investors/')) return 'investors';
  return null;
}

/** The template a page link names, or null for anything else (READMEs, held-back, nested dirs, symlinks, traversal). */
export function templatePath(value: string | null): string | null {
  if (value === null) return null;
  if (value.includes('..') || value.includes('\\') || value.startsWith('/')) return null;
  if (value.endsWith('README.md')) return null;
  return FOUNDER_OR_RAISE.test(value) || INVESTOR_TIER.test(value) ? value : null;
}

/** The file itself, as served: for download, and to edit. */
export const fileHref = (path: string): string => `/templates/${path}`;

/** The readable page for a template. */
export const pageHref = (path: string): string => `/template/?path=${encodeURIComponent(path)}`;

/** A template file split into its front matter and its body text. */
export interface TemplateFile {
  /** The front matter's top-level `key: value` lines; lists and nested keys are left out. */
  meta: Record<string, string>;
  /** The text after the front matter. */
  body: string;
}

/** Splits a template into the key-value lines of its front matter and the text after it. */
export function splitTemplate(text: string): TemplateFile {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([a-z_]+):[ \t]*(\S.*)$/.exec(line);
    if (pair && !pair[2]!.startsWith('[')) meta[pair[1]!] = pair[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return { meta, body: text.slice(match[0].length) };
}
