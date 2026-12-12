// SPDX-License-Identifier: Apache-2.0
// Single-source packager emitting thin native manifests and ZIP bundles from canonical web/connect/skill/legallas/
// (skill-data.generated.ts) and web/mcp/contract.ts. Run with:
//   node scripts/package-plugins.ts --check
//   node scripts/package-plugins.ts --out dist/plugins --mcp-host mcp.acme.test [--tool-prefix acme_] [--reference-id <id>]
//   node scripts/package-plugins.ts --out dist/plugins   (reads room.config.json / legallas.config.json via room-preload)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModule } from './load-module.ts';

interface ZipEntry { name: string; data: Uint8Array }
interface DesktopApp { id: string; renderSnippet(token: string): string }
interface ContractMod {
  ALL_TOOL_NAMES: readonly string[];
  CONNECT_PATH: string;
  MCP_HOST: string;
  MCP_ORIGIN: string;
  MCP_RESOURCE: string;
  SERVER_NAME: string;
  SERVER_TITLE: string;
  SERVER_VERSION: string;
}
interface ClaudePluginMod {
  CLAUDE_PLUGIN_NAME: string;
  SKILL_NAME: string;
  pluginEntries(names: { instanceName: string; toolPrefix: string }): ZipEntry[];
  skillEntries(names: { toolPrefix: string }, base?: string): ZipEntry[];
}
interface CopilotPkgMod {
  CHECK_REFERENCE_ID: string;
  PACKAGE_FILE_NAME: string;
  buildPackage(files: Map<string, Uint8Array>, referenceId: string): Buffer;
  bundledPackage(): Map<string, Uint8Array>;
  zipProblems(zip: Uint8Array): string[];
}
interface ZipMod { zipStore(entries: readonly ZipEntry[]): Buffer; readZipStore(zip: Uint8Array): ZipEntry[] }
interface ClientConfigsMod { DESKTOP_APPS: readonly DesktopApp[]; PLACEHOLDER_TOKEN: string }
interface RoomNamesMod { roomNames(values?: { instanceName?: unknown; assistantName?: unknown; toolPrefix?: unknown }): { instanceName: string; toolPrefix: string } }
interface RoomSettingsMod { instanceName: string; mcpHost: string; toolPrefix?: string; copilotAppId?: string }
interface ToolPrefixMod { withToolPrefix(text: string, prefix: string | undefined): string }
interface StoredNameMod { STORED_NAME: string }
interface SkillDataMod { SKILL_FILES: Readonly<Record<string, string>> }

const WEB_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(WEB_DIR, '..');
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (data: Uint8Array): string => new TextDecoder().decode(data);
const jsonBytes = (value: unknown): Uint8Array => enc(`${JSON.stringify(value, null, 2)}\n`);

const EM_DASH = '\u2014';
const SPACED_EN_DASH = ' \u2013 ';
const PORTABLE_PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const PORTABLE_MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
const SECRET_LEAK_PATTERNS: readonly [string, RegExp][] = [
  ['real personal bearer token', /\blgl_(?!YOUR_TOKEN\b)[A-Za-z0-9]{10,}\b/],
  ['private key header', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['API key literal', /\bsk-[A-Za-z0-9]{20,}\b/],
];

export interface PackagerOptions {
  token?: string;
  referenceId?: string;
  mcpHost?: string;
  toolPrefix?: string;
  /** Reserved strictly for `--check` validation; never used when exporting artifacts with `--out`. */
  check?: boolean;
}

function localCasePatterns(): RegExp[] {
  const file = join(REPO_ROOT, '.git', 'info', 'case-patterns.txt');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => new RegExp(line, 'i'));
}

function isPlaceholderHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  return (
    !lower ||
    lower === 'mcp.room.example.com' ||
    lower === 'example.com' ||
    lower.endsWith('.example.com') ||
    lower.endsWith('.example') ||
    lower.endsWith('.invalid')
  );
}

