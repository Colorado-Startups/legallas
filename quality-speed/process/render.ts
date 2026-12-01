// SPDX-License-Identifier: Apache-2.0
// Renders quality-speed/process/dist from maps.json and adapt.ts output without external actions.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { TAB } from './adapt.ts';

interface Def {
  id: string;
  unit?: string;
  goal?: number;
  near?: number;
}
interface Entry {
  value?: number;
  could_not_check?: string;
}
interface MapStep {
  id?: string;
  name?: string;
  drop?: boolean;
  tools?: string[];
  rule?: string;
  metric?: string;
}
interface ProcessMap {
  id?: string;
  use?: string;
  name?: string;
  why?: string;
  ideal?: string;
  steps: MapStep[] | Record<string, MapStep>;
}

const HERE = fileURLToPath(new URL('.', import.meta.url));
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));

const CSS = `body{font-family:system-ui,sans-serif;max-width:1040px;margin:2rem auto;padding:0 1rem;color:#1f2328;line-height:1.5}
header{display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid #d0d7de;padding-bottom:.75rem}
nav a{color:#0969da;text-decoration:none;font-weight:600}
.map{margin:1.5rem 0;border:1px solid #d0d7de;border-radius:8px;padding:1rem}
table{width:100%;border-collapse:collapse;font-size:.9rem}
th,td{text-align:left;padding:.45rem .5rem;border-top:1px solid #eaeef2;vertical-align:top}
.val{font-variant-numeric:tabular-nums;font-weight:600}.muted{color:#59636e}
`;

export function renderProcess({ out = path.join(HERE, 'out'), dist = path.join(HERE, 'dist'), mapsFile = path.join(HERE, 'maps.json') } = {}): { dist: string; html: string } {
  const maps = readJson<{ maps: ProcessMap[] }>(mapsFile);
  const defs = Object.fromEntries(readJson<Def[]>(path.join(out, 'targets', `${TAB}.json`)).map((d) => [d.id, d]));
  const { metrics = {} } = readJson<{ metrics: Record<string, Entry> }>(path.join(out, 'data', 'latest.json'));
  const sections = maps.maps.map((m) => {
    const title = esc(m.name ?? m.id ?? m.use ?? 'Process');
    const summary = esc(m.ideal ?? m.why ?? '');
    const list = (Array.isArray(m.steps) ? m.steps : Object.entries(m.steps ?? {}).map(([id, s]) => ({ id, name: s.name ?? id, ...s }))).filter((s) => !s.drop && s.metric);
    const rows = list.map((s) => {
      const def = (s.metric && defs[s.metric]) || ({} as Def);
      const entry = (s.metric && metrics[s.metric]) || ({} as Entry);
      const reading = 'value' in entry && entry.value !== undefined ? `<span class="val">${esc(entry.value)} ${esc(def.unit ?? '')}</span>` : `<span class="muted">${esc(entry.could_not_check ?? 'missing')}</span>`;
      const target = def.goal !== undefined ? `${esc(def.goal)} ${esc(def.unit ?? '')} (floor ${esc(def.near ?? '')})` : '';
      return `<tr><td><strong>${esc(s.name ?? s.id)}</strong></td><td>${reading}</td><td>${target}</td><td>${esc((s.tools ?? []).join(', '))}</td><td>${esc(s.rule ?? '')}</td></tr>`;
    }).join('');
    return `<section class="map"><h2>${title}</h2><p class="muted">${summary}</p><table><thead><tr><th>Step</th><th>Reading</th><th>Goal</th><th>Tools</th><th>Rule</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  }).join('');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'"><title>Process - Legallas</title><link rel="stylesheet" href="process.css"></head><body><header><h1>Process maps</h1><nav><a href="../">Quality and Speed</a></nav></header><main>${sections}</main></body></html>\n`;
  mkdirSync(dist, { recursive: true });
  writeFileSync(path.join(dist, 'process.css'), CSS);
  writeFileSync(path.join(dist, 'index.html'), html);
  return { dist, html };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, dist: { type: 'string' } } });
  renderProcess({ out: values.out, dist: values.dist });
}
