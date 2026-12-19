import { test } from "node:test"
import assert from "node:assert/strict"

import {
  AgentEntrySchema,
  CanonicalModelEntrySchema,
  CanonicalModelEntryObjectSchema,
  CategoryEntrySchema,
  defaultConfig,
  FallbackEntrySchema,
  LogicalTierVariantOverrideSchema,
  ModelRequirementSchema,
  OcmmConfigSchema,
  SkillSourceEntrySchema,
  Subagent429ConfigSchema,
} from "./schema.ts"
import { tolerantParse } from "./tolerant-parse.ts"

test("defaultConfig applies runtime, history cache, fast model, and hook defaults", () => {
  const defaults = defaultConfig()
  assert.deepEqual(defaults.runtimeFallback.subagent429, {
    enabled: true,
    maxRetries: 5,
    providerScopes: {},
  })
  assert.deepEqual(Subagent429ConfigSchema.parse({}), defaults.runtimeFallback.subagent429)
  assert.deepEqual(defaults.runtimeFallback.retryOnStatusCodes, [402, 429, 500, 502, 503, 504])
  assert.deepEqual(
    OcmmConfigSchema.parse({ runtimeFallback: { retryOnStatusCodes: [400] } }).runtimeFallback.retryOnStatusCodes,
    [400],
  )
  assert.deepEqual(defaults.historyCacheMitigation, {
    enabled: false,
    models: ["gpt-5.6-sol"],
    maxToolOutputChars: 16000,
    preserveRecentToolResults: 24,
  })
  assert.deepEqual(defaults.fastModels, {
    defaultRules: false,
    providers: [],
    mappings: {},
    rules: [],
  })
  assert.equal(defaults.disabledHooks.includes("subagent-interruption-recovery"), false)
  assert.deepEqual(
    OcmmConfigSchema.parse({ disabledHooks: ["subagent-interruption-recovery"] }).disabledHooks,
    ["subagent-interruption-recovery"],
  )
})

test("history cache mitigation validates bounds and preserves partial profile overrides", () => {
  assert.deepEqual(
    OcmmConfigSchema.parse({ profiles: { tuned: { historyCacheMitigation: { enabled: false } } } })
      .profiles.tuned?.historyCacheMitigation,
    { enabled: false },
  )
  assert.equal(OcmmConfigSchema.safeParse({ disabledHooks: ["history-cache-mitigation"] }).success, true)
  for (const historyCacheMitigation of [
    { maxToolOutputChars: 999 },
    { preserveRecentToolResults: -1 },
    { models: [""] },
  ]) {
    assert.equal(OcmmConfigSchema.safeParse({ historyCacheMitigation }).success, false, JSON.stringify(historyCacheMitigation))
  }
})

test("fast model policy parses root mappings and rules and rejects invalid shapes", () => {
  const mappings = {
    "openai/gpt-5.6-sol": "gpt-5.6-sol-fast",
    "openai/gpt-5.6-codex": "openai/gpt-5.6-codex-fast",
  }
  const rules = [{
    match: { provider: "openai", model: "gpt-5.6.*", sdk: "openai-compatible" },
    options: {
      reasoning: { effort: "minimal", budget: 128 },
      fallback: ["gpt-5.6-mini", { retry: false }],
      temperature: 0.2,
      enabled: true,
      label: "fast",
      nullable: null,
    },
  }]
  assert.deepEqual(
    OcmmConfigSchema.parse({ fastModels: { providers: ["openai"], mappings, rules } }).fastModels,
    { defaultRules: false, providers: ["openai"], mappings, rules },
  )
  assert.equal(OcmmConfigSchema.parse({ fastModels: { defaultRules: true } }).fastModels.defaultRules, true)
  assert.equal(OcmmConfigSchema.parse({ fastModels: { defaultRules: false } }).fastModels.defaultRules, false)

  for (const fastModels of [
    { defaultRules: 0 },
    { defaultRules: 1 },
    { defaultRules: "true" },
    { defaultRules: "false" },
    { defaultRules: null },
    { defaultRules: {} },
    { defaultRules: [] },
    { providers: [""] },
    { mappings: { openai: "openai/gpt-5.6-flash" } },
    { mappings: { "/gpt-5.6-sol": "openai/gpt-5.6-flash" } },
    { mappings: { "openai/gpt-5.6-sol": "" } },
    { mappings: { "openai/gpt-5.6-sol": "   " } },
    { providers: [], mappings: {}, extra: true },
    { rules: [{ match: {}, options: {} }] },
    { rules: [{ match: { provider: "" }, options: {} }] },
    { rules: [{ match: { model: "" }, options: {} }] },
    { rules: [{ match: { sdk: "" }, options: {} }] },
    { rules: [{ match: { provider: "openai", extra: true }, options: {} }] },
    { rules: [{ match: { provider: "openai" }, options: [] }] },
    { rules: [{ match: { provider: "openai" }, options: null }] },
    { rules: [{ match: { provider: "openai" }, options: "fast" }] },
    { rules: [{ match: { provider: "openai" }, options: {}, extra: true }] },
  ]) {
    assert.equal(OcmmConfigSchema.safeParse({ fastModels }).success, false, JSON.stringify(fastModels))
  }
})