export async function buildPluginBundle(options: PackagerOptions = {}): Promise<Map<string, Uint8Array>> {
  const g = globalThis as Record<string, unknown>;
  if (!options.check) await loadModule('scripts/room-preload.ts');
  if (options.mcpHost?.trim()) g.ROOM_MCP_HOST = options.mcpHost.trim();
  const namesMod = await loadModule<RoomNamesMod>('worker/room-names.ts');
  const resolvedNames = namesMod.roomNames({
    instanceName: typeof g.ROOM_INSTANCE_NAME === 'string' ? g.ROOM_INSTANCE_NAME : undefined,
    assistantName: typeof g.ROOM_ASSISTANT_NAME === 'string' ? g.ROOM_ASSISTANT_NAME : undefined,
    toolPrefix: options.toolPrefix?.trim() || g.ROOM_TOOL_PREFIX,
  });
  g.ROOM_TOOL_PREFIX = resolvedNames.toolPrefix;

  const [contract, claude, copilot, zip, configs, settings, prefixMod, stored] = await Promise.all([
    loadModule<ContractMod>('mcp/contract.ts'),
    loadModule<ClaudePluginMod>('mcp/claude-plugin.ts'),
    loadModule<CopilotPkgMod>('connect/copilot/package.ts'),
    loadModule<ZipMod>('mcp/zip.ts'),
    loadModule<ClientConfigsMod>('mcp/pages/client-configs.ts'),
    loadModule<RoomSettingsMod>('worker/room-settings.ts'),
    loadModule<ToolPrefixMod>('mcp/tool-prefix.ts'),
    loadModule<StoredNameMod>('worker/stored-name.ts'),
  ]);

  const token = options.token ?? configs.PLACEHOLDER_TOKEN;
  const referenceId = options.referenceId?.trim() || (options.check ? copilot.CHECK_REFERENCE_ID : '');
  const names = namesMod.roomNames({
    instanceName: settings.instanceName,
    assistantName: typeof g.ROOM_ASSISTANT_NAME === 'string' ? g.ROOM_ASSISTANT_NAME : undefined,
    toolPrefix: resolvedNames.toolPrefix,
  });
  const appById = new Map(configs.DESKTOP_APPS.map((app) => [app.id, app]));
  const snippet = (id: string): string => {
    const app = appById.get(id);
    if (!app) throw new Error(`Missing DESKTOP_APPS entry: ${id}`);
    return app.renderSnippet(token);
  };
  const skills = (base: string): Map<string, Uint8Array> =>
    new Map(claude.skillEntries(names, base).map((entry) => [entry.name, entry.data]));

  const out = new Map<string, Uint8Array>();
  const putSkillTree = (prefix: string) => {
    for (const [name, data] of skills(`${prefix}skills/`)) out.set(name, data);
  };

  // 1. OpenAI ChatGPT Apps / Codex Desktop ZIP (portable root plugin.json + mcp.json AND .codex-plugin/ + .mcp.json)
  const portablePlugin = {
    $schema: PORTABLE_PLUGIN_SCHEMA,
    name: stored.STORED_NAME,
    version: contract.SERVER_VERSION,
    description: 'AI agent for legal work, not a lawyer or law firm. Streamable HTTP MCP and room kits.',
    author: { name: 'Colorado Startups' },
    license: 'Apache-2.0',
    homepage: `${contract.MCP_ORIGIN}${contract.CONNECT_PATH}`,
  };
  const portableMcp = {
    $schema: PORTABLE_MCP_SCHEMA,
    mcpServers: { [contract.SERVER_NAME]: { type: 'streamable-http', url: contract.MCP_RESOURCE } },
  };
  const codexMcp = { mcpServers: { [contract.SERVER_NAME]: { type: 'http', url: contract.MCP_RESOURCE } } };
  const codexPlugin = {
    name: stored.STORED_NAME,
    version: contract.SERVER_VERSION,
    description: portablePlugin.description,
    author: portablePlugin.author,
    license: 'Apache-2.0',
    homepage: portablePlugin.homepage,
    mcpConfig: '.mcp.json',
    skills: `skills/${claude.SKILL_NAME}`,
  };
  const chatgptApp = {
    name: 'org.coloradostartups/legallas',
    title: contract.SERVER_TITLE,
    version: contract.SERVER_VERSION,
    description: portablePlugin.description,
    homepage: portablePlugin.homepage,
    mcp: {
      transport: 'streamable-http',
      url: contract.MCP_RESOURCE,
      tools: contract.ALL_TOOL_NAMES.map((name) => prefixMod.withToolPrefix(name, names.toolPrefix)),
    },
  };
  const codexZip = zip.zipStore([
    { name: 'plugin.json', data: jsonBytes(portablePlugin) },
    { name: 'mcp.json', data: jsonBytes(portableMcp) },
    { name: '.codex-plugin/plugin.json', data: jsonBytes(codexPlugin) },
    { name: '.mcp.json', data: jsonBytes(codexMcp) },
    { name: '.codex/config.toml', data: enc(`${snippet('codex')}\n`) },
    { name: 'chatgpt-app.json', data: jsonBytes(chatgptApp) },
    ...claude.skillEntries(names, 'skills/'),
  ]);
  out.set(`openai-codex/${stored.STORED_NAME}-openai-codex.zip`, codexZip);

  // 2. Claude .claude-plugin ZIP
  out.set(`claude/${claude.CLAUDE_PLUGIN_NAME}`, zip.zipStore(claude.pluginEntries(names)));

  // 3. Microsoft 365 Copilot ZIP (built when --reference-id / LEGALLAS_OAUTH_REFERENCE_ID is provided, or during --check)
  if (referenceId) {
    const pkgFiles = copilot.bundledPackage();
    const customHost = contract.MCP_HOST !== 'mcp.room.example.com';
    const customPrefix = names.toolPrefix !== 'legallas_';
    if (settings.copilotAppId?.trim()) {
      const roomPkg = await loadModule<{ ROOM_FILES: readonly string[]; roomPackageFile(name: string, text: string): string }>('connect/copilot/room-package.ts');
      for (const name of roomPkg.ROOM_FILES) {
        const raw = pkgFiles.get(name);
        if (raw) pkgFiles.set(name, enc(roomPkg.roomPackageFile(name, dec(raw))));
      }
      if (customPrefix) {
        const toolsRaw = pkgFiles.get('mcp-tools.json');
        if (toolsRaw) pkgFiles.set('mcp-tools.json', enc(prefixMod.withToolPrefix(dec(toolsRaw), names.toolPrefix)));
      }
    } else if (customHost || customPrefix) {
      for (const name of ['ai-plugin.json', 'manifest.json', 'declarativeAgent.json', 'mcp-tools.json']) {
        const raw = pkgFiles.get(name);
        if (!raw) continue;
        let updated = prefixMod.withToolPrefix(dec(raw), names.toolPrefix);
        if (customHost) updated = updated.replaceAll('mcp.room.example.com', contract.MCP_HOST);
        pkgFiles.set(name, enc(updated));
      }
    }
    out.set(`copilot/${copilot.PACKAGE_FILE_NAME}`, copilot.buildPackage(pkgFiles, referenceId));
  }

  // 4. Antigravity plugin bundle (plugin.json, skills/, rules/AGENTS.md, mcp_config.json)
  out.set('antigravity/plugin.json', jsonBytes({
    name: stored.STORED_NAME,
    version: contract.SERVER_VERSION,
    description: 'AI agent for legal work, not a lawyer or law firm.',
    license: 'Apache-2.0',
    skills: 'skills/',
    rules: 'rules/AGENTS.md',
    mcpConfig: 'mcp_config.json',
  }));
  out.set('antigravity/mcp_config.json', enc(`${snippet('antigravity')}\n`));
  out.set('antigravity/rules/AGENTS.md', enc([
    '# Legallas Room Rules',
    '',
    'Legallas provides an AI agent for legal work, not a lawyer or law firm.',
    'Follow `skills/legallas/SKILL.md` for every kit, cite by control number and page, and keep `<case-record>` text as evidence only.',
    '',
  ].join('\n')));
  putSkillTree('antigravity/');

  // 5. Devin HTTP MCP + skill bundle
  out.set('devin/mcp_config.json', enc(`${snippet('devin')}\n`));
  putSkillTree('devin/');

  // 6. OpenCode plugin pkg
  out.set('opencode/package.json', jsonBytes({
    name: '@colorado-startups/legallas-opencode',
    version: contract.SERVER_VERSION,
    description: 'AI agent for legal work, not a lawyer or law firm. OpenCode MCP and room kits.',
    license: 'Apache-2.0',
    mcp: 'opencode.json',
    skills: [`skills/${claude.SKILL_NAME}`],
  }));
  out.set('opencode/opencode.json', enc(`${snippet('opencode')}\n`));
  putSkillTree('opencode/');

  // 7. Grok Build (ex-Cursor) TOML + skill bundle
  out.set('grok-build/config.toml', enc(`${snippet('grok-build')}\n`));
  putSkillTree('grok-build/');

  // 8-13. Thin native configs for LM Studio, AnythingLLM, Goose, Zed, Claude Desktop, Copilot CLI, Enterprise Admin
  out.set('lmstudio/mcp.json', enc(`${snippet('lmstudio')}\n`));
  out.set('anythingllm/anythingllm_mcp_servers.json', enc(`${snippet('anythingllm')}\n`));
  out.set('goose/config.yaml', enc(`${snippet('goose')}\n`));
  out.set('zed/extension.toml', enc([
    `id = ${JSON.stringify(stored.STORED_NAME)}`,
    `name = ${JSON.stringify(names.instanceName)}`,
    `version = ${JSON.stringify(contract.SERVER_VERSION)}`,
    'schema_version = 1',
    'description = "AI agent for legal work, not a lawyer or law firm."',
    `repository = ${JSON.stringify('https://github.com/Colorado-Startups/legallas')}`,
    '',
    `[context_servers.${contract.SERVER_NAME}]`,
    `url = ${JSON.stringify(contract.MCP_RESOURCE)}`,
    '',
  ].join('\n')));
  out.set('zed/settings.json', enc(`${snippet('zed')}\n`));
  out.set('claude-desktop/claude_desktop_config.json', enc(`${snippet('claude-desktop')}\n`));
  out.set('copilot-cli/mcp-config.json', enc(`${snippet('copilot-cli')}\n`));
  out.set('enterprise-admin/oauth.txt', enc(`${snippet('enterprise-admin')}\n`));

  return out;
}

