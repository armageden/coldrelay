---
description: Runbook for keeping docs/ and AGENTS.md in sync after code, config, or script changes.
universe: live
covers:
  - scripts/docs-check.py
last_verified: 2026-12-18
---

**Back:** [00-overview](./00-overview.md)

# Docs Updater

Keep documentation truthful after code changes. Work strictly from the real
diff and source files—never from memory.

## Contents

- [Rules](#rules)
- [6-Step Sync Checklist](#6-step-sync-checklist)
- [Validator behavior](#validator-behavior)
- [Required final line](#required-final-line)

## Rules

- **Never auto-commit or rewrite git history.** Use read-only git inspection
  (`git status`, `git diff`, `git log`, `git ls-files`) unless the user
  explicitly asked for a commit.
- **Zero hallucination.** Every path, symbol, flag, and command written into
  docs must be read from a file or observed in command output in this session.
- **In place.** Edit existing docs; do not create parallel duplicates.

## 6-Step Sync Checklist

### 1. Inspect the diff & run `--diff` first

```bash
git status --short
git diff --name-status
python3 scripts/docs-check.py --diff --strict
```

`--diff` immediately surfaces docs whose `covers:` globs matched changed files
but were not updated. If >50 files changed, inspect `git diff --name-status`
and the validator output before reading diffs file by file.

### 2. Map changed paths to docs

| Source path (glob) | Docs subject & companion docs |
|---|---|
| `packages/multi-arbiter/src/**` | `docs/02-multi-arbiter/`, `docs/99-design-decisions/` |
| `apps/coldrelay-desk/**` | `docs/01-architecture/desk-workbench.md`, `docs/99-design-decisions/` |
| `apps/{nordic-biovault,meridian-pharmahub,cryoroute-carrier}/**` | `docs/03-origins/`, `docs/01-architecture/` |
| `scripts/**`, `tests/**` | `docs/00-how-to/build-and-verify.md`, `docs/00-how-to/deploy-cloudflare.md`, `AGENTS.md` |

Unmapped paths are a coverage gap: add a row here and update `COVERAGE_GLOBS`
and `covers:` in the owning doc page.

### 3. Update affected docs (content, symbols, impact, metadata)

For each mapped doc and companion doc (`AGENTS.md`, deploy docs):

- Update changed paths, `symbols:`, CLI flags, config keys, commands, and
  `universe:` (`live` / `leftover` / `ghost`).
- Delete statements that are no longer true; never assume structural checks
  prove prose accuracy.
- Sweep active docs for renamed or removed identifiers:
  `grep -rn "<old/path-or-symbol>" README.md docs AGENTS.md`
- Update `## Change Impact` (`Hits` / `Does not hit` / `External consumers`) if
  dependencies or boundaries shifted.
- Refresh `last_verified` and `last_commit` in frontmatter only after reading
  the matching source.

### 4. Reverse coverage check

Confirm any new public entry point (route, CLI command, module, script) is
covered by `COVERAGE_GLOBS` and documented in a reference page with `covers:`.
In this repository, reverse coverage includes public `*.hocon` files and
`apps/coldrelay-desk/public/agent-manifest.json`; `EXTRA_LINK_DOCS` checks both the root and
`packages/multi-arbiter/README.md` for paths and links.

### 5. ADR logging (only for significant architectural decisions)

If the change introduced a major dependency, schema, or cross-cutting design
choice, add `docs/99-design-decisions/NNN-<slug>.md` (next sequential
three-digit number, never reused, e.g. `002-<slug>.md` after the existing
`001-*.md` ADR) with `Status`, `Context`, `Decision`, and
`Consequences`, then regenerate overviews.

### 6. Regenerate indexes and pass the strict validator

```bash
python3 scripts/docs-check.py --sync-overviews --diff --strict
```

Resolve all errors before finishing. Report unresolved drift explicitly rather
than guessing or suppressing checks.

## Validator behavior

`scripts/docs-check.py` tracks the upstream `self-maintaining-docs` v3.2
validator, with this repository's CONFIG block and a docs-root write guard.
Details that matter when a check fails:

- **Coverage is token-bounded.** A doc must name the whole repo-relative path;
  a longer filename that merely contains it (for example a `.bak` backup)
  does not satisfy coverage.
- **Whitespace is not a doc update.** Under `--diff`, a covered source change
  stays stale if the covering doc changed only in whitespace or blank lines;
  make a substantive edit to the doc.
- **Block scalars.** Frontmatter folded (`>`, `>-`) and literal (`|`, `|-`)
  values parse for `description:` and other metadata fields.
- **Unbalanced fences.** Fenced code is blanked by a line-by-line state
  machine, so an unclosed fence ends at EOF instead of mis-lexing the rest of
  the page.
- **Commands.** Besides `npm`/`pnpm`/`bun run` scripts and `make` targets, the
  validator checks `cargo run --bin <name>` against a Cargo manifest or
  discovered binaries, and `go run <path>` against the filesystem when those
  manifests exist (this repository uses neither).

## Required final line

End your response with exactly one status line:

```
Docs checked/updated: <comma-separated files> | none required (<reason>)
```
