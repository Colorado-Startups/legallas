// SPDX-License-Identifier: Apache-2.0
// Verifies (--check, default) or syncs (--sync) shared docs from @colorado-startups/startup-legal-templates
// against root product.lock (colorado-startups.product-lock/v1). Fails on missing or invalid lock keys,
// SHA-256 drift on synced docs, or duplicate CC0 template files under templates/.
//
//   node --import ./scripts/room-preload.ts scripts/sync-legal-templates.ts --check
//   node --import ./scripts/room-preload.ts scripts/sync-legal-templates.ts --sync
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TEMPLATES, TEMPLATE_TEXT } from '@colorado-startups/startup-legal-templates/catalog';
import { BASELINE } from '@colorado-startups/startup-legal-templates/checklist';
import { ENTITY_MATRIX } from '@colorado-startups/startup-legal-templates/entity-matrix';
import { SECTION_83B_DAYS } from '@colorado-startups/startup-legal-templates/section-83b';
import {
  SLT_PACKAGE_NAME,
  SLT_REPO,
  readSltPackageJson,
  resolveSltBundledFormsPath,
  resolveSltBaselinePath,
  resolveSltNoticesPath,
  resolveSltRoot,
} from './legal-templates-pkg.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ALLOWED_LOCK_KEYS = ['schema', 'repo', 'ref', 'commit', 'updated_at'] as const;
const LOCK_SCHEMA = 'colorado-startups.product-lock/v1';
const ALLOWED_TEMPLATES_ENTRIES = new Set(['LICENSE', 'README.md', 'bundled-forms.md']);

export interface ProductLock {
  schema: string;
  repo: string;
  ref: string;
  commit: string;
  updated_at: string;
}

export interface SyncPair {
  label: string;
  repoRelPath: string;
  pkgPath: string;
}

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function syncPairs(pkgRoot?: string): SyncPair[] {
  if (pkgRoot === undefined) {
    return [
      { label: 'checklist baseline', repoRelPath: 'docs/checklist/baseline.toml', pkgPath: resolveSltBaselinePath() },
      { label: 'product notices', repoRelPath: 'docs/legal/product-notices.md', pkgPath: resolveSltNoticesPath() },
      { label: 'bundled forms licence record', repoRelPath: 'templates/bundled-forms.md', pkgPath: resolveSltBundledFormsPath() },
    ];
  }
  return [
    { label: 'checklist baseline', repoRelPath: 'docs/checklist/baseline.toml', pkgPath: path.join(pkgRoot, 'docs', 'checklist', 'baseline.toml') },
    { label: 'product notices', repoRelPath: 'docs/legal/product-notices.md', pkgPath: path.join(pkgRoot, 'docs', 'legal', 'product-notices.md') },
    { label: 'bundled forms licence record', repoRelPath: 'templates/bundled-forms.md', pkgPath: path.join(pkgRoot, 'bundled-forms.md') },
  ];
}

export function validateProductLock(lockPath: string, expectedVersion: string): string[] {
  if (!existsSync(lockPath)) return [`missing product.lock at ${lockPath}`];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch (error) {
    return [`product.lock is not valid JSON: ${error instanceof Error ? error.message : String(error)}`];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return ['product.lock must be a JSON object'];
  }
  const obj = parsed as Record<string, unknown>;
  const errors: string[] = [];
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (!(ALLOWED_LOCK_KEYS as readonly string[]).includes(key)) {
      errors.push(`product.lock has unexpected key "${key}"`);
    }
  }
  for (const key of ALLOWED_LOCK_KEYS) {
    if (typeof obj[key] !== 'string' || obj[key].length === 0) {
      errors.push(`product.lock missing non-empty string key "${key}"`);
    }
  }
  if (obj.schema !== LOCK_SCHEMA) {
    errors.push(`product.lock schema must be "${LOCK_SCHEMA}", got "${String(obj.schema)}"`);
  }
  if (obj.repo !== SLT_REPO) {
    errors.push(`product.lock repo must be "${SLT_REPO}", got "${String(obj.repo)}"`);
  }
  const expectedRef = `v${expectedVersion}`;
  if (obj.ref !== expectedRef) {
    errors.push(`product.lock ref "${String(obj.ref)}" does not match installed ${SLT_PACKAGE_NAME}@${expectedVersion} (expected "${expectedRef}")`);
  }
  if (typeof obj.commit === 'string' && !/^[0-9a-f]{40}$/.test(obj.commit)) {
    errors.push(`product.lock commit must be a 40-char lowercase hex SHA, got "${obj.commit}"`);
  }
  if (
    typeof obj.updated_at === 'string' &&
    (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(obj.updated_at) || Number.isNaN(Date.parse(obj.updated_at)))
  ) {
    errors.push(`product.lock updated_at must be a valid ISO-8601 UTC timestamp, got "${obj.updated_at}"`);
  }
  return errors;
}

