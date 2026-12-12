// SPDX-License-Identifier: Apache-2.0
// Single-source packager emitting thin native manifests and ZIP bundles from canonical web/connect/skill/legallas/
// (skill-data.generated.ts) and web/mcp/contract.ts. Run with:
//   node scripts/package-plugins.ts --check
//   node scripts/package-plugins.ts --out dist/plugins
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModule } from './load-module.ts';

interface ZipEntry { name: string; data: Uint8Array }
interface DesktopApp { id: string; renderSnippet(token: string): string }
interface ContractMod {
  ALL_TOOL_NAMES: readonly string[];
  CONNECT_PATH: string;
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
interface RoomNamesMod { roomNames(): { instanceName: string; toolPrefix: string } }
interface StoredNameMod { STORED_NAME: string }
interface SkillDataMod { SKILL_FILES: Readonly<Record<string, string>> }

const WEB_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(WEB_DIR, '..');
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (data: Uint8Array): string => new TextDecoder().decode(data);
const jsonBytes = (value: unknown): Uint8Array => enc(`${JSON.stringify(value, null, 2)}\n`);

export interface PackagerOptions { token?: string; referenceId?: string }

export async function buildPluginBundle(options: PackagerOptions = {}): Promise<Map<string, Uint8Array>> {
  const [contract, claude, copilot, zip, configs, namesMod, stored, skillData] = await Promise.all([
    loadModule<ContractMod>('mcp/contract.ts'),
    loadModule<ClaudePluginMod>('mcp/claude-plugin.ts'),
    loadModule<CopilotPkgMod>('connect/copilot/package.ts'),
    loadModule<ZipMod>('mcp/zip.ts'),
    loadModule<ClientConfigsMod>('mcp/pages/client-configs.ts'),
    loadModule<RoomNamesMod>('worker/room-names.ts'),
    loadModule<StoredNameMod>('worker/stored-name.ts'),
    loadModule<SkillDataMod>('connect/skill/skill-data.generated.ts'),
  ]);

  const token = options.token ?? configs.PLACEHOLDER_TOKEN;
  const referenceId = options.referenceId ?? copilot.CHECK_REFERENCE_ID;
  const names = namesMod.roomNames();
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

  // 1. OpenAI ChatGPT Apps / Codex Desktop ZIP
  const chatgptApp = {
    name: 'org.coloradostartups/legallas',
    title: contract.SERVER_TITLE,
    version: contract.SERVER_VERSION,
    description: 'AI agent for legal work, not a lawyer or law firm. Streamable HTTP MCP and room kits.',
    homepage: `${contract.MCP_ORIGIN}${contract.CONNECT_PATH}`,
    mcp: { transport: 'streamable-http', url: contract.MCP_RESOURCE, tools: [...contract.ALL_TOOL_NAMES] },
  };
  const codexZip = zip.zipStore([
    { name: '.codex/config.toml', data: enc(`${snippet('codex')}\n`) },
    { name: 'chatgpt-app.json', data: jsonBytes(chatgptApp) },
    ...claude.skillEntries(names, 'skills/'),
  ]);
  out.set(`openai-codex/${stored.STORED_NAME}-openai-codex.zip`, codexZip);

  // 2. Claude .claude-plugin ZIP
  out.set(`claude/${claude.CLAUDE_PLUGIN_NAME}`, zip.zipStore(claude.pluginEntries(names)));

  // 3. Microsoft 365 Copilot ZIP
  out.set(`copilot/${copilot.PACKAGE_FILE_NAME}`, copilot.buildPackage(copilot.bundledPackage(), referenceId));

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
    skills: ['skills/legallas'],
  }));
  out.set('opencode/opencode.json', enc(`${snippet('opencode')}\n`));
  putSkillTree('opencode/');

  // 7. Grok Build (ex-Cursor) + skill bundle
  out.set('grok-build/mcp.json', enc(`${snippet('grok-build')}\n`));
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

  void skillData;
  return out;
}

