// SPDX-License-Identifier: Apache-2.0
// What this page reads from the repository's own CI (`.github/workflows/ci.yml`) through the Actions REST API: the
// web feedback loop's step times. Every read is a GET with the job's read-only token. An API error throws, so the
// metrics built on it are missing, never good news.

export type Api = (path: string) => Promise<unknown>;

export interface Step {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface Job {
  id: number;
  run_id: number;
  name: string;
  conclusion: string | null;
  runner_name: string | null;
  started_at: string | null;
  completed_at: string | null;
  html_url?: string;
  steps?: Step[];
}

export interface Run {
  id: number;
  event: string;
  head_sha: string;
  head_branch: string | null;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

/** The steps whose sum is the web loop: type check, tests, build and both Worker bundles. Names match exactly. */
export const WEB_LOOP_STEPS = ['Web check', 'Web test', 'Web build', 'Worker dry runs'];

const seconds = (from: string | null, to: string | null) =>
  from && to ? (Date.parse(to) - Date.parse(from)) / 1000 : Number.NaN;

/** Blacksmith and GitHub-hosted runners differ in speed, so samples are compared within one class only. */
export function runnerClass(runnerName: string | null): string {
  if (!runnerName) return 'unknown';
  if (runnerName.startsWith('blacksmith-')) return runnerName.replace(/-[a-z0-9]+$/, '').replace(/-ubuntu.*$/, '');
  return 'github-hosted';
}

export interface Sample {
  value: number;
  at: string;
  runnerClass: string;
  runId: number;
  url: string;
}

/** One web-loop sample from a `checks` job: the four steps' total, or undefined unless all four succeeded. */
export function webLoopSample(job: Job, run: Run): Sample | undefined {
  if (job.name !== 'checks' || job.conclusion !== 'success') return undefined;
  let total = 0;
  for (const name of WEB_LOOP_STEPS) {
    const step = job.steps?.find((s) => s.name === name);
    if (!step || step.conclusion !== 'success') return undefined;
    const s = seconds(step.started_at, step.completed_at);
    if (!Number.isFinite(s) || s < 0) return undefined;
    total += s;
  }
  return { value: total, at: job.completed_at ?? run.created_at, runnerClass: runnerClass(job.runner_name), runId: run.id, url: run.html_url };
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const at = (k: number) => sorted[k] ?? Number.NaN;
  return sorted.length % 2 === 1 ? at(mid) : (at(mid - 1) + at(mid)) / 2;
}

export interface Summary {
  value: number;
  samples: Sample[];
  runnerClass: string;
}

/**
 * The median of the newest `limit` samples within `windowDays`, all from the runner class of the newest sample.
 * Undefined when there are none; the caller compares the count with the metric's sample minimum.
 */
export function summarize(samples: Sample[], now: Date, windowDays: number, limit: number): Summary | undefined {
  const recent = samples
    .filter((s) => now.getTime() - Date.parse(s.at) <= windowDays * 86_400_000)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const cls = recent[0]?.runnerClass;
  if (cls === undefined) return undefined;
  const chosen = recent.filter((s) => s.runnerClass === cls).slice(0, limit);
  return { value: median(chosen.map((s) => s.value)), samples: chosen, runnerClass: cls };
}

/** Completed CI runs, newest first, up to `pages` pages of 100. */
export async function ciRuns(api: Api, repo: string, pages: number): Promise<Run[]> {
  const runs: Run[] = [];
  for (let page = 1; page <= pages; page++) {
    const body = (await api(`repos/${repo}/actions/workflows/ci.yml/runs?status=completed&per_page=100&page=${page}`)) as { workflow_runs?: Run[] };
    if (!Array.isArray(body.workflow_runs)) throw new Error('Actions API: no workflow_runs');
    runs.push(...body.workflow_runs);
    if (body.workflow_runs.length < 100) break;
  }
  return runs;
}

export async function runJobs(api: Api, repo: string, runId: number): Promise<Job[]> {
  const body = (await api(`repos/${repo}/actions/runs/${runId}/jobs?per_page=100`)) as { jobs?: Job[] };
  if (!Array.isArray(body.jobs)) throw new Error(`Actions API: no jobs for run ${runId}`);
  return body.jobs;
}

/** An Api over fetch with a bearer token, for the lane. */
export function fetchApi(token: string, base = 'https://api.github.com'): Api {
  return async (path) => {
    const res = await fetch(`${base}/${path}`, {
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path.replace(/\?.*$/, '')}`);
    return res.json();
  };
}
