import { test } from "node:test"
import assert from "node:assert/strict"

import { createRuntimeFallbackEventHandler } from "./event-handler.ts"
import { createEffectiveRouteRegistry } from "../routing/route-registry.ts"
import type { OcmmClient } from "./dispatcher.ts"
import { createIdleContinuationState } from "./idle-state.ts"
import {
  FakeScheduler,
  deferred,
  flush,
  makeDedicatedHandler,
  makeHandlerConfig,
  makeCreatedEvent,
  makeErrorEvent,
  makeIdleEvent,
  modelFor,
  dispatchedModels,
  publishRouteSnapshot,
  standardHandlerChain,
  unfinishedTodoMessages,
  type PromptCall,
} from "./event-handler-test-fixtures.ts"

test("real event handler: failed same-model and switch dispatches stop without retry loops", async () => {
  const scenarios: Array<{
    label: string
    chain: Array<{ providers: string[]; model: string }>
    runtimeFallback: Record<string, unknown>
    expected: string
  }> = [
    { label: "same-model", chain: [{ providers: ["provider-a"], model: "only" }], runtimeFallback: {}, expected: "provider-a/only" },
    {
      label: "switch",
      chain: standardHandlerChain(),
      runtimeFallback: { subagent429: { maxRetries: 0 } },
      expected: "provider-b/fallback-a",
    },
  ]
  for (const scenario of scenarios) {
    const prompt = deferred<unknown>()
    const { handler, scheduler, mock } = makeDedicatedHandler({
      chain: scenario.chain,
      runtimeFallback: scenario.runtimeFallback,
      promptResults: [prompt.promise],
    })
    await handler(makeCreatedEvent("rejected-dispatch", { parentID: "root" }))
    await handler(makeErrorEvent("rejected-dispatch", { status: 429 }, { agent: "worker", model: modelFor(scenario.chain[0].model) }))
    await handler(makeIdleEvent("rejected-dispatch"))
    await scheduler.run(0)
    await flush()
    prompt.reject(new Error("dispatch rejected"))
    await flush()
    assert.equal(scheduler.tasks.length, 1, scenario.label)
    assert.deepEqual(dispatchedModels(mock.calls), [scenario.expected], scenario.label)
  }
})

