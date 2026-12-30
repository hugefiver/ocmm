import { test } from "node:test"
import assert from "node:assert/strict"

import {
  classifyModelFamily,
  isClaudeOpus5Model,
  isClaudeOpus47OrLaterModel,
  isCodexModel,
  isDeepSeekModel,
  isGemini4PromptModel,
  isGeminiModel,
  isGpt61OrLaterSolModel,
  isGpt63OrLaterAstraPromptModel,
  isGpt6AstraModel,
  isGpt6LunaModel,
  isGpt6SolModel,
  isKimiK31OrLaterPromptModel,
  isKimiPromptModel,
  isMiniModel,
  parseGptVersion,
  recognizeModelName,
  supportsNativeGptMaxReasoning,
} from "./model-family.ts"

test("recognizes common families and provider prefixes", () => {
  const cases = [
    ["openai/gpt-5.6", "gpt"],
    ["amazon-bedrock/us.openai.gpt-5.4", "gpt"],
    ["anthropic/claude-opus-4-7", "claude-opus-47-plus"],
    ["google/gemini-3.1-pro", "gemini"],
    ["codex-mini-latest", "codex"],
    ["kimi-k2.7", "kimi-k27"],
    ["kimi-k2.6", "kimi"],
    ["deepseek-v4-pro", "deepseek"],
    ["glm-5.1", "glm"],
    ["minimax-m3", "minimax"],
    ["unknown/model", "unknown"],
  ] as const
  for (const [modelID, family] of cases) assert.equal(classifyModelFamily({ modelID }), family, modelID)
})

test("parses GPT versions and native max boundary", () => {
  const cases = [
    ["gpt-5.5", [5, 5, 0], false],
    ["gpt-5.6", [5, 6, 0], true],
    ["gpt-6.1-sol", [6, 1, 0], true],
    ["openai/gpt-6.3-astra-fast", [6, 3, 0], true],
  ] as const
  for (const [modelID, version, supportsMax] of cases) {
    assert.deepEqual(parseGptVersion(modelID), version, modelID)
    assert.equal(supportsNativeGptMaxReasoning(modelID), supportsMax, modelID)
  }
})

test("selects GPT lanes and Astra prompt boundary", () => {
  for (const modelID of ["gpt-6-sol", "gpt-6-sol-fast"]) assert.equal(isGpt6SolModel(modelID), true)
  for (const modelID of ["gpt-6-luna", "gpt-6-luna-fast"]) assert.equal(isGpt6LunaModel(modelID), true)
  for (const modelID of ["gpt-6-astra", "gpt-7-astra"]) assert.equal(isGpt6AstraModel(modelID), true)
  for (const modelID of ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-7-astra"]) {
    assert.equal(isGpt63OrLaterAstraPromptModel(modelID), modelID !== "gpt-6.2-astra", modelID)
  }
  assert.equal(isGpt61OrLaterSolModel("gpt-6.1-sol"), true)
  assert.equal(isGpt61OrLaterSolModel("gpt-6.0-sol"), false)
})

test("Claude, Gemini, Kimi, and mini detectors respect version boundaries", () => {
  assert.equal(isClaudeOpus47OrLaterModel("claude-opus-4-7"), true)
  assert.equal(isClaudeOpus47OrLaterModel("claude-opus-4-6"), false)
  assert.equal(isClaudeOpus5Model("claude-opus-5.5"), true)
  assert.equal(isClaudeOpus5Model("claude-opus-4-8"), false)
  assert.equal(isGemini4PromptModel("gemini-4.1-pro"), true)
  assert.equal(isGemini4PromptModel("gemini-neon-latest"), true)
  assert.equal(isGemini4PromptModel("gemini-3.1-pro"), false)
  assert.equal(isGeminiModel("gemini-3-flash", "unknown"), true)
  assert.equal(isKimiPromptModel("moonshot/kimi-k3.1"), true)
  assert.equal(isKimiK31OrLaterPromptModel("kimi-k3.1"), true)
  assert.equal(isKimiK31OrLaterPromptModel("kimi-k2.8"), false)
  assert.equal(isMiniModel("gpt-5.4-mini"), true)
  assert.equal(isMiniModel("gpt-5.5"), false)
})

test("provider hints apply only when model identity is unknown", () => {
  assert.equal(isCodexModel("custom-model", "codex"), true)
  assert.equal(isCodexModel("gpt-5.6", "codex"), false)
  assert.equal(isDeepSeekModel("custom-model", "deepseek"), true)
  assert.equal(isDeepSeekModel("glm-5.3", "deepseek"), false)
  assert.equal(isGeminiModel("custom-model", "google"), true)
  assert.equal(isGeminiModel("gpt-6-sol", "google"), false)
})

test("recognition uses the first complete identifier and rejects lookalikes", () => {
  assert.equal(classifyModelFamily({ modelID: "gpt-5.5-claude-opus-5" }), "gpt")
  assert.equal(classifyModelFamily({ modelID: "prefix-gpt-5.6-codex-fast" }), "codex")
  assert.equal(classifyModelFamily({ modelID: "xkimi-k3" }), "unknown")
  assert.equal(classifyModelFamily({ modelID: "gpt-6.3-solar" }), "gpt")
  assert.deepEqual(parseGptVersion("gpt-5.5-gpt-6.1-sol"), [5, 5, 0])
  assert.equal(recognizeModelName("gpt-6.1-sol")?.lane, "sol")
})
