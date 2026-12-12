#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Moves lanes that read with the Legallas Automation App's token into their own matrix, `app`.
//
// quality-speed/core/lanes.ts prints matrix=, blacksmith= and hosted= (JSON {"include": [rows]}). On main, the rows of
// APP_PAGES leave `blacksmith` and `hosted` for `app`, which quality-speed.yml's `collect-app` job runs in environment
// `settings`, GitHub-hosted, with a read-only App token. Off main the environment's key is out of reach, so nothing
// moves and `app` is empty: those lanes then read with the job's own token, as before. `matrix=`, the plan merge.ts
// reads, never changes.
//
// Usage: node .github/scripts/app-lanes.ts <lanes.ts output file> <true|false: on main>
import { readFileSync } from 'node:fs';

/** Pages whose collectors read with the App's token (quality-speed/pages/github-app/expected.json). */
export const APP_PAGES = ['settings', 'projects', 'github-app'] as const;
const KEYS = ['matrix', 'blacksmith', 'hosted'] as const;

/** A single matrix row emitted by quality-speed/core/lanes.ts. */
export interface LaneRow {
  slug?: string;
  [key: string]: unknown;
}

/** GitHub Actions matrix payload (`{"include": [...]}`). */
export interface LaneMatrix {
  include: LaneRow[];
}

/** Matrix outputs keyed by job target (`matrix`, `blacksmith`, `hosted`, `app`). */
export type SplitLanes = Record<(typeof KEYS)[number] | 'app', LaneMatrix>;

/** Returns {matrix, blacksmith, hosted, app} from lanes.ts output. Throws on unrecognised or missing lines. */
export function split(text: string, onMain: boolean): SplitLanes {
  const out: Partial<Record<(typeof KEYS)[number], LaneMatrix>> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const eq = line.indexOf('=');
    const key = eq < 0 ? line : line.slice(0, eq);
    const value = eq < 0 ? '' : line.slice(eq + 1);
    if (!(KEYS as readonly string[]).includes(key) || key in out) {
      throw new Error(`unexpected line from lanes.ts: ${JSON.stringify(key)}`);
    }
    out[key as (typeof KEYS)[number]] = JSON.parse(value) as LaneMatrix;
  }
  const seen = Object.keys(out).sort();
  const expected = [...KEYS].sort();
  if (seen.length !== expected.length || seen.some((k, i) => k !== expected[i])) {
    throw new Error(`lanes.ts printed ${JSON.stringify(seen)}, not ${JSON.stringify(expected)}`);
  }
  const app: LaneRow[] = [];
  if (onMain) {
    for (const key of ['blacksmith', 'hosted'] as const) {
      const keep: LaneRow[] = [];
      for (const row of out[key]!.include) {
        ((APP_PAGES as readonly string[]).includes(row.slug ?? '') ? app : keep).push(row);
      }
      out[key] = { include: keep };
    }
  }
  return { matrix: out.matrix!, blacksmith: out.blacksmith!, hosted: out.hosted!, app: { include: app } };
}

if (import.meta.main) {
  const [, , file, onMainArg] = process.argv;
  if (!file) throw new Error('usage: app-lanes.ts <lanes.ts output file> <true|false: on main>');
  const result = split(readFileSync(file, 'utf8'), onMainArg === 'true');
  for (const [key, value] of Object.entries(result)) {
    console.log(`${key}=${JSON.stringify(value)}`);
  }
}