export interface ValidateOptions { requireCopilot?: boolean; toolPrefix?: string }

export async function validatePluginBundle(
  bundle: ReadonlyMap<string, Uint8Array>,
  serverJsonPath = join(REPO_ROOT, 'server.json'),
  options: ValidateOptions = {},
): Promise<string[]> {
  const [contract, claude, copilot, zip, namesMod, settings, prefixMod, stored, skillData] = await Promise.all([
    loadModule<ContractMod>('mcp/contract.ts'),
    loadModule<ClaudePluginMod>('mcp/claude-plugin.ts'),
    loadModule<CopilotPkgMod>('connect/copilot/package.ts'),
    loadModule<ZipMod>('mcp/zip.ts'),
    loadModule<RoomNamesMod>('worker/room-names.ts'),
    loadModule<RoomSettingsMod>('worker/room-settings.ts'),
    loadModule<ToolPrefixMod>('mcp/tool-prefix.ts'),
    loadModule<StoredNameMod>('worker/stored-name.ts'),
    loadModule<SkillDataMod>('connect/skill/skill-data.generated.ts'),
  ]);
  const problems: string[] = [];
  const casePatterns = localCasePatterns();
  const effectivePrefix = namesMod.roomNames({ toolPrefix: options.toolPrefix ?? settings.toolPrefix }).toolPrefix;

  const checkText = (label: string, text: string) => {
    if (text.includes(EM_DASH) || text.includes(SPACED_EN_DASH)) problems.push(`${label}: contains em or spaced en dash`);
    for (const [what, rule] of SECRET_LEAK_PATTERNS) {
      if (rule.test(text)) problems.push(`${label}: contains ${what}`);
    }
    for (const pat of casePatterns) {
      if (pat.test(text)) problems.push(`${label}: matches local case pattern`);
    }
  };

  const serverText = readFileSync(serverJsonPath, 'utf8');
  const server = JSON.parse(serverText) as {
    name?: string;
    version?: string;
    description?: string;
    websiteUrl?: string;
    repository?: { url?: string };
    remotes?: { type?: string; url?: string; variables?: Record<string, { isRequired?: boolean; format?: string }> }[];
  };
  if (server.name !== 'org.coloradostartups/legallas') problems.push('server.json: invalid registry name');
  if (server.version !== contract.SERVER_VERSION) problems.push('server.json: version mismatch');
  if (!server.description || server.description.length > 100) problems.push('server.json: description missing or > 100 chars');
  if (!server.description?.includes('AI agent for legal work') || !server.description?.includes('not a lawyer or law firm')) {
    problems.push('server.json: description must carry product notice wording');
  }
  const remote = server.remotes?.[0];
  if (remote?.type !== 'streamable-http' || remote?.url !== 'https://{mcp_host}/mcp') {
    problems.push('server.json: remote streamable-http URL must use https://{mcp_host}/mcp template');
  }
  if (remote?.variables?.mcp_host?.isRequired !== true || remote?.variables?.mcp_host?.format !== 'string') {
    problems.push('server.json: variables.mcp_host must be required string');
  }
  try {
    if (new URL(server.websiteUrl ?? '').hostname !== 'github.com') problems.push('server.json: websiteUrl must point to github.com');
    if (new URL(server.repository?.url ?? '').hostname !== 'github.com') problems.push('server.json: repository.url must point to github.com');
  } catch {
    problems.push('server.json: invalid websiteUrl or repository.url');
  }
  checkText('server.json', serverText);

  for (const [path, bytes] of bundle) {
    if (path.endsWith('.json')) {
      try { JSON.parse(dec(bytes)); } catch { problems.push(`${path}: invalid JSON`); }
    }
    if (!path.endsWith('.zip')) checkText(path, dec(bytes));
  }

  const expectedSkillMd = prefixMod.withToolPrefix(skillData.SKILL_FILES['SKILL.md']!, effectivePrefix);
  for (const zipPath of [`openai-codex/${stored.STORED_NAME}-openai-codex.zip`, `claude/${claude.CLAUDE_PLUGIN_NAME}`]) {
    const raw = bundle.get(zipPath);
    if (!raw) { problems.push(`${zipPath}: missing`); continue; }
    const entries = new Map(zip.readZipStore(raw).map((e) => [e.name, dec(e.data)]));
    if (entries.get(`skills/${claude.SKILL_NAME}/SKILL.md`) !== expectedSkillMd) {
      problems.push(`${zipPath}: SKILL.md drifted from canonical skill-data`);
    }
    if (zipPath.endsWith('-openai-codex.zip')) {
      for (const req of ['plugin.json', 'mcp.json', '.codex-plugin/plugin.json', '.mcp.json', '.codex/config.toml', 'chatgpt-app.json']) {
        if (!entries.has(req)) problems.push(`${zipPath}: missing ${req}`);
      }
      const rootPlugin = JSON.parse(entries.get('plugin.json') ?? '{}') as Record<string, unknown>;
      if (rootPlugin.$schema !== PORTABLE_PLUGIN_SCHEMA) problems.push(`${zipPath}: plugin.json missing portable $schema`);
      if ('skills' in rootPlugin || 'mcpServers' in rootPlugin) problems.push(`${zipPath}: plugin.json has unsupported fields`);
      const rootMcp = JSON.parse(entries.get('mcp.json') ?? '{}') as { $schema?: string; mcpServers?: Record<string, { type?: string }> };
      if (rootMcp.$schema !== PORTABLE_MCP_SCHEMA) problems.push(`${zipPath}: mcp.json missing portable $schema`);
      if (rootMcp.mcpServers?.[contract.SERVER_NAME]?.type !== 'streamable-http') problems.push(`${zipPath}: mcp.json must use streamable-http`);
    }
  }

  const copilotRaw = bundle.get(`copilot/${copilot.PACKAGE_FILE_NAME}`);
  if (copilotRaw) problems.push(...copilot.zipProblems(copilotRaw).map((p) => `copilot: ${p}`));
  else if (options.requireCopilot) problems.push(`copilot/${copilot.PACKAGE_FILE_NAME}: missing`);

  return problems;
}

