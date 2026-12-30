import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig, loadOpenCodePluginConfig } from "./load.ts"
import { defaultConfig, type OcmmConfig } from "./schema.ts"
import { createConfigHandler } from "../hooks/config.ts"
import { createEffectiveRouteRegistry } from "../routing/route-registry.ts"

const PLUGIN_ENV_KEYS = ["OCMM_PROFILE", "OCMM_NO_PROFILE", "OCMM_FAST", "OPENCODE_CONFIG_CONTENT"] as const
type PluginEnvKey = (typeof PLUGIN_ENV_KEYS)[number]
type LoadedConfig = ReturnType<typeof loadConfig>

function makeTempXdg(): string {
  const root = mkdtempSync(join(tmpdir(), "ocmm-profile-test-"))
  mkdirSync(join(root, "opencode"), { recursive: true })
  return root
}

function writeConfig(xdg: string, raw: unknown): void {
  writeFileSync(join(xdg, "opencode", "ocmm.jsonc"), JSON.stringify(raw, null, 2))
}

function loadWithXdg(
  xdg: string,
  cwd?: string,
  env: Partial<Record<PluginEnvKey, string | undefined>> = {},
): LoadedConfig {
  const prev = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  try {
    return withPluginEnv(env, () => loadConfig({ cwd: cwd ?? xdg }))
  } finally {
    if (prev === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prev
  }
}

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

function loadPluginWithXdg(
  xdg: string,
  cwd?: string,
  env: Partial<Record<PluginEnvKey, string | undefined>> = {},
): LoadedConfig {
  const prev = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  try {
    return withPluginEnv(env, () => loadOpenCodePluginConfig({ cwd: cwd ?? xdg }))
  } finally {
    if (prev === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prev
  }
}

test("generic and plugin loading tolerate invalid base and selected inline profile fields", () => {
  const cases: {
    name: string
    config: Record<string, unknown>
    verify: (loaded: LoadedConfig) => void
  }[] = [
    {
      name: "invalid base field",
      config: {
        workflow: "unsupported",
        debug: true,
        agents: { orchestrator: { model: "openai/gpt-5.6-sol" } },
      },
      verify: ({ config }) => {
        assert.equal(config.workflow, "v1")
        assert.equal(config.debug, true)
        assert.equal(config.agents?.orchestrator?.model, "openai/gpt-5.6-sol")
      },
    },
    {
      name: "invalid selected inline profile field",
      config: {
        workflow: "codex",
        locale: "en-US",
        agents: { orchestrator: { model: "BASE" } },
        profiles: {
          selected: {
            locale: "unsupported",
            debug: true,
            agents: { orchestrator: { model: "PROFILE" } },
          },
        },
        activeProfile: "selected",
      },
      verify: ({ config, activeProfile }) => {
        assert.equal(activeProfile, "selected")
        assert.equal(config.workflow, "codex")
        assert.equal(config.locale, "en-US")
        assert.equal(config.debug, true)
        assert.equal(config.agents?.orchestrator?.model, "PROFILE")
      },
    },
    {
      name: "profile defaults are not injected over omitted base fields",
      config: {
        disabledHooks: ["custom-hook"],
        profiles: { selected: { debug: true } },
        activeProfile: "selected",
      },
      verify: ({ config }) => {
        assert.deepEqual(config.disabledHooks, ["custom-hook"])
        assert.equal(config.debug, true)
      },
    },
  ]

  for (const scenario of cases) {
    const xdg = makeTempXdg()
    try {
      writeConfig(xdg, scenario.config)
      assert.doesNotThrow(() => scenario.verify(loadWithXdg(xdg)), `generic: ${scenario.name}`)
      assert.doesNotThrow(() => scenario.verify(loadPluginWithXdg(xdg)), `plugin: ${scenario.name}`)
    } finally {
      rmSync(xdg, { recursive: true, force: true })
    }
  }
})

test("generic and plugin loading restore lower profile values after invalid overrides", () => {
  const cases: {
    name: string
    user: Record<string, unknown>
    project: Record<string, unknown>
    verify: (loaded: LoadedConfig) => void
  }[] = [
    {
      name: "selected inline agent fields",
      user: {
        locale: "en-US",
        agents: { orchestrator: { model: "BASE" } },
        profiles: {
          selected: {
            locale: "zh-CN",
            agents: { orchestrator: { model: "LOWER" } },
          },
        },
        activeProfile: "selected",
      },
      project: {
        profiles: {
          selected: {
            locale: "unsupported",
            debug: true,
            agents: { orchestrator: { model: 42, description: "PROJECT" } },
          },
        },
      },
      verify: ({ config }) => {
        assert.equal(config.locale, "zh-CN")
        assert.equal(config.debug, true)
        assert.equal(config.agents?.orchestrator?.model, "LOWER")
        assert.equal(config.agents?.orchestrator?.description, "PROJECT")
      },
    },
    {
      name: "planning tiers and review variants",
      user: {
        agents: { planner: { model: "openai/BASE" } },
        profiles: {
          selected: {
            agents: {
              planner: {
                description: "LOWER",
                variants: {
                  low: { model: "openai/LOWER-TIER", variant: "low" },
                  high: "high",
                },
              },
            },
          },
        },
        activeProfile: "selected",
      },
      project: {
        profiles: {
          selected: {
            agents: {
              planner: {
                description: "PROJECT",
                variants: {
                  low: { model: "openai/PROJECT-TIER", variant: "invalid" },
                },
              },
              "planner-high": { model: "openai/INVALID-DIRECT" },
              "plan-critic": { model: "openai/CRITIC" },
              reviewer: { variants: { high: {} } },
            },
          },
        },
      },
      verify: ({ config }) => {
        assert.equal(config.agents?.planner?.model, "openai/BASE")
        assert.equal(config.agents?.planner?.description, "PROJECT")
        assert.deepEqual(config.agents?.planner?.variants?.low, {
          model: "openai/PROJECT-TIER",
          variant: "low",
        })
        assert.equal(config.agents?.planner?.variants?.high, "high")
        assert.equal(config.agents?.["planner-high"], undefined)
        assert.equal(config.agents?.["plan-critic"]?.model, "openai/CRITIC")
        assert.equal(config.agents?.reviewer?.variants?.high, undefined)
      },
    },
    {
      name: "profile overlay wins over user and project base config",
      user: {
        agents: { orchestrator: { model: "hoo/glm-5.2", variant: "max" } },
        profiles: { alt: { agents: { orchestrator: { model: "openai/gpt-5.5" } } } },
        activeProfile: "alt",
      },
      project: { agents: { orchestrator: { model: "anthropic/claude-opus-4-7" } } },
      verify: ({ config }) => {
        assert.equal(config.agents?.orchestrator?.model, "openai/gpt-5.5")
      },
    },
  ]

  for (const scenario of cases) {
    const xdg = makeTempXdg()
    const project = mkdtempSync(join(tmpdir(), "ocmm-profile-layers-"))
    try {
      writeConfig(xdg, scenario.user)
      mkdirSync(join(project, ".opencode"), { recursive: true })
      writeFileSync(join(project, ".opencode", "ocmm.jsonc"), JSON.stringify(scenario.project))
      assert.doesNotThrow(() => scenario.verify(loadWithXdg(xdg, project)), `generic: ${scenario.name}`)
      assert.doesNotThrow(() => scenario.verify(loadPluginWithXdg(xdg, project)), `plugin: ${scenario.name}`)
    } finally {
      rmSync(xdg, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  }
})

test("project layers can tighten user tool permissions but cannot grant through another field or profile", async () => {
  const xdg = makeTempXdg()
  const project = join(xdg, "project")
  const projectDir = join(project, ".opencode")
  const userDir = join(xdg, "opencode", "ocmm-profiles")
  try {
    mkdirSync(join(projectDir, "ocmm-profiles"), { recursive: true })
    mkdirSync(userDir)
    writeConfig(xdg, {
      agents: {
        orchestrator: { tools: { edit: false }, permission: { bash: "ask", read: "ask", "mcp_*": "deny", mcp_docs: "allow" } },
        planner: { permission: { write: "deny" }, variants: { high: "high" } },
        reviewer: { permission: { "mcp_*": "allow", mcp_admin: "deny" } },
        clarifier: { tools: { mcp_admin: true, "mcp_*": false, mcp_docs: true } },
        oracle: { permission: { mcp_admin: "allow", "mcp_*": "deny", mcp_docs: "allow" } },
      },
      activeProfile: "personal",
      profiles: {
        personal: { agents: { builder: { permission: { "*": "deny", read: "allow" } } } },
        inline: { agents: { orchestrator: { permission: { webfetch: "ask" } } } },
      },
    })
    writeFileSync(join(userDir, "directory.json"), JSON.stringify({ agents: { orchestrator: { tools: { webfetch: false } } } }))
    const overlay = { agents: {
      orchestrator: { model: "custom/selected", tools: { edit: true, bash: true, read: false },
        permission: { edit: "allow", apply_patch: "allow", bash: "allow", webfetch: "allow", mcp_search: "allow", glob: "allow", "*": "allow" } },
      planner: { permission: { write: "allow" } },
      reviewer: { tools: { mcp_admin: true } },
      builder: { permission: { read: "allow", bash: "allow" }, tools: { bash: true } },
    } }
    writeFileSync(join(projectDir, "ocmm-profiles", "directory.json"), JSON.stringify(overlay))
    for (const [source, config, webfetch] of [
      ["base", overlay, "allow"],
      ["inline", { activeProfile: "inline", profiles: { inline: overlay } }, "ask"],
      ["directory", { activeProfile: "directory" }, "deny"],
    ] as const) {
      writeFileSync(join(projectDir, "ocmm.json"), JSON.stringify(config))
      for (const load of [loadWithXdg, loadPluginWithXdg]) {
        const { config: loaded } = load(xdg, project)
        assert.equal(loaded.agents?.orchestrator?.tools?.edit, false, source)
        const out: { agent: Record<string, { permission: Record<string, string>; model: string }> } = { agent: {} }
        await createConfigHandler({ getConfig: () => loaded, routeRegistry: createEffectiveRouteRegistry(), getFastMode: () => false })(out, undefined)
        const { permission, model } = out.agent.orchestrator
        assert.equal(model, "custom/selected", source)
        assert.equal(permission.edit, "deny", source)
        assert.equal(permission.apply_patch, "deny", source)
        assert.equal(permission["*"], undefined, source)
        assert.equal(permission.mcp_docs, "allow", source)
        assert.equal(permission.bash, "ask", source)
        assert.equal(permission.read, "deny", source)
        assert.equal(permission.mcp_search, "deny", source)
        assert.equal(permission.glob, "allow", source)
        assert.equal(permission.webfetch, webfetch, source)
        assert.equal(out.agent["planner-high"].permission.write, "deny", source)
        const admin = Object.entries(out.agent.reviewer.permission).findLast(([key]) => key === "mcp_admin" || key === "mcp_*")
        assert.equal(admin?.[1], "deny", source)
        for (const role of ["clarifier", "oracle"]) {
          const rules = Object.entries(out.agent[role].permission)
          for (const [key, expected] of [["mcp_admin", "deny"], ["mcp_docs", "allow"]]) {
            assert.equal(rules.findLast(([name]) => name === key || name === "mcp_*")?.[1], expected, `${role}/${key}`)
          }
        }
        // OpenCode uses the last matching permission, including restored profile patterns.
        for (const [tool, action] of [["read", "allow"], ["bash", "deny"]]) {
          const rule = Object.entries(out.agent.builder.permission).findLast(([key]) => key === "*" || key === tool)
          assert.equal(rule?.[1], action, `${source}: ${tool}`)
        }
      }
    }
  } finally {
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("generic keeps and plugin restores lower inline qualified-alias targets after invalid overrides", () => {
  const xdg = makeTempXdg()
  const project = mkdtempSync(join(tmpdir(), "ocmm-plugin-inline-alias-layers-"))
  try {
    writeConfig(xdg, {
      agents: { source: { alias: "precision:reviewer" } },
      profiles: {
        precision: { agents: { reviewer: { model: "openai/LOWER" } } },
      },
    })
    mkdirSync(join(project, ".opencode"), { recursive: true })
    writeFileSync(join(project, ".opencode", "ocmm.jsonc"), JSON.stringify({
      profiles: {
        precision: {
          agents: { reviewer: { model: 42, description: "PROJECT" } },
        },
      },
    }))

    const generic = loadWithXdg(xdg, project)
    const plugin = loadPluginWithXdg(xdg, project)

    assert.equal(generic.config.agents?.source?.alias, "precision:reviewer")
    assert.equal(generic.config.agents?.source?.requirement, undefined)
    assert.equal(plugin.config.agents?.source?.alias, "precision:reviewer")
    assert.equal(plugin.config.agents?.source?.requirement?.fallbackChain[0]?.model, "LOWER")
  } finally {
    rmSync(xdg, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})

test("plugin descriptors preserve inline < user dir < project dir precedence and ignore unreferenced entries", () => {
  const xdg = makeTempXdg()
  const project = mkdtempSync(join(tmpdir(), "ocmm-plugin-profile-project-"))
  try {
    writeConfig(xdg, {
      agents: { orchestrator: { model: "BASE" } },
      profiles: {
        precision: { agents: { orchestrator: { model: "INLINE" } } },
      },
      activeProfile: "precision",
    })
    const userDir = join(xdg, "opencode", "ocmm-profiles")
    const projectDir = join(project, ".opencode", "ocmm-profiles")
    mkdirSync(userDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(join(userDir, "precision.jsonc"), JSON.stringify({ agents: { orchestrator: { model: "USER" } } }))
    writeFileSync(join(projectDir, "precision.jsonc"), JSON.stringify({ agents: { orchestrator: { model: "PROJECT" } } }))
    writeFileSync(join(projectDir, "unused.jsonc"), JSON.stringify({ agents: { "reviewer-high": { model: "BAD" } } }))

    const loaded = loadPluginWithXdg(xdg, project)

    assert.equal(loaded.activeProfile, "precision")
    assert.equal(loaded.config.agents?.orchestrator?.model, "PROJECT")
    assert.equal(loaded.config.profiles.precision?.agents?.orchestrator?.model, "INLINE")
    assert.equal(loaded.config.profiles.unused, undefined)
  } finally {
    rmSync(xdg, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})

test("plugin loading returns defaults for an invalid active project descriptor", () => {
  const xdg = makeTempXdg()
  const project = mkdtempSync(join(tmpdir(), "ocmm-plugin-invalid-active-"))
  try {
    writeConfig(xdg, {
      agents: { "invalid-config": { model: "BASE" }, builder: { tools: { edit: false } } },
      fastModels: { providers: ["base-provider"] },
      profiles: {
        precision: {
          agents: { "invalid-config": { model: "INLINE" } },
          fastModels: { providers: ["inline-provider"] },
        },
      },
      activeProfile: "precision",
    })
    const userDir = join(xdg, "opencode", "ocmm-profiles")
    const projectDir = join(project, ".opencode", "ocmm-profiles")
    mkdirSync(userDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(join(userDir, "precision.jsonc"), JSON.stringify({ fastModels: { providers: ["user-provider"] } }))
    writeFileSync(join(projectDir, "precision.jsonc"), JSON.stringify({ activeProfile: "nested" }))

    const loaded = loadPluginWithXdg(xdg, project)

    assert.equal(loaded.activeProfile, "precision")
    assert.deepEqual(loaded.config.fastModels.providers, [])
    assert.equal(loaded.config.agents?.["invalid-config"], undefined)
    assert.equal(loaded.config.agents?.builder?.permission?.edit, "deny")
  } finally {
    rmSync(xdg, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})

test("plugin loading preserves active directory review-spelling conflict detection", () => {
  const xdg = makeTempXdg()
  try {
    writeConfig(xdg, {
      agents: { "oracle-2nd": { model: "openai/BASE" } },
      activeProfile: "precision",
    })
    const profileDir = join(xdg, "opencode", "ocmm-profiles")
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(join(profileDir, "precision.jsonc"), JSON.stringify({
      agents: { "oracle-high": { model: "openai/LEGACY" } },
    }))

    const loaded = loadPluginWithXdg(xdg)

    assert.deepEqual(loaded.config, defaultConfig())
  } finally {
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("plugin loading warns for a missing active descriptor and preserves base config", () => {
  const xdg = makeTempXdg()
  const previousDebug = process.env.OCMM_DEBUG
  const originalWarn = console.warn
  const warnings: string[] = []
  process.env.OCMM_DEBUG = "1"
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")) }
  try {
    writeConfig(xdg, {
      agents: { orchestrator: { model: "BASE" } },
      fastModels: { providers: ["base-provider"] },
      activeProfile: "missing",
    })

    const loaded = loadPluginWithXdg(xdg)

    assert.equal(loaded.activeProfile, "missing")
    assert.equal(loaded.config.agents?.orchestrator?.model, "BASE")
    assert.deepEqual(loaded.config.fastModels.providers, ["base-provider"])
    assert.match(warnings.join("\n"), /active profile "missing" not found/i)
  } finally {
    console.warn = originalWarn
    if (previousDebug === undefined) delete process.env.OCMM_DEBUG
    else process.env.OCMM_DEBUG = previousDebug
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("profile selection follows activeProfile, OCMM_PROFILE, and OCMM_NO_PROFILE", () => {
  const xdg = makeTempXdg()
  try {
    const scenarios: {
      name: string
      activeProfile?: string
      env: Partial<Record<PluginEnvKey, string | undefined>>
      expectedProfile?: string
      expectedModel: string
    }[] = [
      { name: "config active profile", activeProfile: "configured", env: {}, expectedProfile: "configured", expectedModel: "CONFIGURED" },
      { name: "OCMM_PROFILE overrides config", activeProfile: "configured", env: { OCMM_PROFILE: "env" }, expectedProfile: "env", expectedModel: "ENV" },
      { name: "OCMM_NO_PROFILE false does not disable", activeProfile: "configured", env: { OCMM_PROFILE: "env", OCMM_NO_PROFILE: "false" }, expectedProfile: "env", expectedModel: "ENV" },
      { name: "OCMM_NO_PROFILE yes does not disable", activeProfile: "configured", env: { OCMM_PROFILE: "env", OCMM_NO_PROFILE: "yes" }, expectedProfile: "env", expectedModel: "ENV" },
      { name: "OCMM_NO_PROFILE true disables", activeProfile: "configured", env: { OCMM_PROFILE: "env", OCMM_NO_PROFILE: "true" }, expectedModel: "BASE" },
      { name: "OCMM_NO_PROFILE 1 disables", activeProfile: "configured", env: { OCMM_PROFILE: "env", OCMM_NO_PROFILE: "1" }, expectedModel: "BASE" },
      { name: "empty OCMM_PROFILE falls back to config", activeProfile: "configured", env: { OCMM_PROFILE: "" }, expectedProfile: "configured", expectedModel: "CONFIGURED" },
      { name: "no activeProfile leaves profiles inactive", env: {}, expectedModel: "BASE" },
      { name: "OCMM_NO_PROFILE ignores invalid active profile", activeProfile: "invalid", env: { OCMM_NO_PROFILE: "1", OCMM_PROFILE: "invalid" }, expectedModel: "BASE" },
    ]

    for (const scenario of scenarios) {
      writeConfig(xdg, {
        agents: { orchestrator: { model: "BASE" } },
        profiles: {
          configured: { agents: { orchestrator: { model: "CONFIGURED" } } },
          env: { agents: { orchestrator: { model: "ENV" } } },
          invalid: { agents: { "reviewer-high": { model: "openai/gpt-5.5" } } },
        },
        ...(scenario.activeProfile ? { activeProfile: scenario.activeProfile } : {}),
      })
      for (const [loader, load] of [["generic", loadWithXdg], ["plugin", loadPluginWithXdg]] as const) {
        const loaded = load(xdg, undefined, scenario.env)
        const label = `${loader}: ${scenario.name}`
        assert.equal(loaded.activeProfile, scenario.expectedProfile, label)
        assert.equal(loaded.config.agents?.orchestrator?.model, scenario.expectedModel, label)
      }
    }
  } finally {
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("profile overlays replace owned arrays and deep-merge nested records", () => {
  const cases: {
    name: string
    base: Record<string, unknown>
    profile: Record<string, unknown>
    verify: (config: OcmmConfig) => void
  }[] = [
    {
      name: "fastModels replaces providers/rules and deep-merges mappings",
      base: {
        fastModels: {
          defaultRules: true,
          providers: ["base-provider"],
          mappings: {
            "openai/gpt-5": "openai/gpt-5-mini",
            "anthropic/claude-opus": "anthropic/claude-haiku",
          },
          rules: [{ match: { provider: "openai" }, options: { reasoning: { effort: "minimal" } } }],
        },
      },
      profile: {
        fastModels: {
          defaultRules: false,
          providers: ["profile-provider"],
          mappings: {
            "openai/gpt-5": "openai/gpt-5-nano",
            "google/gemini-pro": "google/gemini-flash",
          },
          rules: [{ match: { provider: "google" }, options: { thinking: { budgetTokens: 128 } } }],
        },
      },
      verify: (config) => {
        assert.equal(config.fastModels.defaultRules, false)
        assert.deepEqual(config.fastModels.providers, ["profile-provider"])
        assert.deepEqual(config.fastModels.mappings, {
          "openai/gpt-5": "openai/gpt-5-nano",
          "anthropic/claude-opus": "anthropic/claude-haiku",
          "google/gemini-pro": "google/gemini-flash",
        })
        assert.deepEqual(config.fastModels.rules, [
          { match: { provider: "google" }, options: { thinking: { budgetTokens: 128 } } },
        ])
      },
    },
    {
      name: "fastModels inherits omitted mappings, rules, and defaultRules",
      base: {
        fastModels: {
          defaultRules: true,
          providers: ["base-provider"],
          mappings: { "openai/gpt-5": "openai/gpt-5-mini" },
          rules: [{ match: { sdk: "openai-compatible" }, options: { temperature: 0.2 } }],
        },
      },
      profile: { fastModels: { providers: ["profile-provider"] } },
      verify: (config) => {
        assert.deepEqual(config.fastModels.providers, ["profile-provider"])
        assert.equal(config.fastModels.defaultRules, true)
        assert.deepEqual(config.fastModels.mappings, { "openai/gpt-5": "openai/gpt-5-mini" })
        assert.deepEqual(config.fastModels.rules, [
          { match: { sdk: "openai-compatible" }, options: { temperature: 0.2 } },
        ])
      },
    },
    {
      name: "fastModels profile true overrides root false",
      base: { fastModels: { defaultRules: false, providers: ["base-provider"] } },
      profile: { fastModels: { defaultRules: true } },
      verify: (config) => {
        assert.equal(config.fastModels.defaultRules, true)
        assert.deepEqual(config.fastModels.providers, ["base-provider"])
      },
    },
    {
      name: "non-accumulator intent arrays replace",
      base: { intent: { enabled: true, skipAgents: ["a", "b"] } },
      profile: { intent: { enabled: true, skipAgents: ["c"] } },
      verify: (config) => {
        assert.deepEqual(config.intent.skipAgents, ["c"])
      },
    },
    {
      name: "feature gate and fallback arrays replace",
      base: {
        disabledAgents: ["code-search"],
        disabledHooks: ["base-hook"],
        disabledTools: ["base-tool"],
        disabledSkills: ["base-skill"],
        disabledCommands: ["base-command"],
        disabledMcps: ["base-mcp"],
        fallbackModels: ["openai/gpt-5.4-mini"],
      },
      profile: {
        disabledAgents: ["doc-search"],
        disabledHooks: ["profile-hook"],
        disabledTools: ["profile-tool"],
        disabledSkills: ["profile-skill"],
        disabledCommands: ["profile-command"],
        disabledMcps: ["profile-mcp"],
        fallbackModels: ["anthropic/claude-haiku-4-5"],
      },
      verify: (config) => {
        assert.deepEqual(config.disabledAgents, ["doc-search"])
        assert.deepEqual(config.disabledHooks, ["profile-hook"])
        assert.deepEqual(config.disabledTools, ["profile-tool"])
        assert.deepEqual(config.disabledSkills, ["profile-skill"])
        assert.deepEqual(config.disabledCommands, ["profile-command"])
        assert.deepEqual(config.disabledMcps, ["profile-mcp"])
        assert.deepEqual(config.fallbackModels, ["anthropic/claude-haiku-4-5"])
      },
    },
    {
      name: "shared skills namespace arrays replace",
      base: {
        skills: {
          sources: ["./base-skills"],
          enable: ["git-master"],
          disable: ["debugging"],
        },
      },
      profile: {
        skills: {
          sources: [{ path: "./profile-skills", recursive: false }],
          enable: ["ast-grep"],
          disable: ["frontend"],
        },
      },
      verify: (config) => {
        assert.deepEqual(config.skills.sources, [{ path: "./profile-skills", recursive: false }])
        assert.deepEqual(config.skills.enable, ["ast-grep"])
        assert.deepEqual(config.skills.disable, ["frontend"])
      },
    },
    {
      name: "runtimeFallback overrides scalars and partially merges subagent429",
      base: {
        runtimeFallback: {
          maxAttempts: 3,
          cooldownSeconds: 60,
          subagent429: {
            enabled: true,
            maxRetries: 5,
            providerScopes: { openai: "model" },
          },
        },
      },
      profile: {
        runtimeFallback: {
          maxAttempts: 10,
          cooldownSeconds: 5,
          subagent429: {
            maxRetries: 0,
            providerScopes: { openai: "provider" },
          },
        },
      },
      verify: (config) => {
        assert.equal(config.runtimeFallback.maxAttempts, 10)
        assert.equal(config.runtimeFallback.cooldownSeconds, 5)
        assert.equal(config.runtimeFallback.subagent429.enabled, true)
        assert.equal(config.runtimeFallback.subagent429.maxRetries, 0)
        assert.deepEqual(config.runtimeFallback.subagent429.providerScopes, { openai: "provider" })
      },
    },
    {
      name: "canonical agent models arrays replace",
      base: {
        agents: {
          orchestrator: {
            models: [
              { model: "openai/BASE", reasoning: "high", temperature: 0.2 },
              "anthropic/BASE-FALLBACK",
            ],
          },
        },
      },
      profile: {
        agents: {
          orchestrator: {
            models: [{ model: "zhipu/PROFILE", top_p: 0.8, max_tokens: 2048 }],
          },
        },
      },
      verify: (config) => {
        assert.deepEqual(config.agents?.orchestrator?.models, [
          { model: "zhipu/PROFILE", top_p: 0.8, max_tokens: 2048 },
        ])
      },
    },
    {
      name: "invalid empty canonical models overlay restores the base array",
      base: { agents: { orchestrator: { models: ["openai/BASE", "anthropic/BASE-FALLBACK"] } } },
      profile: { agents: { orchestrator: { description: "profile", models: [] } } },
      verify: (config) => {
        assert.deepEqual(config.agents?.orchestrator?.models, ["openai/BASE", "anthropic/BASE-FALLBACK"])
        assert.equal(config.agents?.orchestrator?.description, "profile")
      },
    },
  ]

  for (const scenario of cases) {
    const xdg = makeTempXdg()
    try {
      writeConfig(xdg, {
        ...scenario.base,
        profiles: { selected: scenario.profile },
        activeProfile: "selected",
      })
      const { config } = loadWithXdg(xdg)
      assert.doesNotThrow(() => scenario.verify(config), scenario.name)
    } finally {
      rmSync(xdg, { recursive: true, force: true })
    }
  }
})

test("profile alias overlays replace inherited model selectors and keep source-local controls", () => {
  const xdg = makeTempXdg()
  try {
    writeConfig(xdg, {
      agents: {
        planner: {
          model: "hoo/BASE",
          fallbackModels: ["hoo/FALLBACK"],
          variant: "max",
          tools: { bash: false },
          permission: { edit: "ask" },
          variants: { high: "max" },
          temperature: 0.2,
        },
      },
      profiles: {
        oa: {
          agents: {
            planner: {
              requirement: {
                fallbackChain: [
                  { providers: ["openai"], model: "gpt-6-astra" },
                  { providers: ["openai"], model: "gpt-5.6-sol" },
                ],
                reasoning: "xhigh",
              },
            },
          },
        },
        mix: {
          agents: {
            planner: {
              alias: "oa:planner",
              variant: "high",
              permission: { bash: "deny" },
            },
          },
        },
      },
      activeProfile: "mix",
    })

    const generic = loadWithXdg(xdg)
    const genericPlanner = generic.config.agents?.planner
    assert.equal(genericPlanner?.alias, "oa:planner")
    assert.equal(genericPlanner?.model, undefined)
    assert.equal(genericPlanner?.fallbackModels, undefined)
    assert.equal(genericPlanner?.reasoning, undefined)
    assert.equal(genericPlanner?.variant, "high")

    const plugin = loadPluginWithXdg(xdg)
    const planner = plugin.config.agents?.planner
    assert.equal(planner?.model, undefined)
    assert.equal(planner?.fallbackModels, undefined)
    assert.deepEqual(planner?.requirement?.fallbackChain.map((entry) => entry.model), [
      "gpt-6-astra",
      "gpt-5.6-sol",
    ])
    assert.equal(planner?.requirement?.variant, "high")
    assert.equal(planner?.requirement?.reasoning, undefined)
    assert.deepEqual(planner?.tools, { bash: false })
    assert.deepEqual(planner?.permission, { edit: "ask", bash: "deny" })
    assert.deepEqual(planner?.variants, { high: "max" })
    assert.equal(planner?.temperature, 0.2)
  } finally {
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("profile entries with aliases and direct selectors keep direct requirement precedence", () => {
  const xdg = makeTempXdg()
  try {
    writeConfig(xdg, {
      agents: { planner: { model: "hoo/BASE", variant: "max" } },
      profiles: {
        oa: { agents: { planner: { model: "openai/TARGET" } } },
        mix: {
          agents: {
            planner: {
              alias: "oa:planner",
              model: "openai/DIRECT",
              variant: "high",
            },
          },
        },
      },
      activeProfile: "mix",
    })

    const loaded = loadPluginWithXdg(xdg)
    assert.equal(loaded.config.agents?.planner?.model, "openai/DIRECT")
    assert.equal(loaded.config.agents?.planner?.requirement, undefined)
  } finally {
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("plugin materializes qualified aliases with project descriptor precedence and inactive canonicalization", () => {
  const xdg = makeTempXdg()
  const project = mkdtempSync(join(tmpdir(), "ocmm-qualified-precedence-"))
  try {
    writeConfig(xdg, {
      agents: {
        source: { alias: "precision:reviewer" },
        legacy: { alias: "precision:oracle-2nd" },
      },
    })
    const userDir = join(xdg, "opencode", "ocmm-profiles")
    const projectDir = join(project, ".opencode", "ocmm-profiles")
    mkdirSync(userDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(join(userDir, "precision.jsonc"), JSON.stringify({
      agents: { reviewer: { model: "openai/USER" } },
    }))
    writeFileSync(join(projectDir, "precision.jsonc"), JSON.stringify({
      agents: {
        reviewer: { model: "openai/PROJECT" },
        "oracle-high": { model: "openai/LEGACY" },
      },
    }))

    const loaded = loadPluginWithXdg(xdg, project)
    assert.equal(loaded.activeProfile, undefined)
    assert.equal(loaded.config.agents?.source?.alias, "precision:reviewer")
    assert.equal(loaded.config.agents?.source?.requirement?.fallbackChain[0]?.model, "PROJECT")
    assert.equal(loaded.config.agents?.legacy?.alias, "precision:oracle-2nd")
    assert.equal(loaded.config.agents?.legacy?.requirement?.fallbackChain[0]?.model, "LEGACY")
  } finally {
    rmSync(xdg, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})

test("plugin materializes a later Oracle qualified alias and keeps its local controls", () => {
  const xdg = makeTempXdg()
  try {
    writeConfig(xdg, {
      agents: {
        "oracle-3rd": {
          alias: "precision:reviewer",
          description: "Local third Oracle behavior",
          tools: { task: false },
        },
      },
      profiles: {
        precision: {
          agents: { reviewer: { model: "openai/TARGET" } },
        },
      },
    })

    const loaded = loadPluginWithXdg(xdg)
    const oracle = loaded.config.agents?.["oracle-3rd"]

    assert.equal(oracle?.alias, "precision:reviewer")
    assert.equal(oracle?.description, "Local third Oracle behavior")
    assert.deepEqual(oracle?.tools, { task: false })
    assert.equal(oracle?.requirement?.fallbackChain[0]?.model, "TARGET")
  } finally {
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("qualified aliases leave target profile root controls inactive", () => {
  const xdg = makeTempXdg()
  try {
    writeConfig(xdg, {
      agents: {
        source: { alias: "precision:reviewer" },
        reviewer: { model: "BASE" },
      },
      runtimeFallback: { enabled: false },
      fastModels: { providers: ["base-provider"] },
      disabledAgents: ["base-disabled"],
      profiles: {
        active: { agents: { reviewer: { model: "ACTIVE" } } },
        precision: {
          agents: { reviewer: { model: "openai/TARGET" } },
          runtimeFallback: { enabled: true },
          fastModels: { providers: ["target-provider"] },
          disabledAgents: ["target-disabled"],
        },
      },
      activeProfile: "active",
    })

    const loaded = loadPluginWithXdg(xdg)
    assert.equal(loaded.config.agents?.source?.requirement?.fallbackChain[0]?.model, "TARGET")
    assert.equal(loaded.config.runtimeFallback.enabled, false)
    assert.deepEqual(loaded.config.fastModels.providers, ["base-provider"])
    assert.deepEqual(loaded.config.disabledAgents, ["base-disabled"])
  } finally {
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("plugin returns defaults for referenced qualified-alias failures", () => {
  const xdg = makeTempXdg()
  const project = mkdtempSync(join(tmpdir(), "ocmm-qualified-failures-"))
  const projectDir = join(project, ".opencode", "ocmm-profiles")
  try {
    const cases: { name: string; agent: string; alias?: string; inline?: unknown; descriptor?: unknown }[] = [
      { name: "invalid grammar", agent: "source", alias: "precision:", descriptor: { agents: { reviewer: { model: "TARGET" } } } },
      { name: "missing profile", agent: "oracle-3rd" },
      { name: "missing target", agent: "source", descriptor: { agents: {} } },
      { name: "target with no requirement", agent: "source", descriptor: { agents: { reviewer: { description: "only" } } } },
      { name: "later Oracle target with no requirement", agent: "oracle-3rd", inline: { agents: { reviewer: { description: "metadata only" } } } },
      { name: "qualified cycle", agent: "oracle-3rd", inline: { agents: { reviewer: { alias: "precision:reviewer" } } } },
      { name: "invalid project descriptor shadowing inline", agent: "source", inline: { agents: { reviewer: { model: "INLINE" } } }, descriptor: "{ invalid" },
    ]
    for (const scenario of cases) {
      rmSync(projectDir, { recursive: true, force: true })
      mkdirSync(projectDir, { recursive: true })
      if (scenario.descriptor !== undefined) {
        const raw = typeof scenario.descriptor === "string" ? scenario.descriptor : JSON.stringify(scenario.descriptor)
        writeFileSync(join(projectDir, "precision.jsonc"), raw)
      }
      writeConfig(xdg, {
        agents: { [scenario.agent]: { alias: scenario.alias ?? "precision:reviewer" } },
        ...(scenario.inline ? { profiles: { precision: scenario.inline } } : {}),
      })

      const loaded = loadPluginWithXdg(xdg, project)
      assert.deepEqual(loaded.config, defaultConfig(), scenario.name)
    }
  } finally {
    rmSync(xdg, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})

test("plugin logs scoped paths for malformed and cyclic qualified aliases", () => {
  const xdg = makeTempXdg()
  const previousDebug = process.env.OCMM_DEBUG
  const originalWarn = console.warn
  const warnings: string[] = []
  process.env.OCMM_DEBUG = "1"
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")) }
  try {
    const cases = [
      {
        name: "source malformed",
        config: { agents: { source: { alias: "precision:" } } },
        expected: /invalid-qualified-alias: precision:: active:source/i,
      },
      {
        name: "later Oracle malformed",
        config: { agents: { "oracle-3rd": { alias: "precision:" } } },
        expected: /invalid-qualified-alias: precision:: active:oracle-3rd/i,
      },
      {
        name: "cycle",
        config: {
          agents: { source: { alias: "first:same" } },
          profiles: {
            first: { agents: { same: { alias: "second:same" } } },
            second: { agents: { same: { alias: "first:same" } } },
          },
        },
        expected: /active:source -> profile:first:same -> profile:second:same -> profile:first:same/i,
      },
    ]
    for (const scenario of cases) {
      warnings.length = 0
      writeConfig(xdg, scenario.config)
      const loaded = loadPluginWithXdg(xdg)
      assert.deepEqual(loaded.config, defaultConfig(), scenario.name)
      assert.match(warnings.join("\n"), scenario.expected, scenario.name)
    }
  } finally {
    console.warn = originalWarn
    if (previousDebug === undefined) delete process.env.OCMM_DEBUG
    else process.env.OCMM_DEBUG = previousDebug
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("selected inline and directory review profiles can alias a base-defined review model", () => {
  const xdg = makeTempXdg()
  const project = mkdtempSync(join(tmpdir(), "ocmm-review-profile-alias-"))
  try {
    writeConfig(xdg, {
      agents: { "review-model": { model: "openai/gpt-5.6-sol" } },
      profiles: {
        selected: { agents: { "oracle-3rd": { alias: "review-model" } } },
      },
      activeProfile: "selected",
    })
    assert.equal(loadWithXdg(xdg).config.agents?.["oracle-3rd"]?.alias, "review-model")

    writeConfig(xdg, {
      agents: { "review-model": { model: "openai/gpt-5.6-sol" } },
      activeProfile: "selected",
    })
    const directory = join(project, ".opencode", "ocmm-profiles")
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, "selected.jsonc"), JSON.stringify({
      agents: { "oracle-3rd": { alias: "review-model" } },
    }))
    assert.equal(loadWithXdg(xdg, project).config.agents?.["oracle-3rd"]?.alias, "review-model")
  } finally {
    rmSync(xdg, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})
