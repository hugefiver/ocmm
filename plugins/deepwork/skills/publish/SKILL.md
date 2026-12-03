---
name: publish
description: "Use only for an explicitly authorized ocmm release; require complete publication proof, preserve published identities, and handle unpublished failures only with explicit repair and tag-replacement authorization."
---

# Publish ocmm

Use this skill only after the user explicitly authorizes an ocmm release action. Loading the skill does not authorize a version change, Git write, workflow trigger, package publish, or GitHub Release mutation.

## Completion contract

Workflow terminal success is not release completion. A release is complete only when `pnpm --silent run check:release-completion` returns exit `0` and its JSON receipt has `outcome: "COMPLETED"`.

The receipt must bind one lane, exact tag/version, peeled tag commit, fixed `release.yml` run and attempt, lane-correct job conclusions, exact non-empty Release assets, complete downloaded SHA-256 verification, and every lane-required non-registry surface. Main releases also require the pinned LSP Release to exist. npmjs and GitHub Packages are not completion checks or proof surfaces; registry publish jobs remain part of CI and their job conclusions remain covered by the workflow contract.

Never describe `FAILED`, `UNRESOLVED`, a nonterminal run, terminal workflow success without post-publication proof, or a partial surface set as complete.

## Ship-only behavior

- Do not start a code review, change code, repair a failed workflow, or open a fix loop while publishing.
- Do not use a workstation to overwrite registry packages or GitHub Release assets.
- Once any package or Release asset has been published, never move, delete, or recreate its tag or overwrite the published artifact.
- A failed run that terminated before publication may be repaired outside the publish phase. Reusing its version and replacing its tag requires explicit user authorization for both the repair and force push, evidence that every publication job was skipped or never started, and confirmation that no package or Release asset exists for that version. Uncertain publication state does not qualify.
- For an authorized unpublished-tag replacement, validate the repaired commit and generated bundle first, preserve unrelated branch history, and constrain the force push with an explicit lease on the observed remote tag identity. Bind completion checks to the replacement commit and its new run; never reuse the failed run's receipt as proof.
- Otherwise use a separately authorized new version/tag, or an explicitly authorized workflow rerun that preserves the same tag identity.
- Continue observing independent surfaces after one surface fails so the final report describes the full partial state.

## Required invocation

For a main tag push, run from the exact released checkout after the tag and matching run exist:

```powershell
pnpm --silent run check:release-completion -- --mode remote --repository hugefiver/ocmm --tag v0.6.6 --deadline-ms 5400000 --poll-ms 15000
```

Use the actual authorized tag for releases after `v0.6.6`. For a manually dispatched run, also pass its numeric `--run-id`; the run must itself be bound to the tag branch and peeled SHA.

No local `GITHUB_TOKEN` is needed to bump, tag, push, or trigger CI. The completion checker does not request npmjs or GitHub Packages, while the release workflow continues its registry publication attempts with workflow-managed authentication.

Do not echo the token. Do not paste registry bodies, Authorization headers, or signed asset URLs into chat or evidence.

## Outcome handling

### COMPLETED

Report the tag, peeled SHA, fixed run ID/attempt/URL, lane, exact asset names, and checksum status from the receipt. Only this outcome permits the phrase “release complete.”

### FAILED

Report every surface status and safe error code. Preserve the tag by default and do not repair inside the publish phase. A terminal, demonstrably unpublished failure may enter the explicitly authorized repair and tag-replacement path above; a partial publication may not.

### UNRESOLVED

Report every required non-registry surface lacking proof, the retained tag/SHA/run-ID/run-attempt identity, and whether the cause is propagation, retryable HTTP/network state, or deadline. A later checker rerun may resume proof without changing the tag.

## Codex Compatibility

- When this skill mentions TodoWrite, use Codex `update_plan`.
- When this skill mentions OpenCode `task(...)`, preserve its task contract and use the current callable Codex dispatch route.
- When this skill mentions OpenCode-specific tool names, choose the nearest callable Codex tool with the same intent and preserve the workflow contract.

