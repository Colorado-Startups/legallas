# Quality and Speed

The repository's public Quality, Speed, and Consumption scoreboard site (`quality-speed.yml`). Zero runtime packages; `core/build.ts` runs inside Node's permission fence and `core/guard.ts` verifies the built output before GitHub Pages deploy.

```mermaid
flowchart LR
  C["contract/<br/>pages.ts + validate.ts"] --> P["pages/<slug>/<br/>manifest.json + lanes.json"]
  P --> CL["CI collectors<br/>records/<slug>.json"]
  CL --> B["core/build.ts<br/>sandboxed site build"]
  PR["process/<br/>maps.json + adapt.ts"] --> B
  B --> G["core/guard.ts<br/>publish guard"] --> D["GitHub Pages"]
```

## Layout

| Path | What it is |
|---|---|
| [`BRIEF.md`](BRIEF.md) | Scoring model `(Q+S+C)/3`, metric rules, word and byte limits, CI lane policy |
| [`contract/`](contract/README.md) | Closed page list (`pages.ts`), manifest/ideal/record schemas (`validate.ts`), folder checker (`check-pages.ts`) |
| `core/` | Sandboxed site builder (`build.ts`), publish guard (`guard.ts`), goal-tightening check (`goal-check.ts`), SVG charts (`charts/`), law kit (`law/`) |
| `pages/` | One folder per page slug (`PLAN.md`, `manifest.json`, `ideal.json`, `lanes.json`, `page.ts`, collectors) |
| [`process/`](process/README.md) | 17 process maps (`maps.json`), `adapt.ts`, and `render.ts` for the Process page |
| [`package.json`](package.json) | TypeScript dev check only; the published site ships zero third-party packages |

## Local checks

| Command | What it checks |
|---|---|
| `npm --prefix quality-speed run check` | Type check (`tsc -p tsconfig.json`) |
| `node quality-speed/contract/check-pages.ts` | Page folders, `manifest.json`, `ideal.json`, `metrics.json` schemas |
| `node --test "quality-speed/**/*.test.ts"` | Unit tests across `contract/`, `core/`, `pages/`, and `process/` |
| `node quality-speed/core/build.ts --synthetic --out /tmp/qs && node quality-speed/core/guard.ts --site /tmp/qs --allow-synthetic` | Synthetic build and publish guard |
