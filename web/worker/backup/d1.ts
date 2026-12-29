// SPDX-License-Identifier: Apache-2.0
// The room backup's D1 half (layout.ts): delegates row/schema helpers to @colorado-startups/cloudflare-free-tier-guard/backup.
// `readSchema` stays local until external-rebuild derived tables land in cloudflare-free-tier-guard#69.
import {
  createRest as cfgCreateRest,
  createTables as cfgCreateTables,
  decodeValue,
  dropAll as cfgDropAll,
  dumpTable as cfgDumpTable,
  encodeValue,
  restoreRows as cfgRestoreRows,
  userTables as cfgUserTables,
  type BackupD1DatabaseLike,
  type DumpedTable as Dumped,
  type Schema,
  type SchemaEntry,
  type TablePlan,
} from '@colorado-startups/cloudflare-free-tier-guard/backup';
import { BackupError, PAGE } from './layout.ts';

export { decodeValue, encodeValue, type Dumped, type Schema, type SchemaEntry, type TablePlan };

/**
 * Tables filled from legallas-index by scripts/fts-index.ts. A restore creates them empty, and the owner runs the
 * indexer again (migrations/0009_page_fts.sql). A virtual table missing here stops the backup, so a new one gets a rule.
 */
export const DERIVED_TABLES: readonly string[] = ['page_fts', 'page_fts_docs'];
/** The drill's table in the scratch database: it marks the database as one a drill may empty. */
export const MARKER_TABLE = 'legallas_scratch';
/** Tables FTS5 creates beside each of its virtual tables (sqlite.org/fts5.html). They come back with the virtual table. */
const FTS5_SHADOWS = ['_data', '_idx', '_content', '_docsize', '_config'];

interface MasterRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

const internal = (name: string): boolean => name.startsWith('_cf_') || name.startsWith('sqlite_');
const isVirtual = (sql: string): boolean => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(sql);

async function master(db: D1Database): Promise<MasterRow[]> {
  return (await db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid').all<MasterRow>()).results;
}

function shadowsOf(rows: readonly MasterRow[]): Set<string> {
  const virtual = rows.filter((row) => row.type === 'table' && row.sql !== null && isVirtual(row.sql));
  return new Set(virtual.flatMap((row) => FTS5_SHADOWS.map((suffix) => `${row.name}${suffix}`)));
}

/** What the database holds that is not D1's or SQLite's own, nor an FTS5 shadow table. */
async function ownEntries(db: D1Database): Promise<SchemaEntry[]> {
  const rows = await master(db);
  const shadows = shadowsOf(rows);
  return rows
    .filter((row) => row.sql !== null && !internal(row.name) && !internal(row.tbl_name) && !shadows.has(row.name))
    .map((row) => ({ type: row.type, name: row.name, table: row.tbl_name, sql: row.sql! }));
}

async function parentsOf(db: D1Database, table: string): Promise<string[]> {
  const { results } = await db.prepare('SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_list(?1)').bind(table).all<{ parent: string }>();
  return results.map((row) => row.parent);
}

/** Names with each table after the tables it references, otherwise in the order given. */
function parentsFirst(names: readonly string[], parents: ReadonlyMap<string, readonly string[]>): string[] {
  const byLower = new Map(names.map((name) => [name.toLowerCase(), name]));
  const ordered: string[] = [];
  const placed = new Set<string>();
  const visit = (name: string, path: Set<string>): void => {
    if (placed.has(name) || path.has(name)) return;
    path.add(name);
    for (const parent of parents.get(name) ?? []) {
      const known = byLower.get(parent.toLowerCase());
      if (known && known !== name) visit(known, path);
    }
    placed.add(name);
    ordered.push(name);
  };
  for (const name of names) visit(name, new Set());
  return ordered;
}

/** Reads the database's own schema, leaving out the marker table. */
export async function readSchema(db: D1Database): Promise<Schema> {
  const entries = (await ownEntries(db)).filter((entry) => entry.name !== MARKER_TABLE);
  const plans = new Map<string, TablePlan>();
  const parents = new Map<string, string[]>();
  for (const table of entries.filter((entry) => entry.type === 'table')) {
    if (/WITHOUT\s+ROWID/i.test(table.sql)) throw new BackupError('without-rowid', 'a table has no rowid, which the backup pages by');
    const virtual = isVirtual(table.sql);
    if (virtual && !DERIVED_TABLES.includes(table.name)) throw new BackupError('unknown-virtual-table', 'a virtual table has no backup rule (DERIVED_TABLES)');
    const derived = DERIVED_TABLES.includes(table.name);
    if (derived) {
      plans.set(table.name, { name: table.name, columns: [], rowidAlias: null, derived });
      continue;
    }
    const { results: info } = await db.prepare('SELECT name, type, pk FROM pragma_table_info(?1)').bind(table.name).all<{ name: string; type: string; pk: number }>();
    const keys = info.filter((column) => column.pk > 0);
    const rowidAlias = keys.length === 1 && keys[0]!.type.toUpperCase() === 'INTEGER' ? keys[0]!.name : null;
    plans.set(table.name, { name: table.name, columns: info.map((column) => column.name), rowidAlias, derived });
    parents.set(table.name, await parentsOf(db, table.name));
  }
  return { entries, tables: parentsFirst([...plans.keys()], parents).map((name) => plans.get(name)!) };
}

/**
 * Reads a table in rowid order, PAGE rows at a time: the rowid, then every column. Each page is one JSON array per line;
 * the table's hash rolls up the pages' hashes. The drill reads the restored table the same way and must get the same hash.
 */
export function dumpTable(db: D1Database, plan: TablePlan, onPage?: (text: string, page: number) => Promise<void>): Promise<Dumped> {
  return cfgDumpTable(db as unknown as BackupD1DatabaseLike, plan, onPage, PAGE);
}

/** Creates every table in creation order, empty. Indexes, triggers and views wait for createRest, after the rows. */
export function createTables(db: D1Database, entries: readonly SchemaEntry[]): Promise<void> {
  return cfgCreateTables(db as unknown as BackupD1DatabaseLike, entries);
}

/** Indexes, triggers and views, once the rows are in, so no trigger fires on a restored row. */
export function createRest(db: D1Database, entries: readonly SchemaEntry[]): Promise<void> {
  return cfgCreateRest(db as unknown as BackupD1DatabaseLike, entries);
}

/** Inserts one copied page, its rowids kept, in batches that defer foreign keys to each batch's end. */
export function restoreRows(db: D1Database, plan: TablePlan, text: string): Promise<number> {
  return cfgRestoreRows(db as unknown as BackupD1DatabaseLike, plan, text);
}

/** The names of everything in the database that is not D1's or SQLite's own. */
export function userTables(db: D1Database): Promise<string[]> {
  return cfgUserTables(db as unknown as BackupD1DatabaseLike);
}

/** Drops every view and table that is not D1's or SQLite's own, children first. Returns how many tables. */
export function dropAll(db: D1Database): Promise<number> {
  return cfgDropAll(db as unknown as BackupD1DatabaseLike);
}