### Callable Dispatch Contract

The current callable dispatch-tool schema is the only authority. Examples are not feature proof; omit hidden fields.

Compatibility routing never relaxes role delegation permission, target allowlists, or workflow ownership. For generic dispatch without a role prompt, include the child reporting defaults in the assignment. Only call `create_goal` when a user, system, or developer instruction explicitly requests runtime goal creation. Ordinary workflow, planning, delegation, or a `GOAL:` line does not qualify.

Use the first permitted route in this order:

1. **Exact profile** — use `agent_type`, `agent_path`, or `agent_nickname` only when the current callable schema explicitly guarantees it selects a generated `dw-*` profile.
2. **Direct composition** — use only when the current callable schema exposes every model field required by the role, the schema-exact `reasoning` or `reasoning_effort` field when the role requires reasoning, the role's full system/developer instructions, and all required skills. Report this route as composition, not exact-profile selection.
3. **V1/V2 generic or flat dispatch** — state the permitted role, bounded goal, and material constraints clearly; the brief prompts below are optional guidance. The child keeps its default or inherited runtime model unless the callable schema exposes and receives a valid explicit override.
4. **Local execution** — resolvable non-product routine work may run directly without entering dispatch routing. Otherwise use this fallback when no callable native dispatch tool is available. When delegation is not permitted, preserve the role contract and its workflow owner rather than routing around that restriction.

For generic or flat dispatch, clear prose is sufficient. These labels are illustrative, not required protocol fields or report sections:

`GOAL:` Describe the permitted role, bounded outcome, and material scope/ownership constraints.
`STOP WHEN:` Describe the observable completion condition and relevant non-goals.
`EVIDENCE:` Describe useful completion evidence; the worker may find corresponding resources within scope.

Workers may discover relevant resources within the communicated scope; do not require exhaustive file lists, per-item revision/hash/receipt locks, or fixed report fields. Discovery does not expand permissions or bypass material ownership, irreversible-operation, or protocol/integrity identity boundaries. Workers run lightweight local checks for substantive changes and return outcomes, changes, local evidence/results, and material risks or unverified coverage in conversation, not workspace reports. The orchestrator owns integration and consolidated global/heavy verification, not full suites per small task; required safety, release, pre-commit, and user checks remain binding. A generic brief does not load a profile, select a model, attach a skill, or enable a missing feature.

When the planning logical-tier selector chooses the unsuffixed normal profile and the callable schema proves exact-profile selection is available, the V1 example is `multi_agent_v1.spawn_agent(agent_type="dw-plan-critic", message="Read <plan path>. Review it against <relevant user decisions and constraints>. Return blockers with supporting evidence.")`. V1 may send `model` only when the current callable schema exposes `model`. V1 may send exactly the schema-named `reasoning` or `reasoning_effort` field only when that exact field is exposed. If either field is hidden, omit it; never send both reasoning spellings. V1 may add `fork_context` only when the callable V1 schema exposes it and an explicit inheritance decision requires it.

V2-style flat dispatch uses `spawn_agent` to create, `wait_agent` to await, `followup_task` to continue, and `interrupt_agent` to stop. Use each flat tool only when it is present in the current callable schema and pass only parameters exposed by that tool's schema. No stable `multi_agent_v2` namespace is guaranteed. V2-style flat tools never receive `fork_context`. Never synthesize a namespace, copy parameters between tools, or add hidden parameters.

Only when the callable schema exposes `fork_turns` may the agent use `fork_turns: none` to request no context. If `fork_turns` is hidden, omit it. Other `fork_turns` values are only for explicit branch exploration.

`task_name` is an identity, not a profile selector. Do not pass `dw-*.toml` as a prompt, item, or skill attachment: generated TOML files are installation artifacts, not runtime skills.
