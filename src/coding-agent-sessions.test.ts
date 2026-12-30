import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

type JsonMap = Record<string, unknown>
const SOURCE_SKILL_ROOT = join(process.cwd(), "skills", "coding-agent-sessions")
const FINDER = join(SOURCE_SKILL_ROOT, "scripts", "find-agent-sessions.py")

function resolvePython(): string {
  const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]
  for (const command of candidates) {
    if (spawnSync(command, ["--version"], { windowsHide: true }).status === 0) return command
  }
  const uv = spawnSync("uv", ["python", "find"], { encoding: "utf8", windowsHide: true })
  const executable = uv.status === 0 ? uv.stdout.trim().split(/\r?\n/)[0] : ""
  if (executable) return executable
  throw new Error("Python 3 is required to run coding-agent session integration tests")
}

const PYTHON = resolvePython()

function parsePayload(stdout: string): JsonMap {
  const value: unknown = JSON.parse(stdout)
  assert.ok(value && typeof value === "object" && !Array.isArray(value))
  return value as JsonMap
}

function runPythonInline(script: string, args: string[]): void {
  const result = spawnSync(PYTHON, ["-B", "-c", script, ...args], { encoding: "utf8", windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "")
}

function runFinder(root: string, platform: string, args: string[]): JsonMap {
  const result = spawnSync(PYTHON, ["-B", FINDER, ...args, "--root", root, "--platform", platform], {
    cwd: SOURCE_SKILL_ROOT,
    encoding: "utf8",
    windowsHide: true,
  })
  assert.equal(result.status, 0, result.stderr)
  return parsePayload(result.stdout)
}

function runFinderFailure(root: string, platform: string, args: string[]): { status: number; stderr: string } {
  const result = spawnSync(PYTHON, ["-B", FINDER, ...args, "--root", root, "--platform", platform], {
    cwd: SOURCE_SKILL_ROOT,
    encoding: "utf8",
    windowsHide: true,
  })
  assert.notEqual(result.status, 0)
  return { status: result.status ?? -1, stderr: result.stderr }
}

function jsonMap(value: unknown): JsonMap {
  assert.ok(value && typeof value === "object" && !Array.isArray(value))
  return value as JsonMap
}

function rows(payload: JsonMap, key = "results"): JsonMap[] {
  const value = payload[key]
  assert.ok(Array.isArray(value), `${key} must be an array`)
  return value.map(jsonMap)
}

function writeJsonl(path: string, values: JsonMap[]): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${values.map((value) => JSON.stringify(value)).join("\n")}\n`)
}

function writeJson(path: string, value: JsonMap): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value)}\n`)
}

function cleanupSandbox(sandbox: string): void {
  rmSync(sandbox, { recursive: true, force: true })
}

const ASIDE_DB_SCRIPT = [
  "import sqlite3, sys",
  "db, parent, child = sys.argv[1:4]",
  "model = '{\"provider\":\"fixture-provider\",\"modelId\":\"fixture-model\"}'",
  "with sqlite3.connect(db) as conn:",
  " conn.execute('CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT NOT NULL, cwd TEXT NOT NULL, model TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)')",
  " conn.executemany('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)', [(parent, None, 'Ambassador research', 'C:/fixture/aside', model, 1785295598, 1785377046), (child, parent, 'Check settings context', 'C:/fixture/aside', model, 1785295600, 1785295700)])",
].join("\n")