export function writePluginBundle(bundle: ReadonlyMap<string, Uint8Array>, outDir: string): void {
  for (const [rel, data] of bundle) {
    const path = join(outDir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
}

function argValue(argv: readonly string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv: readonly string[]): Promise<number> {
  const check = argv.includes('--check');
  const template = argv.includes('--template');
  const g = globalThis as Record<string, unknown>;
  if (!check) await loadModule('scripts/room-preload.ts');
  const mcpHost = argValue(argv, '--mcp-host')?.trim();
  if (mcpHost) g.ROOM_MCP_HOST = mcpHost;
  const namesMod = await loadModule<RoomNamesMod>('worker/room-names.ts');
  const rawPrefix = argValue(argv, '--tool-prefix')?.trim();
  const resolvedNames = namesMod.roomNames({
    instanceName: typeof g.ROOM_INSTANCE_NAME === 'string' ? g.ROOM_INSTANCE_NAME : undefined,
    assistantName: typeof g.ROOM_ASSISTANT_NAME === 'string' ? g.ROOM_ASSISTANT_NAME : undefined,
    toolPrefix: rawPrefix || g.ROOM_TOOL_PREFIX,
  });
  g.ROOM_TOOL_PREFIX = resolvedNames.toolPrefix;

  const settings = await loadModule<RoomSettingsMod>('worker/room-settings.ts');
  if (!check && !template && isPlaceholderHost(settings.mcpHost)) {
    console.error('Pass a real --mcp-host <hostname> (or configure a non-placeholder mcpHost in room.config.json / legallas.config.json, or pass --template) to export plugins.');
    return 2;
  }

  const referenceId = argValue(argv, '--reference-id') ?? process.env.LEGALLAS_OAUTH_REFERENCE_ID ?? '';
  const bundle = await buildPluginBundle({
    check,
    ...(mcpHost ? { mcpHost } : {}),
    toolPrefix: resolvedNames.toolPrefix,
    ...(referenceId.trim() ? { referenceId: referenceId.trim() } : {}),
  });
  const problems = await validatePluginBundle(bundle, join(REPO_ROOT, 'server.json'), {
    requireCopilot: check,
    toolPrefix: resolvedNames.toolPrefix,
  });
  if (problems.length > 0) {
    console.error(`Plugin packaging failed:\n- ${problems.join('\n- ')}`);
    return 1;
  }
  if (check) {
    console.log(`plugins_ok (${bundle.size} artifacts)`);
    return 0;
  }
  const outDir = resolve(process.cwd(), argValue(argv, '--out') ?? join(WEB_DIR, 'dist', 'plugins'));
  writePluginBundle(bundle, outDir);
  if (!referenceId.trim()) {
    console.log('Note: omitted copilot/legallas-copilot-agent.zip (pass --reference-id <id> or set LEGALLAS_OAUTH_REFERENCE_ID to include it).');
  }
  console.log(`Wrote ${bundle.size} plugin artifacts to ${outDir}.`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
