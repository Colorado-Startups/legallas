// SPDX-License-Identifier: Apache-2.0
// The room backup's R2 half (layout.ts): thin Legallas facade over @colorado-startups/cloudflare-free-tier-guard/backup.
// Every byte moves between buckets inside the room owner's Cloudflare account, through the Worker's bindings.
import {
  copyPage as cfgCopyPage,
  deleteUnder as cfgDeleteUnder,
  digestBody,
  isEmpty as cfgIsEmpty,
  measure as cfgMeasure,
  onlyUnder as cfgOnlyUnder,
  restorePage as cfgRestorePage,
  type BackupBudget as Budget,
  type BackupR2BucketLike,
  type CopiedPage,
  type HashBody,
  type Measure,
  type RestoredPage,
} from '@colorado-startups/cloudflare-free-tier-guard/backup';
import { type BackupCode, PAGE, SHA_META, type Source } from './layout.ts';

export { digestBody, type Budget, type CopiedPage, type HashBody, type Measure, type RestoredPage };

/** Objects and bytes in a bucket, or under a prefix of it. */
export function measure(bucket: R2Bucket, prefix?: string): Promise<Measure> {
  return cfgMeasure(bucket as unknown as BackupR2BucketLike, prefix, PAGE);
}

/**
 * Refuses a bucket that holds anything outside `allowed` top-level prefixes: a binding pointed at a room bucket by
 * mistake fails here, before the run writes or deletes anything.
 */
export function onlyUnder(bucket: R2Bucket, allowed: readonly string[], code: BackupCode): Promise<void> {
  return cfgOnlyUnder(bucket as unknown as BackupR2BucketLike, allowed, code, PAGE);
}

/** Whether the bucket holds no objects. */
export function isEmpty(bucket: R2Bucket): Promise<boolean> {
  return cfgIsEmpty(bucket as unknown as BackupR2BucketLike);
}

/** Deletes every object under `prefix`. Returns how many. */
export function deleteUnder(bucket: R2Bucket, prefix: string): Promise<number> {
  return cfgDeleteUnder(bucket as unknown as BackupR2BucketLike, prefix, PAGE);
}

/**
 * Copies one list page of a room bucket. An object version the backup already holds is not read again. A new one is
 * read twice, both times only if its etag still matches the listing: once to hash it, once to store it with that hash,
 * which R2 checks on write. Then the page's manifest is written. Nothing is written past the budget.
 */
export function copyPage(
  source: R2Bucket,
  backup: R2Bucket,
  name: Source,
  run: string,
  page: number,
  cursor: string | undefined,
  hash: HashBody,
  budget: Budget,
): Promise<CopiedPage> {
  return cfgCopyPage(
    source as unknown as BackupR2BucketLike,
    backup as unknown as BackupR2BucketLike,
    name,
    run,
    page,
    cursor,
    hash,
    budget,
    { shaMetaKey: SHA_META, pageSize: PAGE },
  );
}

/**
 * Restores one manifest page into `target`, each object under `targetKey(key)`. R2 refuses a write whose bytes do not
 * hash to the SHA-256 the run recorded, and the stored size and checksum are compared again.
 */
export function restorePage(
  backup: R2Bucket,
  target: R2Bucket,
  targetKey: (key: string) => string,
  name: Source,
  run: string,
  page: number,
): Promise<RestoredPage> {
  return cfgRestorePage(
    backup as unknown as BackupR2BucketLike,
    target as unknown as BackupR2BucketLike,
    targetKey,
    name,
    run,
    page,
    { shaMetaKey: SHA_META },
  );
}