test("Aside CLI fixtures cover state.db joining, transcript fallback, and list/find/search/read/get aliases", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ocmm-agent-sessions-aside-"))
  try {
    const exportRoot = join(sandbox, "aside-export")
    const userRoot = join(exportRoot, ".aside", "u", "0")
    const mainTranscript = join(userRoot, "sessions", "2026-07-29_main1", "messages.jsonl")
    const childTranscript = join(userRoot, "sessions", "2026-07-29_child1", "messages.jsonl")
    writeJsonl(mainTranscript, [
      { role: "user", content: "find the ambassador benefits", timestamp: 1785295598204 },
      { role: "assistant", content: [{ type: "text", text: "fixture response" }], provider: "fixture-provider", model: "fixture-model", timestamp: 1785295598449 },
      { role: "user", content: "summarize the benefits", timestamp: 1785295599000 },
    ])
    writeJsonl(childTranscript, [{ role: "user", content: "verify the settings context", timestamp: 1785295600000 }])
    runPythonInline(ASIDE_DB_SCRIPT, [join(userRoot, "state.db"), "main1", "child1"])

    const listed = rows(runFinder(exportRoot, "aside", ["list"]))
    assert.deepEqual(listed.map((item) => item.id), ["main1"])
    assert.equal(listed[0]?.platform, "aside")
    assert.equal(listed[0]?.subagent_count, 1)
    assert.equal(listed[0]?.cwd, "C:/fixture/aside")
    assert.equal(listed[0]?.provider, "fixture-provider")
    assert.equal(listed[0]?.model, "fixture-model")
    assert.equal(listed[0]?.path, mainTranscript)
    assert.deepEqual(rows(runFinder(exportRoot, "aside", ["list", "--include-subagents"])).map((item) => item.id).sort(), ["child1", "main1"])

    const found = runFinder(exportRoot, "aside", ["find", "ambassador"])
    const searched = runFinder(exportRoot, "aside", ["search", "ambassador"])
    assert.deepEqual(found, searched)
    assert.equal(rows(found).length, 1)
    assert.equal(rows(rows(found)[0]!, "match_reasons")[0]?.query, "ambassador")
    const repeated = runFinder(exportRoot, "aside", ["search", "--query", "ambassador", "--query", "benefits"])
    assert.deepEqual(rows(repeated, "queries").map((item) => item.query).sort(), ["ambassador", "benefits"])

    const read = runFinder(exportRoot, "aside", ["read", "main1"])
    const get = runFinder(exportRoot, "aside", ["get", "main1"])
    assert.deepEqual(read, get)
    const detail = rows(read)[0]!
    const prompts = jsonMap(detail.prompts)
    assert.equal(prompts.first_user_message, "find the ambassador benefits")
    assert.equal(prompts.last_user_message, "summarize the benefits")
    assert.ok(Array.isArray(detail.events))
    const children = detail.subagents
    assert.ok(Array.isArray(children))
    assert.equal(jsonMap(children[0]).parent_id, "main1")
    assert.equal(jsonMap(children[0]).agent, "Check settings context")

    const fallbackRoot = join(sandbox, "aside-fallback")
    const fallbackTranscript = join(fallbackRoot, ".aside", "u", "0", "sessions", "2026-07-30_solo1", "messages.jsonl")
    writeJsonl(fallbackTranscript, [
      { role: "user", content: "fallback prompt", timestamp: 1785295598204 },
      { role: "assistant", content: [{ type: "text", text: "fixture response" }], provider: "fixture-provider", model: "fixture-model", timestamp: 1785295598449 },
    ])
    const fallback = rows(runFinder(fallbackRoot, "aside", ["list"]))
    assert.deepEqual(fallback.map((item) => ({ id: item.id, platform: item.platform, path: item.path, prompt: item.first_user_message })), [{
      id: "solo1",
      platform: "aside",
      path: fallbackTranscript,
      prompt: "fallback prompt",
    }])
    const fallbackDetail = rows(runFinder(fallbackRoot, "aside", ["get", "solo1"]))[0]!
    assert.equal(jsonMap(fallbackDetail.prompts).first_user_message, "fallback prompt")
    assert.deepEqual(rows(runFinder(join(sandbox, "absent-root"), "aside", ["list"])), [])

    const invalid = runFinderFailure(exportRoot, "aside", ["search", "ambassador", "--platform", "aside,claude"])
    assert.match(invalid.stderr, /Use repeated --platform flags/)
  } finally {
    cleanupSandbox(sandbox)
  }
})