export function checkNoDuplicateTemplates(repoRoot: string): string[] {
  const dir = path.join(repoRoot, 'templates');
  if (!existsSync(dir)) return ['templates/ directory is missing (must keep LICENSE, README.md, bundled-forms.md)'];
  const entries = readdirSync(dir).sort();
  const errors: string[] = [];
  for (const entry of entries) {
    if (!ALLOWED_TEMPLATES_ENTRIES.has(entry)) {
      errors.push(`unexpected duplicate entry in templates/: "${entry}" (consume CC0 templates from ${SLT_PACKAGE_NAME})`);
    }
  }
  for (const required of ALLOWED_TEMPLATES_ENTRIES) {
    if (!entries.includes(required)) {
      errors.push(`missing required file in templates/: "${required}"`);
    }
  }
  return errors;
}

export function checkPackageInvariants(): string[] {
  const errors: string[] = [];
  if (TEMPLATES.length < 81) {
    errors.push(`expected at least 81 active templates in catalog, found ${TEMPLATES.length}`);
  }
  for (const entry of TEMPLATES) {
    if (entry.filePath.startsWith('held-back/')) {
      errors.push(`held-back template leaked into TEMPLATES: ${entry.filePath}`);
    }
    if (!Object.hasOwn(TEMPLATE_TEXT, entry.filePath)) {
      errors.push(`TEMPLATE_TEXT missing entry for ${entry.filePath}`);
    }
  }
  for (const key of Object.keys(TEMPLATE_TEXT)) {
    if (key.startsWith('held-back/')) {
      errors.push(`held-back template leaked into TEMPLATE_TEXT: ${key}`);
    }
  }
  if (BASELINE.items.length < 123) {
    errors.push(`expected at least 123 checklist items in BASELINE, found ${BASELINE.items.length}`);
  }
  if (ENTITY_MATRIX.length === 0) {
    errors.push('ENTITY_MATRIX is empty');
  }
  if (SECTION_83B_DAYS !== 30) {
    errors.push(`expected SECTION_83B_DAYS === 30, got ${SECTION_83B_DAYS}`);
  }
  return errors;
}

export interface CheckOptions {
  repoRoot?: string;
  pkgRoot?: string;
  pkgVersion?: string;
  skipPackageInvariants?: boolean;
}

export function checkSync(options: CheckOptions = {}): string[] {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const pkgRoot = options.pkgRoot;
  const pkgVersion = options.pkgVersion ?? readSltPackageJson().version;
  const errors: string[] = [
    ...validateProductLock(path.join(repoRoot, 'product.lock'), pkgVersion),
    ...checkNoDuplicateTemplates(repoRoot),
  ];
  for (const pair of syncPairs(pkgRoot)) {
    const repoPath = path.join(repoRoot, pair.repoRelPath);
    if (!existsSync(pair.pkgPath)) {
      errors.push(`package missing ${pair.label}: ${pair.pkgPath}`);
      continue;
    }
    if (!existsSync(repoPath)) {
      errors.push(`repo missing ${pair.label}: ${pair.repoRelPath}`);
      continue;
    }
    const repoHash = sha256Hex(readFileSync(repoPath));
    const pkgHash = sha256Hex(readFileSync(pair.pkgPath));
    if (repoHash !== pkgHash) {
      errors.push(`${pair.repoRelPath} drifted from ${SLT_PACKAGE_NAME} (repo=${repoHash.slice(0, 12)}, pkg=${pkgHash.slice(0, 12)})`);
    }
  }
  if (!options.skipPackageInvariants) {
    errors.push(...checkPackageInvariants());
  }
  return errors;
}

export function runSync(repoRoot = REPO_ROOT, pkgRoot = resolveSltRoot()): string[] {
  const updated: string[] = [];
  for (const pair of syncPairs(pkgRoot)) {
    const repoPath = path.join(repoRoot, pair.repoRelPath);
    mkdirSync(path.dirname(repoPath), { recursive: true });
    copyFileSync(pair.pkgPath, repoPath);
    updated.push(pair.repoRelPath);
  }
  return updated;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean', default: false },
      sync: { type: 'boolean', default: false },
    },
  });
  if (values.sync) {
    const updated = runSync();
    console.log(`Synced ${updated.length} files from ${SLT_PACKAGE_NAME}: ${updated.join(', ')}`);
  }
  const errors = checkSync();
  if (errors.length > 0) {
    console.error(`Legal templates sync check failed (${errors.length}):`);
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }
  console.log(`Legal templates sync check passed (${SLT_PACKAGE_NAME}@${readSltPackageJson().version}).`);
}
