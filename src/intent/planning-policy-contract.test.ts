import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { defaultConfig } from "../config/schema.ts"
import { createConfigHandler } from "../hooks/config.ts"
import { loadAllPrompts } from "./prompt-loader.ts"

test("planning role composition orders and deduplicates synthetic model layers", async () => {
  const root = mkdtempSync(join(tmpdir(), "ocmm-planning-composition-"))
  const variants = ["default", "gpt", "gpt-6-3-astra", "claude", "grok", "deepseek", "gemini", "gemini-4", "glm", "codex", "planner", "kimi", "kimi-k3-1", "swe-2"]
  const roles = ["orchestrator", "reviewer", "planner", "clarifier", "plan-critic"]
  const marker = (area: string, name: string) => `[fixture:${area}:${name}]`
  try {
    const common = marker("shared", "execution")
    mkdirSync(join(root, "shared"))
    writeFileSync(join(root, "shared", "execution-guidance.md"), common)
    mkdirSync(join(root, "skills"))
    for (const workflow of ["v1", "codex"] as const) {
      for (const [area, names] of [["agents", roles], ["deepwork", variants]] as const) {
        mkdirSync(join(root, workflow, area), { recursive: true })
        for (const name of names) {
          writeFileSync(join(root, workflow, area, `${name}.md`), marker(area, name))
        }
      }
      mkdirSync(join(root, workflow, "category"), { recursive: true })
      writeFileSync(join(root, workflow, "category", "deep.md"), marker("category", "deep"))
      loadAllPrompts(root, workflow)

      for (const [model, selectedVariant, calibration] of [
        ["openai/gpt-5.5", "gpt", "gpt"],
        ["openai/gpt-6.3-astra", "gpt-6-3-astra", "gpt-6-3-astra"],
        ["openai/codex-mini-latest", "codex", "gpt"],
        ["anthropic/claude-sonnet-4-6", "default", "claude"],
        ["xai/grok-4", "default", "grok"],
        ["deepseek/deepseek-v4-pro", "default", "deepseek"],
        ["google/gemini-3-pro", "gemini", ""],
        ["google/gemini-4-argon", "gemini", "gemini-4"],
        ["zhipu/glm-5.1", "glm", ""],
        ["moonshot/kimi-k2.8", "default", "kimi"],
        ["moonshot/kimi-k3.1", "default", "kimi-k3-1"],
        ["devin/swe-2-high", "default", "swe-2"],
        ["provider-kimi-for-coding/unrelated", "default", ""],
      ]) {
        const configured = {
          ...defaultConfig(),
          workflow,
          agents: {
            orchestrator: { model },
            reviewer: { model },
            planner: { model, variants: { high: "high" as const } },
            clarifier: { model },
            "plan-critic": { model, variants: { low: "low" as const } },
          },
          categories: { deep: { model } },
        }
        const target: { agent: Record<string, unknown> } = { agent: {} }
        await createConfigHandler({ getConfig: () => configured, skillsRoot: join(root, "skills") })(target, undefined)
        assert.equal((target.agent.orchestrator as Record<string, unknown>).model, model)
        const modelBase = selectedVariant
        const category = target.agent.deep as Record<string, unknown>
        assert.equal(category.model, model)
        const categoryPrompt = String(category.prompt)
        const categoryRoleMarker = marker("category", "deep")
        const categoryLayers = [...new Set([
          modelBase,
          ...(workflow === "codex" ? ["codex"] : []),
          ...(calibration ? [calibration] : []),
        ])]
        assert.equal(categoryPrompt.split(categoryRoleMarker).length - 1, 1, `${workflow}/${model}/category/role once`)
        assert.equal(categoryPrompt.split(common).length - 1, 1)
        let previousCategoryLayer = categoryPrompt.indexOf(common)
        assert.ok(previousCategoryLayer > categoryPrompt.indexOf(categoryRoleMarker))
        for (const layer of categoryLayers) {
          const layerMarker = marker("deepwork", layer)
          assert.equal(categoryPrompt.split(layerMarker).length - 1, 1, `${workflow}/${model}/category/${layer}: once`)
          const index = categoryPrompt.indexOf(layerMarker)
          assert.ok(index > previousCategoryLayer, `${workflow}/${model}/category/${layer}: layer order`)
          previousCategoryLayer = index
        }
        for (const layer of variants.filter((variant) => !categoryLayers.includes(variant))) {
          assert.equal(categoryPrompt.includes(marker("deepwork", layer)), false, `${workflow}/${model}/category/${layer}: not selected`)
        }

        for (const name of ["orchestrator", "reviewer", "planner", "planner-high", "clarifier", "plan-critic", "plan-critic-low"]) {
          const role = name === "planner-high" ? "planner" : name === "plan-critic-low" ? "plan-critic" : name
          const entry = target.agent[name] as Record<string, unknown>
          const assembled = String(entry.prompt)
          const expectedLayers = [...new Set([
            ...(role === "planner" ? ["planner", modelBase] : [modelBase]),
            ...(workflow === "codex" ? ["codex"] : []),
            ...(calibration ? [calibration] : []),
          ])]
          const roleMarker = marker("agents", role)
          assert.equal(assembled.split(roleMarker).length - 1, 1, `${workflow}/${model}/${name}: role once`)
          assert.equal(assembled.split(common).length - 1, 1)
          let previous = assembled.indexOf(common)
          assert.ok(previous > assembled.indexOf(roleMarker))
          for (const layer of expectedLayers) {
            const layerMarker = marker("deepwork", layer)
            assert.equal(assembled.split(layerMarker).length - 1, 1, `${workflow}/${model}/${name}/${layer}: once`)
            const index = assembled.indexOf(layerMarker)
            assert.ok(index > previous, `${workflow}/${model}/${name}/${layer}: layer order`)
            previous = index
          }
          for (const layer of variants.filter((variant) => !expectedLayers.includes(variant))) {
            assert.equal(assembled.includes(marker("deepwork", layer)), false, `${workflow}/${model}/${name}/${layer}: not selected`)
          }
        }
      }
      const custom = marker("host", "override")
      const overridden = { agent: { planner: { prompt: custom }, deep: { prompt: custom } } }
      const handler = createConfigHandler({ getConfig: () => ({ ...defaultConfig(), workflow }), skillsRoot: join(root, "skills") })
      await handler(overridden, undefined)
      for (const { prompt } of [overridden.agent.planner, overridden.agent.deep]) {
        assert.ok(prompt.includes(custom), "explicit host prompt is preserved")
        assert.ok(!prompt.includes(common), "explicit host prompt bypasses the shared execution layer")
      }
    }
  } finally {
    loadAllPrompts(join(process.cwd(), "prompts"), "v1")
    rmSync(root, { recursive: true, force: true })
  }
})
