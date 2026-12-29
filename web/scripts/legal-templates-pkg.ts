// SPDX-License-Identifier: Apache-2.0
// Resolves paths inside the installed @colorado-startups/startup-legal-templates package.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const SLT_PACKAGE_NAME = '@colorado-startups/startup-legal-templates';
export const SLT_REPO = 'Colorado-Startups/startup-legal-templates';

const require = createRequire(import.meta.url);

export function resolveSltRoot(): string {
  // Walk up from the exported entry point because the package does not export ./package.json.
  let dir = path.dirname(require.resolve(SLT_PACKAGE_NAME));
  while (!existsSync(path.join(dir, 'package.json'))) {
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`Could not locate package.json for ${SLT_PACKAGE_NAME}`);
    }
    dir = parent;
  }
  return dir;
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
