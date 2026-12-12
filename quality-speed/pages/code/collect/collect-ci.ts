// SPDX-License-Identifier: Apache-2.0
// The metrics read from CI's records: the web loop's median step time.
import { ciRuns, runJobs, summarize, webLoopSample, type Sample } from './ci.ts';
import type { Context } from './main.ts';
import type { Measurement } from './records.ts';

const WEB_WINDOW_DAYS = 30;
const WEB_SAMPLES = 20;

async function webLoop(ctx: Context, measured: Map<string, Measurement>, details: Record<string, unknown>) {
  const runs = (await ciRuns(ctx.api, ctx.repo, 2)).filter(
    (r) => ctx.now.getTime() - Date.parse(r.created_at) <= WEB_WINDOW_DAYS * 86_400_000,
  );
  const samples: Sample[] = [];
  for (const run of runs) {
    if (samples.length >= WEB_SAMPLES * 2) break;
    const checks = (await runJobs(ctx.api, ctx.repo, run.id)).find((j) => j.name === 'checks');
    const sample = checks && webLoopSample(checks, run);
    if (sample) samples.push(sample);
  }
  const summary = summarize(samples, ctx.now, WEB_WINDOW_DAYS, WEB_SAMPLES);
  details.webLoop = summary ?? { samples: [] };
  if (!summary) return;
  measured.set('web_loop_seconds', {
    value: summary.value,
    time: summary.samples[0]?.at ?? '',
    sampleSize: summary.samples.length,
  });
}

export async function measureCi(ctx: Context, measured: Map<string, Measurement>, details: Record<string, unknown>) {
  await webLoop(ctx, measured, details);
}
