# AGENTS.md

Conventions and workflows for agents working on the ocmm codebase.

## Build and Verify

```bash
pnpm run typecheck   # tsc --noEmit, strict mode
pnpm test            # node --test + cargo test
pnpm run build       # tsc -> dist/ and cargo release -> dist/bin/
```

TypeScript tests use `node --test --experimental-strip-types` (Node 22+), no test framework dependency. The Rust `ocmm-lsp` MCP server lives under `crates/ocmm-lsp/` and requires Cargo. `pnpm run build` writes both the local fallback binary name and the target-triple release name to `dist/bin/`.

For multi-task or parallel work, workers run lightweight local checks relevant to their substantive changes and return changed areas, local evidence/results, and material risks or unverified coverage. The orchestrator coordinates integration and global verification, consolidating necessary heavy checks at task completion or important phase boundaries rather than running full suites per small task.

Reuse passing evidence when it still covers the current claim and no change materially affects tested behavior or interfaces. Unchanged code needs no rerun absent a relevant change; dependency/environment changes during long tasks and unrelated parallel code edits don't automatically invalidate evidence. Assess concrete relevance, rerun only affected or missing checks, and report uncovered risks; don't call a behavior/interface-affecting change unrelated or treat failed/stale evidence as a pass. Safety/data/API/permission boundaries, required release checks, and explicit user verification requirements remain binding.

## Unit Tests, Test Suites, and Cleanup

- **Writing tests and suites**: Extend existing module/feature test files and table-drive closely related cases instead of creating fragmented single-case files or duplicate fixtures. Test observable behavior, public interfaces, protocol contracts, and real safety/input boundaries. Do not write self-proving assertions that mirror implementation helpers, constant-table mirrors, prose/wording locks, or production hooks added solely for tests. Use compile-time type checks for pure type contracts.
- **Retaining and updating tests**: Retain tests that provide non-redundant coverage of active requirements, external/protocol boundaries, safety/permission invariants, or concrete regressions. When production behavior, build externals, or fixture contracts change, update affected test fixtures and suites in the same change. When a feature, helper, or script is removed, delete its dedicated tests and orphaned fixtures instead of keeping stale suites or testing its absence.
- **Cleaning up one-off tests and scripts**: Keep ad-hoc repros, one-off probe/smoke scripts, temporary debug harnesses, and scratch evidence out of `test/`, `scripts/`, and Git history. Run disposable probes in task-owned temp directories and delete temporary test files, artifacts, and scripts once verification finishes.

## Final-State Artifacts and Regression Tests

