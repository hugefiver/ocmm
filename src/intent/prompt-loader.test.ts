import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { defaultConfig } from "../config/schema.ts"
import { createConfigHandler } from "../hooks/config.ts"
import { createEffectiveRouteRegistry } from "../routing/route-registry.ts"
import {
  loadAllPrompts,
  getDeepworkPrompt,
  getAgentPrompt,
  getCategoryPrompt,
  getCategoryModelCalibration,
  getShellSafetyPrompt,
  getAvoidAiSlopPrompt,
  pickDeepworkVariantForAgent,
  pickModelBaseCalibrationVariant,
  pickModelCalibrationVariants,
} from "./prompt-loader.ts"

const DEEPWORK_VARIANTS = ["default", "gpt", "gpt-compact", "gpt-6-3-astra", "claude", "claude-opus-5-6", "grok", "deepseek", "deepseek-v4-1-flash", "gemini", "gemini-4", "gemini-4-neon", "glm", "codex", "planner", "kimi", "kimi-k3-1", "swe-2"] as const

function makeTempRoot(workflow: "v1" | "codex"): string {
  const root = mkdtempSync(join(tmpdir(), "ocmm-prompts-"))
  mkdirSync(join(root, "shared"), { recursive: true })
  mkdirSync(join(root, workflow, "deepwork"), { recursive: true })
  mkdirSync(join(root, workflow, "agents"), { recursive: true })
  mkdirSync(join(root, workflow, "category"), { recursive: true })
  return root
}

const WORKFLOWS = ["v1", "codex"] as const

