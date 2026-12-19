import assert from "node:assert/strict"
import { test } from "node:test"

import { supportsModelTemperature } from "./model-temperature-capability.ts"

test("explicit runtime capability takes precedence", () => {
  for (const value of [true, false]) {
    assert.equal(supportsModelTemperature({ providerID: "openai", modelID: "gpt-5.6", supportsTemperature: value }), value)
  }
})

test("normalizes reasoning suffixes before heuristic lookup", () => {
  for (const suffix of ["low", "high", "max"]) {
    assert.equal(supportsModelTemperature({ providerID: "openai", modelID: `gpt-4o:${suffix}` }), true)
  }
})

test("applies representative model heuristics", () => {
  const cases = [
    ["gpt-5.5", false],
    ["codex-mini-latest", false],
    ["claude-opus-4-7", false],
    ["gpt-4o", true],
    ["claude-sonnet-4-6", true],
  ] as const
  for (const [modelID, expected] of cases) {
    assert.equal(supportsModelTemperature({ providerID: "test", modelID }), expected, modelID)
  }
})
