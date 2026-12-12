// SPDX-License-Identifier: Apache-2.0
// Zero-dependency unit tests for the 12-app Desktop AI Hub (#desktop-apps on /connect),
// server-side token-injected config blocks (createdTokenPanel on /connections), and the
// verified schemas across client-configs.ts, connect.ts, and web/connect/*.md (Closes #189).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GEMINI_ENTERPRISE_CALLBACK, MCP_ORIGIN, MCP_RESOURCE, SCOPE_READ, SERVER_NAME } from '../contract.ts';
import { DESKTOP_APPS, renderPersonalTokenConfigs } from './client-configs.ts';
import { PANEL_ORDER, renderConnectPage } from './connect.ts';

const CONNECT_DIR = join(import.meta.dirname, '..', '..', 'connect');
const TOKEN = 'lgl_test_token_1234567890';

test('DESKTOP_APPS defines all 12 desktop and admin apps with verified schemas', () => {
  assert.deepEqual(
    DESKTOP_APPS.map((a) => a.id),
    [
      'devin',
      'claude-desktop',
      'copilot-cli',
      'antigravity',
      'opencode',
      'zed',
      'goose',
      'codex',
      'grok-build',
      'lmstudio',
      'anythingllm',
      'enterprise-admin',
    ],
  );

  const byId = Object.fromEntries(DESKTOP_APPS.map((a) => [a.id, a]));

  const devin = JSON.parse(byId.devin!.renderSnippet(TOKEN));
  assert.deepEqual(devin.mcpServers[SERVER_NAME], {
    url: MCP_RESOURCE,
    transport: 'http',
    headers: { Authorization: `Bearer ${TOKEN}` },
  });

  const claudeDesktop = JSON.parse(byId['claude-desktop']!.renderSnippet(TOKEN));
  assert.deepEqual(claudeDesktop.mcpServers[SERVER_NAME], {
    command: 'npx',
    args: ['-y', 'mcp-remote', MCP_RESOURCE, '--header', `Authorization: Bearer ${TOKEN}`],
  });

  const copilot = JSON.parse(byId['copilot-cli']!.renderSnippet(TOKEN));
  assert.equal(byId['copilot-cli']!.configPath, '~/.copilot/mcp-config.json');
  assert.deepEqual(copilot.mcpServers[SERVER_NAME], {
    type: 'http',
    url: MCP_RESOURCE,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });

  const antigravity = JSON.parse(byId.antigravity!.renderSnippet(TOKEN));
  assert.equal(byId.antigravity!.configPath, '~/.gemini/config/mcp_config.json');
  assert.deepEqual(antigravity.mcpServers[SERVER_NAME], {
    url: MCP_RESOURCE,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.ok(byId.antigravity!.notes.includes('"serverUrl"'));
  assert.equal(byId.antigravity!.cliCommand, `agy mcp add --type http ${SERVER_NAME} ${MCP_RESOURCE}`);

  const opencode = JSON.parse(byId.opencode!.renderSnippet(TOKEN));
  assert.equal(byId.opencode!.configPath, '~/.config/opencode/opencode.json');
  assert.deepEqual(opencode.mcp[SERVER_NAME], {
    type: 'remote',
    url: MCP_RESOURCE,
    enabled: true,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });

  // Closes #189: Zed context_servers.<name> must be flat, with no "settings" wrapper.
  const zed = JSON.parse(byId.zed!.renderSnippet(TOKEN));
  assert.deepEqual(zed.context_servers[SERVER_NAME], {
    url: MCP_RESOURCE,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(zed.context_servers[SERVER_NAME].settings, undefined);

  const goose = byId.goose!.renderSnippet(TOKEN);
  assert.match(goose, /^extensions:\n {2}legallas:\n {4}enabled: true\n/);
  assert.match(goose, /type: streamable_http/);
  assert.ok(goose.includes(`uri: ${MCP_RESOURCE}`));
  assert.ok(goose.includes(`Authorization: "Bearer ${TOKEN}"`));

  const codex = byId.codex!.renderSnippet(TOKEN);
  assert.equal(byId.codex!.format, 'toml');
  assert.equal(byId.codex!.configPath, '~/.codex/config.toml or ChatGPT Apps Settings');
  assert.match(codex, /^\[mcp_servers\.legallas\]\n/);
  assert.ok(codex.includes(`url = "${MCP_RESOURCE}"`));
  assert.ok(codex.includes(`http_headers = { Authorization = "Bearer ${TOKEN}" }`));
  assert.equal(byId.codex!.cliCommand, `codex mcp add ${SERVER_NAME} --url ${MCP_RESOURCE}`);

  const grokBuild = byId['grok-build']!.renderSnippet(TOKEN);
  assert.equal(byId['grok-build']!.format, 'toml');
  assert.equal(byId['grok-build']!.configPath, '~/.grok/config.toml (fallback: ~/.cursor/mcp.json)');
  assert.match(grokBuild, /^\[mcp_servers\.legallas\]\n/);
  assert.ok(grokBuild.includes(`url = "${MCP_RESOURCE}"`));
  assert.ok(grokBuild.includes(`headers = { Authorization = "Bearer ${TOKEN}" }`));
  assert.ok(!grokBuild.includes('http_headers'));
  assert.equal(byId['grok-build']!.cliCommand, `grok mcp add --transport http --header "Authorization: Bearer lgl_YOUR_TOKEN" ${SERVER_NAME} ${MCP_RESOURCE}`);

  const lmstudio = JSON.parse(byId.lmstudio!.renderSnippet(TOKEN));
  assert.equal(byId.lmstudio!.configPath, '~/.lmstudio/mcp.json');
  assert.deepEqual(lmstudio.mcpServers[SERVER_NAME], {
    url: MCP_RESOURCE,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });

  const anythingllm = JSON.parse(byId.anythingllm!.renderSnippet(TOKEN));
  assert.equal(byId.anythingllm!.configPath, 'anythingllm_mcp_servers.json');
  assert.deepEqual(anythingllm.mcpServers[SERVER_NAME], {
    type: 'streamable',
    url: MCP_RESOURCE,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });

  const admin = byId['enterprise-admin']!.renderSnippet(TOKEN);
  assert.ok(admin.includes('Streamable HTTP'));
  assert.ok(admin.includes('OAuth 2.1'));
  assert.ok(admin.includes(`Scope: ${SCOPE_READ}`));
  assert.ok(admin.includes(`${MCP_ORIGIN}/authorize`));
  assert.ok(admin.includes(`${MCP_ORIGIN}/token`));
  assert.ok(admin.includes(GEMINI_ENTERPRISE_CALLBACK));
});

test('/connect preserves the 5-card .cx-card[data-ai] panel and adds the 12-app #desktop-apps hub with zero scripts', () => {
  const html = renderConnectPage();
  const panelCards = [...html.matchAll(/<li class="cx-card[^"]*" data-ai="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(panelCards, PANEL_ORDER.counsel);

  const desktopCards = [...html.matchAll(/<li class="cx-desktop-card" data-desktop-ai="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(desktopCards, DESKTOP_APPS.map((a) => a.id));

  assert.equal(html.split('id="desktop-apps"').length - 1, 1);
  assert.ok(!/<script/i.test(html), 'zero client JS');
  assert.ok(!/style=/.test(html), 'strict CSP: no style=');
  assert.ok(!/\bon[a-z]+=/i.test(html), 'strict CSP: no inline event handlers');
  assert.ok(!html.includes('—') && !html.includes(' – '), 'no em dashes or spaced en dashes');
  assert.ok(!html.replace('<!doctype html>', '').includes('!'), 'no exclamation marks');
  assert.ok(!html.includes('"settings":{"url"'), 'Closes #189: no Zed settings wrapper anywhere on /connect');
});

test('renderPersonalTokenConfigs injects the minted token, auto-expands matching app, and escapes HTML', () => {
  const zedHtml = renderPersonalTokenConfigs(TOKEN, 'Zed Desktop');
  assert.ok(zedHtml.includes('<details class="secret__app" data-desktop-ai="zed" open>'));
  assert.ok(zedHtml.includes(TOKEN));
  assert.ok(!zedHtml.includes('<table'));
  assert.ok(!zedHtml.includes('Revoke'));
  assert.ok(!zedHtml.includes('—') && !zedHtml.includes(' – '));
  assert.ok(!zedHtml.includes('!'));
  assert.ok(!zedHtml.includes('"settings"'));

  const evilToken = 'lgl_<script>alert(1)</script>"\'&';
  const escaped = renderPersonalTokenConfigs(evilToken, '<script>evil</script>');
  assert.ok(!escaped.includes('<script>'));
  assert.ok(escaped.includes('&lt;script&gt;'));
});

test('connect/desktop-apps.md and connect/open-weight.md carry the flat Zed schema and Antigravity config', () => {
  const desktopMd = readFileSync(join(CONNECT_DIR, 'desktop-apps.md'), 'utf8');
  const openWeightMd = readFileSync(join(CONNECT_DIR, 'open-weight.md'), 'utf8');
  for (const [name, md] of [['desktop-apps.md', desktopMd], ['open-weight.md', openWeightMd]] as const) {
    assert.ok(!md.includes('—') && !md.includes(' – '), `${name}: no em or spaced en dashes`);
    assert.ok(!md.includes('"settings": {'), `${name}: no Zed settings wrapper (#189)`);
    assert.ok(md.includes('~/.gemini/config/mcp_config.json'), `${name}: Antigravity path`);
    assert.ok(md.includes('agy mcp add --type http legallas'), `${name}: Antigravity CLI command`);
    assert.ok(md.includes('"serverUrl"'), `${name}: legacy serverUrl note`);
    assert.ok(md.includes('"enabled": true'), `${name}: OpenCode enabled: true`);
  }
  for (const needle of [
    '~/.config/devin/mcp_config.json',
    'claude_desktop_config.json',
    '~/.copilot/mcp-config.json',
    '~/.config/zed/settings.json',
    '~/.config/goose/config.yaml',
    '~/.codex/config.toml',
    '~/.grok/config.toml',
    '~/.cursor/mcp.json',
    'grok mcp add --transport http --header',
    '~/.lmstudio/mcp.json',
    'anythingllm_mcp_servers.json',
    'streamable_http',
    'OAuth 2.1',
    'case.read',
  ]) {
    assert.ok(desktopMd.includes(needle), `desktop-apps.md: ${needle}`);
  }
});
