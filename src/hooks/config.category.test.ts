import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"

import { createConfigHandler } from "./config.ts"
import { defaultConfig } from "../config/schema.ts"
import { createEffectiveRouteRegistry } from "../routing/route-registry.ts"
import { loadAllPrompts } from "../intent/prompt-loader.ts"

loadAllPrompts(join(process.cwd(), "prompts"), "v1")

test("registers configured categories and publishes their routes", async () => {
  const config = defaultConfig()
  config.categories = { ...config.categories, coding: { model: "openai/gpt-5.6-sol" } }
  const routeRegistry = createEffectiveRouteRegistry()
  const handler = createConfigHandler({ getConfig: () => config, routeRegistry, getFastMode: () => false })
  const target: { agent: Record<string, unknown> } = { agent: {} }
  await handler(target, undefined)
  assert.equal((target.agent.coding as Record<string, unknown>).model, "openai/gpt-5.6-sol")
  assert.equal(routeRegistry.snapshot().routes.get("coding")?.model, "openai/gpt-5.6-sol")
})

test("does not register opt-in cross-cutting category unless configured", async () => {
  const routeRegistry = createEffectiveRouteRegistry()
  const handler = createConfigHandler({ getConfig: () => defaultConfig(), routeRegistry, getFastMode: () => false })
  const target: { agent: Record<string, unknown> } = { agent: {} }
  await handler(target, undefined)
  assert.equal(target.agent["cross-cutting"], undefined)
})

test("category registration is idempotent across repeated config hooks", async () => {
  const config = defaultConfig()
  config.categories = { ...config.categories, research: { model: "openai/gpt-5.6-sol" } }
  const routeRegistry = createEffectiveRouteRegistry()
  const handler = createConfigHandler({ getConfig: () => config, routeRegistry, getFastMode: () => false })
  const target: { agent: Record<string, unknown> } = { agent: {} }
  await handler(target, undefined)
  const first = JSON.stringify(target)
  await handler(target, undefined)
  assert.equal(JSON.stringify(target), first)
})
