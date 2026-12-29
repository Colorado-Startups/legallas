// SPDX-License-Identifier: Apache-2.0
// Deterministic room deploy bundle builder for Colympus Desktop Setup Contract (LG-3).
// Produces character-kit-core compatible Bundle JSON manifests (canonical sorted-key SHA-256)
// for legallas-web, legallas-mcp, and optional legallas-backup Workers, plus the top-level
// room-bundle.manifest.json describing D1 migrations, bindings, PQ secrets, OAuth env keys,
// and the /api/invites share API.
//
// CLI:
//   npm run bundle:room -- --dry-run [--include-backup]
//   npm run bundle:room -- --out <dir> --web-dir <dir> --mcp-dir <dir> [--include-backup --backup-dir <dir>]
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  EMAIL_DELIVERY_CONTRACT,
  LEGALLAS_INVITES_SCHEMA,
  LEGALLAS_ROOM_BUNDLE_SCHEMA,
  LEGALLAS_SETUP_SCHEMA,
  OAUTH_ENV_CONTRACT,
  PQ_SECRET_SCHEMA,
  type RoomWorkerRole,
} from '../worker/setup-contract.ts';

export const PLACEHOLDER_D1_ID = 'REPLACE_WITH_D1_DATABASE_ID';
export const PLACEHOLDER_KV_ID = 'REPLACE_WITH_KV_NAMESPACE_ID';
export const MIGRATION_NAME_RE = /^[0-9]{4}_[a-z0-9_]+\.sql$/;

