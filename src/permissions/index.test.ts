import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

import { defaultConfig } from "../config/schema.ts"
import {
  containsJsonParseError,
  createFsyncSkipTracker,
  createPermissionGuards,
  isSimpleFileReadCommand,
  resolveRedirectUrl,
  TODOWRITE_DESCRIPTION,
} from "./index.ts"

function tempProject(): string {
  return mkdtempSync(join(tmpdir(), "ocmm-guards-"))
}

function configWithReadme(): ReturnType<typeof defaultConfig> {
  return { ...defaultConfig(), disabledHooks: [] }
}

/** Create a temp directory with a .git subdirectory containing a minimal HEAD marker. */
function tempValidGitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "ocmm-temp-git-repo-"))
  mkdirSync(join(repo, ".git"))
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n")
  return repo
}

/** Create a temp bare-git-dir-style directory (not a working tree, just a .git dir). */
function tempBareGitDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ocmm-temp-gitdir-"))
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n")
  return dir
}

/** Create a valid .git directory inside an existing temp dir (for repos that need markers). */
function makeValidGitDir(repo: string): void {
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n")
}

/** Create a temp ancestor repo whose child directory is the project root. */
function tempAncestorGitRepo(projectChildName: string): { ancestor: string; project: string } {
  const ancestor = mkdtempSync(join(tmpdir(), "ocmm-ancestor-"))
  mkdirSync(join(ancestor, ".git"))
  writeFileSync(join(ancestor, ".git", "HEAD"), "ref: refs/heads/main\n")
  const project = join(ancestor, projectChildName)
  mkdirSync(project, { recursive: true })
  return { ancestor, project }
}

test("bash file read detector matches only simple file reads", () => {
  assert.equal(isSimpleFileReadCommand("cat src/index.ts"), true)
  assert.equal(isSimpleFileReadCommand("head -n 20 src/index.ts"), true)
  assert.equal(isSimpleFileReadCommand("tail -20 src/index.ts"), true)
  assert.equal(isSimpleFileReadCommand("cat src/index.ts | rg foo"), false)
  assert.equal(isSimpleFileReadCommand("cat -n src/index.ts"), false)
})

