import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  deepMerge,
  loadConfig,
  loadProfileDescriptorsFromDir,
  stripJsoncCommentsAndTrailingCommas,
} from "./load.ts"

const PLUGIN_ENV_KEYS = ["OCMM_PROFILE", "OCMM_NO_PROFILE", "OCMM_FAST", "OPENCODE_CONFIG_CONTENT"] as const
type PluginEnvKey = (typeof PLUGIN_ENV_KEYS)[number]
type LoadedConfigValue = ReturnType<typeof loadConfig>["config"]

function withPluginEnv<T>(overrides: Partial<Record<PluginEnvKey, string | undefined>>, run: () => T): T {
  const previous = new Map<PluginEnvKey, string | undefined>()
  for (const key of PLUGIN_ENV_KEYS) {
    previous.set(key, process.env[key])
    delete process.env[key]
  }
  for (const [key, value] of Object.entries(overrides) as [PluginEnvKey, string | undefined][]) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return run()
  } finally {
    for (const key of PLUGIN_ENV_KEYS) {
      const value = previous.get(key)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test("deepMerge applies override, union, profile-overlay, and sanitization policies", () => {
  const scenarios: {
    name: string
    base: unknown
    override: unknown
    opts?: { profileOverlay?: boolean }
    expected: unknown
  }[] = [
    {
      name: "scalars, nested objects, accumulating unions, and replacement arrays",
      base: {
        debug: false,
        intent: { enabled: true, skipAgents: ["a"] },
        fallbackModels: ["base", "shared"],
        disabledAgents: ["base", "shared"],
        disabledHooks: ["base", "shared"],
        disabledTools: ["base", "shared"],
        disabledSkills: ["base", "shared"],
        disabledCommands: ["base", "shared"],
        disabledMcps: ["base", "shared"],
        other: [1, 2],
      },
      override: {
        debug: true,
        intent: { skipAgents: ["b"] },
        fallbackModels: ["shared", "override"],
        disabledAgents: ["shared", "override"],
        disabledHooks: ["shared", "override"],
        disabledTools: ["shared", "override"],
        disabledSkills: ["shared", "override"],
        disabledCommands: ["shared", "override"],
        disabledMcps: ["shared", "override"],
        other: [3],
      },
      expected: {
        debug: true,
        intent: { enabled: true, skipAgents: ["b"] },
        fallbackModels: ["base", "shared", "override"],
        disabledAgents: ["base", "shared", "override"],
        disabledHooks: ["base", "shared", "override"],
        disabledTools: ["base", "shared", "override"],
        disabledSkills: ["base", "shared", "override"],
        disabledCommands: ["base", "shared", "override"],
        disabledMcps: ["base", "shared", "override"],
        other: [3],
      },
    },
    {
      name: "profile overlay replaces every array",
      base: { other: [1, 2], disabledHooks: ["base", "shared"], fallbackModels: ["openai/gpt-5"] },
      override: { other: [3], disabledHooks: ["shared", "override"], fallbackModels: ["openai/gpt-5.5"] },
      opts: { profileOverlay: true },
      expected: { other: [3], disabledHooks: ["shared", "override"], fallbackModels: ["openai/gpt-5.5"] },
    },
    {
      name: "dangerous own keys in roots and replacement arrays",
      base: JSON.parse(
        '{"__proto__":{"polluted":"base-root"},"constructor":{"polluted":"base-root"},"prototype":{"polluted":"base-root"},"safe":{"base":true},"baseOnly":[{"kept":"base","__proto__":{"polluted":"base-array"},"constructor":{"polluted":"base-array"},"prototype":{"polluted":"base-array"}}],"ordinary":[{"kept":"base","__proto__":{"polluted":"base-array"}}],"scalar":"base"}',
      ),
      override: JSON.parse(
        '{"__proto__":{"polluted":"override-root"},"constructor":{"polluted":"override-root"},"prototype":{"polluted":"override-root"},"safe":{"override":true},"ordinary":[{"kept":"override","__proto__":{"polluted":"override-array"}},{"nested":{"constructor":{"polluted":"array-nested"},"prototype":{"polluted":"array-nested"},"safe":true}},null,3],"scalar":"override","nullable":null}',
      ),
      expected: {
        safe: { base: true, override: true },
        baseOnly: [{ kept: "base" }],
        ordinary: [{ kept: "override" }, { nested: { safe: true } }, null, 3],
        scalar: "override",
        nullable: null,
      },
    },
  ]

  for (const scenario of scenarios) {
    const baseBefore = structuredClone(scenario.base)
    const overrideBefore = structuredClone(scenario.override)
    const merged = deepMerge(scenario.base, scenario.override, undefined, scenario.opts)

    assert.deepEqual(merged, scenario.expected, scenario.name)
    assert.equal(Object.getPrototypeOf(merged), Object.prototype, scenario.name)
    assert.deepEqual(scenario.base, baseBefore, scenario.name)
    assert.deepEqual(scenario.override, overrideBefore, scenario.name)
  }
  assert.equal(Reflect.get(Object.prototype, "polluted"), undefined)
})

test("loadConfig removes dangerous keys parsed from project JSONC including array elements", () => {
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-prototype-hardening-"))

  try {
    mkdirSync(join(cwd, ".opencode"), { recursive: true })
    writeFileSync(join(cwd, ".opencode", "ocmm.jsonc"), `{
      // Keep this as JSONC so the real parser and loader boundary are exercised.
      "fastModels": {
        "rules": [{
          "match": { "provider": "prototype-hardening" },
          "options": {
            "__proto__": { "polluted": "top" },
            "constructor": { "polluted": "top" },
            "prototype": { "polluted": "top" },
            "safe": {
              "kept": true,
              "__proto__": { "polluted": "nested" },
              "nested": {
                "constructor": { "polluted": "nested" },
                "prototype": { "polluted": "nested" },
                "value": "ok"
              }
            },
            "items": [{
              "__proto__": { "polluted": "array" },
              "constructor": { "polluted": "array" },
              "prototype": { "polluted": "array" },
              "kept": "array"
            }, null]
          }
        }]
      }
    }`)

    const loaded = withPluginEnv({}, () => loadConfig({ cwd, includeUser: false }))
    const options = loaded.config.fastModels.rules[0]?.options

    assert.ok(options)
    assert.equal(Reflect.get(Object.prototype, "polluted"), undefined)
    assert.deepEqual(options, {
      safe: { kept: true, nested: { value: "ok" } },
      items: [{ kept: "array" }, null],
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("generic OpenCode loading preserves qualified aliases without materializing or validating targets", () => {
  const aliases = {
    valid: "precision:reviewer",
    missing: "missing:reviewer",
    malformed: "precision:",
    "oracle-3rd": "precision:reviewer",
    "oracle-4th": "precision:",
  }
  withProjectConfig({
    agents: Object.fromEntries(Object.entries(aliases).map(([name, alias]) => [name, { alias }])),
  }, (config) => {
    for (const [name, alias] of Object.entries(aliases)) {
      assert.equal(config.agents?.[name]?.alias, alias)
      assert.equal(config.agents?.[name]?.requirement, undefined)
    }
  })
})

test("stripJsoncCommentsAndTrailingCommas keeps strings intact", () => {
  const src = `{
  // a comment
  "url": "https://example.com",
  "regex": "// not a comment",
  "trailing": [1, 2, 3,], /* block */
}`
  const out = stripJsoncCommentsAndTrailingCommas(src)
  const parsed = JSON.parse(out) as Record<string, unknown>
  assert.equal(parsed.url, "https://example.com")
  assert.equal(parsed.regex, "// not a comment")
  assert.deepEqual(parsed.trailing, [1, 2, 3])
})

test("loadConfig replaces canonical agent models arrays across ordinary layers", () => {
  withUserAndProjectConfigs(
    {
      agents: {
        orchestrator: {
          models: [
            { model: "openai/BASE", reasoning: "high", temperature: 0.2 },
            "anthropic/BASE-FALLBACK",
          ],
        },
      },
    },
    {
      agents: {
        orchestrator: {
          models: [{ model: "zhipu/PROJECT", top_p: 0.8, max_tokens: 2048 }],
        },
      },
    },
    (config) => {
      assert.deepEqual(config.agents?.orchestrator?.models, [
        { model: "zhipu/PROJECT", top_p: 0.8, max_tokens: 2048 },
      ])
    },
  )
})

test("default user config path uses ~/.config/opencode instead of APPDATA", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "ocmm-load-home-"))
  const fakeAppData = mkdtempSync(join(tmpdir(), "ocmm-load-appdata-"))
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-load-cwd-"))
  const previousXdg = process.env.XDG_CONFIG_HOME
  const previousHome = process.env.HOME
  const previousUserProfile = process.env.USERPROFILE
  const previousAppData = process.env.APPDATA
  try {
    delete process.env.XDG_CONFIG_HOME
    process.env.HOME = fakeHome
    process.env.USERPROFILE = fakeHome
    process.env.APPDATA = fakeAppData

    mkdirSync(join(fakeHome, ".config", "opencode"), { recursive: true })
    mkdirSync(join(fakeAppData, "opencode"), { recursive: true })
    writeFileSync(join(fakeHome, ".config", "opencode", "ocmm.jsonc"), JSON.stringify({ debug: true }))
    writeFileSync(join(fakeAppData, "opencode", "ocmm.jsonc"), JSON.stringify({ workflow: "v1" }))

    const loaded = withPluginEnv({}, () => loadConfig({ cwd }))
    assert.equal(loaded.sources.user, join(fakeHome, ".config", "opencode", "ocmm.jsonc"))
    assert.equal(loaded.config.debug, true)
    assert.equal(loaded.config.workflow, "v1")
  } finally {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdg
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    if (previousUserProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = previousUserProfile
    if (previousAppData === undefined) delete process.env.APPDATA
    else process.env.APPDATA = previousAppData
    rmSync(fakeHome, { recursive: true, force: true })
    rmSync(fakeAppData, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("codex host reads CODEX_HOME and project .codex config without changing opencode defaults", () => {
  const codexHome = mkdtempSync(join(tmpdir(), "ocmm-load-codex-home-"))
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-load-codex-project-"))
  const previousCodexHome = process.env.CODEX_HOME
  try {
    process.env.CODEX_HOME = codexHome

    mkdirSync(codexHome, { recursive: true })
    mkdirSync(join(cwd, ".codex"), { recursive: true })
    mkdirSync(join(cwd, ".opencode"), { recursive: true })
    writeFileSync(join(codexHome, "ocmm.jsonc"), JSON.stringify({ workflow: "v1" }))
    writeFileSync(join(cwd, ".codex", "ocmm.jsonc"), JSON.stringify({ debug: true }))
    writeFileSync(join(cwd, ".opencode", "ocmm.jsonc"), JSON.stringify({ workflow: "codex", debug: false }))

    const loaded = withPluginEnv({}, () => loadConfig({ cwd, host: "codex" }))
    assert.equal(loaded.sources.user, join(codexHome, "ocmm.jsonc"))
    assert.equal(loaded.sources.project, join(cwd, ".codex", "ocmm.jsonc"))
    assert.equal(loaded.config.workflow, "v1")
    assert.equal(loaded.config.debug, true)

    const opencodeLoaded = withPluginEnv({}, () => loadConfig({ cwd, includeUser: false }))
    assert.equal(opencodeLoaded.sources.project, join(cwd, ".opencode", "ocmm.jsonc"))
    assert.equal(opencodeLoaded.config.workflow, "codex")
    assert.equal(opencodeLoaded.config.debug, false)
  } finally {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previousCodexHome
    rmSync(codexHome, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("includeUser=false ignores user config while keeping project config", () => {
  const xdg = mkdtempSync(join(tmpdir(), "ocmm-load-no-user-xdg-"))
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-load-no-user-project-"))
  const previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  try {
    mkdirSync(join(xdg, "opencode"), { recursive: true })
    mkdirSync(join(cwd, ".opencode"), { recursive: true })
    writeFileSync(join(xdg, "opencode", "ocmm.jsonc"), JSON.stringify({ workflow: "v1", debug: false }))
    writeFileSync(join(cwd, ".opencode", "ocmm.jsonc"), JSON.stringify({ debug: true }))

    const loaded = withPluginEnv({}, () => loadConfig({ cwd, includeUser: false }))
    assert.equal(loaded.sources.user, undefined)
    assert.equal(loaded.sources.project, join(cwd, ".opencode", "ocmm.jsonc"))
    assert.equal(loaded.config.workflow, "v1")
    assert.equal(loaded.config.debug, true)
  } finally {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdg
    rmSync(xdg, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
})

function withProjectConfig(value: unknown, run: (config: LoadedConfigValue) => void): void {
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-tolerant-config-"))
  try {
    mkdirSync(join(cwd, ".opencode"), { recursive: true })
    writeFileSync(join(cwd, ".opencode", "ocmm.jsonc"), JSON.stringify(value))
    run(withPluginEnv({}, () => loadConfig({ cwd, includeUser: false })).config)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

function withUserAndProjectConfigs(
  user: unknown,
  project: unknown,
  run: (config: LoadedConfigValue) => void,
): void {
  const xdg = mkdtempSync(join(tmpdir(), "ocmm-tolerant-user-xdg-"))
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-tolerant-user-project-"))
  const previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  try {
    mkdirSync(join(xdg, "opencode"), { recursive: true })
    mkdirSync(join(cwd, ".opencode"), { recursive: true })
    writeFileSync(join(xdg, "opencode", "ocmm.jsonc"), JSON.stringify(user))
    writeFileSync(join(cwd, ".opencode", "ocmm.jsonc"), JSON.stringify(project))
    run(withPluginEnv({}, () => loadConfig({ cwd })).config)
  } finally {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdg
    rmSync(xdg, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
}

test("loadConfig tolerantly prunes invalid fields and restores defaults or lower layers", () => {
  const projectCases: {
    name: string
    project: unknown
    verify: (config: LoadedConfigValue) => void
  }[] = [
    {
      name: "invalid top-level field restores its default and keeps siblings",
      project: { workflow: "unsupported", debug: true },
      verify: (config) => {
        assert.equal(config.workflow, "v1")
        assert.equal(config.debug, true)
      },
    },
    {
      name: "invalid nested field restores its nested default and keeps siblings",
      project: { mcp: { enabled: false, websearch: { provider: "unsupported" } } },
      verify: (config) => {
        assert.equal(config.mcp.enabled, false)
        assert.equal(config.mcp.websearch.provider, "exa")
      },
    },
    {
      name: "invalid record entries are dropped individually",
      project: {
        mcp: {
          servers: {
            valid: { type: "local", command: "echo" },
            invalidValue: "not-an-object",
            missingCommand: { type: "local" },
          },
        },
      },
      verify: (config) => {
        assert.equal(config.mcp.servers.valid?.type, "local")
        assert.equal(config.mcp.servers.invalidValue, undefined)
        assert.equal(config.mcp.servers.missingCommand, undefined)
      },
    },
    {
      name: "invalid array elements are dropped individually",
      project: {
        runtimeFallback: {
          enabled: false,
          retryOnStatusCodes: [418, "invalid", 503],
        },
      },
      verify: (config) => {
        assert.equal(config.runtimeFallback.enabled, false)
        assert.deepEqual(config.runtimeFallback.retryOnStatusCodes, [418, 503])
      },
    },
    {
      name: "unrecoverable canonical models are pruned while legacy siblings survive",
      project: {
        agents: {
          orchestrator: {
            models: [],
            model: "openai/LEGACY",
            fallbackModels: ["anthropic/LEGACY-FALLBACK"],
          },
        },
      },
      verify: (config) => {
        const entry = config.agents?.orchestrator
        assert.equal(entry?.models, undefined)
        assert.equal(entry?.model, "openai/LEGACY")
        assert.deepEqual(entry?.fallbackModels, ["anthropic/LEGACY-FALLBACK"])
      },
    },
    {
      name: "invalid selected inline profile fields fall back to base siblings",
      project: {
        mcp: { enabled: false, websearch: { provider: "tavily" } },
        profiles: {
          selected: { mcp: { enabled: true, websearch: { provider: "unsupported" } } },
        },
        activeProfile: "selected",
      },
      verify: (config) => {
        assert.equal(config.mcp.websearch.provider, "tavily")
        assert.equal(config.mcp.enabled, true)
      },
    },
  ]

  for (const scenario of projectCases) {
    withProjectConfig(scenario.project, (config) => {
      assert.doesNotThrow(() => scenario.verify(config), scenario.name)
    })
  }

  const layeredCases: {
    name: string
    user: unknown
    project: unknown
    verify: (config: LoadedConfigValue) => void
  }[] = [
    {
      name: "invalid project top-level override preserves project siblings and lower value",
      user: { workflow: "codex", debug: true },
      project: { workflow: "unsupported", debug: false },
      verify: (config) => {
        assert.equal(config.workflow, "codex")
        assert.equal(config.debug, false)
      },
    },
    {
      name: "invalid agent field override restores the lower value",
      user: { agents: { orchestrator: { model: "x", temperature: 0.5 } } },
      project: { agents: { orchestrator: { description: "project", temperature: 3 } } },
      verify: (config) => {
        assert.equal(config.agents?.orchestrator?.model, "x")
        assert.equal(config.agents?.orchestrator?.temperature, 0.5)
        assert.equal(config.agents?.orchestrator?.description, "project")
      },
    },
    {
      name: "invalid canonical models override restores the lower array",
      user: { agents: { orchestrator: { models: ["openai/LOWER", "anthropic/LOWER-FALLBACK"] } } },
      project: { agents: { orchestrator: { description: "project", models: [] } } },
      verify: (config) => {
        assert.deepEqual(config.agents?.orchestrator?.models, ["openai/LOWER", "anthropic/LOWER-FALLBACK"])
        assert.equal(config.agents?.orchestrator?.description, "project")
      },
    },
    {
      name: "invalid project profile selection keeps the lower inline profile active",
      user: {
        debug: false,
        profiles: { selected: { debug: true } },
        activeProfile: "selected",
      },
      project: { profiles: "invalid", activeProfile: 42 },
      verify: (config) => {
        assert.equal(config.debug, true)
      },
    },
    {
      name: "invalid selected profile override restores lower nested values and keeps siblings",
      user: {
        debug: false,
        profiles: { selected: { mcp: { websearch: { provider: "tavily" } } } },
        activeProfile: "selected",
      },
      project: {
        profiles: { selected: { mcp: { websearch: { provider: "bad" } }, debug: true } },
      },
      verify: (config) => {
        assert.equal(config.mcp.websearch.provider, "tavily")
        assert.equal(config.debug, true)
        assert.equal(config.profiles.selected?.mcp?.websearch?.provider, "tavily")
        assert.equal(config.profiles.selected?.debug, true)
      },
    },
    {
      name: "invalid selected profile value restores the lower profile",
      user: {
        profiles: { selected: { mcp: { websearch: { provider: "tavily" } } } },
        activeProfile: "selected",
      },
      project: { profiles: { selected: "invalid" } },
      verify: (config) => {
        assert.equal(config.mcp.websearch.provider, "tavily")
        assert.equal(config.profiles.selected?.mcp?.websearch?.provider, "tavily")
      },
    },
  ]

  for (const project of [42, [], ["invalid-root"]]) {
    layeredCases.push({
      name: `invalid project root ${JSON.stringify(project)} is ignored`,
      user: {
        workflow: "codex",
        debug: true,
        profiles: { selected: { locale: "zh-CN" } },
        activeProfile: "selected",
      },
      project,
      verify: (config) => {
        assert.equal(config.workflow, "codex")
        assert.equal(config.debug, true)
        assert.equal(config.locale, "zh-CN")
      },
    })
  }

  for (const scenario of layeredCases) {
    withUserAndProjectConfigs(scenario.user, scenario.project, (config) => {
      assert.doesNotThrow(() => scenario.verify(config), scenario.name)
    })
  }
})

test("loadConfig reads BOM-prefixed base, project, and profile JSONC", () => {
  const xdg = mkdtempSync(join(tmpdir(), "ocmm-bom-base-"))
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-bom-project-"))
  const userConfigDir = join(xdg, "opencode")
  const projectConfigDir = join(cwd, ".opencode")
  const projectProfileDir = join(projectConfigDir, "ocmm-profiles")
  mkdirSync(userConfigDir, { recursive: true })
  mkdirSync(projectProfileDir, { recursive: true })
  writeFileSync(
    join(userConfigDir, "ocmm.jsonc"),
    `\uFEFF${JSON.stringify({ locale: "en-US", activeProfile: "focused" })}`,
  )
  writeFileSync(
    join(projectConfigDir, "ocmm.jsonc"),
    `\uFEFF${JSON.stringify({ debug: true })}`,
  )
  writeFileSync(
    join(projectProfileDir, "focused.jsonc"),
    `\uFEFF${JSON.stringify({ agents: { orchestrator: { model: "BOM-PROFILE" } } })}`,
  )
  const previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  try {
    const { config, activeProfile } = withPluginEnv({}, () => loadConfig({ cwd }))
    assert.equal(activeProfile, "focused")
    assert.equal(config.locale, "en-US")
    assert.equal(config.debug, true)
    assert.equal(config.agents?.orchestrator?.model, "BOM-PROFILE")
  } finally {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdg
    rmSync(xdg, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("loadConfig resolves inline, directory, and env profile selection", () => {
  const xdg = mkdtempSync(join(tmpdir(), "ocmm-profile-loading-"))
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-profile-loading-cwd-"))
  const userDir = join(xdg, "opencode")
  const userProfiles = join(userDir, "ocmm-profiles")
  const projectProfiles = join(cwd, ".opencode", "ocmm-profiles")
  const previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  try {
    mkdirSync(userProfiles, { recursive: true })
    mkdirSync(projectProfiles, { recursive: true })
    writeFileSync(join(userDir, "ocmm.jsonc"), JSON.stringify({
      agents: { orchestrator: { model: "BASE" } },
      profiles: { co: { agents: { orchestrator: { model: "INLINE" } } } },
      activeProfile: "co",
    }))

    let loaded = withPluginEnv({}, () => loadConfig({ cwd }))
    assert.equal(loaded.activeProfile, "co")
    assert.equal(loaded.config.agents?.orchestrator?.model, "INLINE")

    writeFileSync(join(userProfiles, "co.jsonc"), JSON.stringify({
      agents: { orchestrator: { model: "USER" } },
    }))
    loaded = withPluginEnv({}, () => loadConfig({ cwd }))
    assert.equal(loaded.config.agents?.orchestrator?.model, "USER")

    writeFileSync(join(projectProfiles, "co.jsonc"), JSON.stringify({
      agents: { orchestrator: { model: "PROJECT" } },
    }))
    loaded = withPluginEnv({}, () => loadConfig({ cwd }))
    assert.equal(loaded.config.agents?.orchestrator?.model, "PROJECT")

    writeFileSync(join(userProfiles, "env.jsonc"), JSON.stringify({
      agents: { orchestrator: { model: "ENV-DIRECTORY" } },
    }))
    loaded = withPluginEnv({ OCMM_PROFILE: "env" }, () => loadConfig({ cwd }))
    assert.equal(loaded.activeProfile, "env")
    assert.equal(loaded.config.agents?.orchestrator?.model, "ENV-DIRECTORY")

    writeFileSync(join(userDir, "ocmm.jsonc"), JSON.stringify({
      agents: { orchestrator: { model: "BASE" } },
      activeProfile: "nonexistent",
    }))
    loaded = withPluginEnv({}, () => loadConfig({ cwd }))
    assert.equal(loaded.activeProfile, "nonexistent")
    assert.equal(loaded.config.agents?.orchestrator?.model, "BASE")
  } finally {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdg
    rmSync(xdg, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("loadProfileDescriptorsFromDir keeps preferred invalid jsonc descriptor without falling through", () => {
  const root = mkdtempSync(join(tmpdir(), "ocmm-profile-descriptor-prefer-"))
  try {
    writeFileSync(join(root, "precision.json"), JSON.stringify({ debug: true }))
    writeFileSync(join(root, "precision.jsonc"), `{ this is not valid jsonc`)

    const loaded = loadProfileDescriptorsFromDir(root, "project-directory")
    const precision = loaded.get("precision")

    assert.ok(precision)
    assert.equal(precision.name, "precision")
    assert.equal(precision.source, "project-directory")
    assert.equal(precision.path, join(root, "precision.jsonc"))
    assert.equal(precision.error?.kind, "parse")
    assert.equal(precision.value, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadProfileDescriptorsFromDir records structural shape errors and sanitizes ordinary invalid fields", () => {
  const root = mkdtempSync(join(tmpdir(), "ocmm-profile-descriptor-shape-"))
  try {
    writeFileSync(join(root, "array.jsonc"), JSON.stringify(["not", "object"]))
    const invalidProfile = { agents: { "reviewer-high": { model: "openai/gpt-5.5" } } }
    writeFileSync(join(root, "invalid-agent.jsonc"), JSON.stringify(invalidProfile))

    const loaded = loadProfileDescriptorsFromDir(root, "user-directory")
    const arrayDescriptor = loaded.get("array")
    const invalidAgentDescriptor = loaded.get("invalid-agent")

    assert.ok(arrayDescriptor)
    assert.equal(arrayDescriptor.source, "user-directory")
    assert.equal(arrayDescriptor.path, join(root, "array.jsonc"))
    assert.equal(arrayDescriptor.error?.kind, "shape")
    assert.deepEqual(arrayDescriptor.value, ["not", "object"])

    assert.ok(invalidAgentDescriptor)
    assert.equal(invalidAgentDescriptor.source, "user-directory")
    assert.equal(invalidAgentDescriptor.path, join(root, "invalid-agent.jsonc"))
    assert.equal(invalidAgentDescriptor.error, undefined)
    assert.deepEqual((invalidAgentDescriptor.value as { agents?: unknown }).agents, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadProfileDescriptorsFromDir does not inject defaults for omitted profile fields", () => {
  const root = mkdtempSync(join(tmpdir(), "ocmm-profile-descriptor-defaults-"))
  try {
    writeFileSync(join(root, "selected.jsonc"), `\uFEFF${JSON.stringify({ debug: true })}`)

    const descriptor = loadProfileDescriptorsFromDir(root, "user-directory").get("selected")
    const value = descriptor?.value as Record<string, unknown> | undefined

    assert.ok(value)
    assert.equal(value.debug, true)
    assert.equal(Object.hasOwn(value, "disabledHooks"), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadConfig tolerates logical-tier violations without discarding valid siblings", () => {
  const xdg = mkdtempSync(join(tmpdir(), "ocmm-review-validation-"))
  const cwd = mkdtempSync(join(tmpdir(), "ocmm-review-validation-cwd-"))
  const configDir = join(xdg, "opencode")
  mkdirSync(configDir, { recursive: true })
  const previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  try {
    const scenarios = [
      {
        agents: { "reviewer-high": { model: "openai/gpt-5.6-sol" } },
        verify: (config: LoadedConfigValue) => {
          assert.equal(config.agents?.["reviewer-high"], undefined)
        },
      },
      {
        agents: { oracle: { model: "openai/gpt-5.6-terra", variants: { high: {} } } },
        verify: (config: LoadedConfigValue) => {
          assert.equal(config.agents?.oracle?.model, "openai/gpt-5.6-terra")
          assert.equal(config.agents?.oracle?.variants?.high, undefined)
        },
      },
      {
        agents: { planner: { model: "openai/gpt-5.6-sol", variants: { high: "max" } } },
        verify: (config: LoadedConfigValue) => {
          assert.equal(config.agents?.planner?.model, "openai/gpt-5.6-sol")
          assert.equal(config.agents?.planner?.variants?.high, "max")
        },
      },
      {
        agents: { "oracle-3rd": { description: "missing normal requirement" } },
        verify: (config: LoadedConfigValue) => {
          assert.equal(config.agents?.["oracle-3rd"], undefined)
        },
      },
    ]

    for (const scenario of scenarios) {
      writeFileSync(join(configDir, "ocmm.jsonc"), JSON.stringify({
        workflow: "codex",
        agents: {
          orchestrator: { model: "openai/gpt-5.6-sol" },
          ...scenario.agents,
        },
      }))
      const config = withPluginEnv({}, () => loadConfig({ cwd })).config
      assert.equal(config.workflow, "codex", JSON.stringify(scenario.agents))
      assert.equal(config.agents?.orchestrator?.model, "openai/gpt-5.6-sol")
      scenario.verify(config)
    }

    writeFileSync(join(configDir, "ocmm.jsonc"), JSON.stringify({
      workflow: "codex",
      agents: { orchestrator: { model: "openai/gpt-5.6-terra", temperature: 3 } },
    }))
    const tolerant = withPluginEnv({}, () => loadConfig({ cwd })).config
    assert.equal(tolerant.workflow, "codex")
    assert.equal(tolerant.agents?.orchestrator?.model, "openai/gpt-5.6-terra")
    assert.equal(tolerant.agents?.orchestrator?.temperature, undefined)
  } finally {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdg
    rmSync(xdg, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
})
