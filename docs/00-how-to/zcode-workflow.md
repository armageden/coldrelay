---
description: The zcode build-verify-docs loop used to implement ColdRelay task-by-task.
universe: live
covers:
  - AGENTS.md
last_verified: 2026-12-08
---

**Back:** [00-overview](./00-overview.md)

# zcode Workflow

Implementation runs task-by-task from a frozen plan. Each task follows the same
loop so state survives across short agent sessions.

## Loop

1. **Write the failing test first.** Add it under `tests/` and confirm it fails
   for the expected reason, e.g. `node --test tests/origins.test.mjs`.
2. **Implement to green.** Add the smallest source that makes the test pass,
   then re-run it.
3. **Sync docs.** Run `npm run docs:check` (or `npm run docs:diff`) and update
   any page whose `covers:` files changed.
4. **Report the exact command output** before finishing the task.

## Rules

- Never edit files under `vendor/agentic-web/runtime/`; they are verbatim upstream copies.
- Keep each request scoped to a single task from the plan.

## Change Impact

- **Hits:** Every future task repeats this loop; the plan is the source of task scope.
- **Does not hit:** The vendored runtime, which is copied but never modified.
- **External consumers:** none.

## See

- Source: `AGENTS.md`
- Runbook: [sync-docs-runbook](./sync-docs-runbook.md)