test("Claude file fixtures expose safe list/search/find output through explicit roots", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ocmm-agent-sessions-claude-"))
  try {
    const root = join(sandbox, "claude-export")
    const transcript = join(root, "transcripts", "claude-beta.jsonl")
    writeJsonl(transcript, [
      { sessionId: "claude-beta", type: "user", timestamp: "2026-06-10T00:00:00Z", cwd: "C:/fixture/claude", content: "unrelated fixture prompt" },
      { sessionId: "claude-beta", type: "user", timestamp: "2026-06-10T00:00:03Z", cwd: "C:/fixture/claude", content: "claude review notes" },
    ])
    const listed = rows(runFinder(root, "claude", ["list"]))
    assert.equal(listed[0]?.id, "claude-beta")
    assert.equal(listed[0]?.platform, "claude")
    assert.equal(listed[0]?.path, transcript)
    assert.equal(listed[0]?.cwd, "C:/fixture/claude")

    const searched = runFinder(root, "claude", ["search", "review notes"])
    const found = runFinder(root, "claude", ["find", "review notes"])
    assert.deepEqual(found, searched)
    assert.equal(rows(searched)[0]?.platform, "claude")
    assert.equal(rows(rows(searched)[0]!, "match_reasons")[0]?.query, "review notes")
    const repeated = rows(runFinder(root, "claude", ["search", "--query", "review", "--query", "notes"]), "queries")
    assert.deepEqual(repeated.map((item) => item.query).sort(), ["notes", "review"])
    assert.ok(repeated.every((item) => rows(item).length === 1))

    const detail = rows(runFinder(root, "claude", ["get", "claude-beta"]))[0]!
    assert.deepEqual(jsonMap(detail.prompts), {
      first_user_message: "unrelated fixture prompt",
      last_user_message: "claude review notes",
    })
  } finally {
    cleanupSandbox(sandbox)
  }
})

test("OpenCode storage fixtures preserve parent-child linkage without invoking opencode", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ocmm-agent-sessions-opencode-"))
  try {
    const root = join(sandbox, "opencode-export")
    const store = join(root, "storage", "session", "hash1")
    writeJson(join(store, "ses_main.json"), {
      id: "ses_main",
      title: "main fixture",
      directory: "C:/fixture/opencode",
      time: { created: 1000, updated: 2000 },
    })
    writeJson(join(store, "ses_child.json"), {
      id: "ses_child",
      parentID: "ses_main",
      title: "explore docs",
      agent: "explore",
      directory: "C:/fixture/opencode",
      time: { created: 1100, updated: 1900 },
    })
    const listed = rows(runFinder(root, "opencode", ["list"]))
    assert.deepEqual(listed.map((item) => item.id), ["ses_main"])
    assert.equal(listed[0]?.cwd, "C:/fixture/opencode")
    assert.equal(listed[0]?.subagent_count, 1)
    assert.deepEqual(rows(runFinder(root, "opencode", ["list", "--include-subagents"])).map((item) => item.id).sort(), ["ses_child", "ses_main"])
    const detail = rows(runFinder(root, "opencode", ["get", "ses_main"]))[0]!
    const children = detail.subagents
    assert.ok(Array.isArray(children))
    assert.equal(jsonMap(children[0]).id, "ses_child")
    assert.equal(jsonMap(children[0]).parent_id, "ses_main")
    assert.equal(jsonMap(children[0]).agent, "explore")
  } finally {
    cleanupSandbox(sandbox)
  }
})

test("Codex search keeps rollout prompts alongside the SQLite thread metadata", () => {
  const home = mkdtempSync(join(tmpdir(), "ocmm-codex-search-"))
  try {
    const root = join(home, ".codex")
    const file = join(root, "sessions", "rollout-demo.jsonl")
    writeJsonl(file, [
      { type: "session_meta", payload: { id: "demo" } },
      ...["needle-start", "needle-middle", "needle-end"].map(text => ({ type: "response_item", payload: { role: "user", content: [{ text }] } })),
    ])
    runPythonInline([
      "import sqlite3, sys",
      "with sqlite3.connect(sys.argv[1]) as db:",
      " db.execute('CREATE TABLE threads (id, rollout_path, cwd, created_at, updated_at, model_provider, model, first_user_message, tokens_used)')",
      " db.execute('INSERT INTO threads VALUES (?, ?, NULL, 100, 101, NULL, ?, NULL, 17)', ('demo', sys.argv[2], 'index-model'))",
    ].join("\n"), [join(root, "state_1.sqlite"), file])
    const result = spawnSync(PYTHON, ["-B", FINDER, "search", "needle-", "--platform", "codex"], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: root }, encoding: "utf8",
    })
    assert.equal(result.status, 0, result.stderr)
    const matches = rows(parsePayload(result.stdout))
    assert.deepEqual(matches.map(m => [m.id, m.model]), [["demo", "index-model"]])
    const match = matches[0]!
    assert.equal(match.first_user_message, "needle-start")
    assert.equal(match.last_user_message, "needle-end")
    assert.deepEqual(Object.fromEntries(rows(match, "match_reasons").map(r => [r.snippet, r.field])), {
      "needle-start": "first_user_message", "needle-middle": "user_message", "needle-end": "last_user_message",
    })
  } finally {
    cleanupSandbox(home)
  }
})

