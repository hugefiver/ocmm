import assert from "node:assert/strict"
import { test } from "node:test"

import type { ModelRequirement } from "../shared/types.ts"
import { BUILTIN_AGENT_INDEX } from "../data/agents.ts"
import { BUILTIN_CATEGORY_INDEX } from "../data/categories.ts"
import {
  matchRequirementSuccessor,
  matchRequirementSuccessorWithIndex,
  selectCatalogModel,
} from "./model-upgrades.ts"

const reviewerRequirement: ModelRequirement = {
  fallbackChain: [{
    providers: ["openai", "github-copilot"],
    model: "gpt-5.5",
    variant: "high",
    reasoningEffort: "high",
    temperature: 0.2,
    topP: 0.9,
    maxTokens: 12_000,
    thinking: { type: "enabled", budgetTokens: 4_000 },
  }],
}

const astraRequirement: ModelRequirement = {
  fallbackChain: [
    { providers: ["openai", "github-copilot"], model: "gpt-6-astra", variant: "max", temperature: 0.1 },
    { providers: ["openai", "github-copilot"], model: "gpt-6.1-sol", variant: "xhigh", temperature: 0.2 },
    { providers: ["openai"], model: "gpt-5.5", variant: "xhigh" },
  ],
}

const agentReq = (name: string): ModelRequirement => BUILTIN_AGENT_INDEX.get(name)!.requirement
const categoryReq = (name: string): ModelRequirement => BUILTIN_CATEGORY_INDEX.get(name)!.requirement
const catalogModels = (...models: string[]) => Object.fromEntries(models.map((model) => [model, {}]))
const openaiCatalog = (models: Record<string, unknown>) => ({ provider: { openai: { models } } })

