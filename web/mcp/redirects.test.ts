// SPDX-License-Identifier: Apache-2.0
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REDIRECT_ALLOW } from './contract.ts';
import { isAllowedRedirect, isUnsupportedAiHost, isUnsupportedAiUri, redirectAllowList, redirectHost } from './redirects.ts';

const none = {};

test('the default list lets Claude and Microsoft in', () => {
  for (const uri of [
    'https://claude.ai/api/mcp/auth_callback',
    'https://claude.com/api/mcp/auth_callback',
    'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect',
    'https://global.consent.azure-apim.net/redirect/legallas-connector-5f1',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), true, uri);
  }
});

test('an exact entry matches only itself', () => {
  for (const uri of [
    'https://claude.ai/api/mcp/auth_callback/x',
    'https://claude.ai/api/mcp/auth_callback?next=1',
    'https://claude.ai/api/mcp/auth_callbackx',
    'https://claude.ai.evil.example/api/mcp/auth_callback',
    'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect/',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), false, uri);
  }
});

test('loopback is refused by default, and matches any port and path once MCP_REDIRECT_ALLOW names it', () => {
  const loopback = { MCP_REDIRECT_ALLOW: 'http://localhost,http://127.0.0.1' };
  for (const uri of ['http://localhost:33418/callback', 'http://localhost/', 'http://127.0.0.1:5000/oauth/cb']) {
    assert.equal(isAllowedRedirect(uri, none), false, uri);
    assert.equal(isAllowedRedirect(uri, loopback), true, uri);
  }
});

test('other http, fragments, userinfo and non-URLs are refused', () => {
  for (const uri of [
    'http://claude.ai/api/mcp/auth_callback',
    'http://evil.example/cb',
    'http://[::1]:3000/cb',
    'http://localhost.evil.example/cb',
    'https://claude.ai/api/mcp/auth_callback#frag',
    'https://claude.ai/api/mcp/auth_callback#',
    'http://localhost:3000/cb#x',
    'https://user@claude.ai/api/mcp/auth_callback',
    'http://user:pw@localhost:3000/cb',
    'javascript:alert(1)',
    'not a url',
    '',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), false, uri);
  }
});

test('a prefix entry holds only on the canonical form', () => {
  for (const uri of [
    'https://global.consent.azure-apim.net/redirect/../evil',
    'https://global.consent.azure-apim.net/redirect/%2e%2e/evil/x/../y',
    'https://GLOBAL.consent.azure-apim.net/redirect/x',
    'https://global.consent.azure-apim.net:443/redirect/x',
    'https://global.consent.azure-apim.net/redirectx',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), false, uri);
  }
});

test('MCP_REDIRECT_ALLOW adds exact and prefix entries, never a remote http one', () => {
  const env = { MCP_REDIRECT_ALLOW: ' https://app.harvey.example/oauth/callback , ,https://auth.harvey.example/mcp/,http://evil.example/' };
  assert.equal(isAllowedRedirect('https://app.harvey.example/oauth/callback', env), true);
  assert.equal(isAllowedRedirect('https://auth.harvey.example/mcp/tenant-9', env), true);
  assert.equal(isAllowedRedirect('https://app.harvey.example/oauth/callback2', env), false);
  assert.equal(isAllowedRedirect('http://evil.example/', env), false);
  assert.equal(redirectAllowList(env.MCP_REDIRECT_ALLOW).length, DEFAULT_REDIRECT_ALLOW.length + 3);
});

test('redirectHost names only the host, and "invalid" for anything unparseable', () => {
  assert.equal(redirectHost('https://app.harvey.example/oauth/callback?code=secret'), 'app.harvey.example');
  assert.equal(redirectHost('nope'), 'invalid');
  assert.equal(redirectHost(42), 'invalid');
  assert.equal(redirectHost(undefined), 'invalid');
});

test('Harvey: harvey.ai and its subdomains, https on the canonical form, any path', () => {
  for (const uri of ['https://app.harvey.ai/oauth/callback', 'https://harvey.ai/oauth/callback', 'https://eu.app.harvey.ai/mcp/cb?tenant=9']) {
    assert.equal(isAllowedRedirect(uri, none), true, uri);
  }
  for (const uri of [
    'https://harvey.ai.evil.com/x',
    'https://evilharvey.ai/x',
    'http://app.harvey.ai/x',
    'https://user@app.harvey.ai/x',
    'https://user:pw@app.harvey.ai/x',
    'https://app.harvey.ai:8443/x',
    'https://app.harvey.ai:443/x',
    'https://app.harvey.ai/x#frag',
    'https://APP.harvey.ai/x',
    'https://app.harvey.ai./x',
    'https://app.harvey.ai',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), false, uri);
  }
});