test("Senpi .omo home discovery, intermediate user_message search, and bytecode suppression", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ocmm-agent-sessions-omo-"))
  const scriptsPycache = join(SOURCE_SKILL_ROOT, "scripts", "__pycache__")
  const pkgPycache = join(SOURCE_SKILL_ROOT, "scripts", "agent_sessions", "__pycache__")
  try {
    rmSync(scriptsPycache, { recursive: true, force: true })
    rmSync(pkgPycache, { recursive: true, force: true })

    const fakeHome = join(sandbox, "home")
    const transcript = join(fakeHome, ".omo", "agent", "sessions", "proj-a", "2026-06-11T10-00-00Z_omo-mid-1.jsonl")
    writeJsonl(transcript, [
      { type: "session", id: "omo-mid-1", timestamp: "2026-06-11T10:00:00Z", cwd: "C:/fixture/omo" },
      { type: "message", timestamp: "2026-06-11T10:00:01Z", message: { role: "user", content: "initial bootstrap prompt" } },
      { type: "message", timestamp: "2026-06-11T10:00:02Z", message: { role: "user", content: "investigate unique-middle-needle race guard" } },
      { type: "message", timestamp: "2026-06-11T10:00:03Z", message: { role: "user", content: "final wrap-up check" } },
    ])

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      XDG_DATA_HOME: join(fakeHome, "xdg-data"),
    }
    delete env.HOMEDRIVE
    delete env.HOMEPATH

    // Run WITHOUT -B to verify sys.dont_write_bytecode = True suppresses __pycache__.
    const listedProc = spawnSync(PYTHON, [FINDER, "list", "--platform", "senpi"], {
      cwd: SOURCE_SKILL_ROOT,
      env,
      encoding: "utf8",
      windowsHide: true,
    })
    assert.equal(listedProc.status, 0, listedProc.stderr)
    const listed = rows(parsePayload(listedProc.stdout))
    assert.deepEqual(listed.map((item) => item.id), ["omo-mid-1"])
    assert.equal(listed[0]?.platform, "senpi")
    assert.equal(listed[0]?.path, transcript)
    assert.equal(listed[0]?.detail_hint, "python3 -B scripts/find-agent-sessions.py read omo-mid-1 --platform senpi")

    const searchedProc = spawnSync(PYTHON, [FINDER, "search", "unique-middle-needle", "--platform", "senpi"], {
      cwd: SOURCE_SKILL_ROOT,
      env,
      encoding: "utf8",
      windowsHide: true,
    })
    assert.equal(searchedProc.status, 0, searchedProc.stderr)
    const matched = rows(parsePayload(searchedProc.stdout))
    assert.deepEqual(matched.map((item) => item.id), ["omo-mid-1"])
    const reasons = rows(matched[0]!, "match_reasons")
    assert.ok(
      reasons.some((reason) => reason.field === "user_message" && String(reason.snippet).includes("unique-middle-needle")),
      `expected intermediate user_message match_reason, got: ${JSON.stringify(reasons)}`,
    )

    assert.equal(existsSync(scriptsPycache), false, "scripts/__pycache__ should not be created")
    assert.equal(existsSync(pkgPycache), false, "scripts/agent_sessions/__pycache__ should not be created")
  } finally {
    cleanupSandbox(sandbox)
  }
})
