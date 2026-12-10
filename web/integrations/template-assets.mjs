// SPDX-License-Identifier: Apache-2.0
// All 76 non-README templates across founders/, raise/, and investors/(angels|fights|funds|groups)/, served under
// /templates/ behind the room's gate. Symlinks, READMEs, held-back/, nested subdirectories, and traversal are rejected.
import { copyFileSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FOUNDER_OR_RAISE = /^(?:founders|raise)\/[a-z0-9][a-z0-9-]{0,80}\.md$/;
const INVESTOR_TIER = /^investors\/(?:angels|fights|funds|groups)\/[a-z0-9][a-z0-9-]{0,80}\.md$/;

/** True only for the 76 non-README templates in the three allowed directory tiers. */
export function isAllowedTemplatePath(relativePath) {
  if (!relativePath || relativePath.includes('..') || relativePath.includes('\\') || relativePath.startsWith('/')) {
    return false;
  }
  if (relativePath.endsWith('README.md')) return false;
  return FOUNDER_OR_RAISE.test(relativePath) || INVESTOR_TIER.test(relativePath);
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
          fileURLToPath(new URL('../../templates/', import.meta.url)),
          fileURLToPath(new URL('templates/', dir)),
        );
      },
    },
  };
}
