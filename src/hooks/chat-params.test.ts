import { test } from "node:test"
import assert from "node:assert/strict"

import { createChatParamsHandler } from "./chat-params.ts"
import { defaultConfig, OcmmConfigSchema } from "../config/schema.ts"
import { clearResolutions, recentResolutions } from "../routing/ledger.ts"
import { createEffectiveRouteRegistry, type EffectiveRouteRegistry } from "../routing/route-registry.ts"
import type { EffectiveModelRoute } from "../shared/types.ts"

function input(overrides: Partial<{ agentName: string; providerID: string; modelID: string; variant: string }> = {}) {
  const providerID = overrides.providerID ?? "openai"
  return {
    sessionID: "session-1",
    agent: { name: overrides.agentName ?? "builder" },
    model: { providerID, modelID: overrides.modelID ?? "gpt-5.5" },
    provider: { id: providerID },
    message: overrides.variant ? { variant: overrides.variant } : {},
  }
}

function publish(registry: EffectiveRouteRegistry, name: string, route: EffectiveModelRoute): void {
  const generation = registry.beginBuild()
  assert.equal(registry.publish(generation, new Map([[name, route]])), true)
}

test("applies the review floor and records one observable resolution", async () => {
  clearResolutions()
  const handler = createChatParamsHandler({ getConfig: defaultConfig, routeRegistry: createEffectiveRouteRegistry() })
  const output: { options: Record<string, unknown> } = { options: {} }
  await handler(input({ agentName: "reviewer", modelID: "gpt-5.5" }), output)
  assert.equal(output.options.reasoningEffort, "xhigh")
  assert.equal(recentResolutions().at(-1)?.applied.variant, "xhigh")
})

test("uses an unpublished raw config and a published route as separate sources", async () => {
  const config = OcmmConfigSchema.parse({ agents: { builder: { model: "openai/gpt-5.4-mini", variant: "low" } } })
  const unpublished = createChatParamsHandler({ getConfig: () => config, routeRegistry: createEffectiveRouteRegistry() })
  const rawOutput: { options: Record<string, unknown> } = { options: {} }
  await unpublished(input({ modelID: "gpt-5.4-mini" }), rawOutput)
  assert.equal(rawOutput.options.reasoningEffort, "low")
  assert.equal(recentResolutions().at(-1)?.source, "user-config")

  const registry = createEffectiveRouteRegistry()
  publish(registry, "builder", {
    model: "openai/gpt-5.4-mini",
    requirement: { fallbackChain: [{ providers: ["openai"], model: "gpt-5.4-mini", variant: "high" }] },
    requirementSource: "agent-default",
    primarySource: "builtin-requirement",
    fastPath: { kind: "off" },
  })
  const routed = createChatParamsHandler({ getConfig: () => config, routeRegistry: registry })
  const routedOutput: { options: Record<string, unknown> } = { options: {} }
  await routed(input({ modelID: "gpt-5.4-mini" }), routedOutput)
  assert.equal(routedOutput.options.reasoningEffort, "high")
  assert.equal(recentResolutions().at(-1)?.source, "agent-default")
})

test("normalizes native max, GPT-6 minima, and review floors in one pipeline", async () => {
  const cases = [
    { modelID: "gpt-5.5", variant: "max", expected: "xhigh" },
    { modelID: "gpt-6.1-sol", variant: "minimal", expected: "low" },
    { agentName: "reviewer", modelID: "gpt-6.1-sol", variant: "low", expected: "xhigh" },
  ] as const
  for (const item of cases) {
    const handler = createChatParamsHandler({ getConfig: defaultConfig, routeRegistry: createEffectiveRouteRegistry() })
    const output: { options: Record<string, unknown> } = { options: {} }
    await handler(input(item), output)
    assert.equal(output.options.reasoningEffort, item.expected, item.modelID)
  }
})

test("keeps explicit reasoning and protects Claude thinking budgets", async () => {
  const handler = createChatParamsHandler({ getConfig: defaultConfig, routeRegistry: createEffectiveRouteRegistry() })
  const output: { options: Record<string, unknown> } = { options: {} }
  await handler(input({ agentName: "reviewer", providerID: "anthropic", modelID: "claude-opus-4-7" }), output)
  assert.deepEqual(output.options.thinking, { type: "enabled", budgetTokens: 24576 })
  assert.equal(output.options.reasoningEffort, undefined)
})

test("removes temperature for unsupported models and preserves it for GPT-4o", async () => {
  const unsupportedConfig = OcmmConfigSchema.parse({ agents: { builder: { model: "openai/gpt-5.5", temperature: 0.2 } } })
  const unsupportedHandler = createChatParamsHandler({ getConfig: () => unsupportedConfig, routeRegistry: createEffectiveRouteRegistry() })
  const unsupported: { options: Record<string, unknown>; temperature?: number } = { options: {}, temperature: 0.2 }
  await unsupportedHandler(input({ modelID: "gpt-5.5" }), unsupported)
  assert.equal(unsupported.temperature, undefined)

  const supportedConfig = OcmmConfigSchema.parse({ agents: { builder: { model: "openai/gpt-4o", temperature: 0.3 } } })
  const supportedHandler = createChatParamsHandler({ getConfig: () => supportedConfig, routeRegistry: createEffectiveRouteRegistry() })
  const supported: { options: Record<string, unknown>; temperature?: number } = { options: {}, temperature: 0.3 }
  await supportedHandler(input({ modelID: "gpt-4o" }), supported)
  assert.equal(supported.temperature, 0.3)
})

test("applies fast option rules after route translation", async () => {
  const registry = createEffectiveRouteRegistry()
  publish(registry, "builder", {
    model: "openai/gpt-5.5",
    requirement: { fallbackChain: [{ providers: ["openai"], model: "gpt-5.5", variant: "high" }] },
    requirementSource: "agent-default",
    primarySource: "builtin-requirement",
    fastPath: {
      kind: "options",
      defaultRules: false,
      rules: [{ match: { model: "gpt-5.5" }, options: { topP: 0.4 } }],
    },
  })
  const handler = createChatParamsHandler({ getConfig: defaultConfig, routeRegistry: registry })
  const output: { options: Record<string, unknown>; topP?: number } = { options: {} }
  await handler(input({ modelID: "gpt-5.5" }), output)
  assert.equal(output.options.topP, 0.4)
})
