// SPDX-License-Identifier: Apache-2.0
// Verified MCP client configuration schemas derived from @colorado-startups/character-kit/registry
// for the 12 desktop and enterprise apps on /connect (#desktop-apps) and /connections (createdTokenPanel).
import { AI_CLIENTS, type AiClientEntry } from '@colorado-startups/character-kit/registry';
import { GEMINI_ENTERPRISE_CALLBACK, MCP_ORIGIN, MCP_RESOURCE, SCOPE_READ, SERVER_NAME } from '../contract.ts';
import { instanceName } from '../../worker/room-settings.ts';
import { escapeHtml } from './html.ts';

export const PLACEHOLDER_TOKEN = 'lgl_YOUR_TOKEN';

export type DesktopAppId = string;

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

interface AppOverride {
  readonly id?: string;
  readonly name?: string;
  readonly auth?: string;
  readonly configPath?: string;
  readonly format?: 'json' | 'yaml' | 'toml' | 'oauth';
  readonly matchTerms?: readonly string[];
  readonly notes: string;
  readonly cliCommand?: string;
  readonly links?: readonly { href: string; label: string }[];
  readonly renderSnippet: (token: string) => string;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);
const stdJson = (token: string, extra: Record<string, unknown> = {}) =>
  json({ mcpServers: { [SERVER_NAME]: { url: MCP_RESOURCE, ...extra, headers: { Authorization: `Bearer ${token}` } } } });
const stdJsonPre = (before: Record<string, unknown>, token: string) =>
  json({ mcpServers: { [SERVER_NAME]: { ...before, url: MCP_RESOURCE, headers: { Authorization: `Bearer ${token}` } } } });
const tomlSnippet = (headerKey: 'http_headers' | 'headers', token: string) =>
  [
    `[mcp_servers.${SERVER_NAME}]`,
    `url = ${JSON.stringify(MCP_RESOURCE)}`,
    `${headerKey} = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`,
  ].join('\n');

const cliFromTemplate = (kit: AiClientEntry): string | undefined =>
  kit.remoteCliTemplate
    ?.replaceAll('{slug}', SERVER_NAME)
    .replaceAll('{url}', MCP_RESOURCE);

