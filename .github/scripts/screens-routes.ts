#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Which routes of the Quality and Speed site `quality-speed-screens.yml` shoots.
//
// | Changed | Shot |
// |---|---|
// | Only files under quality-speed/pages/<slug>/ | Those pages, importers, home `/`, and SCORE_READERS |
// | Anything else or unknown (manual run, non-merge checkout, git error) | Every route |
//
// Usage: node .github/scripts/screens-routes.ts <site dir>. Env: EVENT_NAME, PR_HEAD_SHA.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** Repository-relative directory holding per-page Quality and Speed modules. */
export const PAGES = 'quality-speed/pages/';
/** page.ts files that read PageContext.others (screens-routes.test.ts checks against tree). */
export const SCORE_READERS = ['data-room', 'reliability'] as const;
const PAGE_FILE = /^quality-speed\/pages\/([a-z0-9-]+)\/.+$/;
const IMPORT = /['"]\.\.\/(?:\.\.\/pages\/)?([a-z0-9-]+)\//g;

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** Every folder with an index.html, as /a/b/, sorted. */
export function allRoutes(site: string): string[] {
  const routes: string[] = [];
  for (const file of walkFiles(site)) {
    if (path.basename(file) !== 'index.html') continue;
    const rel = path.relative(site, path.dirname(file)).split(path.sep).join('/');
    routes.push(rel === '' ? '/' : `/${rel}/`);
  }
  return routes.sort();
}

/** Pages whose .ts files import from a folder in `slugs`, followed until fixed point. */
export function importers(pagesDir: string, slugs: ReadonlySet<string>): Set<string> {
  const found = new Set(slugs);
  const tsFiles = walkFiles(pagesDir).filter((file) => {
    const rel = path.relative(pagesDir, file).split(path.sep);
    return rel.length >= 2 && file.endsWith('.ts') && !file.endsWith('.test.ts');
  });
  for (;;) {
    const more = new Set<string>();
    for (const file of tsFiles) {
      const page = path.relative(pagesDir, file).split(path.sep)[0]!;
      if (found.has(page)) continue;
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(IMPORT)) {
        if (match[1] && found.has(match[1])) {
          more.add(page);
          break;
        }
      }
    }
    if (more.size === 0) return found;
    for (const page of more) found.add(page);
  }
}

/** The routes to shoot for these changed paths; null means unknown, so every route. */
export function routesFor(changed: readonly string[] | null, routes: readonly string[], pagesDir: string): string[] {
  if (changed === null) return [...routes];
  const slugs = new Set<string>();
  for (const file of changed) {
    if (file.endsWith('.md')) continue;
    const match = PAGE_FILE.exec(file);
    const slug = match?.[1];
    const dir = slug ? path.join(pagesDir, slug) : '';
    if (!slug || !existsSync(dir) || !statSync(dir).isDirectory()) return [...routes];
    slugs.add(slug);
  }
  const wanted = importers(pagesDir, slugs);
  for (const reader of SCORE_READERS) wanted.add(reader);
  const picked = routes.filter((route) => route === '/' || wanted.has(route.split('/')[1] ?? ''));
  return picked.length > 0 ? picked : [...routes];
}

function changedFiles(): string[] | null {
  if (process.env.EVENT_NAME !== 'pull_request') return null;
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
    if (git('rev-parse', 'HEAD^2').trim() !== (process.env.PR_HEAD_SHA ?? '')) return null;
    return git('diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD').split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }
}

if (import.meta.main) {
  const site = process.argv[2];
  if (!site) throw new Error('usage: screens-routes.ts <site dir>');
  const routes = allRoutes(site);
  let picked: string[];
  try {
    picked = routesFor(changedFiles(), routes, PAGES);
  } catch (err) {
    const label = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error(`::warning title=Screens routes::${label}; so every route`);
    picked = routes;
  }
  console.error(`::notice title=Screens routes::${picked.length} of ${routes.length} routes`);
  console.log(picked.join(' '));
}
