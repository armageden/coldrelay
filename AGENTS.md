# AGENTS.md — ColdRelay

Nearest source of truth for agents working here. In a monorepo, nested
`AGENTS.md` files override root instructions for their subtree.

## Project snapshot

- **Stack / tooling:** Node.js `>= 22.18.0` (npm workspaces), TypeScript, `node:test`, Python 3 (`scripts/docs-check.py`)
- **Setup:** `npm install` · **Run:** `npm test`
- **Verify:** `npm test` · `npm run docs:check` · `npm run docs:diff`

## Knowledge base index

| Docs folder | Covers | Read when (skip otherwise) |
|---|---|---|
| [00-how-to](./docs/00-how-to/00-overview.md) | Task recipes | Implementing a recurring pattern |
| [01-architecture](./docs/01-architecture/00-overview.md) | Subsystems, invariants, topology | Touching origins, headers, or deploy topology |
| [02-multi-arbiter](./docs/02-multi-arbiter/00-overview.md) | Coalition solver & receipts | Touching pricing, Pareto, Nash, or receipt logic |
| [03-origins](./docs/03-origins/00-overview.md) | Peer hub origins & bridge actions | Touching the hub sites, their stores, or bridge holds |
| [99-design-decisions](./docs/99-design-decisions/00-overview.md) | ADRs (why) | Changing architecture or dependencies |

## Working rules

1. **Read before writing.** Verify paths, symbols, flags, and commands against source files; mark unverified claims `Unverified:` or omit them.
2. **Respect code reality.** Check each page's `universe:` and `## Change Impact` before modifying or extending a subsystem.
3. **Document only what code cannot say.** Keep detail in `docs/`, not here.
4. **Never edit vendored code.** `vendor/agentic-web/runtime/` is a verbatim upstream copy and must stay byte-identical.
5. **Never commit secrets.** Name environment variables; redact values.
6. **Mandatory docs sync.** After ANY code, config, or script change, run `npm run docs:diff`, update affected docs, and end your final reply with:
   `Docs checked/updated: <comma-separated files> | none required (<reason>)`
