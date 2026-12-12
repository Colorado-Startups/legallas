// SPDX-License-Identifier: Apache-2.0
// Zero-dependency tests for the unified multi-surface plugin packager and root server.json registry manifest.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadModule } from './load-module.ts';
import { buildPluginBundle, validatePluginBundle, writePluginBundle } from './package-plugins.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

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
  const rootPlugin = JSON.parse(codexEntries.get('plugin.json')!) as { $schema: string; mcpServers: Record<string, unknown>; skills: string[] };
  assert.equal(rootPlugin.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.ok(rootPlugin.mcpServers.legallas);
  assert.deepEqual(rootPlugin.skills, ['skills/legallas']);
  const rootMcp = JSON.parse(codexEntries.get('mcp.json')!) as { mcpServers: Record<string, { url: string }> };
  assert.equal(rootMcp.mcpServers.legallas!.url, 'https://mcp.room.example.com/mcp');
  const dotPlugin = JSON.parse(codexEntries.get('.codex-plugin/plugin.json')!) as { mcpConfig: string; skills: string };
  assert.equal(dotPlugin.mcpConfig, '.mcp.json');
  assert.equal(dotPlugin.skills, 'skills/legallas');
  assert.ok(codexEntries.has('.mcp.json'));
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

  const zedToml = new TextDecoder().decode(bundle.get('zed/extension.toml')!);
  assert.match(zedToml, /^id = "legallas"/);
  assert.match(zedToml, /\[context_servers\.legallas\]/);

  const serverText = readFileSync(join(REPO_ROOT, 'server.json'), 'utf8');
  assert.ok(!serverText.includes('example.com'), 'server.json has no example.com literal');
  const serverJson = JSON.parse(serverText) as { name: string; remotes: { url: string; variables: { mcp_host: { isRequired: boolean } } }[] };
  assert.equal(serverJson.name, 'org.coloradostartups/legallas');
  assert.equal(serverJson.remotes[0]!.url, 'https://{mcp_host}/mcp');
  assert.equal(serverJson.remotes[0]!.variables.mcp_host.isRequired, true);
});

test('export without referenceId omits Copilot ZIP rather than embedding CHECK_REFERENCE_ID', async () => {
  const bundle = await buildPluginBundle();
  assert.equal(bundle.has('copilot/legallas-copilot-agent.zip'), false);
  assert.deepEqual(await validatePluginBundle(bundle, join(REPO_ROOT, 'server.json')), []);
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
