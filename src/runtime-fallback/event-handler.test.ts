import assert from "node:assert/strict"
import { test } from "node:test"
import { createRuntimeFallbackEventHandler } from "./event-handler.ts"
import { createIdleContinuationState } from "./idle-state.ts"
import { createEffectiveRouteRegistry } from "../routing/route-registry.ts"
import { createFallbackState, commitFallback, markModelFailed, modelKey, peekNextFallback } from "./fallback-state.ts"
import {
  completedTodos,
  flush,
  makeControlledClient,
  makeErrorEvent,
  makeHandlerConfig,
  makeIdleEvent,
  makeStatusEvent,
  publishRouteSnapshot,
  standardHandlerChain,
  unfinishedTodos,
} from "./event-handler.test-helpers.ts"

test("fallback state advances only after commit and respects budget and cooldown", () => {
  const chain = standardHandlerChain()
  const state = createFallbackState(modelKey("provider-a", "primary"), 1)
  const requirement = { fallbackChain: chain }
  const first = peekNextFallback(state, requirement, "provider-a/primary", 1, 60, 1000)
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(state.attempts, 0)
  commitFallback(state, first.entry, first.index)
  assert.equal(state.activeModel, "provider-b/fallback-a")
  assert.equal(peekNextFallback(state, requirement, "provider-b/fallback-a", 1, 60).ok, false)

  const second = peekNextFallback(state, requirement, "provider-b/fallback-a", 3, 60, 1000)
  assert.equal(second.ok, true)
  if (!second.ok) return
  markModelFailed(state, "provider-c/fallback-b", 1000)
  assert.equal(peekNextFallback(state, requirement, "provider-b/fallback-a", 3, 60, 1_001).ok, false)
})

test("session.error dispatches the next fallback model and does not commit a failed prompt", async () => {
  const client = makeControlledClient()
  const config = makeHandlerConfig(standardHandlerChain())
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => config, client: client.client })

  await handler(makeErrorEvent("session-fallback", { status: 503, message: "service unavailable" }, {
    agent: "worker", model: { providerID: "provider-a", modelID: "primary" },
  }))
  assert.deepEqual(client.calls.map((call) => `${call.body.providerID}/${call.body.modelID}`), ["provider-b/fallback-a"])

  client.failNextPrompt()
  await handler(makeErrorEvent("session-fallback-failure", { status: 503, message: "service unavailable" }, {
    agent: "worker", model: { providerID: "provider-a", modelID: "primary" },
  }))
  await handler(makeErrorEvent("session-fallback-failure", { status: 503, message: "service unavailable" }, {
    agent: "worker", model: { providerID: "provider-a", modelID: "primary" },
  }))
  const failedDispatches = client.calls
    .filter((call) => call.sessionID === "session-fallback-failure")
    .map((call) => `${call.body.providerID}/${call.body.modelID}`)
  assert.deepEqual(failedDispatches, ["provider-b/fallback-a", "provider-b/fallback-a"])
})

test("session.status retry deduplicates the same attempt but accepts a later attempt", async () => {
  const client = makeControlledClient()
  const config = makeHandlerConfig(standardHandlerChain())
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => config, client: client.client })
  const status = (attempt: number, providerID: string, modelID: string) => makeStatusEvent("status-session", {
    type: "retry", model: { providerID, modelID }, variant: "high", attempt, message: "retrying",
  }, { agent: "worker" })

  await handler(status(1, "provider-a", "primary"))
  await handler(status(1, "provider-a", "primary"))
  await handler(status(2, "provider-b", "fallback-a"))
  assert.deepEqual(client.calls.map((call) => `${call.body.providerID}/${call.body.modelID}`), [
    "provider-b/fallback-a", "provider-c/fallback-b",
  ])
})

test("idle continuation prompts once for unfinished todos and stops for completed or aborted sessions", async () => {
  const client = makeControlledClient()
  const idleState = createIdleContinuationState()
  idleState.globalEnabled = true
  const config = makeHandlerConfig(standardHandlerChain(), {}, {}, { enabled: true, maxContinuations: 2 })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => config, client: client.client, idleState })

  client.setMessages(unfinishedTodos)
  await handler(makeIdleEvent("idle-unfinished"))
  assert.equal(client.calls.filter((call) => call.sessionID === "idle-unfinished").length, 1)

  client.setMessages(completedTodos)
  await handler(makeIdleEvent("idle-complete"))
  assert.equal(client.calls.filter((call) => call.sessionID === "idle-complete").length, 0)

  await handler(makeErrorEvent("idle-aborted", { name: "AbortError", isAbort: true }))
  client.setMessages(unfinishedTodos)
  await handler(makeIdleEvent("idle-aborted"))
  assert.equal(client.calls.filter((call) => call.sessionID === "idle-aborted").length, 0)
})

test("a newly published route snapshot replaces an older pending target", async () => {
  const registry = createEffectiveRouteRegistry()
  const chainOne = standardHandlerChain()
  const chainTwo = [
    { providers: ["provider-a"], model: "primary", variant: "high" as const },
    { providers: ["provider-d"], model: "new-fallback", variant: "low" as const },
  ]
  publishRouteSnapshot(registry, "worker", "provider-a/primary", chainOne)
  const client = makeControlledClient()
  const config = makeHandlerConfig(chainOne)
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => config, client: client.client, routeRegistry: registry })

  await handler(makeErrorEvent("route-session", { status: 503, message: "service unavailable" }, {
    agent: "worker", model: { providerID: "provider-a", modelID: "primary" },
  }))
  publishRouteSnapshot(registry, "worker", "provider-a/primary", chainTwo)
  await handler(makeErrorEvent("route-session", { status: 503, message: "service unavailable" }, {
    agent: "worker", model: { providerID: "provider-a", modelID: "primary" },
  }))
  assert.equal(client.calls.at(-1)?.body.modelID, "new-fallback")
  await flush()
})
