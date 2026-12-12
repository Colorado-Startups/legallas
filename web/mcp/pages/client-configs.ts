// SPDX-License-Identifier: Apache-2.0
// Verified MCP client configuration schemas for the 12 desktop and enterprise apps on /connect (#desktop-apps)
// and server-rendered token-injected snippets on /connections (createdTokenPanel). Keeping one source prevents
// drift across /connect, /connections, and the tests (Closes #189: flat Zed context_servers without settings).
import { GEMINI_ENTERPRISE_CALLBACK, MCP_ORIGIN, MCP_RESOURCE, SCOPE_READ, SERVER_NAME } from '../contract.ts';
import { instanceName } from '../../worker/room-settings.ts';
import { escapeHtml } from './html.ts';

export const PLACEHOLDER_TOKEN = 'lgl_YOUR_TOKEN';

export type DesktopAppId =
  | 'devin'
  | 'claude-desktop'
  | 'copilot-cli'
  | 'antigravity'
  | 'opencode'
  | 'zed'
  | 'goose'
  | 'codex'
  | 'grok-build'
  | 'lmstudio'
  | 'anythingllm'
  | 'enterprise-admin';

export interface DesktopAppConfig {
  id: DesktopAppId;
  name: string;
  auth: string;
  configPath: string;
  format: 'json' | 'yaml' | 'toml' | 'oauth';
  /** True when the app accepts a personal bearer token (lgl_...) in a local config file. */
  usesToken: boolean;
  /** Keywords matched against created.clientName on /connections to auto-expand the user's chosen app. */
  matchTerms: readonly string[];
  notes: string;
  cliCommand?: string;
  links?: readonly { href: string; label: string }[];
  renderSnippet: (token: string) => string;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

export const DESKTOP_APPS: readonly DesktopAppConfig[] = [
  {
    id: 'devin',
    name: 'Devin Desktop',
    auth: 'Bearer token',
    configPath: '~/.config/devin/mcp_config.json or %APPDATA%\\devin\\mcp_config.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['devin'],
    notes: 'Streamable HTTP transport ("transport": "http") under mcpServers.',
    renderSnippet: (token) =>
      json({
        mcpServers: {
          [SERVER_NAME]: {
            url: MCP_RESOURCE,
            transport: 'http',
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
  },
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    auth: 'Custom Connector UI or Bearer token',
    configPath: '~/Library/Application Support/Claude/claude_desktop_config.json or %APPDATA%\\Claude\\claude_desktop_config.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['claude'],
    notes: 'Prefer Settings > Connectors > Add custom connector with the room URL, or bridge a personal token via npx -y mcp-remote.',
    links: [{ href: '#claude', label: 'Claude OAuth steps' }],
    renderSnippet: (token) =>
      json({
        mcpServers: {
          [SERVER_NAME]: {
            command: 'npx',
            args: ['-y', 'mcp-remote', MCP_RESOURCE, '--header', `Authorization: Bearer ${token}`],
          },
        },
      }),
  },
  {
    id: 'copilot-cli',
    name: 'GitHub / VS Code Copilot',
    auth: 'Bearer token',
    configPath: '~/.copilot/mcp-config.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['copilot', 'github', 'vscode', 'vs code'],
    notes: 'Uses mcpServers.<name>.{type: "http", url, headers} for Copilot CLI and desktop integrations.',
    renderSnippet: (token) =>
      json({
        mcpServers: {
          [SERVER_NAME]: {
            type: 'http',
            url: MCP_RESOURCE,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
  },
  {
    id: 'antigravity',
    name: 'Antigravity Desktop',
    auth: 'Bearer token or CLI',
    configPath: '~/.gemini/config/mcp_config.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['antigravity', 'agy'],
    notes: 'Uses mcpServers.<name>.{url, headers}. Legacy ~/.gemini/antigravity/mcp_config.json builds also accept "serverUrl".',
    cliCommand: `agy mcp add --type http ${SERVER_NAME} ${MCP_RESOURCE}`,
    renderSnippet: (token) =>
      json({
        mcpServers: {
          [SERVER_NAME]: {
            url: MCP_RESOURCE,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
  },
  {
    id: 'opencode',
    name: 'OpenCode Desktop',
    auth: 'Bearer token or OAuth',
    configPath: '~/.config/opencode/opencode.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['opencode', 'open-weight', 'ollama'],
    notes: 'Remote MCP block with enabled: true. Pair with open-weight or zero-retention models.',
    links: [{ href: '#open-weight', label: 'OpenCode ZDR guide' }],
    renderSnippet: (token) =>
      json({
        mcp: {
          [SERVER_NAME]: {
            type: 'remote',
            url: MCP_RESOURCE,
            enabled: true,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
  },
  {
    id: 'zed',
    name: 'Zed Desktop',
    auth: 'Bearer token',
    configPath: '~/.config/zed/settings.json or %APPDATA%\\Zed\\settings.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['zed'],
    notes: 'Flat context_servers.<name>.{url, headers} entry with no settings wrapper.',
    renderSnippet: (token) =>
      json({
        context_servers: {
          [SERVER_NAME]: {
            url: MCP_RESOURCE,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
  },
  {
    id: 'goose',
    name: 'Goose Desktop',
    auth: 'Bearer token',
    configPath: '~/.config/goose/config.yaml or %APPDATA%\\Block\\goose\\config\\config.yaml',
    format: 'yaml',
    usesToken: true,
    matchTerms: ['goose'],
    notes: 'YAML extension entry under extensions.<name> with type: streamable_http and uri.',
    renderSnippet: (token) =>
      [
        'extensions:',
        `  ${SERVER_NAME}:`,
        '    enabled: true',
        `    name: ${instanceName}`,
        '    type: streamable_http',
        `    uri: ${MCP_RESOURCE}`,
        '    headers:',
        `      Authorization: ${JSON.stringify(`Bearer ${token}`)}`,
      ].join('\n'),
  },
  {
    id: 'codex',
    name: 'ChatGPT / Codex Desktop',
    auth: 'Streamable HTTP OAuth or Bearer token',
    configPath: '~/.codex/config.toml or ChatGPT Apps Settings',
    format: 'toml',
    usesToken: true,
    matchTerms: ['codex', 'chatgpt', 'openai'],
    notes: 'TOML [mcp_servers.<name>] with http_headers for Codex, or ChatGPT Apps Streamable HTTP with SKILL.md.',
    cliCommand: `codex mcp add ${SERVER_NAME} --url ${MCP_RESOURCE}`,
    renderSnippet: (token) =>
      [
        `[mcp_servers.${SERVER_NAME}]`,
        `url = ${JSON.stringify(MCP_RESOURCE)}`,
        `http_headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`,
      ].join('\n'),
  },
  {
    id: 'grok-build',
    name: 'Grok Build (ex-Cursor)',
    auth: 'Bearer token, TOML, or CLI',
    configPath: '~/.grok/config.toml (fallback: ~/.cursor/mcp.json)',
    format: 'toml',
    usesToken: true,
    matchTerms: ['grok', 'cursor', 'xai'],
    notes: 'TOML [mcp_servers.<name>] in ~/.grok/config.toml (or JSON mcpServers in ~/.cursor/mcp.json).',
    cliCommand: `grok mcp add --transport http --header "Authorization: Bearer ${PLACEHOLDER_TOKEN}" ${SERVER_NAME} ${MCP_RESOURCE}`,
    renderSnippet: (token) =>
      [
        `[mcp_servers.${SERVER_NAME}]`,
        `url = ${JSON.stringify(MCP_RESOURCE)}`,
        `http_headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`,
      ].join('\n'),
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    auth: 'Bearer token',
    configPath: '~/.lmstudio/mcp.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['lmstudio', 'lm studio'],
    notes: 'Streamable HTTP mcpServers.<name>.{url, headers}; pair with local open-weight models.',
    renderSnippet: (token) =>
      json({
        mcpServers: {
          [SERVER_NAME]: {
            url: MCP_RESOURCE,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
  },
  {
    id: 'anythingllm',
    name: 'AnythingLLM',
    auth: 'Bearer token',
    configPath: 'anythingllm_mcp_servers.json',
    format: 'json',
    usesToken: true,
    matchTerms: ['anythingllm', 'anything'],
    notes: 'Streamable HTTP entry under mcpServers.<name>.{type: "streamable", url, headers}.',
    renderSnippet: (token) =>
      json({
        mcpServers: {
          [SERVER_NAME]: {
            type: 'streamable',
            url: MCP_RESOURCE,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
  },
  {
    id: 'enterprise-admin',
    name: 'Gemini Enterprise & Harvey',
    auth: `Streamable HTTP OAuth 2.1 (${SCOPE_READ})`,
    configPath: 'Admin Console (no local config file)',
    format: 'oauth',
    usesToken: false,
    matchTerms: ['gemini', 'harvey'],
    notes: 'Added once in the admin console with Streamable HTTP OAuth 2.1; members then sign in with their room email.',
    links: [
      { href: '#gemini', label: 'Gemini Enterprise steps' },
      { href: '#harvey', label: 'Harvey steps' },
    ],
    renderSnippet: () =>
      [
        'Transport: Streamable HTTP',
        `URL: ${MCP_RESOURCE}`,
        'Authentication: OAuth 2.1',
        `Scope: ${SCOPE_READ}`,
        `Gemini Authorize URL: ${MCP_ORIGIN}/authorize`,
        `Gemini Token URL: ${MCP_ORIGIN}/token`,
        `Gemini Callback: ${GEMINI_ENTERPRISE_CALLBACK}`,
        'Harvey: Org Settings > Connectors > Bring Your Own MCP',
      ].join('\n'),
  },
];

function configNotes(app: DesktopAppConfig): string {
  const cli = app.cliCommand ? `<p class="cx-note">CLI: <code class="cx-copy">${escapeHtml(app.cliCommand)}</code></p>` : '';
  const links = app.links?.length
    ? `<p class="cx-note">${app.links.map((l) => `<a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a>`).join(' &middot; ')}</p>`
    : '';
  return `<p class="cx-note">${escapeHtml(app.notes)}</p>${cli}${links}`;
}

/** The 12-app Desktop AI Hub section on /connect. Uses .cx-desktop-card and data-desktop-ai (never .cx-card or data-ai). */
export function renderDesktopHubSection(): string {
  const cards = DESKTOP_APPS.map((app) => {
    const snippet = `<pre class="cx-pre"><code>${escapeHtml(app.renderSnippet(PLACEHOLDER_TOKEN))}</code></pre>`;
    return `<li class="cx-desktop-card" data-desktop-ai="${escapeHtml(app.id)}">` +
      `<h3 class="cx-desktop-name">${escapeHtml(app.name)}</h3>` +
      `<p class="cx-desktop-meta">${escapeHtml(app.auth)}</p>` +
      `<p class="cx-desktop-path"><code class="cx-copy">${escapeHtml(app.configPath)}</code></p>` +
      `${snippet}` +
      `${configNotes(app)}` +
      '</li>';
  }).join('\n');
  return `<section class="cx-tool prose" id="desktop-apps" aria-labelledby="desktop-apps-title">\n` +
    '<h2 id="desktop-apps-title">Desktop AI Hub</h2>\n' +
    '<p class="cx-who">Twelve desktop and admin setups for the room. Replace <code>lgl_YOUR_TOKEN</code> with a personal token from <a href="/connections">Your AI connections</a>, or use OAuth 2.1 where listed.</p>\n' +
    `<ul class="cx-desktop-cards" aria-label="Desktop and admin AI apps">\n${cards}\n</ul>\n` +
    '</section>';
}

/** Compact config list inside #open-weight-wizard on /connect, sharing the exact same schemas. */
export function renderWizardClientConfigs(): string {
  const wanted: readonly DesktopAppId[] = ['antigravity', 'opencode', 'zed', 'goose'];
  return wanted
    .map((id) => DESKTOP_APPS.find((app) => app.id === id)!)
    .map((app) =>
      `<p><strong>${escapeHtml(app.name)}</strong> (<code>${escapeHtml(app.configPath)}</code>):</p>\n` +
      `<pre class="cx-pre"><code>${escapeHtml(app.renderSnippet(PLACEHOLDER_TOKEN))}</code></pre>`)
    .join('\n');
}

function matchesClientName(app: DesktopAppConfig, clientName: string): boolean {
  const lower = clientName.toLowerCase();
  return app.matchTerms.some((term) => lower.includes(term));
}

/**
 * Server-rendered token-injected config blocks shown once in /connections createdTokenPanel.
 * Uses <details> blocks (never <table>, to keep pages.test.ts clean) and escapes all output.
 */
export function renderPersonalTokenConfigs(token: string, clientName = ''): string {
  const tokenApps = DESKTOP_APPS.filter((app) => app.usesToken);
  const anyMatch = tokenApps.some((app) => matchesClientName(app, clientName));
  const sorted = [...tokenApps].sort((a, b) => Number(matchesClientName(b, clientName)) - Number(matchesClientName(a, clientName)));
  const items = sorted
    .map((app, index) => {
      const open = matchesClientName(app, clientName) || (!anyMatch && index === 0) ? ' open' : '';
      const cli = app.cliCommand ? `<p class="dest__note">CLI: <code>${escapeHtml(app.cliCommand)}</code></p>` : '';
      return `<details class="secret__app" data-desktop-ai="${escapeHtml(app.id)}"${open}>` +
        `<summary>${escapeHtml(app.name)} (${escapeHtml(app.configPath)})</summary>` +
        `<div><pre><code>${escapeHtml(app.renderSnippet(token))}</code></pre>` +
        `<p class="dest__note">${escapeHtml(app.notes)}</p>${cli}</div>` +
        '</details>';
    })
    .join('');
  return `<div class="secret__apps"><p class="label">Ready-to-paste client configs</p>${items}` +
    `<p class="dest__note">Using Gemini Enterprise or Harvey? Configure Streamable HTTP OAuth 2.1 (<span class="u-mono">${escapeHtml(SCOPE_READ)}</span>) on <a href="/connect#desktop-apps">Desktop AI Hub</a>.</p></div>`;
}
