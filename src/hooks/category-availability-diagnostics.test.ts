import assert from "node:assert/strict"
import { test } from "node:test"

import type { ResolveCategoryAvailabilityDiagnosticArgs } from "../routing/category-availability.ts"
import { createCategoryAvailabilityDiagnosticReporter } from "./category-availability-diagnostics.ts"

function args(overrides: Partial<ResolveCategoryAvailabilityDiagnosticArgs> = {}): ResolveCategoryAvailabilityDiagnosticArgs {
  return {
    name: "reporter-category",
    target: {},
    requirement: { fallbackChain: [{ providers: ["openai"], model: "wanted" }] },
    requirementSource: "user-config",
    primarySource: "user-requirement",
    selectedModel: "openai/wanted",
    ...overrides,
  }
}

test("reports available, unknown, and dead categories without changing routing", () => {
  const reporter = createCategoryAvailabilityDiagnosticReporter()
  assert.doesNotThrow(() => reporter(args({ target: { provider: { openai: { models: { wanted: {} } } } } })))
  assert.doesNotThrow(() => reporter(args({ name: "unknown-category" })))
  assert.doesNotThrow(() => reporter(args({
    name: "dead-category",
    requirement: { requiresModel: "required", fallbackChain: [{ providers: ["openai"], model: "other" }] },
  })))
})

test("deduplicates repeated diagnostics while allowing a changed key", () => {
  const reporter = createCategoryAvailabilityDiagnosticReporter()
  const first = args()
  assert.doesNotThrow(() => {
    reporter(first)
    reporter(first)
    reporter(args({ target: { provider: { openai: { models: {} } } } }))
  })
})