export async function validatePluginBundle(bundle: ReadonlyMap<string, Uint8Array>, serverJsonPath = join(REPO_ROOT, 'server.json')): Promise<string[]> {
  const [contract, claude, copilot, zip, stored, skillData] = await Promise.all([
    loadModule<ContractMod>('mcp/contract.ts'),
    loadModule<ClaudePluginMod>('mcp/claude-plugin.ts'),
    loadModule<CopilotPkgMod>('connect/copilot/package.ts'),
    loadModule<ZipMod>('mcp/zip.ts'),
    loadModule<StoredNameMod>('worker/stored-name.ts'),
    loadModule<SkillDataMod>('connect/skill/skill-data.generated.ts'),
  ]);
  const problems: string[] = [];

  const serverText = readFileSync(serverJsonPath, 'utf8');
  const server = JSON.parse(serverText) as { name?: string; version?: string; description?: string; remotes?: { type?: string; url?: string }[] };
  if (server.name !== 'org.coloradostartups/legallas') problems.push('server.json: invalid registry name');
  if (server.version !== contract.SERVER_VERSION) problems.push('server.json: version mismatch');
  if (!server.description || server.description.length > 100) problems.push('server.json: description missing or > 100 chars');
  if (!server.description?.includes('AI agent for legal work') || !server.description?.includes('not a lawyer or law firm')) {
    problems.push('server.json: description must carry product notice wording');
  }
  if (server.remotes?.[0]?.type !== 'streamable-http' || server.remotes?.[0]?.url !== contract.MCP_RESOURCE) {
    problems.push('server.json: remote streamable-http URL mismatch');
  }

  for (const [path, bytes] of bundle) {
    if (path.endsWith('.json')) {
      try { JSON.parse(dec(bytes)); } catch { problems.push(`${path}: invalid JSON`); }
    }
    if (!path.endsWith('.zip')) {
      const text = dec(bytes);
      if (text.includes('—') || text.includes(' – ')) problems.push(`${path}: contains em or spaced en dash`);
      if (/\blegolas\b/i.test(text)) problems.push(`${path}: forbidden private name`);
    }
  }
  if (serverText.includes('—') || serverText.includes(' – ') || /\blegolas\b/i.test(serverText)) {
    problems.push('server.json: forbidden dash or private name');
  }

  for (const zipPath of [`openai-codex/${stored.STORED_NAME}-openai-codex.zip`, `claude/${claude.CLAUDE_PLUGIN_NAME}`]) {
    const raw = bundle.get(zipPath);
    if (!raw) { problems.push(`${zipPath}: missing`); continue; }
    const entries = new Map(zip.readZipStore(raw).map((e) => [e.name, dec(e.data)]));
    if (entries.get(`skills/${claude.SKILL_NAME}/SKILL.md`) !== skillData.SKILL_FILES['SKILL.md']) {
      problems.push(`${zipPath}: SKILL.md drifted from canonical skill-data`);
    }
  }
  const copilotRaw = bundle.get(`copilot/${copilot.PACKAGE_FILE_NAME}`);
  if (!copilotRaw) problems.push(`copilot/${copilot.PACKAGE_FILE_NAME}: missing`);
  else problems.push(...copilot.zipProblems(copilotRaw).map((p) => `copilot: ${p}`));

  return problems;
}

export function writePluginBundle(bundle: ReadonlyMap<string, Uint8Array>, outDir: string): void {
  for (const [rel, data] of bundle) {
    const path = join(outDir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const bundle = await buildPluginBundle();
  const problems = await validatePluginBundle(bundle);
  if (problems.length > 0) {
    console.error(`Plugin packaging failed:\n- ${problems.join('\n- ')}`);
    return 1;
  }
  if (argv.includes('--check')) {
    console.log(`plugins_ok (${bundle.size} artifacts)`);
    return 0;
  }
  const outIdx = argv.indexOf('--out');
  const outDir = resolve(process.cwd(), outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1]! : join(WEB_DIR, 'dist', 'plugins'));
  writePluginBundle(bundle, outDir);
  console.log(`Wrote ${bundle.size} plugin artifacts to ${outDir}.`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