test("write existing file guard blocks overwrite even after a prior read (two-tier)", async () => {
  const root = tempProject()
  try {
    const file = join(root, "existing.txt")
    writeFileSync(file, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // Without overwrite: always blocked (baseline), even after read.
    await assert.rejects(
      guards.before({ tool: "write", sessionID: "s1", args: { filePath: file, content: "new" } }, {}),
      /File already exists/,
    )
    await guards.before({ tool: "read", sessionID: "s1", args: { filePath: file } }, {})
    await assert.rejects(
      guards.before({ tool: "write", sessionID: "s1", args: { filePath: file, content: "new" } }, {}),
      /File already exists/,
    )

    // With overwrite=true and hook enabled (default): enhancement tier blocks it.
    await assert.rejects(
      guards.before({ tool: "write", sessionID: "s1", args: { filePath: file, content: "new", overwrite: true } }, {}),
      /write-existing-file-guard hook blocks/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("write guard resolves relative paths from project root, not process cwd", async () => {
  const root = tempProject()
  const other = tempProject()
  const previousCwd = process.cwd()
  try {
    mkdirSync(join(root, "src"), { recursive: true })
    const file = join(root, "src", "existing.txt")
    writeFileSync(file, "old")
    process.chdir(other)
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })
    await assert.rejects(
      guards.before({ tool: "write", args: { filePath: relative(root, file), content: "new" } }, {}),
      /File already exists/,
    )
  } finally {
    process.chdir(previousCwd)
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test("before guards protect notepads, warn on bash reads, truncate question labels, and rewrite redirects", async () => {
  const root = tempProject()
  try {
    const guards = createPermissionGuards({
      getConfig: defaultConfig,
      projectRoot: root,
      redirectResolver: async () => "https://example.com/final",
    })

    await assert.rejects(
      guards.before({ tool: "write", args: { filePath: join(root, ".omo", "notepads", "a.md") } }, {}),
      /Notepad files are protected/,
    )

    const bashOutput: Record<string, unknown> = {}
    await guards.before({ tool: "bash", args: { command: "cat package.json" } }, bashOutput)
    assert.match(String(bashOutput.message), /Prefer the Read tool/)

    const questionOutput: Record<string, unknown> = {}
    await guards.before(
      {
        tool: "ask_user_question",
        args: { questions: [{ options: [{ label: "abcdefghijklmnopqrstuvwxyz123456789" }] }] },
      },
      questionOutput,
    )
    const args = questionOutput.args as { questions: Array<{ options: Array<{ label: string }> }> }
    assert.equal(args.questions[0]!.options[0]!.label.length, 30)
    assert.equal(args.questions[0]!.options[0]!.label.endsWith("..."), true)

    const webfetchOutput: Record<string, unknown> = {}
    await guards.before({ tool: "webfetch", args: { url: "https://example.com/start" } }, webfetchOutput)
    assert.deepEqual(webfetchOutput.args, { url: "https://example.com/final" })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("redirect resolver timeout returns null instead of hanging", async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch
    const started = Date.now()
    assert.equal(await resolveRedirectUrl("https://example.com/slow", 10), null)
    assert.ok(Date.now() - started < 1000)
  } finally {
    globalThis.fetch = originalFetch
  }
})

function tempDir(prefix: string, created: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

function cleanupDirs(dirs: readonly string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
}

const SUBAGENT_GIT_WRITE_BLOCKED = /subagent sessions are not allowed/

async function assertGitWriteBlocked(
  projectRoot: string,
  command: string,
  workdir: string,
  label: string,
  sessionAgentMap: Map<string, string> = subagentSessionMap(),
): Promise<void> {
  const guards = createPermissionGuards({ getConfig: configWithReadme, projectRoot, sessionAgentMap })
  await assert.rejects(
    () => guards.before(gitGuardInput(command, "s1", workdir), {}),
    SUBAGENT_GIT_WRITE_BLOCKED,
    label,
  )
}

async function assertGitWriteAllowed(projectRoot: string, command: string, workdir: string, label: string): Promise<void> {
  const guards = createPermissionGuards({
    getConfig: configWithReadme,
    projectRoot,
    sessionAgentMap: subagentSessionMap(),
  })
  await guards.before(gitGuardInput(command, "s1", workdir), {})
}

test("subagent git writes require a valid git repository marker under temp", async () => {
  const project = tempProject()
  const created: string[] = []
  try {
    const emptyGitRepo = tempDir("ocmm-empty-git-", created)
    mkdirSync(join(emptyGitRepo, ".git"))
    const markerlessGitdir = tempDir("ocmm-markerless-gitdir-", created)
    const markerlessWorktree = tempDir("ocmm-markerless-worktree-", created)
    writeFileSync(join(markerlessWorktree, ".git"), `gitdir: ${markerlessGitdir}\n`)
    const notRepo = tempDir("ocmm-not-repo-", created)
    const bogusGitdir = tempDir("ocmm-bogus-gitdir-", created)
    mkdirSync(join(bogusGitdir, ".git"))
    const bogusWorktree = tempDir("ocmm-bogus-worktree-", created)
    writeFileSync(join(bogusWorktree, ".git"), `bogus\ngitdir: ${join(bogusGitdir, ".git")}\n`)
    const missingGitdirWorktree = tempDir("ocmm-missing-gitdir-worktree-", created)
    writeFileSync(join(missingGitdirWorktree, ".git"), `gitdir: ${join(tmpdir(), "ocmm-missing-gitdir", ".git")}\n`)
    const headDirRepo = tempDir("ocmm-head-dir-repo-", created)
    mkdirSync(join(headDirRepo, ".git", "HEAD"), { recursive: true })
    const scratch = tempDir("ocmm-scratch-", created)
    const fakeGitDir = join(scratch, "fake.git")
    mkdirSync(fakeGitDir)
    const missingRepo = tempDir("ocmm-missing-explicit-", created)
    mkdirSync(join(missingRepo, ".git"))

    const cases = [
      ["empty .git directory", emptyGitRepo, "git commit -m x"],
      ["worktree .git file pointing to a marker-less temp dir", markerlessWorktree, "git commit -m x"],
      ["workdir without .git", notRepo, "git commit -m x"],
      ["worktree .git file with gitdir below the first line", bogusWorktree, "git commit -m x"],
      ["worktree .git file pointing to a missing gitdir", missingGitdirWorktree, "git commit -m x"],
      [".git/HEAD directory instead of a file", headDirRepo, "git commit -m x"],
      ["explicit --git-dir without git markers", project, `git --git-dir "${fakeGitDir}" --work-tree "${scratch}" commit -m x`],
      ["explicit --git-dir that does not exist", project, `git --git-dir "${join(missingRepo, ".git")}" --work-tree "${missingRepo}" commit -m x`],
      ["explicit --work-tree that does not exist", missingRepo, `git -C "${missingRepo}" --work-tree "${join(tmpdir(), "ocmm-missing-worktree")}" commit -m x`],
    ] as const
    for (const [label, workdir, command] of cases) {
      await assertGitWriteBlocked(project, command, workdir, label)
    }
  } finally {
    cleanupDirs([project, ...created])
  }
})

test("subagent git writes are blocked by an empty explicit or env work-tree override even with valid temp options", async () => {
  const project = process.cwd()
  const repo = tempValidGitRepo()
  const bareGitdir = tempBareGitDir()
  try {
    const repoGitDir = join(repo, ".git")
    for (const [label, command] of [
      ["empty --work-tree", `git --git-dir "${bareGitdir}" --work-tree "" commit -m x`],
      ["empty -C", `git -C "" --git-dir "${repoGitDir}" --work-tree "${repo}" commit -m x`],
      ["empty core.worktree=", `git -c core.worktree= --git-dir "${repoGitDir}" --work-tree "${repo}" commit -m x`],
      ["empty $env:GIT_WORK_TREE", `$env:GIT_WORK_TREE=""; git --git-dir "${repoGitDir}" --work-tree "${repo}" commit -m x`],
    ] as const) {
      await assertGitWriteBlocked(project, command, project, label)
    }
  } finally {
    cleanupDirs([repo, bareGitdir])
  }
})

test("subagent cmd wrapper segments are checked individually", async () => {
  const project = tempProject()
  const tempRepo = tempValidGitRepo()
  try {
    mkdirSync(join(project, ".git"))
    const tempWrite = `git --git-dir ${join(tempRepo, ".git")} --work-tree ${tempRepo} commit -m x`
    await assertGitWriteBlocked(project, `cmd /c "${tempWrite}" & git -C "${project}" commit -m x`, project, "later project write")
    await assertGitWriteAllowed(project, `cmd /c "echo hi" & ${tempWrite}`, project, "later valid temp write")
  } finally {
    cleanupDirs([project, tempRepo])
  }
})

test("after guards add task/json/readme/plan/fsync/truncation notices", async () => {
  const root = tempProject()
  try {
    mkdirSync(join(root, "src"), { recursive: true })
    const file = join(root, "src", "app.ts")
    writeFileSync(file, "export const app = true\n")
    writeFileSync(join(root, "src", "README.md"), "Use local README context.\n")
    const tracker = createFsyncSkipTracker()
    const guards = createPermissionGuards({ getConfig: configWithReadme, projectRoot: root, fsyncTracker: tracker })

    const taskOutput = { output: "" }
    await guards.after({ tool: "task" }, taskOutput)
    assert.match(taskOutput.output, /Task Empty Response Warning/)

    const readOutput = { output: "1: export const app = true", metadata: { filePath: file } }
    await guards.after({ tool: "read", args: { filePath: file } }, readOutput)
    assert.match(readOutput.output, /\[Directory README: /)

    tracker.record({ path: file, reason: "test skip" })
    const fsyncOutput = { output: "Updated" }
    await guards.after({ tool: "write", args: { filePath: file } }, fsyncOutput)
    assert.match(fsyncOutput.output, /\[Fsync Skip Warning\]/)

    const jsonOutput = { output: "Error: Unexpected token } in JSON at position 2" }
    await guards.after({ tool: "custom_tool" }, jsonOutput)
    assert.equal(containsJsonParseError(jsonOutput.output), true)
    assert.match(jsonOutput.output, /JSON PARSE ERROR/)

    const planOutput = { output: "Updated" }
    await guards.after(
      { tool: "write", args: { filePath: join(root, ".omo", "plans", "x.md"), content: "- [ ]\n" } },
      planOutput,
    )
    assert.match(planOutput.output, /Plan Format Warning/)

    const longOutput = { output: "x".repeat(10050) }
    await guards.after({ tool: "webfetch" }, longOutput)
    assert.match(longOutput.output, /Tool Output Truncated/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("empty task response detector preserves OpenCode background running acknowledgement", async () => {
  const guards = createPermissionGuards({
    getConfig: configWithReadme,
    projectRoot: process.cwd(),
  })
  const acknowledgement = `<task id="child-session" state="running">
  <summary>Background task started</summary>
  <task_result>
  The task is working in the background. You will be notified automatically when it finishes.
  DO NOT sleep, poll for progress, ask the task for status, or duplicate this task's work — avoid working with the same files or topics it is using.
  Work on non-overlapping tasks, or briefly tell the user what you launched and end your response.
  </task_result>
  </task>`
  const output = { output: acknowledgement }

  await guards.after({ tool: "task" }, output)

  assert.equal(output.output, acknowledgement)
  assert.doesNotMatch(output.output, /Task Empty Response Warning/)
})

test("definition guard overrides todowrite description and disabledHooks gates guards", async () => {
  const root = tempProject()
  try {
    const disabledConfig = () => ({
      ...defaultConfig(),
      disabledHooks: ["todo-description-override", "bash-file-read-guard"],
    })
    const guards = createPermissionGuards({ getConfig: disabledConfig, projectRoot: root })

    const definitionOutput = { description: "old" }
    await guards.definition({ toolID: "todowrite" }, definitionOutput)
    assert.equal(definitionOutput.description, "old")

    const bashOutput: Record<string, unknown> = {}
    await guards.before({ tool: "bash", args: { command: "cat package.json" } }, bashOutput)
    assert.equal(bashOutput.message, undefined)

    const enabledGuards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })
    await enabledGuards.definition({ toolID: "todowrite" }, definitionOutput)
    assert.equal(definitionOutput.description, TODOWRITE_DESCRIPTION)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("directory readme injector injects only once per session per readme dir", async () => {
  const root = tempProject()
  try {
    mkdirSync(join(root, "src"), { recursive: true })
    const file = join(root, "src", "app.ts")
    writeFileSync(file, "export const app = true\n")
    writeFileSync(join(root, "src", "README.md"), "README content.\n")
    const guards = createPermissionGuards({ getConfig: configWithReadme, projectRoot: root })

    const out1 = { output: "1: export const app = true", metadata: { filePath: file } }
    await guards.after({ tool: "read", sessionID: "s1", args: { filePath: file } }, out1)
    assert.match(out1.output, /\[Directory README: /)

    const out2 = { output: "1: export const app = true", metadata: { filePath: file } }
    await guards.after({ tool: "read", sessionID: "s1", args: { filePath: file } }, out2)
    assert.doesNotMatch(out2.output, /\[Directory README: /)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("directory readme injector injects again for a different session", async () => {
  const root = tempProject()
  try {
    mkdirSync(join(root, "src"), { recursive: true })
    const file = join(root, "src", "app.ts")
    writeFileSync(file, "export const app = true\n")
    writeFileSync(join(root, "src", "README.md"), "README content.\n")
    const guards = createPermissionGuards({ getConfig: configWithReadme, projectRoot: root })

    const out1 = { output: "1: export const app = true", metadata: { filePath: file } }
    await guards.after({ tool: "read", sessionID: "s1", args: { filePath: file } }, out1)
    assert.match(out1.output, /\[Directory README: /)

    const out2 = { output: "1: export const app = true", metadata: { filePath: file } }
    await guards.after({ tool: "read", sessionID: "s2", args: { filePath: file } }, out2)
    assert.match(out2.output, /\[Directory README: /)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("event handler cleans up per-session read permissions on session.deleted", async () => {
  const root = tempProject()
  try {
    const file = join(root, "existing.txt")
    writeFileSync(file, "old")
    const guards = createPermissionGuards({ getConfig: configWithReadme, projectRoot: root })

    await guards.before({ tool: "read", sessionID: "s1", args: { filePath: file } }, {})

    if (guards.event) {
      await guards.event({ type: "session.deleted", properties: { sessionID: "s1" } })
    }

    await assert.rejects(
      guards.before({ tool: "write", sessionID: "s1", args: { filePath: file, content: "new" } }, {}),
      /File already exists/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("event handler cleans up per-session readme cache on session.compacted", async () => {
  const root = tempProject()
  try {
    mkdirSync(join(root, "src"), { recursive: true })
    const file = join(root, "src", "app.ts")
    writeFileSync(file, "export const app = true\n")
    writeFileSync(join(root, "src", "README.md"), "README content.\n")
    const guards = createPermissionGuards({ getConfig: configWithReadme, projectRoot: root })

    const out1 = { output: "1: export const app = true", metadata: { filePath: file } }
    await guards.after({ tool: "read", sessionID: "s1", args: { filePath: file } }, out1)
    assert.match(out1.output, /\[Directory README: /)

    if (guards.event) {
      await guards.event({ type: "session.compacted", properties: { sessionID: "s1" } })
    }

    const out2 = { output: "1: export const app = true", metadata: { filePath: file } }
    await guards.after({ tool: "read", sessionID: "s1", args: { filePath: file } }, out2)
    assert.match(out2.output, /\[Directory README: /)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


function taskInput(sessionID = "s1", agent = "coding"): Record<string, unknown> {
  return {
    tool: "task",
    sessionID,
    args: {
      description: "test",
      subagent_type: agent,
      prompt: "do work",
    },
  }
}

test("task before-hook canonicalizes oracle-second before OpenCode agent lookup", async () => {
  const root = tempProject()
  try {
    const guards = createPermissionGuards({
      getConfig: defaultConfig,
      projectRoot: root,
      sessionAgentMap: new Map([["parent", "orchestrator"]]),
    })
    const input = taskInput("parent", "oracle-second")
    const output: Record<string, unknown> = {}
    await guards.before(input, output)
    assert.equal((output.args as Record<string, unknown>).subagent_type, "oracle-2nd")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("subagent depth guard enforces the configured maxDepth boundary", async () => {
  const root = tempProject()
  try {
    const cases = [
      { label: "maxDepth=0 blocks depth 0", maxDepth: 0, depth: 0, blocked: true },
      { label: "default maxDepth=3 allows depth 2", maxDepth: 3, depth: 2, blocked: false },
      { label: "default maxDepth=3 blocks depth 3", maxDepth: 3, depth: 3, blocked: true },
      { label: "profile maxDepth=5 allows depth 4", maxDepth: 5, depth: 4, blocked: false },
      { label: "profile maxDepth=5 blocks depth 5", maxDepth: 5, depth: 5, blocked: true },
    ] as const
    for (const testCase of cases) {
      const sessionDepthMap = new Map<string, number>([["s1", testCase.depth]])
      const guards = createPermissionGuards({
        getConfig: () => ({ ...defaultConfig(), subagent: { maxDepth: testCase.maxDepth } }),
        projectRoot: root,
        sessionDepthMap,
        sessionAgentMap: new Map([["s1", "coding"]]),
      })
      const dispatch = guards.before(taskInput("s1"), {})
      if (testCase.blocked) {
        await assert.rejects(
          dispatch,
          new RegExp(`subagent nesting depth limit reached.*current depth: ${testCase.depth}`),
          testCase.label,
        )
      } else {
        await dispatch
      }
    }
  } finally {
    cleanupDirs([root])
  }
})

test("subagent depth guard is disabled when the hook is disabled and never treats execute as task", async () => {
  const root = tempProject()
  try {
    const sessionDepthMap = new Map<string, number>([["s1", 10]])
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root, sessionDepthMap })
    await guards.before({ tool: "execute", sessionID: "s1", args: {} }, {})

    const config = { ...defaultConfig(), disabledHooks: ["subagent-depth-guard"] }
    await createPermissionGuards({ getConfig: () => config, projectRoot: root, sessionDepthMap }).before(taskInput("s1"), {})
  } finally {
    cleanupDirs([root])
  }
})

test("subagent depth guard fails closed for unmapped sessions and every non-primary profile without lineage", async () => {
  const root = tempProject()
  try {
    const nonPrimary = ["coding", "oracle-2nd", "oracle-9th-max", "reviewer-low", "oracle-second", "planner-high", "plan-critic-low"]
    const sessionAgentMap = new Map<string, string>([
      ["orchestrator", "orchestrator"],
      ["builder", "builder"],
      ...nonPrimary.map((agent): [string, string] => [agent, agent]),
    ])
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root, sessionAgentMap })
    await guards.before(taskInput("orchestrator"), {})
    await guards.before(taskInput("builder"), {})
    for (const sessionID of ["unknown", ...nonPrimary]) {
      await assert.rejects(
        guards.before(taskInput(sessionID), {}),
        /subagent nesting depth limit reached.*current depth: 3/,
        sessionID,
      )
    }
  } finally {
    cleanupDirs([root])
  }
})

test("subagent depth guard fail-closes session.created when parent depth is missing", async () => {
  const root = tempProject()
  try {
    const sessionDepthMap = new Map<string, number>()
    const guards = createPermissionGuards({
      getConfig: defaultConfig,
      projectRoot: root,
      sessionDepthMap,
    })

    await guards.event?.({ type: "session.created", properties: { sessionID: "child", parentID: "parent" } })
    assert.equal(sessionDepthMap.get("child"), Number.MAX_SAFE_INTEGER)
    await assert.rejects(
      guards.before(taskInput("child"), {}),
      /subagent nesting depth limit reached.*current depth: 3/,
    )

    sessionDepthMap.set("parent", 2)
    await guards.event?.({ type: "session.created", properties: { sessionID: "child2", parentID: "parent" } })
    assert.equal(sessionDepthMap.get("child2"), 3)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("subagent depth guard tracks depth with alternate parent id casing", async () => {
  const root = tempProject()
  try {
    const sessionDepthMap = new Map<string, number>()
    const guards = createPermissionGuards({
      getConfig: defaultConfig,
      projectRoot: root,
      sessionDepthMap,
    })

    sessionDepthMap.set("p", 1)
    await guards.event?.({ type: "session.created", properties: { sessionID: "c1", parentId: "p" } })
    assert.equal(sessionDepthMap.get("c1"), 2)

    await guards.event?.({ type: "session.created", properties: { sessionID: "c2", parentSessionID: "p" } })
    assert.equal(sessionDepthMap.get("c2"), 2)

    await guards.event?.({ type: "session.created", properties: { sessionID: "c3", parentSessionId: "p" } })
    assert.equal(sessionDepthMap.get("c3"), 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("subagent depth guard resolves nested info-based and wrapped-event lineage via shared decoder", async () => {
  const root = tempProject()
  try {
    const sessionDepthMap = new Map<string, number>()
    const guards = createPermissionGuards({
      getConfig: defaultConfig,
      projectRoot: root,
      sessionDepthMap,
    })

    // Current nested form: properties.info.id + properties.info.parentID
    sessionDepthMap.set("parent-nested", 1)
    await guards.event?.({
      event: {
        type: "session.created",
        properties: { info: { id: "child-nested", parentID: "parent-nested" } },
      },
    })
    assert.equal(sessionDepthMap.get("child-nested"), 2, "nested info.id/info.parentID must resolve")

    // Wrapped event form (raw.event.properties) with session.id nested under session
    sessionDepthMap.set("parent-wrapped", 1)
    await guards.event?.({
      event: {
        type: "session.created",
        properties: { session: { id: "child-wrapped", parentSessionID: "parent-wrapped" } },
      },
    })
    assert.equal(sessionDepthMap.get("child-wrapped"), 2, "wrapped session.id/session.parentSessionID must resolve")

    // Flat event shape (no nested event wrapper)
    sessionDepthMap.set("parent-flat", 1)
    await guards.event?.({
      type: "session.created",
      properties: { sessionID: "child-flat", parentID: "parent-flat" },
    })
    assert.equal(sessionDepthMap.get("child-flat"), 2, "flat shape must still resolve through shared decoder")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("subagent depth guard preserves depth on session.compacted and clears on session.deleted", async () => {
  const root = tempProject()
  try {
    const sessionDepthMap = new Map<string, number>([["s1", 2]])
    const sessionAgentMap = new Map<string, string>([["s1", "reviewer"]])
    mkdirSync(join(root, ".git"))
    makeValidGitDir(root)
    const guards = createPermissionGuards({
      getConfig: defaultConfig,
      projectRoot: root,
      sessionDepthMap,
      sessionAgentMap,
    })

    await guards.event?.({ type: "session.compacted", properties: { sessionID: "s1" } })
    assert.equal(sessionDepthMap.get("s1"), 2)
    assert.equal(sessionAgentMap.get("s1"), "reviewer")
    await assert.rejects(
      guards.before(gitGuardInput("git commit -m x", "s1", root), {}),
      /subagent sessions are not allowed/,
    )

    await guards.event?.({ type: "session.deleted", properties: { sessionID: "s1" } })
    assert.equal(sessionDepthMap.has("s1"), false)
    assert.equal(sessionAgentMap.has("s1"), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


test("parentless sessions retain unknown depth until only mapped primary coordinators recover", async () => {
  const root = tempProject()
  try {
    const sessionDepthMap = new Map<string, number>()
    const sessionAgentMap = new Map<string, string>([
      ["orchestrator", "orchestrator"],
      ["builder", "builder"],
      ["reviewer", "reviewer"],
      ["oracle", "oracle"],
    ])
    const guards = createPermissionGuards({
      getConfig: defaultConfig,
      projectRoot: root,
      sessionDepthMap,
      sessionAgentMap,
    })

    for (const sessionID of sessionAgentMap.keys()) {
      await guards.event?.({ type: "session.created", properties: { sessionID } })
      assert.equal(sessionDepthMap.get(sessionID), Number.MAX_SAFE_INTEGER, sessionID)
    }

    await guards.before(taskInput("orchestrator"), {})
    await guards.before(taskInput("builder"), {})
    assert.equal(sessionDepthMap.get("orchestrator"), 0)
    assert.equal(sessionDepthMap.get("builder"), 0)

    await guards.event?.({
      type: "session.created",
      properties: { sessionID: "child", parentID: "orchestrator" },
    })
    assert.equal(sessionDepthMap.get("child"), 1)
    for (const sessionID of ["reviewer", "oracle"]) {
      await assert.rejects(
        guards.before(taskInput(sessionID), {}),
        /subagent nesting depth limit reached.*current depth: 3/,
        sessionID,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


function gitGuardInput(command: string, sessionID = "s1", workdir?: string): Record<string, unknown> {
  return {
    tool: "bash",
    sessionID,
    args: {
      command,
      ...(workdir !== undefined ? { workdir } : {}),
    },
  }
}

function subagentSessionMap(sessionID = "s1", agent = "coding"): Map<string, string> {
  return new Map([[sessionID, agent]])
}

test("subagent git writes are allowed inside disjoint valid temp git repositories", async () => {
  const repo = tempValidGitRepo()
  const bareGitdir = tempBareGitDir()
  const created: string[] = []
  try {
    const linkedGitdir = tempDir("ocmm-linked-gitdir-", created)
    mkdirSync(join(linkedGitdir, ".git"))
    writeFileSync(join(linkedGitdir, ".git", "HEAD"), "ref: refs/heads/main\n")
    const linkedWorktree = tempDir("ocmm-linked-worktree-", created)
    writeFileSync(join(linkedWorktree, ".git"), `gitdir: ${join(linkedGitdir, ".git")}\n`)
    const tempOptions = `--git-dir "${join(repo, ".git")}" --work-tree "${repo}"`

    const cases = [
      ["workdir inside a temp repo", "git commit -m x", repo],
      ["git -C to a temp repo", `git -C "${repo}" commit -m x`, repo],
      ["explicit temp --git-dir and --work-tree", `git ${tempOptions} commit -m x`, repo],
      ["cmd /c quoted payload", `cmd /c "git --git-dir ${join(repo, ".git")} --work-tree ${repo} commit -m x"`, repo],
      ["worktree .git file pointing to a temp gitdir", "git commit -m x", linkedWorktree],
      ["explicit bare temp gitdir", `git --git-dir "${bareGitdir}" tag v1.0`, repo],
      ["bare temp gitdir workdir", "git tag v1.0", bareGitdir],
    ] as const
    const roots: Array<[string, string]> = [["temp", tempProject()], ["cwd", process.cwd()]]
    created.push(roots[0]![1])
    for (const [rootKind, projectRoot] of roots) {
      for (const [label, command, workdir] of cases) {
        await assertGitWriteAllowed(projectRoot, command, workdir, `${label} (projectRoot=${rootKind})`)
      }
    }
  } finally {
    cleanupDirs([repo, bareGitdir, ...created])
  }
})

test("subagent git writes stay blocked for the project repository through any explicit option", async () => {
  const project = tempProject()
  const created: string[] = []
  try {
    mkdirSync(join(project, ".git"))
    writeFileSync(join(project, ".git", "HEAD"), "ref: refs/heads/main\n")
    const repo = tempValidGitRepo()
    created.push(repo)
    const tempOptions = `--git-dir "${join(repo, ".git")}" --work-tree "${repo}"`
    const missingPath = join(tmpdir(), "ocmm-missing-c-dir")
    const linkedProjectWorktree = tempDir("ocmm-project-linked-worktree-", created)
    writeFileSync(join(linkedProjectWorktree, ".git"), `gitdir: ${join(project, ".git")}\n`)
    const linkedOutsideWorktree = tempDir("ocmm-outside-linked-worktree-", created)
    writeFileSync(join(linkedOutsideWorktree, ".git"), `gitdir: ${join(process.cwd(), ".git")}\n`)

    const cases = [
      ["workdir is the project repo", "git commit -m x", project],
      ["git -C to the project repo", `git -C "${project}" commit -m x`, repo],
      ["-C project root despite valid temp options", `git -C "${project}" ${tempOptions} commit -m x`, project],
      ["-C missing directory despite valid temp options", `git -C "${missingPath}" ${tempOptions} commit -m x`, project],
      ["explicit --work-tree to the project repo", `git -C "${repo}" --work-tree "${project}" commit -m x`, repo],
      ["explicit --git-dir to the project repo", `git -C "${repo}" --git-dir "${join(project, ".git")}" commit -m x`, repo],
      ["worktree .git file pointing to the project .git", "git commit -m x", linkedProjectWorktree],
      ["worktree .git file pointing outside temp", "git commit -m x", linkedOutsideWorktree],
    ] as const
    for (const [label, command, workdir] of cases) {
      await assertGitWriteBlocked(project, command, workdir, label)
    }
  } finally {
    cleanupDirs([project, ...created])
  }
})

test("unmapped sessions and every generated review or planning profile cannot git-write the project repository", async () => {
  const project = tempProject()
  try {
    mkdirSync(join(project, ".git"))
    writeFileSync(join(project, ".git", "HEAD"), "ref: refs/heads/main\n")
    await assertGitWriteBlocked(project, "git commit -m x", project, "unmapped session", new Map([["primary", "orchestrator"]]))
    for (const agent of ["oracle-2nd", "oracle-9th-max", "reviewer-low", "oracle-second", "planner-high", "plan-critic-low"]) {
      await assertGitWriteBlocked(project, "git commit -m x", project, agent, subagentSessionMap("review", agent))
    }
  } finally {
    cleanupDirs([project])
  }
})

test("subagent git writes are blocked when the temp repository contains the project root", async () => {
  const { ancestor, project } = tempAncestorGitRepo("project")
  const created: string[] = [ancestor]
  try {
    const worktree = tempDir("ocmm-ancestor-worktree-", created)
    const adminGitdir = join(ancestor, ".git", "worktrees", "wt1")
    mkdirSync(adminGitdir, { recursive: true })
    writeFileSync(join(adminGitdir, "HEAD"), "ref: refs/heads/main\n")
    const linkedWorktree = tempDir("ocmm-ancestor-linked-worktree-", created)
    writeFileSync(join(linkedWorktree, ".git"), `gitdir: ${join(ancestor, ".git")}\n`)
    const linkedAdminWorktree = tempDir("ocmm-ancestor-linked-admin-worktree-", created)
    writeFileSync(join(linkedAdminWorktree, ".git"), `gitdir: ${adminGitdir}\n`)

    const cases = [
      ["workdir is the ancestor repo", "git commit -m x", ancestor],
      ["git -C to the ancestor repo", `git -C "${ancestor}" commit -m x`, project],
      ["explicit --git-dir to the ancestor .git", `git --git-dir "${join(ancestor, ".git")}" --work-tree "${worktree}" commit -m x`, project],
      ["$env:GIT_DIR to the ancestor .git", `$env:GIT_DIR="${join(ancestor, ".git")}"; git --work-tree "${worktree}" commit -m x`, project],
      ["worktree .git file pointing to the ancestor .git", "git commit -m x", linkedWorktree],
      ["worktree .git file pointing to an ancestor admin gitdir", "git commit -m x", linkedAdminWorktree],
      ["explicit --git-dir to an ancestor admin gitdir", `git --git-dir "${adminGitdir}" --work-tree "${worktree}" commit -m x`, project],
      ["$env:GIT_DIR to an ancestor admin gitdir", `$env:GIT_DIR="${adminGitdir}"; git --work-tree "${worktree}" commit -m x`, project],
    ] as const
    for (const [label, command, workdir] of cases) {
      await assertGitWriteBlocked(project, command, workdir, label)
    }
  } finally {
    cleanupDirs(created)
  }
})

test("subagent git writes stay blocked after an outside-temp or missing git override even when a later segment points back to temp", async () => {
  const project = tempProject()
  const repo = tempValidGitRepo()
  try {
    mkdirSync(join(project, ".git"))
    const outsideGitDir = join(process.cwd(), ".git")
    const outside = process.cwd()
    const missingGitDir = join(tmpdir(), "ocmm-missing-env-gitdir", ".git")
    const tempOptions = `--git-dir "${join(repo, ".git")}" --work-tree "${repo}"`
    const cases = [
      ["$env:GIT_DIR outside temp", `$env:GIT_DIR="${outsideGitDir}"; $env:GIT_WORK_TREE="${outside}"; git commit -m x`, repo],
      ["spaced $env:GIT_DIR outside temp", `$env:GIT_DIR = "${outsideGitDir}"; git commit -m x`, repo],
      ["space before =", `$env:GIT_DIR ="${outsideGitDir}"; $env:GIT_WORK_TREE ="${outside}"; git commit -m x`, repo],
      ["space after =", `$env:GIT_DIR= "${outsideGitDir}"; git commit -m x`, repo],
      ["env override before a wrapper", `$env:GIT_DIR="${outsideGitDir}"; pwsh -c "git commit -m x"`, repo],
      ["cmd set GIT_DIR outside temp", `cmd /c set GIT_DIR=${outsideGitDir} & set GIT_WORK_TREE=${outside} & git commit -m x`, repo],
      ["cmd set GIT_DIR outside temp before valid temp options", `cmd /c set GIT_DIR=${outsideGitDir} & git ${tempOptions} commit -m x`, repo],
      ["outside env then temp env reassignment", `$env:GIT_DIR="${outsideGitDir}"; $env:GIT_DIR="${join(repo, ".git")}"; git --work-tree "${repo}" commit -m x`, repo],
      ["project env gitdir then temp CLI options", `$env:GIT_DIR="${join(project, ".git")}"; git ${tempOptions} commit -m x`, repo],
      ["missing env gitdir then temp CLI options", `$env:GIT_DIR="${missingGitDir}"; git ${tempOptions} commit -m x`, repo],
      ["duplicate --git-dir with the first missing", `git --git-dir "${missingGitDir}" ${tempOptions} commit -m x`, repo],
      ["-c core.worktree outside temp", `git -C "${repo}" -c core.worktree="${outside}" reset --hard HEAD`, repo],
      ["wrapper-local temp env followed by a project write", `pwsh -c '$env:GIT_DIR="${join(repo, ".git")}"; $env:GIT_WORK_TREE="${repo}"; git status'; git commit -m x`, project],
      ["read-only -C project segment before a temp write", `git -C "${project}" status; git ${tempOptions} commit -m x`, project],
    ] as const
    for (const [label, command, workdir] of cases) {
      await assertGitWriteBlocked(project, command, workdir, label)
    }
  } finally {
    cleanupDirs([project, repo])
  }
})

test("echoed, quoted, or bare git env assignments never grant a temp-repository allowlist", async () => {
  const cwd = process.cwd()
  const repo = tempValidGitRepo()
  const bareGitdir = tempBareGitDir()
  try {
    for (const [label, command] of [
      ["bare set GIT_DIR", `set GIT_DIR=${bareGitdir}; git tag v1.0`],
      ["echoed $env:GIT_DIR", `echo '$env:GIT_DIR="${join(repo, ".git")}'; git --work-tree "${repo}" commit -m x`],
      ["quoted $env:GIT_DIR string", `'$env:GIT_DIR="${join(repo, ".git")}'; git --work-tree "${repo}" commit -m x`],
    ] as const) {
      await assertGitWriteBlocked(cwd, command, cwd, label)
    }
  } finally {
    cleanupDirs([repo, bareGitdir])
  }
})

test("directory readme injector does not inject for files outside project root", async () => {
  const root = tempProject()
  const externalDir = mkdtempSync(join(tmpdir(), "ocmm-external-"))
  try {
    mkdirSync(join(root, "src"), { recursive: true })
    writeFileSync(join(root, "src", "README.md"), "Project README.\n")
    const externalFile = join(externalDir, "external.ts")
    writeFileSync(externalFile, "export const external = true\n")
    writeFileSync(join(externalDir, "README.md"), "External README.\n")

    const guards = createPermissionGuards({ getConfig: configWithReadme, projectRoot: root })
    const out = { output: "1: export const external = true", metadata: { filePath: externalFile } }
    await guards.after({ tool: "read", sessionID: "s1", args: { filePath: externalFile } }, out)
    assert.doesNotMatch(out.output, /\[Directory README: /)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(externalDir, { recursive: true, force: true })
  }
})

test("edit/multiedit guard requires a prior read in the same session", async () => {
  const root = tempProject()
  try {
    const file = join(root, "existing.txt")
    writeFileSync(file, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // edit without prior read -> throws
    await assert.rejects(
      guards.before({ tool: "edit", sessionID: "s1", args: { filePath: file, content: "new" } }, {}),
      /was not read in this session/,
    )

    // read then edit -> passes
    await guards.before({ tool: "read", sessionID: "s1", args: { filePath: file } }, {})
    await guards.before({ tool: "edit", sessionID: "s1", args: { filePath: file, content: "new" } }, {})

    // second edit (token persistent, not consumed) -> passes
    await guards.before({ tool: "edit", sessionID: "s1", args: { filePath: file, content: "newer" } }, {})

    // different session, no read -> throws
    await assert.rejects(
      guards.before({ tool: "edit", sessionID: "s2", args: { filePath: file, content: "new" } }, {}),
      /was not read in this session/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("edit/multiedit guard allows new files, .omo, and outside-project targets", async () => {
  const root = tempProject()
  try {
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // new (non-existent) file -> passes
    await guards.before({ tool: "edit", sessionID: "s1", args: { filePath: join(root, "newfile.txt"), content: "x" } }, {})

    // .omo special dir -> passes
    mkdirSync(join(root, ".omo"), { recursive: true })
    const omoFile = join(root, ".omo", "data.txt")
    writeFileSync(omoFile, "old")
    await guards.before({ tool: "edit", sessionID: "s1", args: { filePath: omoFile, content: "x" } }, {})

    // outside projectRoot -> passes
    const outside = tempProject()
    try {
      writeFileSync(join(outside, "ext.txt"), "old")
      await guards.before({ tool: "edit", sessionID: "s1", args: { filePath: join(outside, "ext.txt"), content: "x" } }, {})
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("edit/multiedit guard is disabled when write-existing-file-guard hook is disabled", async () => {
  const root = tempProject()
  try {
    const file = join(root, "existing.txt")
    writeFileSync(file, "old")
    const config = { ...defaultConfig(), disabledHooks: ["write-existing-file-guard"] }
    const guards = createPermissionGuards({ getConfig: () => config, projectRoot: root })

    // no prior read, hook disabled -> passes
    await guards.before({ tool: "edit", sessionID: "s1", args: { filePath: file, content: "x" } }, {})
    await guards.before({ tool: "multiedit", sessionID: "s1", args: { filePath: file, edits: [] } }, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks redirects to existing project files", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    const cases: Array<{ cmd: string; pattern?: RegExp }> = [
      { cmd: `echo x > ${existing}`, pattern: /writes to an existing project file/ },
      { cmd: `echo x >> ${existing}`, pattern: /writes to an existing project file/ },
      { cmd: `echo x 2> ${existing}`, pattern: /writes to an existing project file/ },
      { cmd: `echo x &> ${existing}`, pattern: /writes to an existing project file/ },
      { cmd: `echo x 1>> ${existing}`, pattern: /writes to an existing project file/ },
    ]
    for (const { cmd, pattern } of cases) {
      await assert.rejects(
        guards.before({ tool: "bash", sessionID: "s1", args: { command: cmd } }, {}),
        pattern ?? /writes to an existing project file/,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard allows redirects to new files, /dev/null, and outside-project targets", async () => {
  const root = tempProject()
  try {
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    const cases = [
      `echo x > ${join(root, "newfile.txt")}`,
      `echo x > /dev/null`,
      `echo x >> /dev/null`,
      `echo x 2> /dev/null`,
    ]
    // outside-project existing file
    const outside = tempProject()
    try {
      writeFileSync(join(outside, "ext.txt"), "old")
      cases.push(`echo x > ${join(outside, "ext.txt")}`)
      for (const cmd of cases) {
        await guards.before({ tool: "bash", sessionID: "s1", args: { command: cmd } }, {})
      }
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks tee/dd/install/truncate on existing project files", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    const cases = [
      `tee ${existing} <<< "x"`,
      `tee -a ${existing} <<< "x"`,
      `dd of=${existing} bs=1`,
      `install -m 644 /dev/null ${existing}`,
      `truncate -s 0 ${existing}`,
    ]
    for (const cmd of cases) {
      await assert.rejects(
        guards.before({ tool: "bash", sessionID: "s1", args: { command: cmd } }, {}),
        /writes to an existing project file/,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks sed -i / perl -i / ruby -i in-place edits on existing files", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    const cases = [
      `sed -i 's/a/b/g' ${existing}`,
      `sed -i.bak 's/a/b/g' ${existing}`,
      `perl -i -pe 's/a/b/g' ${existing}`,
      `ruby -i -pe 'sub(/a/, "b")' ${existing}`,
    ]
    for (const cmd of cases) {
      await assert.rejects(
        guards.before({ tool: "bash", sessionID: "s1", args: { command: cmd } }, {}),
        /writes to an existing project file/,
      )
    }

    // sed without -i (writes to stdout) -> passes
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `sed 's/a/b/g' ${existing}` } }, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks cp/mv overwriting existing project files", async () => {
  const root = tempProject()
  try {
    const src = join(root, "src.txt")
    const dest = join(root, "dest.txt")
    writeFileSync(src, "src")
    writeFileSync(dest, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    await assert.rejects(
      guards.before({ tool: "bash", sessionID: "s1", args: { command: `cp ${src} ${dest}` } }, {}),
      /writes to an existing project file/,
    )
    await assert.rejects(
      guards.before({ tool: "bash", sessionID: "s1", args: { command: `mv ${src} ${dest}` } }, {}),
      /writes to an existing project file/,
    )

    // cp to a new dest (does not exist) -> passes
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `cp ${src} ${join(root, "newdest.txt")}` } }, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard is disabled when hook is disabled and ignores non-bash tools", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const config = { ...defaultConfig(), disabledHooks: ["bash-file-write-guard"] }
    const guards = createPermissionGuards({ getConfig: () => config, projectRoot: root })

    // hook disabled -> all shell writes pass
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `echo x > ${existing}` } }, {})
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `tee ${existing} <<< x` } }, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks write commands across pipelines and sequences", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // Each bypass pattern that targets existing.txt in a non-first segment must be blocked.
    const cases = [
      `echo new | tee ${existing}`,
      `echo new | dd of=${existing}`,
      `echo x | sed -i 's/a/b/' ${existing}`,
      `true; tee ${existing} <<< x`,
      `true && echo y > ${existing}`,
      `false || cp src.txt ${existing}`,
    ]
    for (const cmd of cases) {
      await assert.rejects(
        guards.before({ tool: "bash", sessionID: "s1", args: { command: cmd } }, {}),
        /writes to an existing project file/,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks combined short flags with -i (sed -Ei, perl -pi, perl -pie)", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    const cases = [
      `sed -Ei 's/a/b/g' ${existing}`,
      `sed -ni 's/a/b/gp' ${existing}`,
      `perl -pi 's/a/b/g' ${existing}`,
      `perl -pie 's/a/b/g' ${existing}`,
      `ruby -pi -e 'sub(/a/, "b")' ${existing}`,
    ]
    for (const cmd of cases) {
      await assert.rejects(
        guards.before({ tool: "bash", sessionID: "s1", args: { command: cmd } }, {}),
        /writes to an existing project file/,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks sh -c / bash -c with quoted redirect to existing file", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // Subshell with a quoted script body that redirects to an existing file.
    await assert.rejects(
      guards.before({ tool: "bash", sessionID: "s1", args: { command: `sh -c "echo x > ${existing}"` } }, {}),
      /writes to an existing project file/,
    )
    await assert.rejects(
      guards.before({ tool: "bash", sessionID: "s1", args: { command: `bash -c 'echo x > ${existing}'` } }, {}),
      /writes to an existing project file/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard allows install -t DIR and cp -t DIR (directory target, not file overwrite)", async () => {
  const root = tempProject()
  try {
    const src = join(root, "src.txt")
    const subdir = join(root, "subdir")
    writeFileSync(src, "src")
    mkdirSync(subdir, { recursive: true })
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // install -t DIR and --target-directory=DIR copy into a directory, not over a file.
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `install -t ${subdir} ${src}` } }, {})
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `install --target-directory=${subdir} ${src}` } }, {})
    // cp -t DIR likewise.
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `cp -t ${subdir} ${src}` } }, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks subshell with pipe/semicolon inside quoted script body", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // Quoted script bodies must be scanned whole, before outer-stream splitting.
    const cases = [
      `sh -c "echo x | tee ${existing}"`,
      `sh -c "echo x; echo y > ${existing}"`,
      `bash -c 'echo x | tee ${existing}'`,
      `sh -c "echo a | grep b | tee ${existing}"`,
      `bash -c 'echo x; tee ${existing} <<< y'`,
    ]
    for (const command of cases) {
      await assert.rejects(
        () => guards.before({ tool: "bash", sessionID: "s1", args: { command } }, {}),
        /bash-file-write-guard|File already exists/,
        `expected block for: ${command}`,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bash-file-write-guard blocks redirects with trailing punctuation (grouped/sequenced)", async () => {
  const root = tempProject()
  try {
    const existing = join(root, "existing.txt")
    const newfile = join(root, "new.txt")
    writeFileSync(existing, "old")
    const guards = createPermissionGuards({ getConfig: defaultConfig, projectRoot: root })

    // Redirect targets must not fuse with trailing operators, quotes, or backticks.
    const blockCases = [
      `echo x > ${existing};`,
      `echo x > ${existing}; echo done`,
      `(echo x > ${existing})`,
      `{ echo x > ${existing}; }`,
      `eval "echo x > ${existing}"`,
      `eval 'echo x > ${existing}'`,
      `echo \`\echo x > ${existing}\``,
    ]
    for (const command of blockCases) {
      await assert.rejects(
        () => guards.before({ tool: "bash", sessionID: "s1", args: { command } }, {}),
        /bash-file-write-guard|File already exists/,
        `expected block for: ${command}`,
      )
    }
    // New files with trailing punctuation must still be allowed (no false positive).
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `echo x > ${newfile};` } }, {})
    await guards.before({ tool: "bash", sessionID: "s1", args: { command: `(echo x > ${newfile})` } }, {})
    // Properly-quoted existing-file target must still block (quoted alternation branch).
    await assert.rejects(
      () => guards.before({ tool: "bash", sessionID: "s1", args: { command: `echo x > "${existing}"` } }, {}),
      /bash-file-write-guard|File already exists/,
      `expected block for quoted target: echo x > "${existing}"`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