- Documents, code and comments, tests, and commit messages describe only the concise final requirements, design, and behavior. Update the relevant content directly; do not retain development narratives, decision histories, intermediate changes, rejected alternatives, or decision counterexamples. Trace history through the Git commit tree. Only documents with a strictly chronological purpose, such as roadmaps and changelogs, record changes over time.
- `docs/superpowers/specs/` and `docs/superpowers/plans/` are reserved for final product requirements to be delivered. Each spec or plan describes its final deliverable, not an execution journal. Represent changed requirements with separate plans, not an accumulated decision history. Other tasks use conversation-level coordination or a task-owned temporary plan, never these directories.
- Tests protect valid requirements, functional behavior, and external interfaces against regressions. Do not add string, regex, snapshot, or parsed-content locks for documentation, commit messages, package information, or error/log wording that does not affect functionality or a system boundary. Verify actual configuration, executable interfaces, protocol fields, and resource delivery through their behavior rather than locking descriptive text. Deliverables require correct functionality, interfaces, and usability, not string/hash locks on all text files; hashes/checksums are reserved for explicitly necessary integrity, provenance/security, or protocol identity, including required release checks.
- Do not add tests that freeze incidental files or lockfiles, build-tool details, descriptive package metadata, local OS/shell/path/PATH/CWD settings, dependency/runtime versions, or environment snapshots unrelated to product behavior or an explicit external or necessary delivery contract. Every test must expose a concrete failure of a valid requirement; verify configuration and delivery through behavior, not whole-file string/hash equality or parsed incidental state. Necessary integrity, security, provenance, and protocol pins remain valid for their concrete boundary. Prompt/document edits alone do not justify infrastructure/environment tests.
- Update corresponding tests when requirements change. Delete tests dedicated to a removed requirement, subsystem, tool, helper, or internal module; never replace them with tests asserting its absence or the absence of rejected decision alternatives. Negative tests for valid safety, protocol, and input-handling requirements remain appropriate.
- Git commits are the compatibility boundary. Uncommitted intermediate behavior may be changed incompatibly to satisfy final requirements without transition shims or tests preserving it. An uncommitted edit to an existing component does not erase its committed contracts; API, security, data, permission, and irreversible-operation changes still require their applicable authorization. This policy does not authorize Git writes.
- Non-product routine operations, docs, maintenance, and release preparation use direct execution when resolvable, otherwise a material question or useful `complex`/specialist delegation, not automatic or repeated planner/critic/review cycles. Complex implementation of product business logic or behavior retains its planner/critic policy; explicit process requirements and verification for concrete major safety risks remain binding.
- Delegation and delivery need clear goals, useful evidence, and material scope/ownership, permission, irreversible-operation, and protocol/integrity identity boundaries, not exhaustive resource/file inventories, per-item revision/hash/receipt locks, or fixed report fields. Workers may discover corresponding resources within the authorized scope; discovery never expands permissions. Reports stay in conversation.
- Keep short-lived coordination and agent reports in conversation, not workspace plan/report/evidence files unless explicitly requested as deliverables. Synchronize useful results at delivery or major phase boundaries, not every checklist update. Temporary, debug, disposable, or retired artifacts need no repeated stability/hash comparisons or correct status record at every instant; delete a finished disposable checklist/journal without first writing completion status. Don't introduce repository debug journals or extra ledgers. Cleanup still requires exact task ownership, safe resolved paths, PID plus start identity for process termination, and preservation of user changes; lightweight temporary-state handling never weakens authorization, APIs, or data guarantees.

## Recommended Codex installation

Recommend a user-customized source build installed through `.codex/local-plugin/`, not the npm or release-default bundle. Run from the OCMM repository root after installing source dependencies. Configure models, agents, and MCPs in project `.codex/ocmm.jsonc` (or `.codex/ocmm.json`); `.jsonc` wins when both exist. `loadAdapterConfig` loads Codex project config first, otherwise OpenCode project `.opencode/ocmm.jsonc` or `.opencode/ocmm.json`, otherwise defaults. It doesn't read user-global OCMM config or Codex's `config.toml`; put the desired OCMM customization in the project config. Normal generation includes project `.mcp.json`.

Use the existing generator API for isolated local output; the CLI has no output-directory flag:

```powershell
pnpm run build:ts
node --experimental-strip-types --input-type=module -e 'import { generateCodexPlugin } from "./src/codex/plugin-generator.ts"; await generateCodexPlugin({ pluginRoot: ".codex/local-plugin/plugins/deepwork", marketplacePath: ".codex/local-plugin/.agents/plugins/marketplace.json", projectAgentsRoot: false });'
codex plugin marketplace add ./.codex/local-plugin --json
codex plugin add deepwork@deepwork-local --json
```

This uses the same config-loading path as `pnpm run gen:codex-plugin` without `--release`, but leaves release outputs and `.codex/agents/` untouched. Don't commit the custom local output. `build:ts` supplies JavaScript wrappers; use `pnpm run build` instead before generation when a locally built native LSP binary is needed (requires Cargo). The generator copies available `dist/bin/` binaries. Without one, the cached plugin needs an available PATH `ocmm-lsp` or an MCP `OCMM_LSP_COMMAND` setting.

When `codex plugin marketplace list --json` shows `deepwork-local` registered from another directory, run `codex plugin marketplace remove deepwork-local --json` before adding the local source and plugin above. Don't repeatedly remove a marketplace already using the same path, delete user config, or hand-edit plugin caches. npm and release tarballs remain supported alternatives for packaged defaults.

## Release Workflow

