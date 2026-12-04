import assert from "node:assert/strict"
import { test } from "node:test"

import { BUILTIN_AGENTS } from "./agents.ts"
import { BUILTIN_CATEGORIES } from "./categories.ts"
import type { FallbackEntry } from "../shared/types.ts"

type BuiltinChain = {
  label: string
  fallbackChain: FallbackEntry[]
}

const LOCAL_PROVIDERS: Record<string, string[]> = {
  "claude-opus-5": ["anthropic"],
  "kimi-k3": ["kimi-for-coding", "moonshot"],
  "gpt-6.1-sol": ["openai", "github-copilot"],
  "gpt-6-luna": ["openai", "github-copilot"],
  "gpt-6-astra": ["openai", "github-copilot"],
}

const FOREIGN_PROVIDERS = ["vercel", "opencode", "moonshotai", "opencode-go"]

function builtinChains(): BuiltinChain[] {
  return [
    ...BUILTIN_AGENTS.map((agent) => ({
      label: `agent:${agent.name}`,
      fallbackChain: agent.requirement.fallbackChain,
    })),
    ...BUILTIN_CATEGORIES.map((category) => ({
      label: `category:${category.name}`,
      fallbackChain: category.requirement.fallbackChain,
    })),
  ]
}

function assertAdjacentReplacement(
  chains: BuiltinChain[],
  legacyModel: string,
  modernModelForChain: string | ((label: string) => string),
): void {
  for (const { label, fallbackChain } of chains) {
    for (const [index, legacy] of fallbackChain.entries()) {
      if (legacy.model !== legacyModel) continue
      const modernModel = typeof modernModelForChain === "string" ? modernModelForChain : modernModelForChain(label)
      const modern = fallbackChain[index - 1]
      assert.ok(modern, `${label} must place ${modernModel} before ${legacyModel}`)
      assert.equal(modern.model, modernModel, `${label} must place ${modernModel} immediately before ${legacyModel}`)
      assert.deepEqual(modern, { ...legacy, model: modernModel }, `${label} must retain ${legacyModel} tuning on ${modernModel}`)
    }
  }
}

test("built-in chains list each current model once and reference it only through local providers", () => {
  for (const { label, fallbackChain } of builtinChains()) {
    for (const model of Object.keys(LOCAL_PROVIDERS)) {
      assert.ok(
        fallbackChain.filter((entry) => entry.model === model).length <= 1,
        `${label} must not duplicate ${model}`,
      )
    }
    for (const entry of fallbackChain) {
      const localProviders = LOCAL_PROVIDERS[entry.model]
      if (localProviders) {
        assert.deepEqual(entry.providers, localProviders, `${label} must use local aliases for ${entry.model}`)
      }
      assert.ok(
        !entry.providers.some((provider) => FOREIGN_PROVIDERS.includes(provider)),
        `${label} must not introduce foreign upstream providers`,
      )
    }
  }
})

test("adjacent replacements inherit the tuning of the legacy fallback they replace", () => {
  const chains = builtinChains()

  assertAdjacentReplacement(chains, "claude-opus-4-7", "claude-opus-5")
  assertAdjacentReplacement(chains, "gpt-5.4-mini-fast", "gpt-6-luna")
  assertAdjacentReplacement(chains, "gpt-5.4-mini", "gpt-6-luna")

  for (const { label, fallbackChain } of chains.filter(({ label }) => label !== "agent:oracle")) {
    for (const [index, legacy] of fallbackChain.entries()) {
      if (legacy.model !== "gpt-5.5") continue
      const modern = fallbackChain[index - 1]
      assert.ok(
        modern && ["gpt-6-astra", "gpt-6.1-sol"].includes(modern.model),
        `${label} must place a GPT-6 lane entry immediately before gpt-5.5`,
      )
      assert.deepEqual(modern, { ...legacy, model: modern.model }, `${label} must retain gpt-5.5 tuning on ${modern.model}`)
    }
  }
})