test("real event handler: idle continuation is suppressed only while dedicated work is waiting, active, or queued", async () => {
  const idleState = () => {
    const state = createIdleContinuationState()
    state.globalEnabled = true
    return state
  }

  const waiting = makeDedicatedHandler({ idleState: idleState(), phases: { messagesResults: [Promise.resolve(unfinishedTodoMessages)] } })
  await waiting.handler(makeCreatedEvent("idle-waiting", { parentID: "root" }))
  await waiting.handler(makeErrorEvent("idle-waiting", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await waiting.handler(makeIdleEvent("idle-waiting"))
  assert.equal(waiting.mock.calls.length, 0, "a pending dedicated retry suppresses continuation")
  await waiting.handler({ event: { type: "session.deleted", properties: { sessionID: "idle-waiting" } } })

  const activePrompt = deferred<unknown>()
  const active = makeDedicatedHandler({ idleState: idleState(), promptResults: [activePrompt.promise] })
  await active.handler(makeCreatedEvent("idle-active", { parentID: "root" }))
  await active.handler(makeErrorEvent("idle-active", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await active.handler(makeIdleEvent("idle-active"))
  await active.scheduler.run(0)
  await flush()
  active.mock.setMessages(unfinishedTodoMessages)
  await active.handler(makeIdleEvent("idle-active"))
  assert.equal(active.mock.calls.length, 1, "an active dedicated dispatch suppresses continuation")
  activePrompt.resolve(undefined)
  await flush()
  await active.handler(makeIdleEvent("idle-active"))
  assert.equal(active.mock.calls.length, 2, "a completed retry restores the original continuation")
  assert.equal(active.mock.calls[1]?.body.modelID, undefined)

  const queuedPrompt = deferred<unknown>()
  const queued = makeDedicatedHandler({ idleState: idleState(), promptResults: [queuedPrompt.promise] })
  await queued.handler(makeCreatedEvent("idle-queued", { parentID: "root" }))
  await queued.handler(makeErrorEvent("idle-queued", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await queued.handler(makeIdleEvent("idle-queued"))
  await queued.scheduler.run(0)
  await flush()
  queued.mock.setMessages(unfinishedTodoMessages)
  await queued.handler(makeErrorEvent("idle-queued", { status: 429 }, { agent: "worker" }))
  await queued.handler(makeIdleEvent("idle-queued"))
  assert.equal(queued.mock.calls.length, 1, "a queued dedicated outcome suppresses continuation")
  queuedPrompt.resolve(undefined)
  await flush()
  await queued.handler({ event: { type: "session.deleted", properties: { sessionID: "idle-queued" } } })

  const generic = makeDedicatedHandler({ idleState: idleState() })
  await generic.handler(makeCreatedEvent("idle-generic", { parentID: "root" }))
  await generic.handler(makeErrorEvent("idle-generic", { status: 503 }, { agent: "worker", model: modelFor("primary") }))
  generic.mock.setMessages(unfinishedTodoMessages)
  await generic.handler(makeIdleEvent("idle-generic"))
  assert.equal(generic.mock.calls.length, 2, "generic fallback keeps the original idle continuation")
  assert.equal(generic.mock.calls[1]?.body.modelID, undefined)
})

test("real event handler: non-retryable errors do not seed fallback state for a later model-less retry", async () => {
  const { handler, mock } = makeDedicatedHandler()

  await handler(makeErrorEvent("nonretryable-state", { status: 404 }, {
    agent: "worker",
    model: modelFor("fallback-a", "provider-b"),
  }))
  await handler(makeErrorEvent("nonretryable-state", { status: 503 }, { agent: "worker" }))

  assert.deepEqual(dispatchedModels(mock.calls), ["provider-b/fallback-a"])
})

test("real event handler: requirement-level variants carry through same-model retries, switches, and generic fallback", async () => {
  const chain = [
    { providers: ["provider-a"], model: "primary" },
    { providers: ["provider-b"], model: "fallback" },
  ]
  for (const scenario of [
    { label: "same-model retry", runtimeFallback: {}, eventModel: modelFor("primary") },
    { label: "switch", runtimeFallback: { subagent429: { maxRetries: 0 } }, eventModel: modelFor("primary") },
    { label: "model outside the chain", runtimeFallback: {}, eventModel: modelFor("outside-chain") },
  ] as const) {
    const { handler, scheduler, mock } = makeDedicatedHandler({ chain, runtimeFallback: scenario.runtimeFallback, requirementOptions: { variant: "high" } })
    await handler(makeCreatedEvent("requirement-variant", { parentID: "root" }))
    await handler(makeErrorEvent("requirement-variant", { status: 429 }, { agent: "worker", model: scenario.eventModel }))
    await handler(makeIdleEvent("requirement-variant"))
    await scheduler.run(0)
    await flush()
    assert.equal(mock.calls[0]?.body.variant, "high", scenario.label)
  }

  const generic = makeDedicatedHandler({ chain, requirementOptions: { variant: "high" } })
  await generic.handler(makeErrorEvent("requirement-variant-generic", { status: 503 }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(generic.mock.calls[0]?.body.variant, "high", "generic fallback")
})

test("real event handler: route invalidation clears dedicated tracking without a delete or recreate", async () => {
  const registry = createEffectiveRouteRegistry()
  publishRouteSnapshot(registry, "worker", "provider-a/primary", standardHandlerChain())
  const { handler, scheduler, mock } = makeDedicatedHandler({ routeRegistry: registry })

  await handler(makeCreatedEvent("route-invalidated", { parentID: "root" }))
  await handler(makeErrorEvent("route-invalidated", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  publishRouteSnapshot(registry, "worker", "provider-a/primary", standardHandlerChain())
  await handler(makeIdleEvent("route-invalidated"))
  assert.equal(scheduler.tasks[0]?.cancelled, true)
  await scheduler.run(0)
  assert.deepEqual(dispatchedModels(mock.calls), [])

  await handler(makeErrorEvent("route-invalidated", { status: 503 }, { agent: "worker", model: modelFor("primary") }))
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-b/fallback-a"])
})

test("real event handler: delete/recreate cancels a generic handoff in abort without blocking the replacement lifecycle", async () => {
  const dedicatedPrompt = deferred<unknown>()
  const genericAbort = deferred<unknown>()
  const calls: PromptCall[] = []
  let abortCalls = 0
  const client: OcmmClient = {
    session: {
      async abort() {
        abortCalls++
        return genericAbort.promise
      },
      async messages() {
        return { messages: [{ role: "user", parts: [{ type: "text", text: "retry" }] }] }
      },
      async prompt(args: { path: { id: string }; body: Record<string, unknown> }) {
        calls.push({ sessionID: args.path.id, body: args.body })
        if (calls.length === 1) return dedicatedPrompt.promise
        return undefined
      },
    },
  }
  const scheduler = new FakeScheduler()
  const cfg = makeHandlerConfig(standardHandlerChain(), { subagent429: { maxRetries: 0 } })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client, scheduler, clock: () => 1_000 })

  await handler(makeCreatedEvent("started-handoff", { parentID: "root" }))
  await handler(makeErrorEvent("started-handoff", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeIdleEvent("started-handoff"))
  await scheduler.run(0)
  await flush()
  await handler(makeErrorEvent("started-handoff", { status: 503 }, { agent: "worker" }))
  dedicatedPrompt.resolve(undefined)
  await flush()
  assert.equal(abortCalls, 1, "generic handoff has started and is blocked in abort")

  await handler({ event: { type: "session.deleted", properties: { sessionID: "started-handoff" } } })
  await handler(makeCreatedEvent("started-handoff", { parentID: "new-root" }))
  await handler(makeErrorEvent("started-handoff", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeIdleEvent("started-handoff"))
  await scheduler.run(1)
  await flush()
  await flush()
  assert.deepEqual(dispatchedModels(calls), ["provider-b/fallback-a", "provider-b/fallback-a"])

  genericAbort.resolve(undefined)
  await flush()
  await flush()
  assert.deepEqual(dispatchedModels(calls), ["provider-b/fallback-a", "provider-b/fallback-a"])
})

test("real event handler: deleting one child does not cancel another child's pending retry gate", async () => {
  const { handler, scheduler, mock } = makeDedicatedHandler()

  await handler(makeCreatedEvent("child-a", { parentID: "root" }))
  await handler(makeCreatedEvent("child-b", { parentID: "root" }))
  await handler(makeErrorEvent("child-a", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeErrorEvent("child-b", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(scheduler.tasks.length, 2)

  await handler({ event: { type: "session.deleted", properties: { sessionID: "child-a" } } })
  assert.equal(scheduler.tasks[0]?.cancelled, true)
  assert.equal(scheduler.tasks[1]?.cancelled, false)
  await handler(makeIdleEvent("child-b"))
  await scheduler.run(1)
  await flush()
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/primary"])
})

test("real event handler: single pre-resolution success idle clears dedicated tracking before a later 429", async () => {
  const retryPrompt = deferred<unknown>()
  const { handler, scheduler, mock } = makeDedicatedHandler({ promptResults: [retryPrompt.promise] })

  await handler(makeCreatedEvent("single-pre-resolution-idle", { parentID: "root" }))
  await handler(makeErrorEvent("single-pre-resolution-idle", { status: 429 }, {
    agent: "worker",
    model: modelFor("primary"),
  }))
  await handler(makeIdleEvent("single-pre-resolution-idle"))
  await scheduler.run(0)
  await flush()
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/primary"])

  await handler(makeIdleEvent("single-pre-resolution-idle"))
  const schedulerTaskCount = scheduler.tasks.length
  retryPrompt.resolve(undefined)
  await flush()

  await handler(makeErrorEvent("single-pre-resolution-idle", { status: 429 }, {
    agent: "worker",
    model: modelFor("primary"),
  }))
  assert.equal(scheduler.tasks.length, schedulerTaskCount, "the later 429 must not create a dedicated retry gate")
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/primary", "provider-b/fallback-a"])
  assert.equal(mock.aborts, 1, "the later 429 uses generic fallback's default abort")
})

test("real event handler: replacement generic error is not swallowed by a stale in-flight lock from the old generation", async () => {
  const stalePrompt = deferred<unknown>()
  const { handler, scheduler, mock } = makeDedicatedHandler({ promptResults: [stalePrompt.promise] })

  // The old child session has a dedicated 429 dispatch blocked in prompt,
  // holding the global inFlight lock on this sessionID.
  await handler(makeCreatedEvent("replaced-child", { parentID: "old-root" }))
  await handler(makeErrorEvent("replaced-child", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeIdleEvent("replaced-child"))
  await scheduler.run(0)
  await flush()
  assert.equal(mock.calls.length, 1, "old dedicated dispatch started")
  assert.equal(mock.calls[0]?.body.modelID, "primary")

  // Fire-and-forget so the stale in-flight lock is still held when the
  // replacement error arrives.
  void handler({ event: { type: "session.deleted", properties: { sessionID: "replaced-child" } } })
  void handler(makeCreatedEvent("replaced-child", { parentID: "new-root" }))
  const replacement = handler(makeErrorEvent("replaced-child", { status: 503 }, {
    agent: "worker",
    model: modelFor("primary"),
  }))

  await replacement
  await flush()

  assert.deepEqual(
    dispatchedModels(mock.calls),
    ["provider-a/primary", "provider-b/fallback-a"],
    "replacement generic fallback must run after the stale dispatch settles",
  )
})