function buildAppFromKit(kit: AiClientEntry): DesktopAppConfig | null {
  if (kit.aliases.includes('ollmcp') || kit.configFormat === 'portal' || kit.docUrl.includes('/context/model-context-protocol') || kit.configPath.includes('.codeium/')) {
    return null;
  }

  let ov: AppOverride;
  if (kit.configFormat === 'json' && kit.remoteConfigKind === 'mcpServers' && !kit.aliases.length) {
    ov = {
      configPath: `${kit.configPath} or %APPDATA%\\${kit.id}\\mcp_config.json`,
      matchTerms: [kit.id],
      notes: 'Streamable HTTP transport ("transport": "http") under mcpServers.',
      renderSnippet: (token) => stdJson(token, { transport: 'http' }),
    };
  } else if (kit.aliases[0]?.endsWith('-desktop') && kit.configFormat === 'json') {
    const brandWord = kit.name.split(' ')[0]!;
    ov = {
      id: kit.aliases[0]!,
      name: kit.name.split(' / ')[0]!,
      auth: 'Custom Connector UI or Bearer token',
      configPath: `~/Library/Application Support/${brandWord}/${kit.configPath} or %APPDATA%\\${brandWord}\\${kit.configPath}`,
      matchTerms: [kit.id],
      notes: 'Prefer Settings > Connectors > Add custom connector with the room URL, or bridge a personal token via npx -y mcp-remote.',
      links: [{ href: `#${kit.id}`, label: `${brandWord} OAuth steps` }],
      renderSnippet: (token) =>
        json({ mcpServers: { [SERVER_NAME]: { command: 'npx', args: ['-y', 'mcp-remote', MCP_RESOURCE, '--header', `Authorization: Bearer ${token}`] } } }),
    };
  } else if (kit.remoteConfigKind === 'vscodeServers') {
    const vs = kit.aliases[0]!;
    ov = {
      id: `${kit.aliases[1]!.split('-')[0]!}-cli`,
      name: 'GitHub / VS Code Copilot',
      configPath: '~/.copilot/mcp-config.json',
      matchTerms: [kit.aliases[1]!.split('-')[0]!, 'github', vs, 'vs code'],
      notes: 'Uses mcpServers.<name>.{type: "http", url, headers} for Copilot CLI and desktop integrations.',
      renderSnippet: (token) => stdJsonPre({ type: 'http' }, token),
    };
  } else if (kit.aliases.includes('agy')) {
    const firstWord = kit.name.split(' / ')[0]!;
    ov = {
      name: `${firstWord} Desktop`,
      auth: 'Bearer token or CLI',
      matchTerms: [kit.id, 'agy'],
      notes: `Uses mcpServers.<name>.{url, headers}. Legacy ~/.${kit.aliases[0]!}/${kit.id}/mcp_config.json builds also accept "serverUrl".`,
      cliCommand: cliFromTemplate(kit),
      renderSnippet: (token) => stdJson(token),
    };
  } else if (kit.remoteConfigKind === 'opencodeMcp') {
    ov = {
      name: `${kit.name} Desktop`,
      auth: 'Bearer token or OAuth',
      matchTerms: [kit.id, 'open-weight', 'ollama'],
      notes: 'Remote MCP block with enabled: true. Pair with open-weight or zero-retention models.',
      links: [{ href: '#open-weight', label: `${kit.name} ZDR guide` }],
      renderSnippet: (token) =>
        json({ mcp: { [SERVER_NAME]: { type: 'remote', url: MCP_RESOURCE, enabled: true, headers: { Authorization: `Bearer ${token}` } } } }),
    };
  } else if (kit.remoteConfigKind === 'zedContextServers') {
    ov = {
      name: `${kit.name} Desktop`,
      configPath: `${kit.configPath} or %APPDATA%\\Zed\\settings.json`,
      matchTerms: [kit.id],
      notes: 'Flat context_servers.<name>.{url, headers} entry with no settings wrapper.',
      renderSnippet: (token) =>
        json({ context_servers: { [SERVER_NAME]: { url: MCP_RESOURCE, headers: { Authorization: `Bearer ${token}` } } } }),
    };
  } else if (kit.configFormat === 'yaml') {
    ov = {
      name: `${kit.name} Desktop`,
      configPath: `${kit.configPath} or %APPDATA%\\Block\\${kit.id}\\config\\config.yaml`,
      matchTerms: [kit.id],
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
    };
  } else if (kit.remoteConfigKind === 'tomlMcpServers' && kit.id === 'openai') {
    const [chatName, cliId] = kit.aliases;
    ov = {
      id: cliId!,
      name: 'ChatGPT / Codex Desktop',
      auth: 'Streamable HTTP OAuth or Bearer token',
      configPath: `${kit.configPath} or ChatGPT Apps Settings`,
      matchTerms: [cliId!, chatName!, kit.id],
      notes: 'TOML [mcp_servers.<name>] with http_headers for Codex, or ChatGPT Apps Streamable HTTP with SKILL.md.',
      cliCommand: cliFromTemplate(kit),
      renderSnippet: (token) => tomlSnippet('http_headers', token),
    };
  } else if (kit.remoteConfigKind === 'tomlMcpServers') {
    ov = {
      id: kit.aliases[0]!,
      name: 'Grok Build (ex-Cursor)',
      auth: 'Bearer token, TOML, or CLI',
      configPath: `${kit.configPath} (fallback: ~/.cursor/mcp.json)`,
      matchTerms: [kit.id, 'cursor', 'xai'],
      notes: `TOML [mcp_servers.<name>] in ${kit.configPath} (or JSON mcpServers in ~/.cursor/mcp.json).`,
      cliCommand: `grok mcp add --transport http --header "Authorization: Bearer ${PLACEHOLDER_TOKEN}" ${SERVER_NAME} ${MCP_RESOURCE}`,
      renderSnippet: (token) => tomlSnippet('headers', token),
    };
  } else {
    const primaryBrand = kit.name.split(' / ')[0]!;
    ov = {
      name: primaryBrand,
      configPath: kit.configPath,
      matchTerms: [kit.id, primaryBrand.toLowerCase()],
      notes: 'Streamable HTTP mcpServers.<name>.{url, headers}; pair with local open-weight models.',
      renderSnippet: (token) => stdJson(token),
    };
  }

  return {
    id: ov.id ?? kit.id,
    name: ov.name ?? kit.name,
    auth: ov.auth ?? 'Bearer token',
    configPath: ov.configPath ?? kit.configPath,
    format: ov.format ?? (kit.configFormat === 'yaml' || kit.configFormat === 'toml' ? kit.configFormat : 'json'),
    usesToken: true,
    matchTerms: ov.matchTerms ?? [kit.id],
    notes: ov.notes,
    ...(ov.cliCommand ? { cliCommand: ov.cliCommand } : {}),
    ...(ov.links ? { links: ov.links } : {}),
    renderSnippet: ov.renderSnippet,
  };
}

