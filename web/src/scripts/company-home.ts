// SPDX-License-Identifier: Apache-2.0
// Fills a company room's workspaces and "Where your documents live" from live APIs with quiet fallbacks.
import { buildIndex, type ListedTree } from './documents-table-data.ts';
import { FOLDERS_FAILED } from './company-home-boot.ts';
import { getJson } from './files-api.ts';

type QueryDoc = { querySelector<T extends Element = HTMLElement>(selectors: string): T | null };
type ChipTarget = { textContent: string | null };

const ENTITY_CHIP_LABELS: Readonly<Record<string, string>> = {
  'delaware-c-corporation': 'Delaware C corporation',
  'colorado-corporation': 'Colorado C corporation',
  'delaware-llc': 'Delaware LLC',
  'colorado-llc': 'Colorado LLC',
  undecided: 'Entity undecided',
};

async function hydrateFormationChip(chip: ChipTarget): Promise<void> {
  const res = await getJson<{ profile?: { entityType?: string | null }; clauses?: unknown[] }>('/api/profile');
  if (!res.ok) return;
  const label = ENTITY_CHIP_LABELS[res.value.profile?.entityType ?? 'undecided'] ?? 'Entity undecided';
  const clauses = Array.isArray(res.value.clauses) ? res.value.clauses.length : 0;
  chip.textContent = `${label} (${clauses}/10 clauses)`;
}

async function hydrateRoomsChip(chip: ChipTarget): Promise<void> {
  type RoomsRes = { rooms?: Array<{ archivedAt?: string | null; invites?: Array<{ status?: string }> }> };
  let res = await getJson<RoomsRes>('/api/rooms/manage');
  if (!res.ok && res.status === 404) res = await getJson<RoomsRes>('/api/rooms');
  if (!res.ok) return;
  const active = (res.value.rooms ?? []).filter((r) => r.archivedAt == null);
  const invites = active.reduce((sum, r) => sum + (r.invites ?? []).filter((i) => i.status === 'active' || i.status === 'invited').length, 0);
  chip.textContent = active.length ? `${active.length} ${active.length === 1 ? 'room' : 'rooms'} (${invites} ${invites === 1 ? 'invite' : 'invites'})` : '0 active rooms';
}

async function hydrateLitigationChip(chip: ChipTarget): Promise<void> {
  const res = await getJson<{ hold?: unknown | null; custodians?: unknown[] }>('/api/hold');
  if (!res.ok) return;
  if (!res.value.hold) { chip.textContent = 'No active hold'; return; }
  const count = Array.isArray(res.value.custodians) ? res.value.custodians.length : 0;
  chip.textContent = `Hold active (${count} ${count === 1 ? 'custodian' : 'custodians'})`;
}

/** Hydrates the 3 workspace launch card chips from /api/profile, /api/rooms, and /api/hold with quiet fallbacks. */
export async function hydrateWorkspaceChips(doc: QueryDoc = document): Promise<void> {
  const f = doc.querySelector('[data-workspace-chip="formation"]');
  const r = doc.querySelector('[data-workspace-chip="rooms"]');
  const l = doc.querySelector('[data-workspace-chip="litigation"]');
  await Promise.allSettled([f ? hydrateFormationChip(f) : null, r ? hydrateRoomsChip(r) : null, l ? hydrateLitigationChip(l) : null]);
}

async function fill(status: HTMLElement, list: HTMLElement): Promise<void> {
  const tree = await getJson<{ root: ListedTree }>('/api/documents');
  if (!tree.ok) {
    status.textContent = FOLDERS_FAILED;
    return;
  }
  const folders = buildIndex(tree.value.root).filter((folder) => folder.count > 0);
  status.textContent = folders.length ? '' : 'No documents yet; folders appear here once your documents sync.';
  list.replaceChildren(
    ...folders.map((folder) => {
      const link = document.createElement('a');
      link.className = 'company-folder';
      link.href = `/documents/#${encodeURIComponent(folder.path)}`;
      link.textContent = `${folder.label} (${folder.count})`;
      const item = document.createElement('li');
      item.append(link);
      return item;
    }),
  );
}

if (typeof document !== 'undefined') {
  const status = document.querySelector<HTMLElement>('[data-company-status]');
  const list = document.querySelector<HTMLElement>('[data-company-folders]');
  // A response the index cannot read throws in fill; it shows the same error line rather than leaving Loading up.
  if (status && list) fill(status, list).catch(() => void (status.textContent = FOLDERS_FAILED));
  void hydrateWorkspaceChips();
}
