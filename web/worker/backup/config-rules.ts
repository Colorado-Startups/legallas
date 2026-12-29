// SPDX-License-Identifier: Apache-2.0
// The rules for the backup Worker's config (wrangler.backup.jsonc): thin Legallas facade over
// @colorado-startups/cloudflare-free-tier-guard/backup. Problems name bindings, never a bucket name, database id or hostname.
import {
  backupConfigProblems as cfgBackupConfigProblems,
  bucketName,
  workflowName as cfgWorkflowName,
  type WranglerShape,
} from '@colorado-startups/cloudflare-free-tier-guard/backup';

/** The default Workflow `npm run backup` starts, and the class it runs (worker/backup/entry.ts). */
export const WORKFLOW_NAME = 'legallas-backup';
/** The class name of the backup Workflow. */
export const WORKFLOW_CLASS = 'RoomBackup';

const ROOM_BUCKETS = ['FILES', 'INDEX', 'LAW'] as const;

export { bucketName, type WranglerShape };

/** What is wrong with `backup`, given the room Worker's own config `room`. Empty when a run may start. */
export function backupConfigProblems(backup: WranglerShape, room: WranglerShape): string[] {
  return cfgBackupConfigProblems(backup, room, {
    sourceBuckets: ROOM_BUCKETS,
    workflowClass: WORKFLOW_CLASS,
    defaultWorkflowName: WORKFLOW_NAME,
  }).map((problem) => problem.replaceAll("primary Worker's", "room's"));
}

/** The backup Workflow name declared for `WORKFLOW_CLASS`, defaulting to `WORKFLOW_NAME`. */
export function workflowName(backup: WranglerShape): string {
  return cfgWorkflowName(backup, WORKFLOW_CLASS, WORKFLOW_NAME) ?? WORKFLOW_NAME;
}