test("fast model policy profile form is strict and partial without child defaults", () => {
  const parsed = OcmmConfigSchema.parse({
    profiles: {
      fast: {
        fastModels: {
          defaultRules: true,
          mappings: { "openai/gpt-5.6-sol": "openai/gpt-5.6-flash" },
          rules: [{ match: { model: "gpt-5.6.*" }, options: { reasoning: { effort: "minimal" } } }],
        },
      },
      empty: {},
      emptyFastModels: { fastModels: {} },
    },
  })

  assert.deepEqual(parsed.profiles.fast?.fastModels, {
    defaultRules: true,
    mappings: { "openai/gpt-5.6-sol": "openai/gpt-5.6-flash" },
    rules: [{ match: { model: "gpt-5.6.*" }, options: { reasoning: { effort: "minimal" } } }],
  })
  assert.equal("providers" in (parsed.profiles.fast?.fastModels ?? {}), false)
  assert.equal("fastModels" in (parsed.profiles.empty ?? {}), false)
  assert.deepEqual(parsed.profiles.emptyFastModels?.fastModels, {})
  assert.deepEqual(parsed.profiles.fast?.disabledHooks, ["directory-readme-injector"])

  for (const fastModels of [
    { providers: [], mappings: {}, extra: true },
    { providers: [""] },
  ]) {
    assert.equal(
      OcmmConfigSchema.safeParse({ profiles: { bad: { fastModels } } }).success,
      false,
      JSON.stringify(fastModels),
    )
  }
})

test("Subagent429ConfigSchema validates retry counts and provider scopes", () => {
  assert.deepEqual(
    Subagent429ConfigSchema.parse({
      maxRetries: 0,
      providerScopes: { openai: "model", anthropic: "provider" },
    }),
    {
      enabled: true,
      maxRetries: 0,
      providerScopes: { openai: "model", anthropic: "provider" },
    },
  )
  for (const input of [
    { maxRetries: -1 },
    { maxRetries: 1.5 },
    { providerScopes: { openai: "account" } },
  ]) {
    assert.throws(() => Subagent429ConfigSchema.parse(input))
  }
})

test("tolerantParse repairs invalid union fields without discarding valid fields", () => {
  const skill = tolerantParse(SkillSourceEntrySchema, { path: "./kept", recursive: "bad" })
  assert.equal(skill.success, true)
  assert.deepEqual(skill.success && skill.data, { path: "./kept", recursive: true })

  const tier = tolerantParse(LogicalTierVariantOverrideSchema, { model: "override/model", variant: "bad" })
  assert.equal(tier.success, true)
  assert.deepEqual(tier.success && tier.data, { model: "override/model" })

  const fallback = tolerantParse(AgentEntrySchema, {
    fallbackModels: [{ providers: ["openai"], model: "gpt-5.6", temperature: "bad" }],
  })
  assert.equal(fallback.success, true)
  assert.deepEqual(fallback.success && fallback.data.fallbackModels, [{ providers: ["openai"], model: "gpt-5.6" }])

  const reasoning = tolerantParse(AgentEntrySchema, {
    model: "openai/gpt-5.6-sol",
    reasoning: "extreme",
    variant: "high",
  })
  assert.equal(reasoning.success, true)
  assert.deepEqual(reasoning.success && reasoning.data, { model: "openai/gpt-5.6-sol", variant: "high" })
})

test("canonical reasoning is accepted at every declared configuration boundary", () => {
  const reasoningInputs = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto", "none"] as const

  for (const reasoning of reasoningInputs) {
    assert.equal(AgentEntrySchema.parse({ reasoning }).reasoning, reasoning)
    assert.equal(CategoryEntrySchema.parse({ reasoning }).reasoning, reasoning)
    assert.equal(
      ModelRequirementSchema.parse({
        fallbackChain: [{ providers: ["openai"], model: "gpt-5.6-sol" }],
        reasoning,
      }).reasoning,
      reasoning,
    )
    assert.equal(
      FallbackEntrySchema.parse({ providers: ["openai"], model: "gpt-5.6-sol", reasoning }).reasoning,
      reasoning,
    )
    assert.equal(
      CanonicalModelEntryObjectSchema.parse({ model: "openai/gpt-5.6-sol", reasoning }).reasoning,
      reasoning,
    )
  }
})

