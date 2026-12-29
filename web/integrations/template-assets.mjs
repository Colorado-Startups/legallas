// SPDX-License-Identifier: Apache-2.0
// All 81 non-README templates across founders/, raise/ (including raise/venture-debt/), and investors/(angels|fights|funds|groups)/, served under
// /templates/ behind the room's gate from @colorado-startups/startup-legal-templates. Symlinks, READMEs, held-back/, nested subdirectories, and traversal are rejected.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { templatePath } from '../src/scripts/template-page-model.ts';

const require = createRequire(import.meta.url);

function resolveSltRoot() {
  let dir = dirname(require.resolve('@colorado-startups/startup-legal-templates'));
  while (!existsSync(join(dir, 'package.json'))) {
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('Could not locate package.json for @colorado-startups/startup-legal-templates');
    }
    dir = parent;
  }
  return dir;
}

/** True only for the 81 non-README templates in the three allowed directory tiers. */
export function isAllowedTemplatePath(relativePath) {
  return typeof relativePath === 'string' && templatePath(relativePath) !== null;
}

function scanAndCopy(sourceRoot, destRoot, relPrefix) {
  let copied = 0;
  const currentDir = relPrefix ? join(sourceRoot, relPrefix) : sourceRoot;
  for (const name of readdirSync(currentDir)) {
    const rel = relPrefix ? `${relPrefix}/${name}` : name;
    const sourcePath = join(sourceRoot, rel);
    const stat = lstatSync(sourcePath);
    if (stat.isSymbolicLink()) {
      throw new Error(`templates: ${sourcePath} is a link`);
    }
    if (stat.isDirectory()) {
      copied += scanAndCopy(sourceRoot, destRoot, rel);
      continue;
    }
    if (stat.isFile() && isAllowedTemplatePath(rel)) {
      const destPath = join(destRoot, rel);
      mkdirSync(dirname(destPath), { recursive: true });
      copyFileSync(sourcePath, destPath);
      copied += 1;
    }
  }
  return copied;
}

/** Copies only allowed non-README templates from `sourceDir` to `destDir`, rejecting symlinks anywhere in `sourceDir`. */
export function copyTemplateAssets(sourceDir, destDir) {
  return scanAndCopy(sourceDir, destDir, '');
}

export default function templateAssets() {
  return {
    name: 'template-assets',
    hooks: {
      'astro:build:done': ({ dir }) => {
        copyTemplateAssets(
          join(resolveSltRoot(), 'templates'),
          fileURLToPath(new URL('templates/', dir)),
        );
      },
    },
  };
}