test("catalog selection keeps declared lanes and rejects cross-lane or older candidates", () => {
  const oracle = agentReq("oracle")
  const oracleTarget = openaiCatalog(catalogModels("gpt-5.4", "gpt-5.5", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.3-astra"))
  const bothLanesTarget = openaiCatalog(catalogModels("gpt-6-astra", "gpt-6.1-sol"))
  const solModels = catalogModels("gpt-7", "gpt-8-sol", "gpt-9-astral", "gpt-5.9-astra")
  const noAstraSubstitutionTarget = {
    provider: {
      openai: { models: catalogModels("gpt-6-astra", "gpt-6.1-sol", "gpt-5.5", "gpt-5.4-mini") },
      anthropic: { models: catalogModels("claude-sonnet-4-6", "claude-haiku-4-5") },
    },
  }
  const cases: [string, string, ModelRequirement, Record<string, unknown>, string | undefined][] = [
    [
      "Astra declared chain selects its highest same-lane catalog successor",
      "deep",
      astraRequirement,
      {
        provider: {
          "github-copilot": { models: catalogModels("gpt-6.2-astra") },
          openai: { models: catalogModels("gpt-6-astra", "gpt-6.1-astra", "gpt-6.2-astra", "gpt-6.9-sol", "gpt-7", "gpt-8-luna", "gpt-9-astral") },
          unrelated: { models: catalogModels("gpt-10-astra") },
        },
      },
      "openai/gpt-6.2-astra",
    ],
    ["legacy Oracle fallback prefers its exact older GPT entry over Terra successors", "oracle", oracle, openaiCatalog(catalogModels("gpt-5.4", "gpt-5.5")), "openai/gpt-5.4"],
    [
      "Astra-only chain never promotes generic or Sol catalog entries",
      "hard-reasoning",
      categoryReq("hard-reasoning"),
      { provider: { openai: { models: solModels }, other: { models: catalogModels("gpt-9-astra") } } },
      undefined,
    ],
    ["Astra-only chain handles an empty catalog", "hard-reasoning", categoryReq("hard-reasoning"), openaiCatalog({}), undefined],
    ["Astra-only chain handles missing catalog models", "hard-reasoning", categoryReq("hard-reasoning"), { provider: { openai: {} } }, undefined],
    ["declared Sol chain keeps selecting its declared Sol fallback", "frontend", categoryReq("frontend"), openaiCatalog(solModels), "openai/gpt-8-sol"],
    ["declared Astra chain selects GPT-6 Astra when it is the only lane candidate", "deep", categoryReq("deep"), openaiCatalog(catalogModels("gpt-6-astra")), "openai/gpt-6-astra"],
    ["declared Astra chain selects GPT-6 Astra for frontend", "frontend", categoryReq("frontend"), openaiCatalog(catalogModels("gpt-6-astra")), "openai/gpt-6-astra"],
    ["reviewer keeps its Astra lane when both lanes are available", "reviewer", agentReq("reviewer"), bothLanesTarget, "openai/gpt-6-astra"],
    ["deep keeps its Astra lane when both lanes are available", "deep", categoryReq("deep"), bothLanesTarget, "openai/gpt-6-astra"],
    ["Oracle keeps its Sol lane when both lanes are available", "oracle", oracle, bothLanesTarget, "openai/gpt-6.1-sol"],
    ["quick does not substitute Astra for its Sol/Luna default", "quick", categoryReq("quick"), noAstraSubstitutionTarget, undefined],
    ["coding does not substitute Astra for its Sol/Luna default", "coding", categoryReq("coding"), noAstraSubstitutionTarget, undefined],
    ["research keeps its Sol successor", "research", categoryReq("research"), noAstraSubstitutionTarget, "openai/gpt-6.1-sol"],
    ["reviewer selects its Astra successor", "reviewer", agentReq("reviewer"), noAstraSubstitutionTarget, "openai/gpt-6-astra"],
    [
      "Terra-only requirement falls back to the Sol catalog",
      "deep",
      { fallbackChain: [{ providers: ["openai"], model: "gpt-5.6-terra" }] },
      noAstraSubstitutionTarget,
      "openai/gpt-6.1-sol",
    ],
    [
      "GPT Sol and Terra models older than 5.6 are rejected",
      "reviewer",
      reviewerRequirement,
      openaiCatalog(catalogModels("gpt-4.9-sol", "gpt-5.5-sol", "gpt-5.5-terra")),
      undefined,
    ],
  ]

  for (const role of ["oracle", "oracle-low", "oracle-high"]) {
    cases.push([`new Sol defaults for ${role} outrank Oracle legacy compatibility`, role, oracle, oracleTarget, "openai/gpt-6.2-sol"])
  }
  for (const lane of ["astra", "sol"] as const) {
    cases.push([
      `${lane} catalog selection cannot downgrade an existing newer same-lane baseline`,
      "reviewer",
      {
        fallbackChain: [
          { providers: ["openai"], model: `gpt-6.2-${lane}`, variant: "xhigh" },
          { providers: ["openai"], model: "gpt-5.5", variant: "high" },
        ],
      },
      openaiCatalog({ [`gpt-6.1-${lane}`]: {} }),
      undefined,
    ])
  }

  for (const [name, agentName, requirement, target, expected] of cases) {
    assert.equal(selectCatalogModel(target, agentName, requirement), expected, name)
  }
})

test("oracle catalog selection prefers exact cross-generation GPT fallbacks before Terra successors", () => {
  const oracleRequirement: ModelRequirement = {
    fallbackChain: [
      { providers: ["openai"], model: "gpt-5.4", variant: "xhigh" },
      { providers: ["openai"], model: "gpt-5.6-terra", variant: "xhigh" },
      { providers: ["openai"], model: "gpt-5.5", variant: "xhigh" },
    ],
  }
  assert.equal(selectCatalogModel(openaiCatalog(catalogModels("gpt-5.4", "gpt-5.5", "gpt-5.6-terra")), "oracle", oracleRequirement), "openai/gpt-5.4")
  assert.equal(selectCatalogModel(openaiCatalog(catalogModels("gpt-5.5", "gpt-5.6-terra")), "oracle", oracleRequirement), "openai/gpt-5.5")
  assert.equal(selectCatalogModel(openaiCatalog(catalogModels("gpt-5.7-terra")), "oracle", oracleRequirement), "openai/gpt-5.7-terra")
})

test("catalog selection ignores logical tier suffixes and does not invent lanes for later Oracle slots", () => {
  const reviewTarget = openaiCatalog(catalogModels("gpt-6.2-sol", "gpt-6.2-terra"))
  const oracle = agentReq("oracle")
  assert.equal(selectCatalogModel(reviewTarget, "oracle-low", oracle), "openai/gpt-6.2-sol")
  assert.equal(selectCatalogModel(reviewTarget, "oracle-high", oracle), "openai/gpt-6.2-sol")
  assert.equal(selectCatalogModel(reviewTarget, "oracle-2nd-max", agentReq("oracle-2nd")), undefined)
  assert.equal(selectCatalogModel(reviewTarget, "reviewer-high", agentReq("reviewer")), undefined)

  const planningTarget = openaiCatalog(catalogModels("gpt-6.2-sol", "gpt-6.2-astra"))
  assert.equal(selectCatalogModel(planningTarget, "planner-high", agentReq("planner")), "openai/gpt-6.2-astra")
  assert.equal(selectCatalogModel(planningTarget, "plan-critic-low", agentReq("plan-critic")), "openai/gpt-6.2-astra")
  assert.equal(
    selectCatalogModel(openaiCatalog(catalogModels("gpt-5.7-sol", "gpt-5.7-terra")), "oracle-3rd", {
      fallbackChain: [{ providers: ["openai"], model: "gpt-5.5", variant: "xhigh" }],
    }),
    undefined,
  )
})

test("catalog ties follow baseline provider order", () => {
  const legacyRequirement: ModelRequirement = {
    fallbackChain: [
      { providers: ["openai", "github-copilot"], model: "gpt-5.5" },
      { providers: ["github-copilot", "openai"], model: "gpt-5.6-sol" },
    ],
  }
  const legacyTarget = {
    provider: {
      "github-copilot": { models: catalogModels("gpt-5.7-sol") },
      openai: { models: catalogModels("gpt-5.7-sol") },
    },
  }
  assert.equal(selectCatalogModel(legacyTarget, "builder", legacyRequirement), "openai/gpt-5.7-sol")
  const reviewTarget = {
    provider: {
      "github-copilot": { models: catalogModels("gpt-5.6-sol") },
      openai: { models: catalogModels("gpt-5.6-sol") },
    },
  }
  assert.equal(selectCatalogModel(reviewTarget, "reviewer", reviewerRequirement), "openai/gpt-5.6-sol")
})

test("modern lanes respect non-GPT heads while legacy roles retain catalog promotions", () => {
  const modernTarget = {
    provider: {
      anthropic: { models: catalogModels("claude-sonnet-4-6") },
      openai: { models: catalogModels("gpt-6.2-astra", "gpt-6.2-sol") },
    },
  }
  for (const lane of ["astra", "sol"] as const) {
    const requirement: ModelRequirement = {
      fallbackChain: [
        { providers: ["anthropic"], model: "claude-sonnet-4-6" },
        { providers: ["openai"], model: `gpt-6.1-${lane}` },
      ],
    }
    assert.equal(selectCatalogModel(modernTarget, "coding", requirement), undefined, lane)
    const gptFirst = { fallbackChain: [...requirement.fallbackChain].reverse() }
    assert.equal(selectCatalogModel(modernTarget, "coding", gptFirst), `openai/gpt-6.2-${lane}`, lane)
  }

  const codingRequirement = categoryReq("coding")
  for (const anthropic of [undefined, { models: {} }, { models: catalogModels("claude-opus-5") }]) {
    const target = {
      provider: {
        anthropic,
        unrelated: { models: catalogModels("claude-sonnet-4-6", "gpt-6.9-sol") },
        openai: { models: catalogModels("gpt-6.2-sol") },
      },
    }
    assert.equal(selectCatalogModel(target, "coding", codingRequirement), "openai/gpt-6.2-sol")
  }

  const legacyTarget = {
    provider: {
      anthropic: { models: catalogModels("claude-sonnet-4-6") },
      openai: { models: catalogModels("gpt-5.7-sol", "gpt-6.2-sol", "gpt-6.2-astra") },
    },
  }
  for (const baseline of ["gpt-5.5", "gpt-6.1-sol", "gpt-6-astra"]) {
    const requirement: ModelRequirement = {
      fallbackChain: [
        { providers: ["anthropic"], model: "claude-sonnet-4-6" },
        { providers: ["openai"], model: baseline },
      ],
    }
    for (const role of ["orchestrator", "builder", "reviewer", "planner", "plan-critic", "clarifier"]) {
      const expected = baseline === "gpt-6-astra" ? "openai/gpt-6.2-astra" : "openai/gpt-6.2-sol"
      assert.equal(selectCatalogModel(legacyTarget, role, requirement), expected, `${role}/${baseline}`)
    }
  }
})

test("catalog aliases preserve original keys, controls, baseline index, and deterministic ties", () => {
  const baseline = { ...reviewerRequirement.fallbackChain[0]!, model: "auto-gpt/6.1/sol" }
  const requirement: ModelRequirement = {
    fallbackChain: [
      { providers: ["anthropic"], model: "claude-sonnet-4-6" },
      baseline,
      { providers: ["openai"], model: "gpt-5.5" },
    ],
  }
  const model = "Group/GPT 6_2_SOL-1m"
  const target = {
    provider: {
      openai: {
        models: {
          [model]: {},
          ...catalogModels("gpt-6.1-sol-20261101", "gpt-6.1-sol-fast-9", "gpt-9-solar", "claude-opus-5-gpt-9-sol", "gpt-5.5-gpt-9-sol"),
        },
      },
      "github-copilot": { models: { [model]: {} } },
      unrelated: { models: catalogModels("gpt-9-sol") },
    },
  }
  assert.equal(selectCatalogModel(target, "builder", requirement), `openai/${model}`)
  const entry = { ...baseline, providers: ["openai"], model }
  assert.deepEqual(matchRequirementSuccessorWithIndex(requirement, "openai", model), { baselineIndex: 1, entry })
  assert.equal(matchRequirementSuccessor(requirement, "unrelated", model), null)
  assert.equal(matchRequirementSuccessor(requirement, "openai", "auto-gpt/6.0/sol"), null)

  const tieTarget = {
    provider: { openai: { models: { "z-gpt_6_2_astra": {}, "a-gpt/6.2/astra": {} } } },
  }
  assert.equal(selectCatalogModel(tieTarget, "deep", categoryReq("deep")), "openai/a-gpt/6.2/astra")
})

test("GLM successor interpretation handles wrapped baselines, compact fields, and foreign series", () => {
  const requirement: ModelRequirement = {
    fallbackChain: [{ providers: ["zhipu"], model: "auto.GLM_5_1-20261101", variant: "max", temperature: 0.1 }],
  }
  const model = "group/glm-5.3-1m"
  assert.equal(
    selectCatalogModel({
      provider: { zhipu: { models: { [model]: {}, ...catalogModels("glm-5.2.9", "glm-6.0", "gpt-5.5-glm-5.9") } } },
    }, "coding", requirement),
    `zhipu/${model}`,
  )
  assert.deepEqual(matchRequirementSuccessor(requirement, "zhipu", model), { ...requirement.fallbackChain[0], model })
  assert.equal(matchRequirementSuccessor(requirement, "zhipu", "auto-glm-6.1"), null)
  assert.equal(matchRequirementSuccessor({ fallbackChain: [{ providers: ["zhipu"], model: "glm-5.1.1" }] }, "zhipu", model), null)
  for (const baseline of ["glm-5.1.1000", "auto.GLM_5_1_1000-20261101", "glm-5.1.20000000"]) {
    const exactRequirement: ModelRequirement = { fallbackChain: [{ providers: ["zhipu"], model: baseline }] }
    assert.equal(matchRequirementSuccessor(exactRequirement, "zhipu", model), null, baseline)
    assert.equal(selectCatalogModel({ provider: { zhipu: { models: { [model]: {} } } } }, "coding", exactRequirement), undefined, baseline)
  }

  const plainRequirement: ModelRequirement = { fallbackChain: [{ providers: ["zhipu"], model: "glm-5.1" }] }
  const foreignTarget = { provider: { zhipu: { models: catalogModels("glm-5.3sol") } } }
  assert.equal(selectCatalogModel(foreignTarget, "coding", plainRequirement), undefined)
  assert.equal(matchRequirementSuccessor(plainRequirement, "zhipu", "glm-5.3sol"), null)
  assert.equal(matchRequirementSuccessor({ fallbackChain: [{ providers: ["zhipu"], model: "glm-5.1sol" }] }, "zhipu", "glm-5.3"), null)
})

test("compact catalog baselines and candidates preserve original keys, controls, and fallbacks", () => {
  for (const [baselineModel, model, older] of [
    ["sol6.1", "Group/6.2Sol-128k", "gpt6.0sol"],
    ["6.1sol", "gpt6.2sol", "sol6.0"],
    ["gpt6.1sol", "SOL_6_2", "6sol"],
    ["6astra", "Group/astra6.2", "astra5.9"],
    ["luna6.1", "6.2luna", "6luna"],
    ["terra6.1", "gpt-terra6.2", "terra6"],
  ] as const) {
    const baseline = { ...reviewerRequirement.fallbackChain[0]!, model: baselineModel }
    const requirement: ModelRequirement = {
      fallbackChain: [
        { providers: ["anthropic"], model: "sonnet4.6" },
        baseline,
        { providers: ["openai"], model: "gpt-5.5" },
      ],
    }
    const target = {
      provider: {
        openai: { models: { [model]: {}, ...catalogModels(older, "sol9.1foo", "gpt9.1.2.3sol", "gpt-5.5-sol9.1", "gpt4o-9.1sol") } },
        unrelated: { models: catalogModels("sol99") },
      },
    }
    assert.equal(selectCatalogModel(target, "builder", requirement), `openai/${model}`, baselineModel)
    assert.equal(matchRequirementSuccessor(requirement, "openai", older), null)
    assert.equal(selectCatalogModel(openaiCatalog({ [older]: {} }), "builder", requirement), undefined, baselineModel)
    for (const invalid of ["sol9.1foo", "gpt9.1.2.3sol", "gpt-5.5-sol9.1", "gpt4o-9.1sol"]) {
      assert.equal(matchRequirementSuccessor(requirement, "openai", invalid), null, invalid)
    }
  }
})

test("Astra successors retain their baseline index, controls, and exact observed catalog keys", () => {
  const requirement: ModelRequirement = {
    fallbackChain: [
      { providers: ["openai"], model: "gpt-6.1-sol", variant: "high", temperature: 0.2 },
      { providers: ["openai"], model: "gpt-6-astra", variant: "max", reasoningEffort: "max", maxTokens: 16_000 },
      { providers: ["openai"], model: "gpt-5.5", variant: "xhigh" },
    ],
  }
  const successors = ["gpt-6.1-astra", "gpt-6.2-astra-fast", "gpt-7-astra"] as const
  for (const model of successors) {
    assert.deepEqual(matchRequirementSuccessorWithIndex(requirement, "openai", model), {
      baselineIndex: 1,
      entry: { ...requirement.fallbackChain[1], model },
    })
    const target = { provider: { "github-copilot": { models: { [model]: {} } } } }
    assert.equal(selectCatalogModel(target, "hard-reasoning", categoryReq("hard-reasoning")), `github-copilot/${model}`)
  }
})

test("successor matching chooses same-lane baselines, preserves controls, and keeps the legacy wrapper", () => {
  const match = matchRequirementSuccessorWithIndex(astraRequirement, "openai", "gpt-6.2-astra")
  assert.deepEqual(match, {
    baselineIndex: 0,
    entry: { ...astraRequirement.fallbackChain[0], providers: ["openai"], model: "gpt-6.2-astra" },
  })
  assert.equal(matchRequirementSuccessor(astraRequirement, "unrelated", "gpt-6.3-astra"), null)
  for (const model of ["gpt-7", "gpt-7-preview", "gpt-6.3-luna", "gpt-6.3-astral"]) {
    assert.equal(matchRequirementSuccessor(astraRequirement, "openai", model), null, model)
  }

  const terraRequirement: ModelRequirement = {
    fallbackChain: [
      { providers: ["openai"], model: "gpt-5.4", variant: "xhigh", temperature: 0.1 },
      { providers: ["openai"], model: "gpt-5.5", variant: "xhigh", temperature: 0.2 },
      { providers: ["openai"], model: "gpt-5.6-terra", variant: "xhigh", temperature: 0.3 },
    ],
  }
  const terraMatch = matchRequirementSuccessorWithIndex(terraRequirement, "openai", "gpt-5.7-terra")
  assert.deepEqual(terraMatch, {
    baselineIndex: 2,
    entry: { providers: ["openai"], model: "gpt-5.7-terra", variant: "xhigh", temperature: 0.3 },
  })
  assert.deepEqual(matchRequirementSuccessor(terraRequirement, "openai", "gpt-5.7-terra"), terraMatch?.entry)
  assert.deepEqual(matchRequirementSuccessor(reviewerRequirement, "openai", "gpt-5.7-sol"), {
    ...reviewerRequirement.fallbackChain[0],
    providers: ["openai"],
    model: "gpt-5.7-sol",
  })

  for (const lane of ["astra", "sol"] as const) {
    const requirement: ModelRequirement = {
      fallbackChain: [
        { providers: ["openai"], model: `gpt-6.2-${lane}`, variant: "xhigh" },
        { providers: ["openai"], model: "gpt-5.5", variant: "high" },
      ],
    }
    assert.equal(matchRequirementSuccessor(requirement, "openai", `gpt-6.1-${lane}`), null)
  }
})

test("successor matching retains the GPT-6 Astra bridge over legacy GPT baselines", () => {
  const requirement: ModelRequirement = {
    fallbackChain: [
      { providers: ["openai"], model: "gpt-5.6-sol", variant: "xhigh", temperature: 0.3 },
      { providers: ["openai"], model: "gpt-5.5", variant: "xhigh", temperature: 0.2 },
    ],
  }
  assert.deepEqual(matchRequirementSuccessor(requirement, "openai", "gpt-6-astra"), {
    providers: ["openai"],
    model: "gpt-6-astra",
    variant: "xhigh",
    temperature: 0.3,
  })
  const laneOnly: ModelRequirement = {
    fallbackChain: [{ providers: ["openai"], model: "gpt-5.6-terra", variant: "high" }],
  }
  assert.deepEqual(matchRequirementSuccessor(laneOnly, "openai", "gpt-6-astra"), {
    providers: ["openai"],
    model: "gpt-6-astra",
    variant: "high",
  })
  assert.equal(matchRequirementSuccessor(requirement, "openai", "gpt-5.6"), null)
  assert.equal(matchRequirementSuccessor(requirement, "openai", "gpt-5.7"), null)
})