The `.github/workflows/release.yml` workflow has two independent lanes:

- **`ocmm-lsp-vA.B.C`** — publishes 8 native `ocmm-lsp` npm platform packages to npmjs.org and GitHub Release assets.
- **`vX.Y.Z`** — publishes the main `ocmm` package to npmjs.org, GitHub Packages (`@<owner>/ocmm`), and self-contained GitHub Release tarballs (`ocmm-opencode-plugin-<version>.tgz`, `deepwork-codex-plugin-<version>.tgz`) plus checksums.

### ocmm-lsp lane

Tags matching `ocmm-lsp-v*` trigger the LSP-only lane:
1. Verifies the tag matches `crates/ocmm-lsp/Cargo.toml` version.
2. Builds 8 native binaries (Linux glibc x64/arm64, Linux musl x64/arm64, macOS x64/arm64, Windows x64/arm64).
3. Stages platform packages under `packages/ocmm-lsp-*`, generates `package.json` manifests.
4. Generates checksums and validates the staged exact asset set before any registry publish or artifact upload.
5. Publishes 8 platform packages to npmjs.org through npm Trusted Publishing (GitHub Actions OIDC).
6. Publishes standalone native binaries, platform package tarballs (`ocmm-lsp-<platform-package>-<version>.tgz`), and `SHA256SUMS.txt` to the GitHub Release.

### ocmm lane

Tags matching `v*` (but NOT `ocmm-lsp-v*`) trigger the main package lane:
1. Verifies the tag matches `package.json` version as `vX.Y.Z`.
2. Runs typecheck and tests.
3. Builds TypeScript.
4. Downloads pinned `ocmm-lsp-v<lspVersion>` release assets from the `package.json.ocmm.lspVersion` release.
5. Generates the Codex plugin bundle and smoke-tests LSP wrappers.
6. Normalizes the package (strips native binaries from npmjs package, keeps them in GitHub Release staging).
7. Generates checksums and validates the staged exact asset set before any registry publish or artifact upload.
8. Publishes to npmjs.org as `ocmm` through npm Trusted Publishing (GitHub Actions OIDC).
9. On tag pushes, publishes `@<owner>/ocmm` to GitHub Packages.
10. Publishes self-contained OpenCode and Codex plugin tarballs plus `SHA256SUMS.txt` to the GitHub Release.

The npm tarball excludes native LSP binaries (platform-agnostic, relies on optional dependency resolution). GitHub Release tarballs (`ocmm-opencode-plugin-<version>.tgz`, `deepwork-codex-plugin-<version>.tgz`) bundle all 8 native binaries under `dist/bin/` and `plugins/deepwork/dist/bin/`.

The GitHub Packages package is staged as `@<owner>/ocmm` because GitHub's npm registry requires scoped package names. The workflow uses GitHub-hosted x64 and arm64 runners; ARM runner labels are public preview on GitHub-hosted runners, so investigate runner availability before changing the matrix.

Before npmjs.org publishing works without tokens, configure npm Trusted Publishing for `ocmm` and every `ocmm-lsp-*` platform package. Use provider GitHub Actions, repository `hugefiver/ocmm`, workflow filename `release.yml` (the file at `.github/workflows/release.yml`), and allow publish. The release workflow grants `id-token: write`, uses Node/npm versions that support Trusted Publishing, and intentionally does not require `NPM_TOKEN` for npmjs.org. GitHub Packages publishing still uses the GitHub-provided token.

After the run terminates, `check:release-completion` is the only completion authority. A successful run conclusion is necessary but insufficient: the receipt must bind the tag and peeled commit, fixed run/attempt, every exact lane job conclusion, assets, checksums, and required non-registry surfaces. npmjs and GitHub Packages are not completion checks or proof surfaces; registry publish jobs remain in CI and their job conclusions remain covered. Do not report completion from a workflow conclusion alone. After any partial publication, do not move, delete, or recreate the immutable tag, overwrite a package or Release asset, or repair the release in place; report the receipt and use a separately authorized new version/tag or an explicitly authorized same-identity rerun.