test("Harvey's documented hosts, US, EU and AU (help.harvey.ai and the harvey.ai region menu, 2026-10-20), are allowed on any path", () => {
  for (const host of ['app.harvey.ai', 'eu.app.harvey.ai', 'au.app.harvey.ai', 'api.harvey.ai', 'eu.api.harvey.ai', 'au.api.harvey.ai']) {
    for (const path of ['/oauth/callback', '/api/mcp/auth_callback', '/connectors/oauth/callback?region=eu']) {
      assert.equal(isAllowedRedirect(`https://${host}${path}`, none), true, `${host}${path}`);
    }
    assert.equal(isAllowedRedirect(`http://${host}/oauth/callback`, none), false, `${host} over http`);
  }
});

test('Harvey look-alikes stay refused: other domains, userinfo, encoded dots and non-canonical forms', () => {
  for (const uri of [
    'https://harvey.com/oauth/callback',
    'https://harveyai.com/oauth/callback',
    'https://harvey-ai.com/oauth/callback',
    'https://harvey.ai@evil.com/cb',
    'https://evil.com/harvey.ai/cb',
    'https://evil.com/?r=https://app.harvey.ai/cb',
    'https://app.harvey.ai%2eevil.com/cb',
    'https://harvey.ai.evil.com./x',
    'https://eu.app.harvey.ai.evil.com/cb',
    'https://au.app-harvey.ai/cb',
    'https://xn--hrvey-wqa.ai/cb',
    'https://app.harvey.ai/../cb',
    'https://app.harvey.ai/%2e%2e/cb',
    'HTTPS://app.harvey.ai/cb',
    'https:app.harvey.ai/cb',
    'https://app.harvey.ai\\cb',
    'https://app.harvey.ai/ cb',
    'https://harvey.ai:443/',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), false, uri);
  }
});

test('a host-suffix entry in MCP_REDIRECT_ALLOW works the same way, and needs a dot in the host', () => {
  const env = { MCP_REDIRECT_ALLOW: 'https://*.firm.example/' };
  assert.equal(isAllowedRedirect('https://ai.firm.example/cb', env), true);
  assert.equal(isAllowedRedirect('https://firm.example/cb', env), true);
  assert.equal(isAllowedRedirect('https://notfirm.example/cb', env), false);
  assert.equal(isAllowedRedirect('https://ai.firm.example.evil.example/cb', env), false);
  assert.equal(isAllowedRedirect('https://anything.example/cb', { MCP_REDIRECT_ALLOW: 'https://*.example/' }), false);
});

test('an exact-marked entry matches only that URI, even one ending in "/"', () => {
  const env = { MCP_REDIRECT_ALLOW: '=https://cb.vendor.example/oauth/' };
  assert.equal(isAllowedRedirect('https://cb.vendor.example/oauth/', env), true);
  for (const uri of ['https://cb.vendor.example/oauth/x', 'https://cb.vendor.example/oauth', 'https://CB.vendor.example/oauth/', 'https://cb.vendor.example:443/oauth/']) {
    assert.equal(isAllowedRedirect(uri, env), false, uri);
  }
  assert.equal(isAllowedRedirect('http://localhost/cb', { MCP_REDIRECT_ALLOW: '=http://localhost/cb' }), false);
});

test("Microsoft's documented callbacks: per-connector consent URIs and the Teams URI in; the retired global one out", () => {
  // learn.microsoft.com, read 2026-10-20: connectors/custom-connectors (per-connector redirect URIs since February
  // 2024), connectors/custom-connectors/azure-active-directory-authentication and connectors/celonismcpserver (the
  // forms below), microsoft-365/copilot/extensibility/plugin-authentication-oauth (the Teams URI for every plugin).
  for (const uri of [
    'https://global.consent.azure-apim.net/redirect/samplecustomconnector123-5f98284236d845b802-5f21c6202f06d65e16',
    'https://global.consent.azure-apim.net/redirect/celonismcpserver',
    'https://global.consent.azure-apim.net/redirect/cr626-5flegallas-20counsel-20room-5f1a2b3c',
    'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), true, uri);
  }
  // The pre-2024 global URI no longer works for new connections; other consent hosts are undocumented, so they are
  // refused and kept for the owner's one-click Allow (recordRefusedRedirect) rather than guessed.
  for (const uri of [
    'https://global.consent.azure-apim.net/redirect',
    'https://tip1-shared.consent.azure-apim.net/redirect',
    'https://brazil-001.consent.azure-apim.net/redirect/cr626-5fx',
    'https://teams.microsoft.com/api/platform/v1.0/oAuthConsentRedirect',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), false, uri);
  }
});

