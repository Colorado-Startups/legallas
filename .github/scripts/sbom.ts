// SPDX-License-Identifier: Apache-2.0
// Software bill of materials, CycloneDX JSON, for what Legallas ships: the room and MCP Workers (web/, one lockfile for
// both). Run by .github/workflows/sbom.yml; reads only the repository, installs nothing, and prints component counts.
// Package names and versions only: no case data exists here.
//
//   node .github/scripts/sbom.ts <out-dir>
//
// | File                  | Holds                                                       |
// |-----------------------|-------------------------------------------------------------|
// | web-runtime.cdx.json  | `npm sbom --omit dev`: what the Workers run                  |
// | web-all.cdx.json      | `npm sbom`: the same plus build and test tools              |
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const out = path.resolve(process.argv[2] ?? 'sbom');
mkdirSync(out, { recursive: true });

type Bom = { bomFormat?: string; components?: unknown[] };

function npmSbom(extra: string[]): Bom {
  const json = execFileSync('npm', ['sbom', '--sbom-format', 'cyclonedx', '--package-lock-only', ...extra], {
    cwd: path.join(root, 'web'),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(json) as Bom;
}

const boms: [string, Bom][] = [
  ['web-runtime.cdx.json', npmSbom(['--omit', 'dev'])],
  ['web-all.cdx.json', npmSbom([])],
];

const rows = boms.map(([file, bom]) => {
  if (bom.bomFormat !== 'CycloneDX' || !Array.isArray(bom.components)) throw new Error(`${file} is not a CycloneDX document`);
  writeFileSync(path.join(out, file), `${JSON.stringify(bom, null, 2)}\n`);
  return [file, bom.components.length] as const;
});
if (rows[0]![1] === 0) throw new Error('web-runtime.cdx.json lists no components: the lockfile was not read');

const lines = ['| SBOM | Components |', '|---|---|', ...rows.map(([file, count]) => `| \`${file}\` | ${count} |`)];
process.stdout.write(`${lines.join('\n')}\n`);
for (const [file, count] of rows) process.stdout.write(`::notice title=SBOM::${file}: ${count} components\n`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Software bill of materials\n\n${lines.join('\n')}\n`);