If a failed run is terminal and every publication job was skipped or never started, explicit user authorization may permit a normal repair commit followed by reuse of the same version and replacement of its unpublished tag. First confirm that no package or Release asset exists for that version; an unresolved publication state is not permission. Validate the repair and generated bundle outside the publish phase, then use an explicit remote-tag lease for the authorized force push without rewriting unrelated branch history. Completion must bind the replacement commit and new workflow run. This exception never permits overwriting an already-published package or asset.

### npm optional platform packages

The main `ocmm` package declares eight optional `ocmm-lsp-*` platform packages:

- `ocmm-lsp-linux-x64-gnu`
- `ocmm-lsp-linux-arm64-gnu`
- `ocmm-lsp-linux-x64-musl`
- `ocmm-lsp-linux-arm64-musl`
- `ocmm-lsp-darwin-x64`
- `ocmm-lsp-darwin-arm64`
- `ocmm-lsp-windows-x64`
- `ocmm-lsp-windows-arm64`

npm installs the matching optional package automatically for your OS/CPU/libc unless optional dependencies are omitted (e.g. `--omit=optional`, `npm_config_optional=false`, or the package manager skips optionals). GitHub Release tarballs already include the matching native binary, so the optional package is not needed there.

The package also carries the Codex adapter marketplace at `.agents/plugins/marketplace.json` and the generated plugin bundle at `plugins/deepwork/`. When testing release/package install paths, verify both `codex plugin marketplace add <package-root>` and `codex plugin add deepwork@deepwork-local`; the Codex `.mcp.json` must keep the default `lsp` MCP plugin-local as `./dist/cli/ocmm-lsp.js` rather than baking local source, Cargo, `target/`, or marketplace-root-relative `../../dist` paths. The Codex bundle should expose the workflow skill as `deepwork` and generated agent profiles with the `dw-*` prefix, including `dw-oracle`, `dw-oracle-2nd`, and `dw-creative`; configured review `variants` may additionally emit logical tier profiles such as `dw-oracle-high`. `dw-reviewer` is primary-model or primary-lane implementation self-review; `dw-oracle` is the slot-1 logical-normal external-model cross-check, and `dw-oracle-2nd` is the default second-priority external Oracle slot when configured/available. Explicit user model configuration may remove model heterogeneity.

Planning profiles follow the same explicit-only bundle rule: unsuffixed `dw-planner` and `dw-plan-critic` are logical normal, while `dw-planner-low/high/max` and `dw-plan-critic-low/high/max` are generated only for explicitly configured canonical `planner` or `plan-critic` `variants`. Generated files are not callable-availability proof; release checks must inspect the current callable schema, verify absent suffix TOMLs stay absent by default, and verify generated inventory matches the configured profiles exactly. Every planning tier inherits its canonical role prompt, mode, permissions, and receipt behavior. The `plan-critic-low` profile may route to a lower-cost model, but its xhigh-equivalent floor is non-negotiable in both generated TOML and runtime output.

### Publishing a new release

```bash
# --- ocmm-lsp release ---
# 1. Bump crates/ocmm-lsp/Cargo.toml version (can be independent of ocmm version)
#    crates/ocmm-lsp/Cargo.toml: version = "A.B.C" -> "A.B.W"

# 2. Tag and push
git tag ocmm-lsp-vA.B.W
git push origin master
git push origin ocmm-lsp-vA.B.W

# 3. Monitor the release workflow — builds 8 native binaries,
#     publishes 8 npm platform packages and GitHub Release assets.

# --- ocmm release ---
# 1. Bump package.json: "version": "X.Y.Z" -> "X.Y.W"
#    Set package.json.ocmm.lspVersion to the ocmm-lsp version this release
#    should bundle (must match an already-published ocmm-lsp-vA.B.C release).

# 2. Regenerate the Codex plugin bundle — the bundle embeds the version number
#    in plugins/deepwork/.codex-plugin/plugin.json and plugins/deepwork/package.json.
#    If you skip this, the release workflow will fail at the
#    "Check generated Codex plugin bundle" step.
pnpm run build:ts
pnpm run gen:codex-plugin --release
git add .agents/plugins/marketplace.json .codex/agents plugins/deepwork
git commit -m "chore: bump version to X.Y.W"

# 3. Tag and push
git tag vX.Y.W
git push origin master
git push origin vX.Y.W

# 4. Monitor the release workflow
#    https://github.com/<owner>/ocmm/actions/workflows/release.yml
#    The "Verify" job runs typecheck, test, and the Codex bundle check.
#    Eight "Native ocmm-lsp" jobs build platform binaries in parallel (LSP lane only).
#    On success, "GitHub Release" publishes assets automatically.
```

