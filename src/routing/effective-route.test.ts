import assert from "node:assert/strict"
import { test } from "node:test"

import { normalizeDirectRequirement } from "../config/normalize.ts"
import type { FastModelsConfig } from "../config/schema.ts"
import type { EffectiveModelRoute, ModelRequirement } from "../shared/types.ts"
import {
  buildEffectiveModelRoute,
  materializeSelectedPrimary,
  parseFastModeValue,
  selectFastPath,
} from "./effective-route.ts"

const fastModels = (overrides: Partial<FastModelsConfig> = {}): FastModelsConfig => ({
  providers: [], mappings: {}, defaultRules: false, rules: [], ...overrides,
})

const selectArgs = (
  selectedModel: string,
  fastMode: boolean,
  configured: FastModelsConfig,
  catalogModels?: ReadonlySet<string>,
) => ({ selectedModel, fastMode, fastModels: configured, catalogModels })

const chain = (...fallbackChain: ModelRequirement["fallbackChain"]): ModelRequirement => ({ fallbackChain })

const metadataRequirement = (): ModelRequirement => ({
  reasoning: "high",
  variant: "max",
  requiresModel: "gpt-5.5",
  requiresAnyModel: false,
  requiresProvider: ["openai", "github-copilot"],
  fallbackChain: [
    {
      providers: ["openai", "github-copilot"],
      model: "gpt-5.5",
      variant: "high",
      reasoningEffort: "high",
      temperature: 0.2,
      topP: 0.9,
      maxTokens: 12_000,
      thinking: { type: "enabled", budgetTokens: 4_000 },
    },
    { providers: ["anthropic"], model: "claude-opus-4-7", variant: "xhigh" },
  ],
})

test("fast activation accepts only exact 1 and true values", () => {
  for (const value of [undefined, "", "0", "false", "TRUE", " true", "1 ", "yes"]) {
    assert.equal(parseFastModeValue(value), false)
  }
  assert.equal(parseFastModeValue("1"), true)
  assert.equal(parseFastModeValue("true"), true)
})

test("selectFastPath applies mapping, catalog, suppression, and option fallback precedence", () => {
  const selectedModel = "google/publishers/google/models/gemini-3"
  const modelID = "publishers/google/models/gemini-3-fast"
  const flexRules = [{ match: { provider: "openai" }, options: { serviceTier: "flex" } }]
  const wildcardRules = [{ match: { model: "gpt-*" }, options: { serviceTier: "flex" } }]
  const optionsRules = [{ match: { provider: "*" }, options: { nested: { enabled: true } } }]
  const automatic = new Set(["gpt-5.6-fast"])
  const cases: [string, Parameters<typeof selectFastPath>[0], ReturnType<typeof selectFastPath>][] = [
    [
      "explicit mappings win without catalog visibility and preserve slash-containing model IDs",
      selectArgs(selectedModel, true, fastModels({ providers: ["google"], mappings: { [selectedModel]: modelID } })),
      { kind: "model", modelID },
    ],
    [
      "allowlisted explicit self mapping suppresses suffix and option routes",
      selectArgs("openai/gpt-5.6", true, fastModels({
        providers: ["openai"], mappings: { "openai/gpt-5.6": "gpt-5.6" }, rules: flexRules,
      }), automatic),
      { kind: "off" },
    ],
    [
      "already-fast selection is off without an explicit mapping",
      selectArgs("openai/gpt-5.6-fast", true, fastModels({ providers: ["openai"] })),
      { kind: "off" },
    ],
    [
      "explicit mapping runs before already-fast suppression",
      selectArgs("openai/gpt-5.6-fast", true, fastModels({
        providers: ["openai"], mappings: { "openai/gpt-5.6-fast": "gpt-5.6-turbo" },
      })),
      { kind: "model", modelID: "gpt-5.6-turbo" },
    ],
    [
      "allowlisted catalog suffix beats option routing",
      selectArgs("openai/gpt-5.6", true, fastModels({ providers: ["openai"], rules: wildcardRules }), automatic),
      { kind: "model", modelID: "gpt-5.6-fast" },
    ],
    [
      "unconfigured fast policy returns a fresh empty options route",
      selectArgs("openai/gpt-5.6", true, fastModels(), new Set<string>()),
      { kind: "options", defaultRules: false, rules: [] },
    ],
    [
      "disabled fast mode stays off",
      selectArgs("openai/gpt-5.6", false, fastModels({ providers: ["openai"] }), automatic),
      { kind: "off" },
    ],
  ]
  for (const providers of [[], ["OpenAI"], ["openai"]]) {
    cases.push([
      `provider/catalog promotion miss falls through to options for ${JSON.stringify(providers)}`,
      selectArgs("openai/gpt-5.6", true, fastModels({ providers, defaultRules: true, rules: optionsRules }), new Set()),
      { kind: "options", defaultRules: true, rules: optionsRules },
    ])
  }
  for (const selected of ["gpt-5.6", "/gpt-5.6", "openai/"]) {
    cases.push([
      `invalid selected identity ${JSON.stringify(selected)} is off`,
      selectArgs(selected, true, fastModels({ providers: ["openai"] }), automatic),
      { kind: "off" },
    ])
  }

  for (const [name, args, expected] of cases) {
    const result = selectFastPath(args)
    assert.deepEqual(result, expected, name)
    if (result.kind === "options") assert.notEqual(result.rules, args.fastModels.rules, name)
  }
})

