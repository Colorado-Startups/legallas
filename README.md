# Legallas

An AI-powered Hero Agent for legal work under Colorado, Delaware and federal law. Not a lawyer or law firm. Have your own lawyer review before you sign, file or rely on anything. Brand: [`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154; [`61797e5`](https://github.com/Colorado-Startups/brand/commit/61797e565d68f7ef5d9a32f456411a9963139d07), Decisions 155 and 156; docs head [`f52e518`](https://github.com/Colorado-Startups/brand/commit/f52e51812b95cf82a4bac42d84e92ac3d1a900e5).

```mermaid
flowchart LR
  subgraph CF["The company's own Cloudflare account"]
    R["Private data room - docs, sign-in, Chambers Atelier"]
    M["Remote MCP server - resources and proposals"]
    R --- M
  end
  P["People it invites"] -->|sign in| R
  AI["13 AI Surfaces & Official MCP Registry"] -->|connect| M
  R --> FM["Startup Formation (/setup/ + 76 templates)"]
  R --> RM["Rooms (/rooms/ + /litigation/ Dual GuestScope)"]
  R --> AT["Chambers Atelier (/adventure/ Tiers I-VI)"]
  M --> SY["MCP Sync (/proposals/ batch approve)"]
```

| | |
|---|---|
| For | Founders, angels, angel groups, VC funds |
| Hosting | Colorado Startups hosts no customer's room and never sees a customer's documents |
| This repo | The whole product, Apache License 2.0 |
| Status | Open to contributors, not on sale |
| Architecture | TypeScript-only across Cloudflare Workers, Astro, and Node.js (zero Swift) |
| Wiki | Visual architecture & roadmap: [Legallas Wiki](https://github.com/Colorado-Startups/legallas/wiki) |
| What and why | [docs/product.md](docs/product.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md); agents also read [CLAUDE.md](CLAUDE.md) |
| Bugs, quick fixes | [Issues](https://github.com/Colorado-Startups/legallas/issues) |
| Ideas, questions | [Discussions](https://github.com/Colorado-Startups/legallas/discussions); accepted ideas become cards on the [Project board](https://github.com/orgs/Colorado-Startups/projects/6) |
| Security | [SECURITY.md](SECURITY.md): private reporting, never an issue |

## Layout

| Path | What it is |
|---|---|
| `web/` | The room (Astro on a Cloudflare Worker with D1 and R2), Chambers Atelier (`/adventure/`), Formation (`/setup/`), Rooms (`/rooms/`, `/litigation/`), Proposals (`/proposals/`), and MCP server (`web/mcp/`). Start with [web/README.md](web/README.md) |
| `web/connect/` | Connect your AI: 13-surface MCP packager (`web/scripts/package-plugins.ts`), root [`server.json`](server.json) for the Official MCP Registry, and the 12-client Desktop AI Hub (`/connect#desktop-apps`, `/connections`), Copilot package, and skill kits |
| `docs/` | The product, the document and law map, the designs, the company checklist (`docs/checklist/`), the licence review. Start with `docs/product.md` |
| `quality-speed/` | Quality, speed, and consumption scoreboard site: metric contracts, collectors, and publish guard. Start with [quality-speed/README.md](quality-speed/README.md) |

## Set up a room

A room's settings live in files never committed: copy the examples and fill them in.

```bash
cd web
cp wrangler.example.jsonc wrangler.jsonc
cp wrangler.mcp.example.jsonc wrangler.mcp.jsonc
npm ci
npm run dev:seed   # a fictional room to try it on
npm run dev
```

| Until set | The room |
|---|---|
| Access team and audience (empty in the examples) | Refuses every request |

Before inviting members, from `web/`:

| Step | |
|---|---|
| `npm run harden -- --check` | Reads the account and zone: WAF, TLS, 2FA, Access MFA, backup, restore drill. Exit 0 all pass. `--apply` fixes the safe rows. `web/README.md`, "Edge rules" |
| [Operator records](docs/security/operator/README.md) | Copy to your own private store and fill in: policy, data map, vendors, risks, incidents, recovery, edge check, watch log |

## Licence

| File | Covers |
|---|---|
| [LICENSE](LICENSE), [NOTICE](NOTICE) | Apache License 2.0, for the code |
| [templates/LICENSE](templates/LICENSE) | CC0 1.0, for the original templates. Bundled third-party forms keep their own licences |
| [TRADEMARKS.md](TRADEMARKS.md) | The name, its search, and other companies' names (used only to say what Legallas works with; no endorsement) |