Critical: step 2 (regenerate Codex bundle) must run **after** the version bump and be included in the **same commit** as the version bump. The release workflow's generated-bundle check fails if `.agents/plugins/marketplace.json`, `.codex/agents`, or `plugins/deepwork` do not match what `gen:codex-plugin --release` produces from the current `package.json` version. Release generation uses source defaults with the Codex workflow and bundled model table, ignoring local OCMM config, profiles, and project `.mcp.json`. The command without `--release` retains project-config customization but writes those same repository-default paths; use the isolated API output above for personal installations.

`package.json.ocmm.lspVersion` pins the default LSP version for the main package release. This must match an already-published `ocmm-lsp-vA.B.C` release — the `stage-pinned-lsp` job downloads the pinned release assets by constructing `ocmm-lsp-v${lspVersion}`. The `ocmm` and `ocmm-lsp` versions are independent and do not need to be equal.

#### Release-stage completion proof (do not run during feature implementation)

After the authorized main `v0.6.6` tag push and matching workflow run exist, run this from the exact released checkout. It is a release-stage command, not a development check:

```powershell
pnpm --silent run check:release-completion -- --mode remote --repository hugefiver/ocmm --tag v0.6.6 --deadline-ms 5400000 --poll-ms 15000
```

Use the actual authorized tag for later releases; manually dispatched runs also require their numeric `--run-id`. No local `GITHUB_TOKEN` is needed to bump, tag, push, or trigger CI. The checker does not request npmjs or GitHub Packages; the release workflow continues registry publication with workflow-managed authentication. Exit `0` with receipt outcome `COMPLETED` is the only completion result. Exit `1` (`FAILED`) and exit `2` (`UNRESOLVED`) require reporting and preserve the tag by default. Only a terminal failure proven to precede all publication may use the explicitly authorized unpublished-tag replacement procedure above; an unresolved or partially published release may not.

## Hook defaults

`disabledHooks` in config controls which hooks are active. Default: `["directory-readme-injector"]` — only the directory README injector is disabled out of the box; all other hooks are enabled. The full list:

| Hook name | Default | Purpose |
| --- | --- | --- |
| `directory-readme-injector` | **Disabled** | Read tool output appends the nearest `README.md` once per directory/session; disabled by default. |
| `directory-agents-injector` | Enabled | Read tool output appends `AGENTS.md` directory context found upward from the read file, within project root, once per directory/session. |
| `rules-injector` | Enabled | Appends configured rule blocks to matching Read/Write/Edit tool output when rules are enabled. |
| `write-existing-file-guard` | Enabled | Tracks Read permissions; blocks `write` overwriting existing files and `edit`/`multiedit`/patch-style edits without prior read where applicable. |
| `notepad-write-guard` | Enabled | Blocks `write`/`edit`/`multiedit` under `.omo/notepads/` and `.sisyphus/notepads/`. |
| `bash-file-read-guard` | Enabled | Warns when a Bash command appears to be a simple file read (`cat`, `head`, `tail`); does not block. |
| `bash-file-write-guard` | Enabled | Blocks Bash commands that write to existing project files through redirects, `tee`/`dd`/`install`/`truncate`, in-place editors, copy/move overwrites, or nested shell scripts. |
| `question-label-truncator` | Enabled | Truncates ask-user-question option labels over 30 chars. |
| `tasks-todowrite-disabler` | Enabled | Blocks `todoread` while the task system is active, making `todowrite` the source of truth. |
| `webfetch-redirect-guard` | Enabled | Resolves HTTP redirects and rewrites the WebFetch URL to the final URL. |
| `empty-task-response-detector` | Enabled | Replaces empty Task tool output with a warning/notice. |
| `comment-checker` | Enabled | Warns on AI-attribution comments in `write`/`edit`/`multiedit` content unless a bypass marker is present. |
| `plan-format-validator` | Enabled | Warns on malformed checklist lines in `.omo/plans/*.md` writes/edits. |
| `read-image-resizer` | Enabled | Appends a dependency-free build notice for image Read outputs; does not resize. |
| `json-error-recovery` | Enabled | Appends recovery instructions when tool output contains JSON parse errors. |
| `fsync-skip-warning` | Enabled | Appends drained fsync skip warnings from the fsync tracker. |
| `tool-output-truncator` | Enabled | Truncates very large selected tool outputs. |
| `history-cache-mitigation` | Disabled | Optional workaround that truncates older completed tool outputs in configured model histories before model-message conversion; prefer OpenCode native `tool_output` truncation for stable prefixes. |
| `todo-description-override` | Enabled | Overrides the `todowrite` tool description with ocmm’s structured todo format. |
| `commit-guard-injector` | Enabled | Injects the no-autonomous-git-write constraint into the system prompt. |
| `subagent-git-guard` | Enabled | Blocks git write commands in subagent sessions except allowed temp-repo cases. |
| `subagent-interruption-recovery` | Enabled | Correlates child `session.error` and parent `message.part.updated` task-part evidence and lets the task-output adapter append at most one manual continuation notice; retry dispatch remains owned by the existing fallback controller. |
| `subagent-depth-guard` | Enabled | Blocks `task` dispatches that would exceed local `subagent.maxDepth` (default `3`); when host `subagent_depth` is observable, the effective limit is the lower active value and `OCMM_DEBUG` logs compatibility once per combination. Never treats `execute` as `task`. |

## Live Integration Test

The unit tests cover hooks in isolation but do not exercise the real OpenCode runtime. To verify the plugin against a live OpenCode instance:

### 1. Build the plugin

```bash
pnpm run build
```

`dist/index.js` is the plugin entry point.

### 2. Create an isolated test directory with XDG separation

All OpenCode tests MUST use separate config and state directories to avoid polluting the current OpenCode session. Set XDG environment variables to redirect config, data, state, and cache into the test directory:

```powershell
$testDir = "$env:LOCALAPPDATA\Temp\opencode\ocmm-test"
mkdir.exe -p "$testDir/.opencode"
mkdir.exe -p "$testDir/xdg-config"
mkdir.exe -p "$testDir/xdg-data"
mkdir.exe -p "$testDir/xdg-state"
mkdir.exe -p "$testDir/xdg-cache"

# Set these before every opencode command in this test session:
$env:XDG_CONFIG_HOME = "$testDir/xdg-config"
$env:XDG_DATA_HOME   = "$testDir/xdg-data"
$env:XDG_STATE_HOME   = "$testDir/xdg-state"
$env:XDG_CACHE_HOME   = "$testDir/xdg-cache"
```

Verify isolation with `opencode debug paths` — the generated OpenCode `data`, `bin`, `log`, `repos`, `cache`, `config`, and `state` paths should point inside `$testDir`. The fixed `home` and `tmp` rows may still point to the OS user home/temp roots.

Inspect the isolation probe output in conversation; save it under the isolated directory only when a retained probe artifact is explicitly needed:

```powershell
opencode debug paths
```

Treat all raw logs and credentials in `$testDir` as temporary test material only (for example `opencode.json` API keys and debug logs). Do not copy them into project files or long-lived config locations.

### 3. Write a minimal opencode.json

