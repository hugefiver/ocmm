import assert from "node:assert/strict"
import { test } from "node:test"

import type { EffectiveModelRoute } from "../shared/types.ts"
import { createEffectiveRouteRegistry } from "./route-registry.ts"

const route = (model: string): EffectiveModelRoute => ({
  model,
  requirement: { fallbackChain: [] },
  requirementSource: "agent-default",
  primarySource: "builtin-requirement",
  fastPath: { kind: "off" },
})

test("snapshots change only on a successful current-generation publication", () => {
  const registry = createEffectiveRouteRegistry()
  const initialSnapshot = registry.snapshot()

  assert.equal(initialSnapshot.published, false)
  assert.equal(initialSnapshot.snapshotId, 0)
  assert.deepEqual([...initialSnapshot.routes], [])
  assert.equal(registry.snapshot(), initialSnapshot)
  assert.equal(registry.isCurrentSnapshot(0), true)

  const generation1 = registry.beginBuild()
  const generation2 = registry.beginBuild()
  assert.equal(registry.publish(generation1, new Map([
    ["builder", route("openai/gpt-5.6")],
  ])), false)
  assert.equal(registry.snapshot(), initialSnapshot)
  assert.equal(registry.isCurrentSnapshot(0), true)

  assert.equal(registry.publish(generation2, new Map([
    ["builder", route("openai/gpt-5.6")],
  ])), true)
  const firstSnapshot = registry.snapshot()
  assert.notEqual(firstSnapshot, initialSnapshot)
  assert.equal(firstSnapshot.published, true)
  assert.equal(firstSnapshot.snapshotId, 1)
  assert.deepEqual([...firstSnapshot.routes.keys()], ["builder"])
  assert.equal(registry.isCurrentSnapshot(0), false)
  assert.equal(registry.isCurrentSnapshot(1), true)

  const staleGeneration = registry.beginBuild()
  const nextGeneration = registry.beginBuild()
  assert.equal(registry.publish(nextGeneration, new Map([
    ["reviewer", route("openai/gpt-5.6-terra")],
    ["planner", route("openai/gpt-5.6")],
  ])), true)
  const secondSnapshot = registry.snapshot()
  assert.notEqual(secondSnapshot, firstSnapshot)
  assert.equal(secondSnapshot.snapshotId, 2)
  assert.deepEqual([...secondSnapshot.routes.keys()], ["reviewer", "planner"])
  assert.equal(secondSnapshot.routes.has("builder"), false)
  assert.equal(registry.isCurrentSnapshot(1), false)
  assert.equal(registry.isCurrentSnapshot(2), true)

  assert.equal(registry.publish(staleGeneration, new Map([
    ["builder", route("openai/gpt-5.6")],
  ])), false)
  assert.equal(registry.snapshot(), secondSnapshot)
})

test("publishing copies the input map", () => {
  const registry = createEffectiveRouteRegistry()
  const routes = new Map([["builder", route("openai/gpt-5.6")]])

  assert.equal(registry.publish(registry.beginBuild(), routes), true)
  routes.clear()
  routes.set("reviewer", route("openai/gpt-5.6-terra"))

  assert.deepEqual([...registry.snapshot().routes.keys()], ["builder"])
})