const DERIVED_BY_ORDER = AI_CLIENTS.map(buildAppFromKit).filter((x): x is DesktopAppConfig => x !== null);
const SECONDARY_HOST_KIT = AI_CLIENTS.find(
  (k) => k.aliases.length === 1 && k.configFormat === 'json' && k.remoteConfigKind === 'mcpServers' && k.configPath.endsWith('/mcp.json'),
);
const SECONDARY_JSON_HOST: DesktopAppConfig | null = SECONDARY_HOST_KIT
  ? {
      id: SECONDARY_HOST_KIT.aliases[0]!,
      name: SECONDARY_HOST_KIT.name.split(' / ')[1]!,
      auth: 'Bearer token',
      configPath: `${SECONDARY_HOST_KIT.aliases[0]!}_mcp_servers.json`,
      format: 'json',
      usesToken: true,
      matchTerms: [SECONDARY_HOST_KIT.aliases[0]!, 'anything'],
      notes: 'Streamable HTTP entry under mcpServers.<name>.{type: "streamable", url, headers}.',
      renderSnippet: (token) =>
        json({ mcpServers: { [SERVER_NAME]: { type: 'streamable', url: MCP_RESOURCE, headers: { Authorization: `Bearer ${token}` } } } }),
    }
  : null;

const ENTERPRISE_ADMIN_ITEM: DesktopAppConfig = {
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
};

const ORDER_INDEX = new Map<string, number>();
// Preserve exact /connect display order across the 10 kit-derived entries before appending secondary JSON host & enterprise admin.
[0, 1, 8, 2, 4, 3, 5, 6, 7, 9].forEach((kitIdx, outIdx) => {
  const item = DERIVED_BY_ORDER[kitIdx];
  if (item) ORDER_INDEX.set(item.id, outIdx);
});

export const DESKTOP_APPS: readonly DesktopAppConfig[] = [
  ...[...DERIVED_BY_ORDER].sort((a, b) => (ORDER_INDEX.get(a.id) ?? 99) - (ORDER_INDEX.get(b.id) ?? 99)),
  ...(SECONDARY_JSON_HOST ? [SECONDARY_JSON_HOST] : []),
  ENTERPRISE_ADMIN_ITEM,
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
  const wanted = new Set(AI_CLIENTS.filter((k) => k.aliases.includes('agy') || k.remoteConfigKind === 'opencodeMcp' || k.remoteConfigKind === 'zedContextServers' || k.configFormat === 'yaml').map((k) => k.id));
  return DESKTOP_APPS
    .filter((app) => wanted.has(app.id))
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