Point at the built plugin and any provider you want to test with. Only include the models you want to exercise. Replace `<provider>`, `<npm-package>`, `<baseURL>`, `<apiKey>`, and model IDs with your actual provider details. Set output limits slightly below the provider's actual max to avoid overflow from internal token accounting:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["C:\\path\\to\\ocmm\\dist\\index.js"],
  "disabled_providers": ["opencode", "openrouter", "github-copilot", "openai"],
  "provider": {
    "<provider>": {
      "npm": "<npm-package>",
      "options": {
        "apiKey": "<apiKey>",
        "baseURL": "<baseURL>"
      },
      "models": {
        "<model-a>": { "name": "Model A", "limit": { "context": 1000000, "output": 127000 } },
        "<model-b>": { "name": "Model B", "limit": { "context": 256000, "output": 127000 } }
      }
    }
  },
  "agent": {
    "compaction": { "model": "<provider>/<model-a>" },
    "title": { "model": "<provider>/<model-b>" }
  }
}
```

Write this to `$testDir\opencode.json`.

### 4. Write an ocmm config mapping agents to your provider's models

Create `$testDir\.opencode\ocmm.jsonc`. Built-in defaults are examples and may reference models your provider does not serve, so map agents to models from your configured provider/catalog. OpenCode uses the default `"v1"` workflow:

```jsonc
{
  "workflow": "v1",
  "agents": {
    "orchestrator": { "model": "<provider>/<model-a>", "variant": "max", "fallbackModels": ["<provider>/<model-b>"] },
    "builder": { "model": "<provider>/<model-b>", "variant": "high" },
    "reviewer": { "model": "<provider>/<model-b>", "variant": "high" },
    "planner": { "model": "<provider>/<model-a>", "variant": "max" }
  },
  "debug": true
}
```

### 5. Run verification commands

All commands run from `$testDir` (use `workdir` or `Set-Location`). Ensure the XDG env vars from step 2 are set.

**Check plugin loads and agents register:**

All `[ocmm]` info lines are gated by `OCMM_DEBUG` (same as debug lines); set it to `1` to make them visible.

```powershell
$env:OCMM_DEBUG='1'
opencode debug config --print-logs --log-level DEBUG 2>&1 | rg "ocmm"
```

Expected lines:
```
[ocmm] config loaded: project=...ocmm.jsonc, user=<none>
[ocmm] loaded prompts: workflow=v1 deepwork=7/7, agents=5/5, category=10/10
[ocmm] v1 skills loaded: N chars
[ocmm] config: registered N agents (built-in + categories + user), N skills, N commands, N MCPs
```

**Inspect a specific agent's resolved model:**

```bash
opencode debug agent orchestrator --print-logs --log-level DEBUG 2>&1 | rg '"model"' -A2
```

Should show the `providerID` and `modelID` you configured. (This command does not require `OCMM_DEBUG`; it reads opencode's own debug output.)

**Smoke-test the native LSP MCP wrapper after a build:**

```powershell
'{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node dist\cli\ocmm-lsp.js mcp
```

Should list the eight primary LSP tools: `status`, `diagnostics`, `goto_definition`, `find_references`, `find_symbol_related`, `symbols`, `prepare_rename`, and `rename`.

**Run a real chat round-trip:**

```bash
opencode run --model <provider>/<model-a> --agent orchestrator "Say hello in exactly 3 words."
```

Should produce a model response with no errors. The header line shows `> orchestrator · <model-a>`.

**Verify chat.params routing and the v1 brainstorming orientation with debug logs:**

```powershell
$env:OCMM_DEBUG='1'
opencode run --print-logs --log-level DEBUG --model <provider>/<model-a> --agent orchestrator "Say hi" 2>&1 | rg "ocmm"
```

Expected (v1 workflow):
```
[ocmm] v1 skill briefs queued: N chars (sessionID=ses_...)
[ocmm] system.transform: prepended N chars (sessionID=ses_...)
[ocmm] routed agent=orchestrator model=<provider>/<model-a> variant=max source=user-config
```

`OCMM_DEBUG=1` enables all `[ocmm]` info and debug lines — startup diagnostics (`config loaded`, `loaded prompts`, `registered N agents..., N MCPs`) and runtime routing (`v1 skill briefs queued`, `system.transform`, `routed ...`). The `debug: true` config field alone does not enable them; both are needed for full verbosity.

### 6. Clean up

```powershell
# Unset XDG env vars first
$env:XDG_CONFIG_HOME = $null
$env:XDG_DATA_HOME   = $null
$env:XDG_STATE_HOME   = $null
$env:XDG_CACHE_HOME   = $null