describe('Google: the Gemini Enterprise callback is a default (the owner, 2026-12-07)', () => {
  // The closed models the room connects are Claude, Microsoft 365 Copilot, Gemini and Harvey (the owner, 2026-12-07).
  // Gemini Enterprise's callback for a custom MCP server (support.google.com/g/answer/17106276, read 2026-12-07,
  // Pre-GA) is one exact default entry. Every other Google callback stays off unless MCP_REDIRECT_ALLOW lists it.
  const GEMINI_ENTERPRISE = 'https://vertexaisearch.cloud.google.com/oauth-redirect';

  test('the callback is a default entry and is allowed', () => {
    assert.ok(DEFAULT_REDIRECT_ALLOW.some((uri) => uri === GEMINI_ENTERPRISE));
    assert.equal(isAllowedRedirect(GEMINI_ENTERPRISE, none), true);
    assert.equal(redirectHost(GEMINI_ENTERPRISE), 'vertexaisearch.cloud.google.com');
  });

  test('the only default entry naming a Google host is that exact callback: no prefix or suffix', () => {
    const google = DEFAULT_REDIRECT_ALLOW.filter((entry) => entry.includes('google'));
    assert.deepEqual(google, [GEMINI_ENTERPRISE]);
  });

  test('look-alikes of the callback are refused', () => {
    for (const uri of [
      'https://vertexaisearch.cloud.google.com/oauth-redirect/',
      'https://vertexaisearch.cloud.google.com/oauth-redirect/x',
      'https://vertexaisearch.cloud.google.com/oauth-redirectx',
      'https://vertexaisearch.cloud.google.com/oauth-redirect?next=1',
      'https://vertexaisearch.cloud.google.com/oauth-redirect#x',
      'https://vertexaisearch.cloud.google.com/./oauth-redirect',
      'https://vertexaisearch.cloud.google.com/OAUTH-REDIRECT',
      'https://VERTEXAISEARCH.cloud.google.com/oauth-redirect',
      'https://vertexaisearch.cloud.google.com:443/oauth-redirect',
      'https://vertexaisearch.cloud.google.com:8443/oauth-redirect',
      'http://vertexaisearch.cloud.google.com/oauth-redirect',
      'https://user@vertexaisearch.cloud.google.com/oauth-redirect',
      'https://vertexaisearch.cloud.google.com.evil.example/oauth-redirect',
      'https://evil.example/vertexaisearch.cloud.google.com/oauth-redirect',
      'https://xvertexaisearch.cloud.google.com/oauth-redirect',
      'https://a.vertexaisearch.cloud.google.com/oauth-redirect',
      'https://vertexaisearch.cloud.google.co/oauth-redirect',
      'https://vertexaisearch-cloud-google.com/oauth-redirect',
    ]) {
      assert.equal(isAllowedRedirect(uri, none), false, uri);
    }
  });

  test('other Google hosts and paths stay refused; the owner decides on any that turns up', () => {
    for (const uri of [
      // An older codelab's extra agent-registration redirect, absent from the current setup docs.
      'https://vertexaisearch.cloud.google.com/static/oauth/oauth.html',
      'https://gemini.google.com/oauth-redirect',
      'https://business.gemini.google/oauth-redirect',
      'https://accounts.google.com/o/oauth2/callback',
      'https://cloud.google.com/oauth-redirect',
      'https://notebooklm.google.com/oauth-redirect',
      'https://aistudio.google.com/oauth-redirect',
      'https://www.google.com/oauth-redirect',
      // Gemini CLI's loopback callback (geminicli.com/docs/tools/mcp-server, updated 2026-10-06): off by default.
      'http://localhost:7777/oauth/callback',
      'http://localhost:51234/oauth/callback',
    ]) {
      assert.equal(isAllowedRedirect(uri, none), false, uri);
    }
  });
});

