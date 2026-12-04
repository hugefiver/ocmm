import { test } from "node:test"
import assert from "node:assert/strict"

import { createEffectiveRouteRegistry } from "../routing/route-registry.ts"
import {
  deferred,
  flush,
  makeDedicatedHandler,
  makeCreatedEvent,
  makeErrorEvent,
  makeIdleEvent,
  modelFor,
  dispatchedModels,
  publishRouteSnapshot,
  standardHandlerChain,
} from "./event-handler-test-fixtures.ts"

test("real event handler: parent lineage fields create child retries while a root 429 falls through to generic fallback", async () => {
  const { handler, scheduler, mock } = makeDedicatedHandler()

  await handler(makeCreatedEvent("child-parent-id", { parentID: "root" }))
  await handler(makeErrorEvent("child-parent-id", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeCreatedEvent("child-parent-session-id-lower", { parentSessionId: "root" }))
  await handler(makeErrorEvent("child-parent-session-id-lower", { status: 429 }, { agent: "worker", model: modelFor("primary") }))

  assert.equal(scheduler.tasks.length, 2)
  await handler(makeIdleEvent("child-parent-id"))
  await handler(makeIdleEvent("child-parent-session-id-lower"))
  await scheduler.run(0)
  await scheduler.run(1)
  await flush()
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/primary", "provider-a/primary"])
  assert.equal(mock.aborts, 0, "dedicated retries must not abort before dispatch")

  await handler(makeCreatedEvent("root"))
  await handler(makeErrorEvent("root", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(scheduler.tasks.length, 2, "a root session is not controller-tracked")
  assert.deepEqual(dispatchedModels(mock.calls).at(-1), "provider-b/fallback-a")
  assert.equal(mock.aborts, 1, "root fallback keeps generic abort behavior")
})

test("real event handler: long recovery hints probe with zero delay and then switch", async () => {
  const { handler, scheduler, mock } = makeDedicatedHandler({ runtimeFallback: { subagent429: { maxRetries: 2 } } })

  await handler(makeCreatedEvent("long-hint", { parentID: "root" }))
  for (let probe = 0; probe < 2; probe++) {
    await handler(makeErrorEvent("long-hint", { status: 429, retryAfterMs: 600_001 }, { agent: "worker" }))
    await handler(makeIdleEvent("long-hint"))
    await scheduler.run(probe)
    await flush()
  }
  assert.deepEqual(scheduler.tasks.slice(0, 2).map((task) => task.delayMs), [0, 0])
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/primary", "provider-a/primary"])

  await handler(makeErrorEvent("long-hint", { status: 429, retryAfterMs: 600_001 }, { agent: "worker" }))
  await handler(makeIdleEvent("long-hint"))
  assert.equal(scheduler.tasks[2]?.delayMs, 0)
  await scheduler.run(2)
  await flush()
  assert.deepEqual(dispatchedModels(mock.calls).at(-1), "provider-b/fallback-a")
})

test("real event handler: bounded recovery uses its complete delay and maxRetries zero switches behind the idle barrier", async () => {
  const bounded = makeDedicatedHandler()
  await bounded.handler(makeCreatedEvent("bounded", { parentID: "root" }))
  await bounded.handler(makeErrorEvent("bounded", { status: 429, retryAfterMs: 600_000 }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(bounded.scheduler.tasks[0]?.delayMs, 600_000)

  const switching = makeDedicatedHandler({ runtimeFallback: { subagent429: { maxRetries: 0 } } })
  await switching.handler(makeCreatedEvent("immediate-switch", { parentID: "root" }))
  await switching.handler(makeErrorEvent("immediate-switch", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(switching.scheduler.tasks[0]?.delayMs, 0)
  await switching.scheduler.run(0)
  await flush()
  assert.equal(switching.mock.calls.length, 0, "even a zero-delay switch waits for error-owned idle")
  await switching.handler(makeIdleEvent("immediate-switch"))
  await flush()
  assert.deepEqual(dispatchedModels(switching.mock.calls), ["provider-b/fallback-a"])
})

test("real event handler: a one-entry chain retries the same model, then stops without a generic candidate", async () => {
  const { handler, scheduler, mock } = makeDedicatedHandler({
    chain: [{ providers: ["provider-a"], model: "only" }],
    runtimeFallback: { subagent429: { maxRetries: 1 } },
  })

  await handler(makeCreatedEvent("one-entry", { parentID: "root" }))
  await handler(makeErrorEvent("one-entry", { status: 429 }, { agent: "worker", model: modelFor("only") }))
  await handler(makeIdleEvent("one-entry"))
  await scheduler.run(0)
  await flush()
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/only"])

  await handler(makeErrorEvent("one-entry", { status: 429 }, { agent: "worker" }))
  await handler(makeIdleEvent("one-entry"))
  assert.equal(scheduler.tasks.length, 1)
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/only"])
})

test("real event handler: only switches consume generic attempts while switched models keep a dedicated budget", async () => {
  const { handler, scheduler, mock } = makeDedicatedHandler({
    runtimeFallback: { maxAttempts: 1, subagent429: { maxRetries: 1 } },
  })

  await handler(makeCreatedEvent("fresh-budget", { parentID: "root" }))
  for (let gate = 0; gate < 3; gate++) {
    await handler(makeErrorEvent("fresh-budget", { status: 429 }, { agent: "worker", ...(gate === 0 ? { model: modelFor("primary") } : {}) }))
    await handler(makeIdleEvent("fresh-budget"))
    await scheduler.run(gate)
    await flush()
  }
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/primary", "provider-b/fallback-a", "provider-b/fallback-a"])

  // fallback-a's dedicated budget is exhausted, so the next 429 tries to
  // switch again; maxAttempts:1 was already consumed by the fallback-a switch.
  await handler(makeErrorEvent("fresh-budget", { status: 429 }, { agent: "worker" }))
  await handler(makeIdleEvent("fresh-budget"))
  await flush()
  assert.equal(scheduler.tasks.length, 3, "maxAttempts:1 must block the second switch gate")
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-a/primary", "provider-b/fallback-a", "provider-b/fallback-a"])
})

test("real event handler: a snapshot change while messages wait leaves the old switch unprompted", async () => {
  const registry = createEffectiveRouteRegistry()
  publishRouteSnapshot(registry, "worker", "provider-a/primary", standardHandlerChain())
  const messages = deferred<unknown>()
  const { handler, scheduler, mock } = makeDedicatedHandler({
    runtimeFallback: { subagent429: { maxRetries: 0 } },
    routeRegistry: registry,
    phases: { messagesResults: [messages.promise] },
  })

  await handler(makeCreatedEvent("stale-messages", { parentID: "root" }))
  await handler(makeErrorEvent("stale-messages", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeIdleEvent("stale-messages"))
  await scheduler.run(0)
  await flush()
  assert.equal(mock.messages, 1)
  publishRouteSnapshot(registry, "worker", "provider-a/primary", standardHandlerChain())
  messages.resolve({ messages: [{ role: "user", parts: [{ type: "text", text: "retry" }] }] })
  await flush()
  await flush()

  assert.deepEqual(dispatchedModels(mock.calls), [])
  assert.equal(mock.aborts, 0)
})

test("real event handler: a stale prepared switch neither commits nor accounts before the current route handles the next error", async () => {
  const registry = createEffectiveRouteRegistry()
  publishRouteSnapshot(registry, "worker", "provider-a/primary", standardHandlerChain())
  const firstPrompt = deferred<unknown>()
  const { handler, scheduler, mock } = makeDedicatedHandler({
    runtimeFallback: { subagent429: { maxRetries: 0 } },
    routeRegistry: registry,
    promptResults: [firstPrompt.promise],
  })

  await handler(makeCreatedEvent("stale-prepared", { parentID: "root" }))
  await handler(makeErrorEvent("stale-prepared", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeIdleEvent("stale-prepared"))
  await scheduler.run(0)
  await flush()
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-b/fallback-a"])

  publishRouteSnapshot(registry, "worker", "provider-a/primary", [
    { providers: ["provider-a"], model: "primary" },
    { providers: ["provider-d"], model: "current-fallback" },
  ])
  firstPrompt.resolve(undefined)
  await flush()
  await flush()

  await handler(makeErrorEvent("stale-prepared", { status: 503 }, { agent: "worker", model: modelFor("primary") }))
  await flush()
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-b/fallback-a", "provider-d/current-fallback"])
})

test("real event handler: model scope allows a same-provider switch while provider scope skips it", async () => {
  const chain = [
    { providers: ["provider-a"], model: "primary" },
    { providers: ["provider-a"], model: "same-provider" },
    { providers: ["provider-b"], model: "other-provider" },
  ]
  for (const scenario of [
    { label: "model scope", runtimeFallback: { subagent429: { maxRetries: 0 } }, expected: "provider-a/same-provider" },
    {
      label: "provider scope",
      runtimeFallback: { subagent429: { maxRetries: 0, providerScopes: { "provider-a": "provider" } } },
      expected: "provider-b/other-provider",
    },
  ] as const) {
    const { handler, scheduler, mock } = makeDedicatedHandler({ chain, runtimeFallback: scenario.runtimeFallback })
    await handler(makeCreatedEvent("scoped", { parentID: "root" }))
    await handler(makeErrorEvent("scoped", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
    await handler(makeIdleEvent("scoped"))
    await scheduler.run(0)
    await flush()
    assert.deepEqual(dispatchedModels(mock.calls), [scenario.expected], scenario.label)
  }
})

test("real event handler: a secondary provider retry stays on the actual provider and preserves entry metadata", async () => {
  const { handler, scheduler, mock } = makeDedicatedHandler({
    chain: [
      { providers: ["provider-a", "provider-secondary"], model: "shared-model", variant: "high" },
      { providers: ["provider-b"], model: "fallback" },
    ],
  })

  await handler(makeCreatedEvent("secondary-provider", { parentID: "root" }))
  await handler(makeErrorEvent("secondary-provider", { status: 429 }, {
    agent: "worker",
    model: modelFor("shared-model", "provider-secondary"),
  }))
  await handler(makeIdleEvent("secondary-provider"))
  await scheduler.run(0)
  await flush()

  assert.deepEqual(dispatchedModels(mock.calls), ["provider-secondary/shared-model"])
  assert.equal(mock.calls[0]?.body.variant, "high")
  assert.equal(mock.aborts, 0)
})

for (const settlement of ["resolve", "reject"] as const) {
  test(`real event handler: an active 429 outcome after the first dispatch prompt ${settlement}s commits the switch once and continues on the active target`, async () => {
    const firstPrompt = deferred<unknown>()
    const { handler, scheduler, mock } = makeDedicatedHandler({
      runtimeFallback: { subagent429: { maxRetries: 0 } },
      promptResults: [firstPrompt.promise],
    })

    await handler(makeCreatedEvent("queued-429", { parentID: "root" }))
    await handler(makeErrorEvent("queued-429", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
    await handler(makeIdleEvent("queued-429"))
    await scheduler.run(0)
    await flush()
    await handler(makeErrorEvent("queued-429", { status: 429 }, { agent: "worker" }))
    await handler(makeIdleEvent("queued-429"))
    if (settlement === "resolve") firstPrompt.resolve(undefined)
    else firstPrompt.reject(new Error("first dispatch failed"))
    await flush()

    assert.equal(scheduler.tasks.length, 2, "the queued outcome produces exactly one next gate")
    await scheduler.run(1)
    await flush()
    assert.deepEqual(dispatchedModels(mock.calls), ["provider-b/fallback-a", "provider-c/fallback-b"])
    assert.equal(mock.aborts, 0)
  })

  test(`real event handler: an active non-429 outcome after the first dispatch prompt ${settlement}s hands off generic fallback exactly once`, async () => {
    const firstPrompt = deferred<unknown>()
    const { handler, scheduler, mock } = makeDedicatedHandler({
      runtimeFallback: { subagent429: { maxRetries: 0 } },
      promptResults: [firstPrompt.promise],
    })

    await handler(makeCreatedEvent("queued-other", { parentID: "root" }))
    await handler(makeErrorEvent("queued-other", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
    await handler(makeIdleEvent("queued-other"))
    await scheduler.run(0)
    await flush()
    await handler(makeErrorEvent("queued-other", { status: 503 }, { agent: "worker" }))
    if (settlement === "resolve") firstPrompt.resolve(undefined)
    else firstPrompt.reject(new Error("first dispatch failed"))
    await flush()
    await flush()

    assert.deepEqual(dispatchedModels(mock.calls), ["provider-b/fallback-a", "provider-c/fallback-b"])
    assert.equal(mock.aborts, 1, "the deferred generic handoff keeps default abort behavior")
  })
}

test("real event handler: the first active provider outcome wins whether it is 429 or another error", async () => {
  const otherFirstPrompt = deferred<unknown>()
  const otherFirst = makeDedicatedHandler({
    runtimeFallback: { subagent429: { maxRetries: 0 } },
    promptResults: [otherFirstPrompt.promise],
  })
  await otherFirst.handler(makeCreatedEvent("other-first", { parentID: "root" }))
  await otherFirst.handler(makeErrorEvent("other-first", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await otherFirst.handler(makeIdleEvent("other-first"))
  await otherFirst.scheduler.run(0)
  await flush()
  await otherFirst.handler(makeErrorEvent("other-first", { status: 503 }, { agent: "worker" }))
  await otherFirst.handler(makeErrorEvent("other-first", { status: 429 }, { agent: "worker" }))
  otherFirstPrompt.resolve(undefined)
  await flush()
  await flush()
  assert.deepEqual(dispatchedModels(otherFirst.mock.calls), ["provider-b/fallback-a", "provider-c/fallback-b"])
  assert.equal(otherFirst.mock.aborts, 1)

  const rateFirstPrompt = deferred<unknown>()
  const rateFirst = makeDedicatedHandler({
    runtimeFallback: { subagent429: { maxRetries: 0 } },
    promptResults: [rateFirstPrompt.promise],
  })
  await rateFirst.handler(makeCreatedEvent("rate-first", { parentID: "root" }))
  await rateFirst.handler(makeErrorEvent("rate-first", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await rateFirst.handler(makeIdleEvent("rate-first"))
  await rateFirst.scheduler.run(0)
  await flush()
  await rateFirst.handler(makeErrorEvent("rate-first", { status: 429 }, { agent: "worker" }))
  await rateFirst.handler(makeErrorEvent("rate-first", { status: 503 }, { agent: "worker" }))
  await rateFirst.handler(makeIdleEvent("rate-first"))
  rateFirstPrompt.resolve(undefined)
  await flush()
  await rateFirst.scheduler.run(1)
  await flush()
  assert.deepEqual(dispatchedModels(rateFirst.mock.calls), ["provider-b/fallback-a", "provider-c/fallback-b"])
  assert.equal(rateFirst.mock.aborts, 0)
})

test("real event handler: non-429 during a waiting gate falls back immediately and delete/recreate prevents a stale handoff", async () => {
  const waiting = makeDedicatedHandler()
  await waiting.handler(makeCreatedEvent("waiting-other", { parentID: "root" }))
  await waiting.handler(makeErrorEvent("waiting-other", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await waiting.handler(makeErrorEvent("waiting-other", { status: 503 }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(waiting.scheduler.tasks[0]?.cancelled, true)
  assert.deepEqual(dispatchedModels(waiting.mock.calls), ["provider-b/fallback-a"])
  assert.equal(waiting.mock.aborts, 1)

  const stalePrompt = deferred<unknown>()
  const stale = makeDedicatedHandler({
    runtimeFallback: { subagent429: { maxRetries: 0 } },
    promptResults: [stalePrompt.promise],
  })
  await stale.handler(makeCreatedEvent("stale-handoff", { parentID: "root" }))
  await stale.handler(makeErrorEvent("stale-handoff", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  await stale.handler(makeIdleEvent("stale-handoff"))
  await stale.scheduler.run(0)
  await flush()
  await stale.handler(makeErrorEvent("stale-handoff", { status: 503 }, { agent: "worker" }))
  await stale.handler({ event: { type: "session.deleted", properties: { sessionID: "stale-handoff" } } })
  await stale.handler(makeCreatedEvent("stale-handoff", { parentID: "new-root" }))
  stalePrompt.resolve(undefined)
  await flush()
  await flush()
  assert.deepEqual(dispatchedModels(stale.mock.calls), ["provider-b/fallback-a"])
})

test("real event handler: a child non-429 error consumes dedicated tracking so a later 429 is generic", async () => {
  const { handler, scheduler, mock } = makeDedicatedHandler()
  await handler(makeCreatedEvent("non429-first", { parentID: "root" }))
  await handler(makeErrorEvent("non429-first", { status: 503 }, { agent: "worker", model: modelFor("primary") }))
  await handler(makeErrorEvent("non429-first", { status: 429 }, { agent: "worker", model: modelFor("fallback-a", "provider-b") }))
  assert.equal(scheduler.tasks.length, 0)
  assert.deepEqual(dispatchedModels(mock.calls), ["provider-b/fallback-a", "provider-c/fallback-b"])
})

test("real event handler: regex-only errors and disabled subagent 429 use generic fallback", async () => {
  const regexOnly = makeDedicatedHandler({ runtimeFallback: { retryOnStatusCodes: [], retryOnPatterns: ["custom transient"] } })
  await regexOnly.handler(makeErrorEvent("regex-only", { message: "custom transient condition" }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(regexOnly.scheduler.tasks.length, 0)
  assert.deepEqual(dispatchedModels(regexOnly.mock.calls), ["provider-b/fallback-a"])

  const disabled = makeDedicatedHandler({ runtimeFallback: { subagent429: { enabled: false } } })
  await disabled.handler(makeCreatedEvent("disabled-subagent", { parentID: "root" }))
  await disabled.handler(makeErrorEvent("disabled-subagent", { status: 429 }, { agent: "worker", model: modelFor("primary") }))
  assert.equal(disabled.scheduler.tasks.length, 0)
  assert.deepEqual(dispatchedModels(disabled.mock.calls), ["provider-b/fallback-a"])
})