test("materializeSelectedPrimary retains matched baseline controls and fallback order", () => {
  const exact = metadataRequirement()
  const gpt = chain(
    { providers: ["openai"], model: "gpt-5.4", temperature: 0.1 },
    { providers: ["openai"], model: "gpt-5.6-terra", temperature: 0.3, thinking: { type: "enabled", budgetTokens: 99 } },
  )
  const glm = chain(
    { providers: ["zhipu"], model: "glm-5.1", reasoningEffort: "max", temperature: 0.1 },
    { providers: ["other"], model: "fallback" },
  )
  const boundary = chain(
    { providers: ["openai"], model: "gpt-5.4", temperature: 0.1 },
    { providers: ["openai", "github-copilot"], model: "gpt-5.5", temperature: 0.2, topP: 0.8 },
    { providers: ["anthropic"], model: "claude-opus-4-7" },
  )
  const unmatched = metadataRequirement()
  const bridge = metadataRequirement()
  const ordering = chain(
    { providers: ["a", "b"], model: "same" },
    { providers: ["a", "b"], model: "same", temperature: 0.5 },
    { providers: ["b", "a"], model: "same" },
    { providers: ["a"], model: "other" },
  )
  const cases: [string, ModelRequirement, string, ModelRequirement][] = [
    [
      "exact primary copies controls, pins the provider, and removes only its baseline",
      exact,
      "openai/gpt-5.5",
      {
        ...exact,
        requiresProvider: ["openai", "github-copilot"],
        fallbackChain: [
          { ...exact.fallbackChain[0]!, providers: ["openai"] },
          { ...exact.fallbackChain[1]!, providers: ["anthropic"] },
        ],
      },
    ],
    [
      "GPT successor retains its baseline controls and removes its baseline index",
      gpt,
      "openai/gpt-5.7-terra",
      chain(
        { providers: ["openai"], model: "gpt-5.7-terra", temperature: 0.3, thinking: { type: "enabled", budgetTokens: 99 } },
        { providers: ["openai"], model: "gpt-5.4", temperature: 0.1 },
      ),
    ],
    [
      "GLM successor retains its baseline controls and removes its baseline index",
      glm,
      "zhipu/glm-5.3",
      chain(
        { providers: ["zhipu"], model: "glm-5.3", reasoningEffort: "max", temperature: 0.1 },
        { providers: ["other"], model: "fallback" },
      ),
    ],
    [
      "boundary-prefix primary retains controls and removes only the matched index",
      boundary,
      "openai/gpt-5.5-20260713",
      chain(
        { providers: ["openai"], model: "gpt-5.5-20260713", temperature: 0.2, topP: 0.8 },
        { providers: ["openai"], model: "gpt-5.4", temperature: 0.1 },
        { providers: ["anthropic"], model: "claude-opus-4-7" },
      ),
    ],
    [
      "unmatched primary synthesizes requirement reasoning and variant while keeping every baseline",
      unmatched,
      "openai/zzz-unmatched-model",
      {
        ...unmatched,
        fallbackChain: [
          { providers: ["openai"], model: "zzz-unmatched-model", reasoning: "high", variant: "max" },
          { ...unmatched.fallbackChain[0]!, providers: ["openai", "github-copilot"] },
          { ...unmatched.fallbackChain[1]!, providers: ["anthropic"] },
        ],
      },
    ],
    [
      "GPT-6 no-lane flagship retains its matched baseline controls and removes that index only",
      bridge,
      "openai/gpt-6-astra",
      {
        ...bridge,
        fallbackChain: [
          { ...bridge.fallbackChain[0]!, providers: ["openai"], model: "gpt-6-astra" },
          { ...bridge.fallbackChain[1]!, providers: ["anthropic"] },
        ],
      },
    ],
    [
      "provider ordering is preserved while exact identities are stable-deduped",
      ordering,
      "p/new",
      chain(
        { providers: ["p"], model: "new" },
        { providers: ["a", "b"], model: "same" },
        { providers: ["b", "a"], model: "same" },
        { providers: ["a"], model: "other" },
      ),
    ],
  ]

  for (const [name, requirement, selectedModel, expected] of cases) {
    assert.deepEqual(materializeSelectedPrimary(requirement, selectedModel), expected, name)
  }
})

