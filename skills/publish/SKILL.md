---
name: publish
description: "Use only for an explicitly authorized ocmm release; verify the published workflow and Release without mutating an existing tag or asset."
---

# Publish ocmm

Use this skill only after the user explicitly authorizes an ocmm release. Loading it does not authorize version changes, Git writes, workflow dispatches, package publishes, or GitHub Release mutations.

## Release flow

1. Set the package or LSP version and regenerate the committed Codex bundle when publishing the main package.
2. Create the immutable release tag and push it. Never move, delete, or recreate a tag after publication has started.
3. Observe the matching `release.yml` workflow run:

   ```powershell
   gh run view <run-id> --repo hugefiver/ocmm
   ```

   The run must finish successfully, and the lane-specific build, package, and publish jobs must succeed.
4. Verify the GitHub Release and its assets:

   ```powershell
   gh release view <tag> --repo hugefiver/ocmm
   ```

   Confirm the Release exists, is not a draft, and contains every asset required by the lane, including the eight native LSP binaries and package archives where applicable.
5. Report the tag, workflow run, Release URL, and observed asset names. Keep tokens, authorization headers, and signed URLs out of logs and chat.

Workflow success alone is not enough: the Release view must show the complete lane asset set. Do not download assets solely to recompute checksums.

## Failure and immutability

- Do not overwrite, move, delete, or recreate a published tag or Release asset.
- If publication is partial or the workflow fails after publication begins, preserve the tag and report the observed workflow and Release state.
- A replacement tag or repair requires separate explicit authorization and evidence that publication never started. Otherwise use a new authorized version or rerun the same workflow identity.
- Do not start code review, change code, or repair a failed workflow during the publish phase.
