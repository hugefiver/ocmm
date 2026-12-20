# AGENTS.md

Working conventions and repository invariants for `ocmm`.

## Scope and Layout

- `src/`: TypeScript OpenCode plugin, routing, hooks, Codex generator, and CLIs (`node --test --experimental-strip-types` on Node 22+, no external test framework).
- `crates/ocmm-lsp/`: Rust `ocmm-lsp` MCP server (requires Cargo).
- `prompts/v1/` and `skills/v1/`: OpenCode `deepwork` workflow sources (`v1` is the config/path label; model-facing text uses `deepwork` or omits the workflow name).
- `prompts/codex/`: Codex adapter prompt sources; `.agents/plugins/marketplace.json`, `.codex/agents/`, and `plugins/deepwork/` are generated outputs.
- `dsmm/`: independent git submodule with its own `dsmm/AGENTS.md`.
- `/omo/` (gitignored): reference-only checkout; creates no maintenance obligation.

## Build and Verify

```bash
pnpm run typecheck   # tsc --noEmit (strict mode)
pnpm test            # node --test + cargo test
pnpm run build       # tsc -> dist/ and cargo release -> dist/bin/
```

- `pnpm run build:ts` builds TypeScript only; `pnpm run build` also compiles `ocmm-lsp` and writes both the local fallback binary and target-triple binary to `dist/bin/`.
- During local or parallel work, run checks covering the affected modules and consolidate heavier suites at integration or completion. Reuse passing evidence when no change materially affects the tested behavior or interface.

## Required Sync Gates

- **Config schema**: Any change to `src/config/schema.ts` (`OcmmConfigSchema`, `HOOK_NAMES`, `AGENT_NAMES`, `COMMAND_NAMES`, etc.) MUST run `pnpm run gen-schema` and include updated `schema.json` in the same commit (enforced by `.github/workflows/schema.yml`).
- **v1 prompts and skills**: Any change under `prompts/v1/` or `skills/v1/` MUST update `docs/v1-maintenance.md` in the same commit, and vice versa.
- **Codex plugin bundle**: Never hand-edit `.agents/plugins/marketplace.json`, `.codex/agents/`, or `plugins/deepwork/`. Regenerate committed release bundles with `pnpm run build:ts && pnpm run gen:codex-plugin --release` (uses source defaults and ignores local OCMM config and project `.mcp.json`). Keep the default `lsp` MCP plugin-local (`./dist/cli/ocmm-lsp.js`). For customized personal installs, generate into `.codex/local-plugin/` via `generateCodexPlugin` (see `README.md` → *Codex adapter*) and never commit it.

## Tests and Final-State Discipline

- **Tests**: Extend existing `src/**/*.test.ts` suites and table-drive closely related cases. Test observable behavior, public/protocol contracts, and real safety/input boundaries. Avoid prose/doc/constant-table mirrors, incidental file/lockfile/environment snapshots, self-proving assertions, and production hooks added solely for tests.
- **Updates and removals**: Update affected tests and fixtures in the same change. When removing a feature, helper, or subsystem, delete its dedicated tests and orphaned fixtures instead of asserting its absence.
- **Temporary artifacts**: Keep ad-hoc repros, one-off probe/smoke scripts, debug harnesses, and scratch evidence out of `src/`, `scripts/`, and Git history; run disposable probes in task-owned temp directories and clean them up when done.
- **Final-state docs and Git boundaries**: Docs, comments, `docs/superpowers/{specs,plans}/`, and commits describe final requirements and behavior — not development journals or rejected alternatives. Keep short-lived coordination and reports in conversation. Git commits are the compatibility boundary; Git writes require explicit authorization.

## Release Workflow

`.github/workflows/release.yml` runs two independent lanes (npm Trusted Publishing via GitHub Actions OIDC; no `NPM_TOKEN`):

- **`ocmm-lsp-vA.B.C`**: Triggered by tags matching `crates/ocmm-lsp/Cargo.toml` version; builds and publishes 8 native platform packages and GitHub Release assets.
- **`vX.Y.Z`**: Triggered by tags matching `package.json` version; bundles the already-published `ocmm-lsp-v<lspVersion>` release pinned in `package.json.ocmm.lspVersion`.

Release invariants:
1. After bumping `package.json` version, run `pnpm run build:ts && pnpm run gen:codex-plugin --release` and commit `.agents/plugins/marketplace.json`, `.codex/agents`, and `plugins/deepwork` in the **same commit** as the version bump before tagging `vX.Y.Z`.
2. Workflow success and the published Release are both required. Verify both from the released checkout with:
   ```powershell
   gh run view <run-id> --repo hugefiver/ocmm
   gh release view <tag> --repo hugefiver/ocmm
   ```
   The run must succeed and the Release must be non-draft with every lane-required asset. Registry metadata is not a completion check.
3. Never move, delete, or recreate a tag or overwrite assets after any partial publication. Full lane details and the unpublished-tag replacement exception live in `README.md` → *Release* and `docs/archive/AGENTS-2026-12-14.md`.

## Live Integration and Smoke Tests

- Always run live OpenCode tests in an isolated temp directory (e.g. `$env:LOCALAPPDATA\Temp\opencode\ocmm-test`) with `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, and `XDG_CACHE_HOME` redirected inside it. Confirm isolation with `opencode debug paths`, treat test configs/credentials/logs as disposable, and delete the temp directory afterward.
- Set `OCMM_DEBUG=1` to enable `[ocmm]` info/debug logs (`debug: true` in config alone does not surface them).
- Smoke-test the built LSP MCP wrapper:
  ```powershell
  '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node dist\cli\ocmm-lsp.js mcp
  ```
- Full step-by-step live integration runbook (sample `opencode.json`, `ocmm.jsonc`, and hook log checklist): `docs/archive/AGENTS-2026-12-14.md#live-integration-test`.

## References

- Architecture, routing, hook flow, and fallback design: `docs/architecture.md`
- Configuration, hook defaults, Codex local install, and release procedure: `README.md`
- Authoritative config schema and hook/agent/command names: `src/config/schema.ts`
- OpenCode `v1` prompt/skill inventory and contracts: `docs/v1-maintenance.md`
- Archived full `AGENTS.md`: `docs/archive/AGENTS-2026-12-14.md`