test("materializeSelectedPrimary clones unqualified requirements and isolates mutable controls", () => {
  const requirement = metadataRequirement()
  const materialized = materializeSelectedPrimary(requirement, "openai/gpt-5.5")
  materialized.fallbackChain[0]!.providers.push("mutated")
  materialized.fallbackChain[0]!.thinking!.budgetTokens = 1
  assert.deepEqual(requirement.fallbackChain[0]!.providers, ["openai", "github-copilot"])
  assert.equal(requirement.fallbackChain[0]!.thinking!.budgetTokens, 4_000)

  const unqualified = metadataRequirement()
  const cloned = materializeSelectedPrimary(unqualified, "gpt-5.5")
  assert.deepEqual(cloned, unqualified)
  assert.notEqual(cloned.fallbackChain, unqualified.fallbackChain)
  assert.notEqual(cloned.fallbackChain[0]!.providers, unqualified.fallbackChain[0]!.providers)
  assert.ok(cloned.fallbackChain.every((entry) => entry.providers.length > 0))
})

test("buildEffectiveModelRoute preserves options routes and prepends copied fast primaries", () => {
  const optionsRequirement = chain(
    { providers: ["outside", "fallback"], model: "original", variant: "high" },
    { providers: ["fallback"], model: "later", variant: "low" },
  )
  const optionsRules = [{ match: { provider: "outside" }, options: { serviceTier: "flex" } }]
  assert.deepEqual(buildEffectiveModelRoute({
    selectedModel: "outside/original",
    requirement: optionsRequirement,
    requirementSource: "agent-default",
    primarySource: "builtin-requirement",
    fastMode: true,
    fastModels: fastModels({ defaultRules: true, rules: optionsRules }),
    catalogModels: new Set(["original-fast"]),
  }), {
    model: "outside/original",
    requirement: chain(
      { providers: ["outside"], model: "original", variant: "high" },
      { providers: ["fallback"], model: "later", variant: "low" },
    ),
    requirementSource: "agent-default",
    primarySource: "builtin-requirement",
    fastPath: { kind: "options", defaultRules: true, rules: optionsRules },
  })

  const requirement: ModelRequirement = {
    variant: "max",
    requiresModel: "original",
    requiresAnyModel: false,
    requiresProvider: ["openai", "github-copilot"],
    fallbackChain: [
      {
        providers: ["openai", "github-copilot"],
        model: "original",
        reasoning: "off",
        variant: "high",
        reasoningEffort: "high",
        temperature: 0.2,
        topP: 0.9,
        maxTokens: 12_000,
        thinking: { type: "enabled", budgetTokens: 4_000 },
      },
      { providers: ["openai"], model: "original-fast", variant: "low" },
      { providers: ["openai"], model: "original", variant: "low" },
      { providers: ["github-copilot", "openai"], model: "original", variant: "low" },
    ],
  }
  const route: EffectiveModelRoute = buildEffectiveModelRoute({
    selectedModel: "openai/original",
    requirement,
    requirementSource: "agent-default",
    primarySource: "catalog-upgrade",
    fastMode: true,
    fastModels: fastModels({ providers: ["openai"], mappings: { "openai/original": "original-fast" } }),
  })
  const original = { ...requirement.fallbackChain[0]!, providers: ["openai"] }
  assert.deepEqual(route, {
    model: "openai/original-fast",
    requirement: {
      ...requirement,
      requiresProvider: ["openai", "github-copilot"],
      fallbackChain: [
        { ...original, model: "original-fast" },
        original,
        { providers: ["github-copilot", "openai"], model: "original", variant: "low" },
      ],
    },
    requirementSource: "agent-default",
    primarySource: "catalog-upgrade",
    fastPath: { kind: "model", modelID: "original-fast" },
  })
  assert.notEqual(route.requirement.fallbackChain[0]!.thinking, requirement.fallbackChain[0]!.thinking)
  assert.notEqual(route.requirement.fallbackChain[1]!.thinking, requirement.fallbackChain[0]!.thinking)
})

