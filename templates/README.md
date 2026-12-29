# Templates

> Legallas is an AI-powered Hero Agent for legal work, not a lawyer or law firm. Using it creates no attorney-client relationship. AI can be wrong. Have your own lawyer review before you sign, file or rely on anything.
>
> No lawyer has reviewed these templates.

Startup legal templates are consumed directly from [`@colorado-startups/startup-legal-templates`](https://github.com/Colorado-Startups/startup-legal-templates) and pinned in [`../product.lock`](../product.lock) (`colorado-startups.product-lock/v1`). Local CC0 duplicates under `founders/`, `raise/`, `investors/`, and `held-back/` have been retired so there is one canonical source.

## Source and licensing boundary

| Asset | Source | Licence |
| --- | --- | --- |
| 81 active startup templates (`founders/`, `raise/` including `raise/venture-debt/`, `investors/`) | `@colorado-startups/startup-legal-templates/catalog` | CC0 1.0 (see [`LICENSE`](LICENSE)) |
| Checklists, entity matrix, and Section 83(b) math | `@colorado-startups/startup-legal-templates/{checklist,entity-matrix,section-83b}` | Apache-2.0 code; CC0-1.0 template data |
| Third-party pinned forms (YC SAFE, Common Paper Mutual NDA, Series Seed, IRS forms) | [`bundled-forms.md`](bundled-forms.md) (synced from package root) | Upstream licence only; never re-licensed under CC0 |
| Held-back drafts (`held-back/` in upstream repo) | Excluded from npm package and all served lists | Held for lawyer review |

## Keeping files in sync

```bash
cd web
npm run sync:legal-templates -- --check   # CI parity and duplicate-file check
npm run sync:legal-templates -- --sync    # Sync baseline.toml, product-notices.md, bundled-forms.md
```

- **What stays in this folder:** `LICENSE`, this `README.md`, and `bundled-forms.md` (byte-identical to the installed package root).
- **Build and runtime wiring:** `web/integrations/template-assets.mjs` copies the 81 active templates from the installed package into `/templates/` at build time; `web/worker/templates.generated.ts`, `web/mcp/template-text.generated.ts`, `web/worker/checklist-baseline.ts`, `web/worker/entity-matrix.ts`, and `web/worker/section-83b.ts` re-export from the package.
- **Notices:** Full non-lawyer and third-party rights notices live in [`../docs/legal/product-notices.md`](../docs/legal/product-notices.md).