test("an unsupported AI's callback is refused whatever MCP_REDIRECT_ALLOW or the owner's Allow says", () => {
  const callbacks = [
    'https://meta.ai/oauth/callback',
    'https://meta.com/oauth/callback',
    'https://facebook.com/oauth/callback',
    'https://instagram.com/oauth/callback',
    'https://deepseek.com/oauth/callback',
    'https://chat.deepseek.com/oauth/callback',
    'https://qwen.ai/oauth/callback',
    'https://kimi.ai/oauth/callback',
    'https://moonshot.cn/oauth/callback',
    'https://bigmodel.cn/oauth/callback',
  ];
  const listed = { MCP_REDIRECT_ALLOW: [...callbacks, ...callbacks.map((uri) => `=${uri}`)].join(',') };
  for (const uri of callbacks) assert.equal(isAllowedRedirect(uri, listed), false, uri);

  // Google / Gemini callbacks remain permitted when explicitly configured or owner-allowed.
  const gemini = 'https://vertexaisearch.cloud.google.com/oauth-redirect';
  const geminiWeb = 'https://gemini.google/oauth/callback';
  assert.equal(isAllowedRedirect(gemini, { MCP_REDIRECT_ALLOW: gemini }), true);
  assert.equal(isAllowedRedirect(geminiWeb, { MCP_REDIRECT_ALLOW: `=${geminiWeb}` }), true);
});

test('Decision 15 (2026-12-11): OpenAI and SpaceX/xAI callbacks are permitted while Meta AI and PRC-hosted AI hosts stay refused', () => {
  for (const uri of [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/abc123',
    'https://platform.openai.com/apps-manage/oauth',
    'https://grok.com/oauth/callback',
    'https://accounts.x.ai/callback',
    'https://www.cursor.com/agents/mcp/oauth/callback',
  ]) {
    assert.equal(isAllowedRedirect(uri, none), true, uri);
  }
  assert.equal(isAllowedRedirect('https://chatgpt.com/connector/oauth/../evil', none), false);
  // Grok Build desktop registration submits both the static HTTPS callback and loopback: loopback stays opt-in.
  assert.equal(isAllowedRedirect('http://localhost:8787/callback', none), false);
  const withLoopback = { MCP_REDIRECT_ALLOW: 'http://localhost,http://127.0.0.1' };
  for (const uri of ['https://www.cursor.com/agents/mcp/oauth/callback', 'http://localhost:8787/callback']) {
    assert.equal(isAllowedRedirect(uri, withLoopback), true, uri);
  }
  assert.equal(isAllowedRedirect('https://cursor.sh/oauth/callback', { MCP_REDIRECT_ALLOW: 'https://cursor.sh/oauth/callback' }), true);
});

test('the unsupported hosts cover their subdomains and nothing that merely ends alike', () => {
  for (const host of [
    'meta.ai',
    'META.AI.',
    'meta.com',
    'facebook.com',
    'instagram.com',
    'deepseek.com',
    'api.deepseek.com',
    'qwen.ai',
    'kimi.ai',
    'moonshot.cn',
    'zhipuai.cn',
    'bigmodel.cn',
  ]) {
    assert.equal(isUnsupportedAiHost(host), true, host);
  }
  for (const host of [
    'claude.ai',
    'chatgpt.com',
    'openai.com',
    'chat.com',
    'x.ai',
    'api.x.ai',
    'grok.com',
    'x.com',
    'twitter.com',
    'cursor.com',
    'app.cursor.sh',
    'notmeta.ai',
    'max.ai',
    'teams.microsoft.com',
    'app.harvey.ai',
    'google.com',
    'vertexaisearch.cloud.google.com',
    'gemini.google',
    'business.gemini.google',
    'google.com.evil.example',
  ]) {
    assert.equal(isUnsupportedAiHost(host), false, host);
  }
  assert.equal(isUnsupportedAiUri('https://meta.ai/oauth/client.json'), true);
  assert.equal(isUnsupportedAiUri('https://deepseek.com/oauth/client.json'), true);
  assert.equal(isUnsupportedAiUri('https://chatgpt.com/oauth/client.json'), false);
  assert.equal(isUnsupportedAiUri('https://cursor.sh/oauth/client.json'), false);
  assert.equal(isUnsupportedAiUri('https://vertexaisearch.cloud.google.com/oauth-redirect'), false);
  assert.equal(isUnsupportedAiUri('a-registered-client-id'), false);
  assert.equal(isUnsupportedAiUri(null), false);
});