test("effective routes preserve normalized canonical controls and requirement guards", () => {
  const requirement = normalizeDirectRequirement({
    models: [
      { model: "openai/gpt-5.6-sol:high", temperature: 0.2, top_p: 0.8, max_tokens: 4_096 },
      "anthropic/claude-sonnet-4-6:low",
    ],
    requirement: {
      requiresModel: "gpt-5.6-sol",
      requiresAnyModel: true,
      requiresProvider: ["openai", "anthropic"],
      fallbackChain: [{ providers: ["discarded"], model: "discarded" }],
    },
  })!
  const route = buildEffectiveModelRoute({
    selectedModel: "openai/gpt-5.6-sol",
    requirement,
    requirementSource: "user-config",
    primarySource: "user-requirement",
    fastMode: false,
    fastModels: fastModels(),
  })

  assert.deepEqual(route.requirement, {
    requiresModel: "gpt-5.6-sol",
    requiresAnyModel: true,
    requiresProvider: ["openai", "anthropic"],
    fallbackChain: [
      {
        providers: ["openai"],
        model: "gpt-5.6-sol",
        reasoning: "high",
        temperature: 0.2,
        topP: 0.8,
        maxTokens: 4_096,
      },
      { providers: ["anthropic"], model: "claude-sonnet-4-6", reasoning: "low" },
    ],
  })
  assert.notEqual(route.requirement, requirement)
  assert.notEqual(route.requirement.fallbackChain, requirement.fallbackChain)
  assert.notEqual(route.requirement.requiresProvider, requirement.requiresProvider)

  route.requirement.fallbackChain[0]!.providers.push("mutated")
  route.requirement.requiresProvider!.push("mutated")
  assert.deepEqual(requirement.fallbackChain[0]!.providers, ["openai"])
  assert.deepEqual(requirement.requiresProvider, ["openai", "anthropic"])
})