test("canonical models accept mixed entries and strip unknown object fields", () => {
  const models = [
    "openai/gpt-5.6-sol",
    {
      model: "anthropic/claude-sonnet-4",
      reasoning: "none",
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 1024,
    },
  ]

  assert.deepEqual(AgentEntrySchema.parse({ models }).models, models)
  assert.deepEqual(CategoryEntrySchema.parse({ models }).models, models)
  assert.deepEqual(
    CanonicalModelEntryObjectSchema.parse({
      model: "openai/gpt-5.6-sol",
      provider_options: { cache_control: "ephemeral" },
      ignored: true,
    }),
    { model: "openai/gpt-5.6-sol" },
  )
})

test("canonical models reject empty arrays and invalid entries", () => {
  for (const schema of [AgentEntrySchema, CategoryEntrySchema]) {
    assert.equal(schema.safeParse({ models: [] }).success, false)
  }
  for (const entry of [
    "",
    { model: "" },
    { model: "openai/gpt-5.6-sol", reasoning: "extreme" },
    { model: "openai/gpt-5.6-sol", temperature: -0.01 },
    { model: "openai/gpt-5.6-sol", temperature: 2.01 },
    { model: "openai/gpt-5.6-sol", top_p: -0.01 },
    { model: "openai/gpt-5.6-sol", top_p: 1.01 },
    { model: "openai/gpt-5.6-sol", max_tokens: 0 },
    { model: "openai/gpt-5.6-sol", max_tokens: -1 },
    { model: "openai/gpt-5.6-sol", max_tokens: 1.5 },
  ]) {
    assert.equal(CanonicalModelEntrySchema.safeParse(entry).success, false, JSON.stringify(entry))
  }
})

test("MCP local server config accepts cwd", () => {
  const cwd = "C:/project"
  const parsed = OcmmConfigSchema.parse({
    mcp: { servers: { lsp: { type: "local", command: "ocmm-lsp", args: ["mcp"], cwd } } },
  })
  assert.equal(parsed.mcp.servers.lsp?.type, "local")
  assert.equal(parsed.mcp.servers.lsp?.type === "local" ? parsed.mcp.servers.lsp.cwd : undefined, cwd)
})

test("logical tier variants accept canonical review and planning roles", () => {
  const parsed = OcmmConfigSchema.parse({
    agents: {
      oracle: { variants: { high: "max" } },
      reviewer: { variants: { low: "low" } },
      planner: { variants: { low: { model: "openai/gpt-5.5", variant: "high" }, high: "max" } },
      "plan-critic": { variants: { low: { model: "openai/gpt-5.5", variant: "low" }, max: "max" } },
    },
  })
  assert.equal(parsed.agents?.oracle?.variants?.high, "max")
  assert.equal(parsed.agents?.reviewer?.variants?.low, "low")
  assert.equal(parsed.agents?.planner?.variants?.high, "max")
  assert.deepEqual(parsed.agents?.["plan-critic"]?.variants?.low, {
    model: "openai/gpt-5.5",
    variant: "low",
  })
})

test("direct schema rejects noncanonical tier keys and invalid variant overrides", () => {
  for (const agents of [
    { builder: { variants: { high: "max" } } },
    { "planner-low": { model: "openai/gpt-5.6-sol" } },
    { "planner-high": { model: "openai/gpt-5.6-sol" } },
    { "plan-critic-low": { model: "openai/gpt-5.5" } },
    { "planner-normal": { model: "openai/gpt-5.5" } },
    { "plan-critic-2nd": { model: "openai/gpt-5.5" } },
    { "planner-fast": { model: "openai/gpt-5.5" } },
    { planner: { variants: { normal: "high" } } },
    { "plan-critic": { variants: { low: {} } } },
    { planner: { variants: { high: { model: "x/y", extra: true } } } },
    { oracle: { model: "openai/gpt-5.6-terra", variants: { high: {} } } },
    { oracle: { model: "openai/gpt-5.6-terra", variants: { normal: "high" } } },
    { oracle: { model: "openai/gpt-5.6-terra", variants: { high: { model: "x/y", extra: true } } } },
    { "oracle-high": { model: "openai/gpt-5.6-sol" } },
    { "oracle-2": { model: "openai/gpt-5.6-sol" } },
    { "oracle-10th": { model: "openai/gpt-5.6-sol" } },
    { "oracle-2nd-high": { model: "openai/gpt-5.6-sol" } },
    { "reviewer-2nd": { model: "openai/gpt-5.6-sol" } },
    { "reviewer-high": { model: "openai/gpt-5.6-sol" } },
    { "oracle-second": { model: "openai/gpt-5.6-sol" } },
  ]) {
    assert.equal(OcmmConfigSchema.safeParse({ agents }).success, false, JSON.stringify(agents))
  }
  assert.equal(OcmmConfigSchema.safeParse({ agents: { "oracle-9th": { model: "openai/gpt-5.6-sol" } } }).success, true)
})