test("loadAllPrompts loads files from the workflow subdir", () => {
  const root = makeTempRoot("codex")
  try {
    writeFileSync(join(root, "codex", "deepwork", "default.md"), "<!-- MIT License\nCopyright (c) Example -->\n\ndefault-content")
    writeFileSync(join(root, "codex", "category", "frontend.md"), "frontend-content")
    loadAllPrompts(root, "codex")
    assert.equal(getDeepworkPrompt("default"), "default-content")
    assert.equal(getCategoryPrompt("frontend"), "frontend-content")
    assert.equal(getCategoryPrompt("documenting"), "")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadAllPrompts loads the workflow-independent shell safety prompt", () => {
  const root = makeTempRoot("v1")
  try {
    writeFileSync(join(root, "shared", "shell-safety.md"), "shell-safety-content")
    loadAllPrompts(root, "v1")
    assert.equal(getShellSafetyPrompt(), "shell-safety-content")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadAllPrompts defaults to v1 workflow", () => {
  const root = makeTempRoot("v1")
  try {
    writeFileSync(join(root, "v1", "deepwork", "planner.md"), "planner-content")
    loadAllPrompts(root)
    assert.equal(getDeepworkPrompt("planner"), "planner-content")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("shared avoid-ai-slop brief loads in both workflows and resets with the prompt root", () => {
  const root = makeTempRoot("v1")
  const emptyRoot = makeTempRoot("codex")
  try {
    writeFileSync(join(root, "shared", "avoid-ai-slop.md"), "[fixture:avoid-ai-slop]")
    for (const workflow of WORKFLOWS) {
      loadAllPrompts(root, workflow)
      assert.equal(getAvoidAiSlopPrompt(), "[fixture:avoid-ai-slop]")
      loadAllPrompts(emptyRoot, workflow)
      assert.equal(getAvoidAiSlopPrompt(), "")
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(emptyRoot, { recursive: true, force: true })
  }
})

test("reload clears stale cache so removed files disappear", () => {
  const rootA = makeTempRoot("v1")
  const rootB = makeTempRoot("codex")
  try {
    writeFileSync(join(rootA, "v1", "deepwork", "default.md"), "from-v1")
    loadAllPrompts(rootA, "v1")
    assert.equal(getDeepworkPrompt("default"), "from-v1")

    writeFileSync(join(rootB, "codex", "deepwork", "gpt.md"), "from-codex")
    loadAllPrompts(rootB, "codex")
    assert.equal(getDeepworkPrompt("default"), "", "stale default.md must be gone after reload")
    assert.equal(getDeepworkPrompt("gpt"), "from-codex")
    assert.equal(getShellSafetyPrompt(), "", "stale shell safety prompt must be gone after reload")
  } finally {
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  }
})

test("loadAllPrompts loads specialized deepwork variants", () => {
  const root = makeTempRoot("codex")
  try {
    writeFileSync(join(root, "codex", "deepwork", "glm.md"), "glm-content")
    writeFileSync(join(root, "codex", "deepwork", "codex.md"), "codex-content")
    writeFileSync(join(root, "codex", "deepwork", "gpt.md"), "gpt-content")
    writeFileSync(join(root, "codex", "deepwork", "gpt-6-3-astra.md"), "gpt-6-3-astra-content")
    writeFileSync(join(root, "codex", "deepwork", "claude.md"), "claude-content")
    writeFileSync(join(root, "codex", "deepwork", "grok.md"), "grok-content")
    writeFileSync(join(root, "codex", "deepwork", "deepseek.md"), "deepseek-content")
    writeFileSync(join(root, "codex", "deepwork", "kimi.md"), "kimi-content")
    writeFileSync(join(root, "codex", "deepwork", "gemini-4.md"), "gemini-4-content")
    writeFileSync(join(root, "codex", "deepwork", "swe-2.md"), "swe-2-content")
    loadAllPrompts(root, "codex")
    assert.equal(getDeepworkPrompt("glm"), "glm-content")
    assert.equal(getDeepworkPrompt("codex"), "codex-content")
    assert.equal(getDeepworkPrompt("gpt"), "gpt-content")
    assert.equal(getDeepworkPrompt("gpt-6-3-astra"), "gpt-6-3-astra-content")
    assert.equal(getDeepworkPrompt("claude"), "claude-content")
    assert.equal(getDeepworkPrompt("grok"), "grok-content")
    assert.equal(getDeepworkPrompt("deepseek"), "deepseek-content")
    assert.equal(getDeepworkPrompt("kimi"), "kimi-content")
    assert.equal(getDeepworkPrompt("gemini-4"), "gemini-4-content")
    assert.equal(getDeepworkPrompt("swe-2"), "swe-2-content")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadAllPrompts loads functional agent prompts", () => {
  const root = makeTempRoot("v1")
  try {
    writeFileSync(join(root, "v1", "agents", "reviewer.md"), "reviewer-role")
    writeFileSync(join(root, "v1", "agents", "plan-critic.md"), "plan-critic-role")
    loadAllPrompts(root, "v1")
    assert.equal(getAgentPrompt("reviewer"), "reviewer-role")
    assert.equal(getAgentPrompt("plan-critic"), "plan-critic-role")
    assert.equal(getAgentPrompt("builder"), "")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("real workflows load functional agents, deepwork prompts, and categories", () => {
  const root = join(process.cwd(), "prompts")
  for (const workflow of ["v1", "codex"] as const) {
    loadAllPrompts(root, workflow)
    for (const name of ["orchestrator", "reviewer", "planner", "clarifier", "plan-critic"]) {
      assert.ok(getAgentPrompt(name).trim().length > 0, `${workflow}/${name} agent missing`)
    }
    for (const variant of DEEPWORK_VARIANTS) {
      assert.ok(getDeepworkPrompt(variant).trim().length > 0, `${workflow}/${variant} deepwork prompt missing`)
    }
    for (const category of [
      "frontend",
      "creative",
      "hard-reasoning",
      "research",
      "quick",
      "coding",
      "normal-task",
      "complex",
      "deep",
      "documenting",
      "cross-cutting",
    ]) {
      assert.ok(getCategoryPrompt(category).trim().length > 0, `${workflow}/${category} category missing`)
    }
  }
})

test("pickDeepworkVariantForAgent picks planner for planner agent", () => {
  assert.equal(
    pickDeepworkVariantForAgent({ agentName: "planner", preferenceModel: "claude-opus-5" }),
    "planner",
  )
  assert.equal(
    pickDeepworkVariantForAgent({ agentName: "plan", preferenceModel: "anything" }),
    "planner",
  )
})

test("base and additive calibrations follow the final model family without changing planner identity", () => {
  for (const [modelID, base, calibrations] of [
    ["gpt-5.5", "gpt", ["gpt"]],
    ["openai/gpt-6-sol", "gpt", ["gpt"]],
    ["openai/gpt-6-astra-fast", "gpt-compact", ["gpt-compact"]],
    ["openai/gpt-6.1-astra", "gpt", ["gpt"]],
    ["openai/gpt-6.2-astra", "gpt-compact", ["gpt-compact"]],
    ["openai/gpt-6.2-sol", "gpt-compact", ["gpt-compact"]],
    ["gpt-6.2-astra-codex", "codex", ["gpt-compact"]],
    ["gpt-6.2-luna", "gpt", ["gpt"]],
    ["openai/gpt-6.3-astra", "gpt-6-3-astra", ["gpt-6-3-astra"]],
    ["openai/gpt-6.3-astra-codex", "codex", ["gpt-6-3-astra"]],
    ["openai/gpt-6.3-sol", "gpt", ["gpt"]],
    ["openai/codex-mini-latest", "codex", ["gpt"]],
    ["google/gemini-3.1-pro", "gemini", []],
    ["google/gemini-4-neon:batch", "gemini", ["gemini-4", "gemini-4-neon"]],
    ["~google/gemini-neon-latest", "gemini", ["gemini-4", "gemini-4-neon"]],
    ["chat:gemini4-neon-fast", "gemini", ["gemini-4", "gemini-4-neon"]],
    ["Google: Gemini 4 Neon (batch)", "gemini", ["gemini-4", "gemini-4-neon"]],
    ["gemini-4-neonx", "gemini", ["gemini-4"]],
    ["gemini-5-neon", "gemini", ["gemini-4"]],
    ["gemini-3-gemini-4-neon", "gemini", []],
    ["zhipu/glm-5.2", "glm", []],
    ["anthropic/claude-opus-5", null, ["claude"]],
    ["claude-opus-5.5", null, ["claude"]],
    ["claude-opus-5.6", null, ["claude", "claude-opus-5-6"]],
    ["us.anthropic.claude-opus-5-6-20261221", null, ["claude", "claude-opus-5-6"]],
    ["claude-sonnet-5-6", null, ["claude"]],
    ["claude-opus-4-7", null, ["claude"]],
    ["xai/grok-4", null, ["grok"]],
    ["deepseek/deepseek-v4-pro", null, ["deepseek"]],
    ["deepseek/deepseek-v4.1-flash:1214", null, ["deepseek-v4-1-flash"]],
    ["auto/deepseek-v4p1-flash-fast", null, ["deepseek-v4-1-flash"]],
    ["deepseek-v4-1-flash@default", null, ["deepseek-v4-1-flash"]],
    ["deepseek-flash", null, ["deepseek-v4-1-flash"]],
    ["opencode/deepseek-v4.1-flash/gpt-6-astra", null, ["deepseek-v4-1-flash"]],
    ["deepseek-v4-flash-0731", null, ["deepseek"]],
    ["deepseek-v4.10-flash", null, ["deepseek"]],
    ["deepseek-v4-pro-deepseek-v4.1-flash", null, ["deepseek"]],
    ["moonshot/kimi-k2.8", null, ["kimi"]],
    ["moonshot/kimi-k3.1", null, ["kimi-k3-1"]],
    ["devin/swe-2-high", null, ["swe-2"]],
    ["unknown/model", null, []],
  ] as const) {
    const expectedVariant = base ?? "default"
    assert.equal(pickDeepworkVariantForAgent({ agentName: "orchestrator", preferenceModel: modelID }), expectedVariant, modelID)
    assert.equal(pickDeepworkVariantForAgent({ agentName: "plan", preferenceModel: modelID }), "planner", modelID)
    assert.equal(pickModelBaseCalibrationVariant(modelID), base, modelID)
    assert.deepEqual(pickModelCalibrationVariants(modelID), calibrations, modelID)
  }
})

test("prompt calibration keeps the leftmost recognized identity", () => {
  for (const [modelID, calibrations] of [
    ["gpt-5.5-claude-opus-5", ["gpt"]],
    ["gpt-6-sol/gemini-4-pro", ["gpt"]],
    ["gpt4o-gemini-4-pro", ["gpt"]],
    ["gpt-6-kimi-k3.1", ["gpt"]],
    ["grok-4-gpt-6", ["grok"]],
    ["gpt-6-grok-4", ["gpt"]],
    ["deepseek-v4-pro-gpt-6", ["deepseek"]],
    ["claude-opus-5-gpt-6.1-sol", ["claude"]],
    ["gemini-4-pro-gpt-6-codex", ["gemini-4"]],
    ["custom.glm4-gpt-6.1-sol", []],
    ["xkimi-k3.1", []],
    ["xgrok", []],
  ] as const) {
    assert.deepEqual(pickModelCalibrationVariants(modelID), calibrations, modelID)
  }
})

test("prompt-only aliases select the calibration of their own generation", () => {
  for (const [modelID, calibrations] of [
    ["moonshot/KIMI-K2.7", ["kimi"]],
    ["kimi-for-coding/kimi-for-coding-highspeed", ["kimi"]],
    ["provider-kimi-for-coding/unrelated", ["kimi"]],
    ["kimi-k27", ["kimi"]],
    ["k3", ["kimi"]], ["k3.0", ["kimi"]], ["k3-k3.1", ["kimi"]],
    ["kimi-k3.1", ["kimi-k3-1"]], ["k3p1", ["kimi-k3-1"]], ["kimi-k4", ["kimi-k3-1"]],
    ["swe-2-provider/unrelated", ["swe-2"]],
    ["DEVIN/SWE-2.MAX", ["swe-2"]], ["devin/swe-20", ["swe-2"]],
    ["swe-1-swe-3", []], ["swe-3.1foo", []],
    ["google/gemini-4-argon", ["gemini-4"]], ["provider/us.google.gemini-4.1-pro", ["gemini-4"]],
    ["google/gemini-3.1-pro", []],
    ["us.anthropic.claude-fable-5-2-20261109", ["claude"]], ["mythos-6", ["claude"]],
  ] as const) {
    assert.deepEqual(pickModelCalibrationVariants(modelID), calibrations, modelID)
  }
})

test("prompt-only Kimi identities own base selection before later model identifiers", () => {
  for (const alias of ["k3", "k3p1"]) {
    for (const suffix of ["gpt-6", "codex-mini", "claude-opus-5", "gemini-4", "glm-5"]) {
      const modelID = `${alias}-${suffix}`
      assert.equal(pickModelBaseCalibrationVariant(modelID), null, modelID)
      for (const agentName of ["orchestrator", "reviewer", "coding"]) {
        assert.equal(pickDeepworkVariantForAgent({ agentName, preferenceModel: modelID }), "default", `${modelID}/${agentName}`)
      }
      assert.equal(pickDeepworkVariantForAgent({ agentName: "planner", preferenceModel: modelID }), "planner", modelID)
      assert.deepEqual(pickModelCalibrationVariants(modelID), [alias === "k3" ? "kimi" : "kimi-k3-1"], modelID)
    }
  }
})

test("category extension seam selects model families, ignores unsupported keys, and clears on reload", () => {
  const root = makeTempRoot("v1")
  try {
    writeFileSync(join(root, "v1", "category", "deep.md"), [
      "category-role",
      '<model-calibration model="gpt">\ngeneric-gpt-extension\n</model-calibration>',
      '<model-calibration model="gemini">\ngemini-extension\n</model-calibration>',
      '<model-calibration model="claude">\nclaude-extension\n</model-calibration>',
      '<model-calibration model="kimi-k27">\nkimi-family-extension\n</model-calibration>',
      '<model-calibration model="kimi">\nkimi-extension\n</model-calibration>',
      '<model-calibration model="kimi-k3-1">\nkimi-k31-extension\n</model-calibration>',
      '<model-calibration model="swe-2">\nswe-extension\n</model-calibration>',
      '<model-calibration model="unsupported-family">\nunsupported-extension\n</model-calibration>',
    ].join("\n"))
    loadAllPrompts(root, "v1")
    assert.equal(getCategoryPrompt("deep").trim(), "category-role")
    for (const [model, expected] of [
      ["openai/gpt-6-astra-fast", "generic-gpt-extension"],
      ["sol6.1-codex", "generic-gpt-extension"],
      ["google/gemini-3-pro", "gemini-extension"],
      ["gemini-4-pro-gpt-6-codex", "gemini-extension"],
      ["anthropic/claude-opus-5", "claude-extension"],
      ["mythos-5.2-gpt-6", "claude-extension"],
      ["moonshot/kimi-k2.7", "kimi-family-extension"],
      ["kimi-k27", "kimi-family-extension"],
      ["auto-k2p8-gpt-6", "kimi-extension"],
      ["kimi-k3-kimi-k3.1", "kimi-extension"],
      ["k3-gpt-6", "kimi-extension"],
      ["kimi-k3.1", "kimi-k31-extension"],
      ["k3p1-gpt-6", "kimi-k31-extension"],
      ["auto-swe/2/high-gpt-6", "swe-extension"],
      ["swe-1-gpt-6", ""],
      ["grok-4", ""],
      ["unknown/model", ""],
    ] as const) {
      assert.equal(getCategoryModelCalibration("deep", model), expected, model)
    }
    writeFileSync(join(root, "v1", "category", "deep.md"), "replacement-role")
    loadAllPrompts(root, "v1")
    assert.equal(getCategoryPrompt("deep"), "replacement-role")
    assert.equal(getCategoryModelCalibration("deep", "gpt-6-astra"), "")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("prompt layers compose once in role and category contracts", async () => {
  const root = mkdtempSync(join(tmpdir(), "ocmm-prompt-contract-"))
  const variants = ["default", "gpt", "gpt-6-3-astra", "claude", "codex", "planner"] as const
  const roles = ["orchestrator", "reviewer", "planner", "clarifier", "plan-critic"] as const
  const marker = (area: string, name: string) => `[fixture:${area}:${name}]`
  try {
    mkdirSync(join(root, "shared"), { recursive: true })
    writeFileSync(join(root, "shared", "execution-guidance.md"), marker("shared", "execution"))
    for (const workflow of WORKFLOWS) {
      for (const role of roles) {
        mkdirSync(join(root, workflow, "agents"), { recursive: true })
        writeFileSync(join(root, workflow, "agents", `${role}.md`), marker("agents", role))
      }
      mkdirSync(join(root, workflow, "deepwork"), { recursive: true })
      for (const variant of variants) {
        writeFileSync(join(root, workflow, "deepwork", `${variant}.md`), marker("deepwork", variant))
      }
      mkdirSync(join(root, workflow, "category"), { recursive: true })
      writeFileSync(join(root, workflow, "category", "deep.md"), marker("category", "deep"))

      loadAllPrompts(root, workflow)
      const model = workflow === "codex" ? "openai/codex-mini-latest" : "openai/gpt-6.3-astra"
      const configured = {
        ...defaultConfig(),
        workflow,
        agents: {
          orchestrator: { model },
          reviewer: { model },
          planner: { model },
          clarifier: { model },
          "plan-critic": { model },
        },
        categories: { deep: { model } },
      }
      const target: { agent: Record<string, unknown> } = { agent: {} }
      await createConfigHandler({
        getConfig: () => configured,
        skillsRoot: join(root, "skills"),
        routeRegistry: createEffectiveRouteRegistry(),
        getFastMode: () => false,
      })(target, undefined)

      for (const name of roles) {
        const prompt = String((target.agent[name] as Record<string, unknown>).prompt)
        const expected = [
          marker("agents", name),
          marker("shared", "execution"),
          ...(name === "planner" ? [marker("deepwork", "planner")] : []),
          marker("deepwork", workflow === "codex" ? "codex" : model.includes("6.3") ? "gpt-6-3-astra" : "default"),
          ...(model.includes("6.3") ? [marker("deepwork", "gpt-6-3-astra")] : []),
          ...(workflow === "codex" ? [marker("deepwork", "gpt")] : []),
        ]
        let previous = -1
        for (const layer of [...new Set(expected)]) {
          assert.equal(prompt.split(layer).length - 1, 1, `${workflow}/${name}/${layer}`)
          const index = prompt.indexOf(layer)
          assert.ok(index > previous, `${workflow}/${name}/${layer}: layer order`)
          previous = index
        }
      }

      const category = String((target.agent.deep as Record<string, unknown>).prompt)
      assert.equal(category.split(marker("category", "deep")).length - 1, 1)
      assert.equal(category.split(marker("shared", "execution")).length - 1, 1)
      assert.equal(category.split(marker("deepwork", workflow === "codex" ? "codex" : "gpt-6-3-astra")).length - 1, 1)

      const overridden = { agent: { planner: { prompt: marker("host", "override") } } }
      await createConfigHandler({
        getConfig: () => ({ ...defaultConfig(), workflow }),
        skillsRoot: join(root, "skills"),
        routeRegistry: createEffectiveRouteRegistry(),
        getFastMode: () => false,
      })(overridden, undefined)
      const overridePrompt = String((overridden.agent.planner as Record<string, unknown>).prompt)
      assert.ok(overridePrompt.includes(marker("host", "override")))
      assert.equal(overridePrompt.includes(marker("shared", "execution")), false)
    }
  } finally {
    loadAllPrompts(join(process.cwd(), "prompts"), "v1")
    rmSync(root, { recursive: true, force: true })
  }
})
