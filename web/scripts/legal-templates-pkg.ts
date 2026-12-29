// SPDX-License-Identifier: Apache-2.0
// Resolves paths inside the installed @colorado-startups/startup-legal-templates package.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const SLT_PACKAGE_NAME = '@colorado-startups/startup-legal-templates';
export const SLT_REPO = 'Colorado-Startups/startup-legal-templates';

const require = createRequire(import.meta.url);

export function resolveSltRoot(): string {
  return path.dirname(require.resolve(`${SLT_PACKAGE_NAME}/package.json`));
}

export function resolveSltTemplatesDir(): string {
  return path.join(resolveSltRoot(), 'templates');
}

export function resolveSltBaselinePath(): string {
  return path.join(resolveSltRoot(), 'docs', 'checklist', 'baseline.toml');
}

export function resolveSltNoticesPath(): string {
  return path.join(resolveSltRoot(), 'docs', 'legal', 'product-notices.md');
}

export function resolveSltBundledFormsPath(): string {
  return path.join(resolveSltRoot(), 'bundled-forms.md');
}

export function readSltPackageJson(): { name: string; version: string } {
  return JSON.parse(readFileSync(path.join(resolveSltRoot(), 'package.json'), 'utf8')) as {
    name: string;
    version: string;
  };
}