test("direct schema rejects invalid ordinary agent fields while tolerant parsing preserves siblings", () => {
  const input = {
    agents: { orchestrator: { model: "openai/gpt-5.6-terra", temperature: 3 } },
  }
  assert.equal(OcmmConfigSchema.safeParse(input).success, false)

  const result = tolerantParse(OcmmConfigSchema, input)
  assert.equal(result.success, true)
  assert.equal(result.success && result.data.agents?.orchestrator?.model, "openai/gpt-5.6-terra")
  assert.equal(result.success && result.data.agents?.orchestrator?.temperature, undefined)
})

test("direct schema rejects later Oracle slots without a resolved normal requirement", () => {
  for (const agents of [
    { "oracle-3rd": { variants: { high: "max" } } },
    { "oracle-4th": { description: "metadata only" } },
    { "oracle-5th": { alias: "missing-model" } },
    { "oracle-7th": { model: "" } },
    { "oracle-8th": { fallbackModels: [] } },
    { "oracle-9th": { models: [] } },
    {
      "oracle-6th": { alias: "alias-a" },
      "alias-a": { alias: "alias-b" },
      "alias-b": { alias: "alias-a" },
    },
  ]) {
    assert.equal(OcmmConfigSchema.safeParse({ agents }).success, false, `rejected: ${JSON.stringify(agents)}`)
  }

  for (const agents of [
    { "oracle-3rd": { model: "openai/gpt-5.6-sol" } },
    { "oracle-4th": { fallbackModels: ["openai/gpt-5.6-sol"] } },
    { "oracle-5th": { requirement: { fallbackChain: [{ providers: ["openai"], model: "gpt-5.6-sol" }] } } },
    { "oracle-9th": { models: ["openai/gpt-5.6-sol"] } },
    {
      "oracle-6th": { alias: "review-model" },
      "review-model": { model: "openai/gpt-5.6-sol" },
    },
  ]) {
    assert.equal(OcmmConfigSchema.safeParse({ agents }).success, true, JSON.stringify(agents))
  }

  assert.equal(
    OcmmConfigSchema.safeParse({ agents: { oracle: {}, "oracle-2nd": {}, reviewer: {} } }).success,
    true,
    "builtin review slots keep their default normal requirements",
  )
})

test("direct schema treats colon aliases as opaque and defers them for later Oracle slots", () => {
  for (const alias of [
    ":reviewer",
    "precision:",
    "precision :reviewer",
    "precision!:reviewer",
    "precision/reviewer:target",
    "\tprecision:reviewer",
  ]) {
    const result = OcmmConfigSchema.safeParse({ agents: { source: { alias } } })
    assert.equal(result.success, true, alias)
    assert.equal(result.success && result.data.agents?.source?.alias, alias)
  }

  for (const config of [
    {
      agents: { "oracle-3rd": { alias: "precision:reviewer" } },
      profiles: { precision: { agents: { reviewer: { model: "openai/TARGET" } } } },
    },
    { agents: { "oracle-3rd": { alias: "precision:" } } },
  ]) {
    const result = OcmmConfigSchema.safeParse(config)
    assert.equal(result.success, true)
    assert.equal(result.success && result.data.agents?.["oracle-3rd"]?.alias, config.agents["oracle-3rd"].alias)
  }
})

test("direct schema rejects invalid review-agent entries in profiles", () => {
  const result = OcmmConfigSchema.safeParse({
    agents: { orchestrator: { model: "hoo/glm-5.2" } },
    profiles: {
      oa: {
        agents: {
          reviewer: { model: "hoo/glm-5.2", variant: "high" },
          "reviewer-high": { model: "apai/gpt-5.6-sol", variant: "max" },
        },
      },
    },
    activeProfile: "oa",
  })
  assert.equal(result.success, false)
})

test("schema strips unknown fields and nested profile controls", () => {
  const result = OcmmConfigSchema.safeParse({
    futureField: { anything: true },
    agents: {
      orchestrator: { model: "hoo/glm-5.2", mysteryOption: 42 } as Record<string, unknown>,
    },
    profiles: {
      bad: {
        profiles: { nested: {} },
        activeProfile: "nested",
      },
    },
  })
  assert.equal(result.success, true)
  assert.equal(result.data.agents?.orchestrator?.model, "hoo/glm-5.2")
  assert.equal("mysteryOption" in (result.data.agents?.orchestrator ?? {}), false)
  const badProfile = result.data.profiles.bad as Record<string, unknown> | undefined
  assert.ok(badProfile)
  assert.equal("profiles" in badProfile, false)
  assert.equal("activeProfile" in badProfile, false)
})
