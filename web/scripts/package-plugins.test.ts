// SPDX-License-Identifier: Apache-2.0
// Zero-dependency tests for the unified multi-surface plugin packager and root server.json registry manifest.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadModule } from './load-module.ts';
import { buildPluginBundle, validatePluginBundle, writePluginBundle } from './package-plugins.ts';

const WEB_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(WEB_DIR, '..');

test('buildPluginBundle({ check: true }) emits all native manifests and ZIPs from canonical skill and MCP contract', async () => {
  const bundle = await buildPluginBundle({ check: true });
  const problems = await validatePluginBundle(bundle, join(REPO_ROOT, 'server.json'), { requireCopilot: true });
  assert.deepEqual(problems, []);

  for (const key of [
    'openai-codex/legallas-openai-codex.zip',
    'claude/legallas-claude-plugin.zip',
    'copilot/legallas-copilot-agent.zip',
    'antigravity/plugin.json',
    'antigravity/mcp_config.json',
    'antigravity/rules/AGENTS.md',
    'antigravity/skills/legallas/SKILL.md',
    'devin/mcp_config.json',
    'devin/skills/legallas/SKILL.md',
    'opencode/package.json',
    'opencode/opencode.json',
    'opencode/skills/legallas/SKILL.md',
    'grok-build/config.toml',
    'grok-build/skills/legallas/SKILL.md',
    'lmstudio/mcp.json',
    'anythingllm/anythingllm_mcp_servers.json',
    'goose/config.yaml',
    'zed/extension.toml',
    'zed/settings.json',
    'claude-desktop/claude_desktop_config.json',
    'copilot-cli/mcp-config.json',
    'enterprise-admin/oauth.txt',
  ]) {
    assert.ok(bundle.has(key), `missing artifact: ${key}`);
  }

  const zipMod = await loadModule<{ readZipStore(z: Uint8Array): { name: string; data: Uint8Array }[] }>('mcp/zip.ts');
  const codexEntries = new Map(zipMod.readZipStore(bundle.get('openai-codex/legallas-openai-codex.zip')!).map((e) => [e.name, new TextDecoder().decode(e.data)]));
  const rootPlugin = JSON.parse(codexEntries.get('plugin.json')!) as Record<string, unknown>;
  assert.equal(rootPlugin.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal('mcpServers' in rootPlugin, false, 'portable plugin.json omits mcpServers');
  assert.equal('skills' in rootPlugin, false, 'portable plugin.json omits skills');

  const rootMcp = JSON.parse(codexEntries.get('mcp.json')!) as { $schema: string; mcpServers: Record<string, { type: string; url: string }> };
  assert.equal(rootMcp.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.deepEqual(rootMcp.mcpServers.legallas, { type: 'streamable-http', url: 'https://mcp.room.example.com/mcp' });

  const dotPlugin = JSON.parse(codexEntries.get('.codex-plugin/plugin.json')!) as { mcpConfig: string; skills: string };
  assert.equal(dotPlugin.mcpConfig, '.mcp.json');
  assert.equal(dotPlugin.skills, 'skills/legallas');
  assert.deepEqual(JSON.parse(codexEntries.get('.mcp.json')!), { mcpServers: { legallas: { type: 'http', url: 'https://mcp.room.example.com/mcp' } } });
  assert.match(codexEntries.get('.codex/config.toml')!, /^\[mcp_servers\.legallas\]/);

  const appJson = JSON.parse(codexEntries.get('chatgpt-app.json')!) as { mcp: { tools: string[]; url: string } };
  assert.equal(appJson.mcp.tools.length, 14);
  assert.equal(appJson.mcp.url, 'https://mcp.room.example.com/mcp');

  const antigravity = JSON.parse(new TextDecoder().decode(bundle.get('antigravity/plugin.json')!)) as Record<string, string>;
  assert.equal(antigravity.skills, 'skills/');
  assert.equal(antigravity.rules, 'rules/AGENTS.md');
  assert.equal(antigravity.mcpConfig, 'mcp_config.json');

  const grokToml = new TextDecoder().decode(bundle.get('grok-build/config.toml')!);
  assert.match(grokToml, /^\[mcp_servers\.legallas\]/);
  assert.ok(grokToml.includes('headers = { Authorization = '));

  const zedToml = new TextDecoder().decode(bundle.get('zed/extension.toml')!);
  assert.match(zedToml, /^id = "legallas"/);
  assert.match(zedToml, /\[context_servers\.legallas\]/);

  const serverJson = JSON.parse(readFileSync(join(REPO_ROOT, 'server.json'), 'utf8')) as {
    name: string;
    websiteUrl: string;
    repository: { url: string };
    remotes: { url: string; variables: { mcp_host: { isRequired: boolean } } }[];
  };
  assert.equal(serverJson.name, 'org.coloradostartups/legallas');
  assert.equal(serverJson.remotes[0]!.url, 'https://{mcp_host}/mcp');
  assert.equal(serverJson.remotes[0]!.variables.mcp_host.isRequired, true);
  assert.equal(new URL(serverJson.websiteUrl).hostname, 'github.com');
  assert.equal(new URL(serverJson.repository.url).hostname, 'github.com');
});

test('export without referenceId omits Copilot ZIP rather than embedding CHECK_REFERENCE_ID', async () => {
  const bundle = await buildPluginBundle();
  assert.equal(bundle.has('copilot/legallas-copilot-agent.zip'), false);
  assert.deepEqual(await validatePluginBundle(bundle, join(REPO_ROOT, 'server.json')), []);
});

test('CLI export propagates --mcp-host, --tool-prefix, and --reference-id end to end and rejects placeholder hosts without --template', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'legallas-plugins-'));
  try {
    assert.throws(
      () => execFileSync(process.execPath, ['scripts/package-plugins.ts', '--out', dir], { cwd: WEB_DIR, stdio: 'pipe' }),
      /non-placeholder|Pass a real --mcp-host/,
    );
    assert.throws(
      () => execFileSync(process.execPath, ['scripts/package-plugins.ts', '--out', dir, '--mcp-host', 'mcp.room.example.com'], { cwd: WEB_DIR, stdio: 'pipe' }),
      /non-placeholder|Pass a real --mcp-host/,
    );

    execFileSync(process.execPath, ['scripts/package-plugins.ts', '--out', dir, '--template'], { cwd: WEB_DIR });
    execFileSync(
      process.execPath,
      ['scripts/package-plugins.ts', '--out', dir, '--mcp-host', 'mcp.acme.test', '--tool-prefix', 'acme_', '--reference-id', 'ref-acme-123'],
      { cwd: WEB_DIR },
    );

    const zipMod = await loadModule<{ readZipStore(z: Uint8Array): { name: string; data: Uint8Array }[] }>('mcp/zip.ts');
    const claudeEntries = new Map(zipMod.readZipStore(readFileSync(join(dir, 'claude', 'legallas-claude-plugin.zip'))).map((e) => [e.name, new TextDecoder().decode(e.data)]));
    assert.deepEqual(JSON.parse(claudeEntries.get('.mcp.json')!), { mcpServers: { legallas: { type: 'http', url: 'https://mcp.acme.test/mcp' } } });
    assert.ok(claudeEntries.get('skills/legallas/references/board.md')!.includes('acme_case_overview'), 'Claude skill references keep custom prefix');
    assert.doesNotMatch(claudeEntries.get('skills/legallas/references/board.md')!, /legallas_[a-z]/);

    const codexEntries = new Map(zipMod.readZipStore(readFileSync(join(dir, 'openai-codex', 'legallas-openai-codex.zip'))).map((e) => [e.name, new TextDecoder().decode(e.data)]));
    const rootMcp = JSON.parse(codexEntries.get('mcp.json')!) as { mcpServers: { legallas: { url: string } } };
    assert.equal(rootMcp.mcpServers.legallas.url, 'https://mcp.acme.test/mcp');
    const appJson = JSON.parse(codexEntries.get('chatgpt-app.json')!) as { mcp: { tools: string[] } };
    assert.ok(appJson.mcp.tools.every((t) => t.startsWith('acme_')), 'ChatGPT tool list carries custom prefix');

    const copilotEntries = new Map(zipMod.readZipStore(readFileSync(join(dir, 'copilot', 'legallas-copilot-agent.zip'))).map((e) => [e.name, new TextDecoder().decode(e.data)]));
    const copilotTools = JSON.parse(copilotEntries.get('mcp-tools.json')!) as { tools: { name: string }[] };
    assert.ok(copilotTools.tools.every((t) => t.name.startsWith('acme_')), 'Copilot mcp-tools.json carries custom prefix');
    const aiPlugin = JSON.parse(copilotEntries.get('ai-plugin.json')!) as { functions: { name: string }[]; runtimes: { spec: { url: string } }[] };
    assert.ok(aiPlugin.functions.every((f) => f.name.startsWith('acme_')), 'Copilot ai-plugin.json carries custom prefix');
    assert.equal(aiPlugin.runtimes[0]!.spec.url, 'https://mcp.acme.test/mcp');

    const grokToml = readFileSync(join(dir, 'grok-build', 'config.toml'), 'utf8');
    assert.ok(grokToml.includes('url = "https://mcp.acme.test/mcp"'));

    // Malformed --tool-prefix (missing trailing underscore) falls back consistently to legallas_* across all outputs.
    execFileSync(
      process.execPath,
      ['scripts/package-plugins.ts', '--out', dir, '--mcp-host', 'mcp.acme.test', '--tool-prefix', 'acme', '--reference-id', 'ref-acme-123'],
      { cwd: WEB_DIR },
    );
    const fallbackCopilot = new Map(zipMod.readZipStore(readFileSync(join(dir, 'copilot', 'legallas-copilot-agent.zip'))).map((e) => [e.name, new TextDecoder().decode(e.data)]));
    const fallbackTools = JSON.parse(fallbackCopilot.get('mcp-tools.json')!) as { tools: { name: string }[] };
    assert.ok(fallbackTools.tools.every((t) => t.name.startsWith('legallas_')), 'malformed prefix falls back to legallas_');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writePluginBundle writes the entire artifact tree cleanly to disk', async () => {
  const bundle = await buildPluginBundle();
  const dir = mkdtempSync(join(tmpdir(), 'legallas-plugins-'));
  try {
    writePluginBundle(bundle, dir);
    const antigravity = JSON.parse(readFileSync(join(dir, 'antigravity', 'plugin.json'), 'utf8')) as { name: string };
    assert.equal(antigravity.name, 'legallas');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
