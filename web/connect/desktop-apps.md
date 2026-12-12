# Desktop AI Hub: connect desktop and enterprise apps

Every desktop MCP client and admin-configured enterprise assistant uses the same room MCP endpoint (`https://mcp.room.example.com/mcp`) with Streamable HTTP.

- **Local desktop apps and CLIs**: mint a personal bearer token (`lgl_...`) at `https://mcp.room.example.com/connections` (copied directly into ready-to-paste configs on that page), or use browser OAuth where supported.
- **Enterprise admin apps (Gemini Enterprise and Harvey)**: configured once by your workspace admin with Streamable HTTP OAuth 2.1 (`case.read`), with no local config file.

## 1. Devin Desktop

- **Config file**: `~/.config/devin/mcp_config.json` (macOS / Linux) or `%APPDATA%\devin\mcp_config.json` (Windows)
- **Schema**: `mcpServers.<name>.{url, transport: "http", headers}`

```json
{
  "mcpServers": {
    "legallas": {
      "url": "https://mcp.room.example.com/mcp",
      "transport": "http",
      "headers": {
        "Authorization": "Bearer lgl_YOUR_TOKEN"
      }
    }
  }
}
```

## 2. Claude Desktop

- **Preferred**: **Settings > Connectors > Add custom connector** with `https://mcp.room.example.com/mcp` and browser OAuth sign-in ([claude-ai.md](claude-ai.md)).
- **Local bridge fallback**: `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows) using `npx -y mcp-remote`:

```json
{
  "mcpServers": {
    "legallas": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://mcp.room.example.com/mcp",
        "--header",
        "Authorization: Bearer lgl_YOUR_TOKEN"
      ]
    }
  }
}
```

## 3. GitHub / VS Code Copilot

- **Config file**: `~/.copilot/mcp-config.json`
- **Schema**: `mcpServers.<name>.{type: "http", url, headers}`

```json
{
  "mcpServers": {
    "legallas": {
      "type": "http",
      "url": "https://mcp.room.example.com/mcp",
      "headers": {
        "Authorization": "Bearer lgl_YOUR_TOKEN"
      }
    }
  }
}
```

For Microsoft 365 Copilot (Outlook, Teams, and Word), see [copilot.md](copilot.md).

## 4. Antigravity Desktop

- **Config file**: `~/.gemini/config/mcp_config.json`
- **Schema**: `mcpServers.<name>.{url, headers}` (legacy `~/.gemini/antigravity/mcp_config.json` builds also accept `"serverUrl"`).
- **CLI command**: `agy mcp add --type http legallas https://mcp.room.example.com/mcp`

```json
{
  "mcpServers": {
    "legallas": {
      "url": "https://mcp.room.example.com/mcp",
      "headers": {
        "Authorization": "Bearer lgl_YOUR_TOKEN"
      }
    }
  }
}
```

## 5. OpenCode Desktop

- **Config file**: `~/.config/opencode/opencode.json`
- **Schema**: `mcp.<name>.{type: "remote", url, enabled: true, headers}`

```json
{
  "mcp": {
    "legallas": {
      "type": "remote",
      "url": "https://mcp.room.example.com/mcp",
      "enabled": true,
      "headers": {
        "Authorization": "Bearer lgl_YOUR_TOKEN"
      }
    }
  }
}
```

For pinning an open-weight zero-retention model in OpenCode, see [open-weight.md](open-weight.md).

## 6. Zed Desktop

- **Config file**: `~/.config/zed/settings.json` (macOS / Linux) or `%APPDATA%\Zed\settings.json` (Windows)
- **Schema**: flat `context_servers.<name>.{url, headers}` with no `settings` wrapper.

```json
{
  "context_servers": {
    "legallas": {
      "url": "https://mcp.room.example.com/mcp",
      "headers": {
        "Authorization": "Bearer lgl_YOUR_TOKEN"
      }
    }
  }
}
```

## 7. Goose Desktop

- **Config file**: `~/.config/goose/config.yaml` (macOS / Linux) or `%APPDATA%\Block\goose\config\config.yaml` (Windows)
- **Schema**: YAML `extensions.<name>: { enabled: true, name, type: streamable_http, uri, headers }`

```yaml
extensions:
  legallas:
    enabled: true
    name: Legallas
    type: streamable_http
    uri: https://mcp.room.example.com/mcp
    headers:
      Authorization: "Bearer lgl_YOUR_TOKEN"
```

## 8. ChatGPT / Codex Desktop

- **Config file**: `~/.codex/config.toml` (Codex Desktop / CLI) or ChatGPT Apps Settings (Streamable HTTP OAuth)
- **CLI command**: `codex mcp add legallas --url https://mcp.room.example.com/mcp`
- **Skill bundle**: unpack `legallas/SKILL.md` into `~/.codex/skills/`

```toml
[mcp_servers.legallas]
url = "https://mcp.room.example.com/mcp"
http_headers = { Authorization = "Bearer lgl_YOUR_TOKEN" }
```

## 9. Grok Build (ex-Cursor)

- **Config file**: `~/.grok/config.toml` (fallback: `~/.cursor/mcp.json`)
- **CLI command**: `grok mcp add --transport http --header "Authorization: Bearer lgl_YOUR_TOKEN" legallas https://mcp.room.example.com/mcp`
- **Schema**: TOML `[mcp_servers.<name>]` in `~/.grok/config.toml` (or JSON `mcpServers.<name>.{url, headers}` in `~/.cursor/mcp.json`)

```toml
[mcp_servers.legallas]
url = "https://mcp.room.example.com/mcp"
http_headers = { Authorization = "Bearer lgl_YOUR_TOKEN" }
```

## 10. LM Studio

- **Config file**: `~/.lmstudio/mcp.json`
- **Schema**: `mcpServers.<name>.{url, headers}` (pair with local open-weight models)

```json
{
  "mcpServers": {
    "legallas": {
      "url": "https://mcp.room.example.com/mcp",
      "headers": {
        "Authorization": "Bearer lgl_YOUR_TOKEN"
      }
    }
  }
}
```

## 11. AnythingLLM

- **Config file**: `anythingllm_mcp_servers.json` (`storage/plugins/anythingllm_mcp_servers.json`)
- **Schema**: `mcpServers.<name>.{type: "streamable", url, headers}`

```json
{
  "mcpServers": {
    "legallas": {
      "type": "streamable",
      "url": "https://mcp.room.example.com/mcp",
      "headers": {
        "Authorization": "Bearer lgl_YOUR_TOKEN"
      }
    }
  }
}
```

## 12. Gemini Enterprise and Harvey

- **Config**: Admin Console Streamable HTTP OAuth 2.1 (`case.read`), with no local token or config file.
- **Gemini Enterprise**: Settings & help > Manage team > Connected apps > Add MCP Server (Authorize `https://mcp.room.example.com/authorize`, Token `https://mcp.room.example.com/token`, Callback `https://vertexaisearch.cloud.google.com/oauth-redirect`, Scope `case.read`). See [gemini.md](gemini.md).
- **Harvey**: Settings > Org Settings > Connectors > Bring Your Own MCP (`https://mcp.room.example.com/mcp`, Authentication `OAuth`). See [harvey.md](harvey.md).