export interface BundleModuleInput {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface BundleModule {
  name: string;
  content_type: string;
  content_base64: string;
  sha256: string;
}

export interface BundleMigration {
  name: string;
  sql: string;
  sha256: string;
}

export interface WorkerBundle {
  main_module: string;
  modules: BundleModule[];
  metadata: Record<string, unknown>;
  migrations: BundleMigration[];
  manifest_sha256: string;
}

export interface WorkerBundleSummary {
  role: RoomWorkerRole;
  scriptName: string;
  bundleFile: string;
  manifestSha256: string;
  healthPath: string | null;
  d1Binding: string | null;
  kvBindings: string[];
  r2Buckets: string[];
  aiBinding: string | null;
  generatedSecrets: string[];
}

export interface RoomBundleManifest {
  schema: typeof LEGALLAS_ROOM_BUNDLE_SCHEMA;
  setupSchema: typeof LEGALLAS_SETUP_SCHEMA;
  product: 'legallas';
  version: string;
  migrations: {
    count: number;
    first: string;
    last: string;
    sha256: string;
  };
  workers: WorkerBundleSummary[];
  pqSecrets: typeof PQ_SECRET_SCHEMA;
  oauthProviders: typeof OAUTH_ENV_CONTRACT;
  emailDelivery: typeof EMAIL_DELIVERY_CONTRACT;
  shareApi: {
    schema: typeof LEGALLAS_INVITES_SCHEMA;
    list: 'GET /api/invites';
    create: 'POST /api/invites';
    revoke: 'POST /api/invites/revoke';
    roleRoomMatrix: { deal: 'investor'; matter: 'counsel' };
  };
  manifestSha256: string;
}

export interface BuiltRoomContract {
  manifest: RoomBundleManifest;
  bundles: Record<string, WorkerBundle>;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Matches character-kit-core::bundle::canonical_json (recursively sorted keys, compact JSON). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** Matches character-kit-core::bundle::canonical_sha256. */
export function canonicalSha256(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

/** Strips // and block comments from JSONC while preserving string literals. */
export function stripJsonc(raw: string): string {
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

function validateEntryName(name: string, kind: string): void {
  if (
    !name ||
    name.length > 128 ||
    name.startsWith('.') ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('..') ||
    /[\0-\x1f\x7f"]/.test(name)
  ) {
    throw new Error(`Unsafe ${kind} name: ${name}`);
  }
}

/** Reads sorted SQL migrations from web/migrations/, refusing symlinks and unsafe filenames. */
export function collectD1Migrations(migrationsDir: string): BundleMigration[] {
  const entries = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();
  const seen = new Set<string>();
  const out: BundleMigration[] = [];
  for (const name of entries) {
    validateEntryName(name, 'migration');
    if (!MIGRATION_NAME_RE.test(name)) {
      throw new Error(`Invalid migration filename: ${name}`);
    }
    if (seen.has(name)) throw new Error(`Duplicate migration filename: ${name}`);
    seen.add(name);
    const fullPath = path.join(migrationsDir, name);
    const st = lstatSync(fullPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Migration entry must be a regular file: ${name}`);
    }
    const sql = readFileSync(fullPath, 'utf8');
    if (!sql.trim()) throw new Error(`Migration SQL is empty: ${name}`);
    out.push({ name, sql, sha256: sha256Hex(Buffer.from(sql, 'utf8')) });
  }
  if (out.length === 0) throw new Error(`No SQL migrations found in ${migrationsDir}`);
  return out;
}

/** Builds a character-kit-core compatible Worker Bundle with canonical manifest_sha256. */
export function buildWorkerBundle(input: {
  mainModule: string;
  modules: readonly BundleModuleInput[];
  metadata: Record<string, unknown>;
  migrations?: readonly BundleMigration[];
}): WorkerBundle {
  validateEntryName(input.mainModule, 'main_module');
  if (input.modules.length === 0) throw new Error('Bundle must contain at least one module');
  const seen = new Set<string>();
  const modules: BundleModule[] = [];
  for (const mod of [...input.modules].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    validateEntryName(mod.name, 'module');
    if (seen.has(mod.name)) throw new Error(`Duplicate module name: ${mod.name}`);
    seen.add(mod.name);
    modules.push({
      name: mod.name,
      content_type: mod.contentType,
      content_base64: Buffer.from(mod.bytes).toString('base64'),
      sha256: sha256Hex(mod.bytes),
    });
  }
  if (!seen.has(input.mainModule)) throw new Error(`main_module missing from modules: ${input.mainModule}`);
  const migrations = [...(input.migrations ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const manifestInput = {
    main_module: input.mainModule,
    metadata: input.metadata,
    migrations: migrations.map((m) => ({ name: m.name, sha256: m.sha256.toLowerCase() })),
    modules: modules.map((m) => ({ content_type: m.content_type, name: m.name, sha256: m.sha256.toLowerCase() })),
  };
  return {
    main_module: input.mainModule,
    modules,
    metadata: input.metadata,
    migrations,
    manifest_sha256: canonicalSha256(manifestInput),
  };
}

interface WranglerShape {
  name?: string;
  main?: string;
  compatibility_date?: string;
  compatibility_flags?: string[];
  assets?: { binding?: string; run_worker_first?: boolean; not_found_handling?: string };
  d1_databases?: { binding: string; database_name?: string }[];
  kv_namespaces?: { binding: string }[];
  r2_buckets?: { binding: string; bucket_name?: string }[];
  ai?: { binding: string };
  ratelimits?: { name: string; namespace_id: string; simple: { limit: number; period: number } }[];
  durable_objects?: { bindings?: { name: string; class_name: string }[] };
  migrations?: ({ tag?: string } & Record<string, unknown>)[];
  services?: { binding: string; service: string; entrypoint?: string }[];
  ai_search?: { binding: string; instance_name: string }[];
  send_email?: { name: string; destination_address?: string; allowed_sender_addresses?: string[] }[];
  workflows?: { name: string; binding: string; class_name: string }[];
}

/** Derives the emitted JS main module filename from a wrangler config's `main` path. */
export function deriveMainModule(cfgMain: string | undefined, fallback = 'index.js'): string {
  if (!cfgMain) return fallback;
  const base = path.posix.basename(cfgMain.replace(/\\/g, '/').replace(/^\.\//, ''));
  return base.replace(/\.[cm]?ts$/i, '.js') || fallback;
}

function readExampleWrangler(filePath: string): WranglerShape {
  return JSON.parse(stripJsonc(readFileSync(filePath, 'utf8'))) as WranglerShape;
}

function translateMigrationsForUpload(
  migrations: WranglerShape['migrations'],
): { new_tag: string; steps: Record<string, unknown>[] } | undefined {
  if (!migrations || migrations.length === 0) return undefined;
  const lastTag = migrations[migrations.length - 1]?.tag;
  if (typeof lastTag !== 'string' || !lastTag.trim()) {
    throw new Error('Wrangler migrations entries must include a tag for upload metadata');
  }
  const steps = migrations.map((entry) => {
    const step: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (k !== 'tag') step[k] = v;
    }
    return step;
  });
  return { new_tag: lastTag, steps };
}

function metadataFromWrangler(cfg: WranglerShape, mainModule: string): {
  metadata: Record<string, unknown>;
  d1Binding: string | null;
  kvBindings: string[];
  r2Buckets: string[];
  aiBinding: string | null;
} {
  const bindings: Record<string, unknown>[] = [];
  if (cfg.assets?.binding) {
    bindings.push({ type: 'assets', name: cfg.assets.binding });
  }
  const d1 = cfg.d1_databases ?? [];
  for (const entry of d1) {
    bindings.push({ type: 'd1', name: entry.binding, id: PLACEHOLDER_D1_ID });
  }
  const kvs = cfg.kv_namespaces ?? [];
  for (const entry of kvs) {
    bindings.push({ type: 'kv_namespace', name: entry.binding, namespace_id: PLACEHOLDER_KV_ID });
  }
  const r2 = cfg.r2_buckets ?? [];
  for (const entry of r2) {
    bindings.push({ type: 'r2_bucket', name: entry.binding, bucket_name: entry.bucket_name ?? entry.binding.toLowerCase() });
  }
  if (cfg.ai?.binding) {
    bindings.push({ type: 'ai', name: cfg.ai.binding });
  }
  for (const rl of cfg.ratelimits ?? []) {
    bindings.push({ type: 'ratelimit', name: rl.name, namespace_id: rl.namespace_id, simple: rl.simple });
  }
  for (const dob of cfg.durable_objects?.bindings ?? []) {
    bindings.push({ type: 'durable_object_namespace', name: dob.name, class_name: dob.class_name });
  }
  for (const svc of cfg.services ?? []) {
    bindings.push({
      type: 'service',
      name: svc.binding,
      service: svc.service,
      ...(svc.entrypoint ? { entrypoint: svc.entrypoint } : {}),
    });
  }
  for (const search of cfg.ai_search ?? []) {
    bindings.push({ type: 'ai_search', name: search.binding, instance_name: search.instance_name });
  }
  for (const mail of cfg.send_email ?? []) {
    bindings.push({
      type: 'send_email',
      name: mail.name,
      ...(mail.destination_address ? { destination_address: mail.destination_address } : {}),
      ...(mail.allowed_sender_addresses ? { allowed_sender_addresses: mail.allowed_sender_addresses } : {}),
    });
  }
  for (const wf of cfg.workflows ?? []) {
    bindings.push({ type: 'workflow', name: wf.binding, workflow_name: wf.name, class_name: wf.class_name });
  }
  const metadata: Record<string, unknown> = {
    main_module: mainModule,
    compatibility_date: cfg.compatibility_date ?? '2026-11-17',
    compatibility_flags: cfg.compatibility_flags ?? [],
    bindings,
  };
  if (cfg.assets && (cfg.assets.run_worker_first !== undefined || cfg.assets.not_found_handling !== undefined)) {
    metadata.assets = {
      config: {
        ...(cfg.assets.run_worker_first !== undefined ? { run_worker_first: cfg.assets.run_worker_first } : {}),
        ...(cfg.assets.not_found_handling !== undefined ? { not_found_handling: cfg.assets.not_found_handling } : {}),
      },
    };
  }
  const uploadMigrations = translateMigrationsForUpload(cfg.migrations);
  if (uploadMigrations) {
    metadata.migrations = uploadMigrations;
  }
  return {
    metadata,
    d1Binding: d1[0]?.binding ?? null,
    kvBindings: kvs.map((k) => k.binding),
    r2Buckets: r2.map((b) => b.bucket_name ?? b.binding.toLowerCase()),
    aiBinding: cfg.ai?.binding ?? null,
  };
}

function contentTypeForModule(name: string): string | null {
  if (name.endsWith('.js') || name.endsWith('.mjs')) return 'application/javascript+module';
  if (name.endsWith('.wasm')) return 'application/wasm';
  if (name.endsWith('.txt')) return 'text/plain';
  return null;
}

/** Reads flat Worker module files (.js, .mjs, .wasm, .txt) from dir without traversing symlinks or subdirs. */
export function readModulesFromDir(dir: string, mainModule: string): BundleModuleInput[] {
  const entries = readdirSync(dir).sort();
  const out: BundleModuleInput[] = [];
  for (const name of entries) {
    const contentType = contentTypeForModule(name);
    if (!contentType) continue;
    validateEntryName(name, 'module');
    const fullPath = path.join(dir, name);
    const st = lstatSync(fullPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Module entry must be a regular file: ${name}`);
    }
    out.push({ name, contentType, bytes: readFileSync(fullPath) });
  }
  if (!out.some((m) => m.name === mainModule)) {
    throw new Error(`main_module missing from ${dir}: ${mainModule}`);
  }
  return out;
}

function placeholderModule(mainModule: string, role: RoomWorkerRole): BundleModuleInput[] {
  const code = `// Dry-run placeholder bundle entry for legallas-${role}.\nexport default { async fetch() { return new Response("dry-run"); } };\n`;
  return [{ name: mainModule, contentType: 'application/javascript+module', bytes: Buffer.from(code, 'utf8') }];
}

function generatedSecretsFor(role: RoomWorkerRole): string[] {
  return PQ_SECRET_SCHEMA.filter((s) => s.workers.includes(role)).map((s) => s.name);
}

/** Builds the deterministic room deploy manifest and per-worker bundles. */
export function buildRoomDeployContract(opts: {
  webDir: string;
  includeBackup?: boolean;
  allowDryRunStubs?: boolean;
  version?: string;
  webModules?: readonly BundleModuleInput[];
  mcpModules?: readonly BundleModuleInput[];
  backupModules?: readonly BundleModuleInput[];
  webMain?: string;
  mcpMain?: string;
  backupMain?: string;
}): BuiltRoomContract {
  const pkg = JSON.parse(readFileSync(path.join(opts.webDir, 'package.json'), 'utf8')) as { version?: string };
  const version = opts.version ?? pkg.version ?? '0.1.0';
  const migrations = collectD1Migrations(path.join(opts.webDir, 'migrations'));
  const migrationDigest = canonicalSha256(migrations.map((m) => ({ name: m.name, sha256: m.sha256 })));

  const specs: {
    role: RoomWorkerRole;
    configFile: string;
    bundleFile: string;
    mainOverride?: string;
    healthPath: string | null;
    modules?: readonly BundleModuleInput[];
    attachMigrations: boolean;
  }[] = [
    {
      role: 'web',
      configFile: 'wrangler.example.jsonc',
      bundleFile: 'web.bundle.json',
      mainOverride: opts.webMain,
      healthPath: '/health',
      modules: opts.webModules,
      attachMigrations: true,
    },
    {
      role: 'mcp',
      configFile: 'wrangler.mcp.example.jsonc',
      bundleFile: 'mcp.bundle.json',
      mainOverride: opts.mcpMain,
      healthPath: '/health',
      modules: opts.mcpModules,
      attachMigrations: false,
    },
  ];
  if (opts.includeBackup) {
    specs.push({
      role: 'backup',
      configFile: 'wrangler.backup.example.jsonc',
      bundleFile: 'backup.bundle.json',
      mainOverride: opts.backupMain,
      healthPath: null,
      modules: opts.backupModules,
      attachMigrations: false,
    });
  }

  const bundles: Record<string, WorkerBundle> = {};
  const workers: WorkerBundleSummary[] = [];

  for (const spec of specs) {
    const cfg = readExampleWrangler(path.join(opts.webDir, spec.configFile));
    const mainModule = spec.mainOverride ?? deriveMainModule(cfg.main);
    const extracted = metadataFromWrangler(cfg, mainModule);
    if (!spec.modules && opts.allowDryRunStubs !== true) {
      throw new Error(`Missing built modules for legallas-${spec.role}; pass modules or allowDryRunStubs: true for dry-run inspection.`);
    }
    const bundle = buildWorkerBundle({
      mainModule,
      modules: spec.modules ?? placeholderModule(mainModule, spec.role),
      metadata: extracted.metadata,
      migrations: spec.attachMigrations ? migrations : [],
    });
    bundles[spec.bundleFile] = bundle;
    workers.push({
      role: spec.role,
      scriptName: cfg.name ?? `legallas-${spec.role}`,
      bundleFile: spec.bundleFile,
      manifestSha256: bundle.manifest_sha256,
      healthPath: spec.healthPath,
      d1Binding: extracted.d1Binding,
      kvBindings: extracted.kvBindings,
      r2Buckets: extracted.r2Buckets,
      aiBinding: extracted.aiBinding,
      generatedSecrets: generatedSecretsFor(spec.role),
    });
  }

  const unsignedManifest: Omit<RoomBundleManifest, 'manifestSha256'> = {
    schema: LEGALLAS_ROOM_BUNDLE_SCHEMA,
    setupSchema: LEGALLAS_SETUP_SCHEMA,
    product: 'legallas',
    version,
    migrations: {
      count: migrations.length,
      first: migrations[0]!.name,
      last: migrations[migrations.length - 1]!.name,
      sha256: migrationDigest,
    },
    workers,
    pqSecrets: PQ_SECRET_SCHEMA,
    oauthProviders: OAUTH_ENV_CONTRACT,
    emailDelivery: EMAIL_DELIVERY_CONTRACT,
    shareApi: {
      schema: LEGALLAS_INVITES_SCHEMA,
      list: 'GET /api/invites',
      create: 'POST /api/invites',
      revoke: 'POST /api/invites/revoke',
      roleRoomMatrix: { deal: 'investor', matter: 'counsel' },
    },
  };

  return {
    manifest: {
      ...unsignedManifest,
      manifestSha256: canonicalSha256(unsignedManifest),
    },
    bundles,
  };
}

function readFlagValue(argv: readonly string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx < 0) return undefined;
  const val = argv[idx + 1];
  if (!val || val.startsWith('-')) {
    throw new Error(`Flag ${flag} requires a value`);
  }
  return val;
}

function main(argv: readonly string[]): void {
  const dryRun = argv.includes('--dry-run');
  const includeBackup = argv.includes('--include-backup');
  const outDir = readFlagValue(argv, '--out');
  const webModulesDir = readFlagValue(argv, '--web-dir');
  const mcpModulesDir = readFlagValue(argv, '--mcp-dir');
  const backupModulesDir = readFlagValue(argv, '--backup-dir');
  const webMainOverride = readFlagValue(argv, '--web-main');
  const mcpMainOverride = readFlagValue(argv, '--mcp-main');
  const backupMainOverride = readFlagValue(argv, '--backup-main');
  if (!dryRun && !outDir) {
    console.error('Usage: bundle-room.ts (--dry-run | --out <dir> --web-dir <dir> --mcp-dir <dir> [--backup-dir <dir>]) [--include-backup] [--web-main <file>] [--mcp-main <file>] [--backup-main <file>]');
    process.exit(1);
  }
  if (outDir && !dryRun && (!webModulesDir || !mcpModulesDir || (includeBackup && !backupModulesDir))) {
    console.error('--out requires --web-dir and --mcp-dir (plus --backup-dir when --include-backup is set)');
    process.exit(1);
  }
  const webDir = path.resolve(import.meta.dirname, '..');
  const webMain = webMainOverride ?? deriveMainModule(readExampleWrangler(path.join(webDir, 'wrangler.example.jsonc')).main);
  const mcpMain = mcpMainOverride ?? deriveMainModule(readExampleWrangler(path.join(webDir, 'wrangler.mcp.example.jsonc')).main);
  const backupMain = backupMainOverride ?? deriveMainModule(readExampleWrangler(path.join(webDir, 'wrangler.backup.example.jsonc')).main);
  const built = buildRoomDeployContract({
    webDir,
    includeBackup,
    allowDryRunStubs: dryRun,
    webMain,
    mcpMain,
    backupMain,
    webModules: webModulesDir ? readModulesFromDir(webModulesDir, webMain) : undefined,
    mcpModules: mcpModulesDir ? readModulesFromDir(mcpModulesDir, mcpMain) : undefined,
    backupModules: backupModulesDir ? readModulesFromDir(backupModulesDir, backupMain) : undefined,
  });
  if (outDir && !dryRun) {
    mkdirSync(outDir, { recursive: true });
    for (const [file, bundle] of Object.entries(built.bundles)) {
      writeFileSync(path.join(outDir, file), `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
    }
    writeFileSync(path.join(outDir, 'room-bundle.manifest.json'), `${JSON.stringify(built.manifest, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify(built.manifest, null, 2));
}

if (import.meta.main) main(process.argv.slice(2));
