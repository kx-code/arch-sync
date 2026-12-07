# arch-sync

Zero-dependency architecture facts generator, drift checker, and Agent Skill (`SKILL.md`).

Auto-detects and keeps `docs/architecture.md` strictly in sync with:
- Cloudflare Workers bindings (`wrangler.jsonc` / `wrangler.json`)
- HTTP routes (`openapi/openapi.json`, `openapi.json`, `docs/openapi.json`)
- SQL tables, foreign keys (Mermaid `erDiagram`), and triggers (`migrations/`, `supabase/migrations/`, `db/migrations/`)
- TypeScript / JavaScript module dependency graph (`src/`)

Pairs cleanly with [Archify](https://github.com/tt-a1i/archify) for on-demand interactive HTML/SVG/PNG architecture diagrams.

## Install as an Agent Skill

```bash
npx skills add kx-code/arch-sync -g
```

## CLI Usage

```bash
# Generate or update docs/architecture.md in the current repo (or --root <dir>)
node scripts/arch-sync.mjs --root /path/to/repo

# CI / pre-push drift check (exits 1 if docs/architecture.md is stale)
node scripts/arch-sync.mjs --root /path/to/repo --check
```

## Verify

```bash
npm test
```