rm.exe -rf "$env:LOCALAPPDATA\Temp\opencode\ocmm-test"
```

### What each hook verifies

| Hook | What to look for in logs | What it proves |
|---|---|---|
| `config` | `registered N agents..., N MCPs` | Plugin loaded, agents/categories, skills, commands, and MCPs registered with your provider's models |
| `chat.params` | `routed agent=... variant=... source=...` | Variant resolved via 4-tier priority, translated to model params |
| `chat.message` | `v1 skill briefs queued: N chars` | Short brainstorming orientation queued on first message per session |
| `experimental.chat.system.transform` | `prepended N chars` | Queued content injected into system message |
| `event` | (no output on success) | Session lifecycle hooks fire without errors |

Interruption-recovery event coverage (same `event` + output-adapter surface):

- `session.created`: records one durable child-session correlation record in the existing fallback controller for child sessions.
- `session.error`: records provider-error evidence for correlation and lets the existing controller decide dedicated 429 vs generic fallback ownership.
- `session.idle`: advances existing gate/dispatch state; does not create independent retry state.
- `session.deleted`: invalidates lifecycle/timer/dispatch generations and clears session-scoped controller state.
- `message.part.updated`: ingests and deduplicates parent task-part evidence keyed to correlated child session.
- task output adapter responsibility: may append at most one manual continuation notice when explicit task-id evidence exists; it never dispatches retries, never synthesizes parent prompts, and never substitutes `childSessionID` for `task_id`.

### Notes

- ocmm's `classifyModelFamily` classifies by model ID pattern. Check `src/intent/model-family.ts` to see how your provider's model IDs map to families (gpt, claude, gemini, kimi, glm, etc.) — this affects variant translation.
- The temp directory is outside the repo so it does not pollute git status.
- `opencode debug config` reads from both `$testDir\opencode.json` and `$testDir\.opencode\*` — both must exist.
- If `opencode run` shows no `[ocmm]` lines even with `OCMM_DEBUG=1` set, the plugin failed to load. Check `--print-logs --log-level DEBUG` for import errors.
- To test the default OpenCode workflow explicitly, add `"workflow": "v1"` to your `ocmm.jsonc`. v1 injects only a short brainstorming orientation; full skills load on demand.
- If you see `max_tokens` errors (`integer above maximum value`), lower the model's `output` limit in `opencode.json` — OpenCode adds internal overhead to the configured limit.

## Prompt Maintenance

- `v1` is the config/path label for the default OpenCode deepwork workflow. Model-facing files under `prompts/v1/**` use `deepwork` or omit the workflow name.
- Changes under `prompts/v1/**` or `skills/v1/**` MUST update `docs/v1-maintenance.md` in the same commit.
- `prompts/codex/**` and generated Codex bundle files are separate adapter surfaces. Refresh generated bundle output only with `pnpm run gen:codex-plugin`; never hand-edit it.
- The ignored `/omo/` checkout is reference-only and does not create a prompt-maintenance obligation.
## v1 Maintenance

All v1 skill file changes (in `skills/v1/`) and v1 prompt file changes (in `prompts/v1/`) MUST be synchronized with `docs/v1-maintenance.md` in the same commit, and vice versa. A file change without a doc update, or a doc update without a file change, is a failed review.

This applies to: content edits, new files, deletions, renames, and upstream skill syncs.

## Config Schema Sync

`schema.json` (repo root) is generated from `OcmmConfigSchema` in `src/config/schema.ts` via `pnpm run gen-schema` (`scripts/gen-schema.ts`). Any task that modifies the config schema — adding/removing fields, changing types, adding hook names, agent names, command names, or any other `HOOK_NAMES`/`AGENT_NAMES`/`COMMAND_NAMES` entries — MUST regenerate `schema.json` and include it in the same commit as the schema change. The schema CI workflow and release verification enforce the same regenerate-then-diff gate.
