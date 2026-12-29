// SPDX-License-Identifier: Apache-2.0
// Where the room backup (worker/backup/) keeps things in the backup bucket, what a run records, and the guards on cost.
// Thin Legallas facade over @colorado-startups/cloudflare-free-tier-guard/backup.
// Everything stays in the room owner's own Cloudflare account. What a run returns, and so what `npm run backup` prints,
// is counts, byte totals and SHA-256 hashes: never a key, file name, member email or byte of a document.
import {
  BACKUP_ERROR_CODES,
  BackupError,
  DRILL_PREFIX as DRILL,
  DRILLS_PREFIX as DRILLS,
  OBJECTS_PREFIX as OBJECTS,
  RUN_ID_RE as RUN_ID,
  RUNS_PREFIX as RUNS,
  blobKey as cfgBlobKey,
  drillKey as cfgDrillKey,
  drillRecordKey,
  hex,
  linesText,
  manifestKey as cfgManifestKey,
  mapLimit,
  parseManifest,
  resolveBackupPolicy,
  rollUp,
  runIdAt,
  runPrefix,
  runStarted,
  schemaKey,
  sha256Hex,
  summaryKey,
  tablePageKey,
  type BackupCode,
  type ManifestLine,
  type SourceRecord,
  type TableRecord,
} from '@colorado-startups/cloudflare-free-tier-guard/backup';

/** The room's R2 buckets, by the name the backup uses for each. */
export const SOURCES = ['files', 'index', 'law'] as const;
/** A bucket that is backed up. */
export type Source = (typeof SOURCES)[number];
/** What a restore can bring back: a bucket, or the database. */
export const PARTS = [...SOURCES, 'd1'] as const;
/** A part that a restore can bring back. */
export type Part = (typeof PARTS)[number];

/** Custom metadata on each backup copy: the SHA-256 R2 checked when it stored the copy. Stripped on restore. */
export const SHA_META = 'legallas-backup-sha256';

/** Legallas backup policy resolved through @colorado-startups/cloudflare-free-tier-guard/backup. */
export const LEGALLAS_BACKUP_POLICY = resolveBackupPolicy({
  markerTable: 'legallas_scratch',
  shaMetaKey: SHA_META,
  derivedTables: ['page_fts', 'page_fts_docs'],
});

/** Objects per list page and rows per database page. */
export const PAGE = LEGALLAS_BACKUP_POLICY.pageSize;
/** R2 stores 10 GB a month free; a run stops before the buckets it sees pass the safe cap. */
export const STORAGE_CAP_BYTES = LEGALLAS_BACKUP_POLICY.storageCapBytes;
/** R2's free tier includes 1 million Class A operations a month; one run stays under the safe cap. */
export const MAX_WRITES_PER_RUN = LEGALLAS_BACKUP_POLICY.maxWritesPerRun;
/** Run folders (manifests and database copies) older than this are pruned; the newest KEEP_RUNS finished runs never are. */
export const KEEP_DAYS = LEGALLAS_BACKUP_POLICY.keepDays;
/** How many backup runs are kept. */
export const KEEP_RUNS = LEGALLAS_BACKUP_POLICY.keepRuns;

/** The backup copy of one version of one object. The etag never holds "/", so the key after it is the object's own. */
export function blobKey(source: Source, etag: string, key: string): string {
  return cfgBlobKey(source, etag, key);
}

/** The key of a drill copy of one object. */
export function drillKey(source: Source, key: string): string {
  return cfgDrillKey(source, key);
}

/** The key of one page of a run's object manifest. */
export const manifestKey = (run: string, source: Source, page: number): string => cfgManifestKey(run, source, page);

/** summary.json: a finished run. */
export interface RunSummary {
  version: 1;
  run: string;
  sources: Record<Source, SourceRecord>;
  tables: TableRecord[];
}

export {
  BACKUP_ERROR_CODES,
  BackupError,
  DRILL,
  DRILLS,
  OBJECTS,
  RUNS,
  RUN_ID,
  drillRecordKey,
  hex,
  linesText,
  mapLimit,
  parseManifest,
  rollUp,
  runIdAt,
  runPrefix,
  runStarted,
  schemaKey,
  sha256Hex,
  summaryKey,
  tablePageKey,
  type BackupCode,
  type ManifestLine,
  type SourceRecord,
  type TableRecord,
};
