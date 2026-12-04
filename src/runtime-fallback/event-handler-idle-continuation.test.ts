import { test } from "node:test"
import assert from "node:assert/strict"

import { createRuntimeFallbackEventHandler } from "./event-handler.ts"
import { createIdleContinuationState, DEFAULT_CONTINUATION_PROMPT } from "./idle-state.ts"
import {
  deferred,
  flush,
  makeControlledClient,
  makeCreatedEvent,
  makeMockClient,
  makeConfig,
  makeErrorEvent,
  makeIdleEvent,
  unfinishedTodoMessages,
  type PromptCall,
} from "./event-handler-test-fixtures.ts"

function makeDeletedEvent(sessionID: string) {
  return { event: { type: "session.deleted", properties: { sessionID } } }
}

function continuationCalls(calls: PromptCall[]): PromptCall[] {
  return calls.filter((call) => call.body.modelID === undefined)
}

function enabledIdleState() {
  const idleState = createIdleContinuationState()
  idleState.globalEnabled = true
  return idleState
}

test("idle continuation: does not continue when disabled", async () => {
  const { client, calls } = makeMockClient()
  const idleState = createIdleContinuationState()
  idleState.globalEnabled = false
  const cfg = makeConfig({ enabled: true })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client, idleState })
  await handler(makeIdleEvent("ses_1"))
  assert.equal(calls.length, 0)
})

test("idle continuation: does not continue when aborted", async () => {
  const { client, calls } = makeMockClient()
  const idleState = enabledIdleState()
  const cfg = makeConfig({ enabled: true })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client, idleState })
  // First: abort error marks the session
  await handler(makeErrorEvent("ses_1", { isAbort: true }, { agent: "orchestrator" }))
  // Then: idle should not continue
  await handler(makeIdleEvent("ses_1"))
  assert.equal(calls.length, 0)
})

for (const scenario of [
  { label: "root 402", error: { name: "AbortError", isAbort: true, status: 402 } },
  { label: "nested 402", error: { name: "DOMException", isAbort: true, error: { status: 402 } } },
] as const) {
  test(`idle continuation: explicit abort remains terminal with ${scenario.label}`, async () => {
    const { client, calls } = makeMockClient()
    const idleState = enabledIdleState()
    const cfg = makeConfig({ enabled: true })
    const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client, idleState })
    const sessionID = `ses_explicit_abort_${scenario.label.replace(" ", "_")}`

    await handler(makeErrorEvent(sessionID, scenario.error, {
      agent: "orchestrator",
      model: { providerID: "hoo", modelID: "primary-model" },
    }))
    await handler(makeErrorEvent(sessionID, { status: 503 }, {
      agent: "orchestrator",
      model: { providerID: "hoo", modelID: "primary-model" },
    }))
    await handler(makeIdleEvent(sessionID))

    assert.equal(calls.length, 0)
    assert.equal(idleState.sessionData.get(sessionID)?.aborted, true)
  })
}

const runtimeFallbackDisabledCfg = {
  ...makeConfig({ enabled: false }),
  idleContinuation: { enabled: true, maxContinuations: 20 },
}

for (const scenario of [
  { label: "direct 400", cfg: () => makeConfig({ enabled: true }), error: { status: 400, isRetryable: false } },
  { label: "nested 422", cfg: () => makeConfig({ enabled: true }), error: { status: 422, error: { isRetryable: false } } },
  {
    label: "direct 400 with runtime fallback disabled",
    cfg: () => runtimeFallbackDisabledCfg,
    error: { status: 400, isRetryable: false },
  },
  {
    label: "caused 422 with runtime fallback disabled",
    cfg: () => runtimeFallbackDisabledCfg,
    error: { status: 422, cause: { isRetryable: false } },
  },
] as const) {
  test(`idle continuation: a non-retryable ${scenario.label} request error stops the continuation before reading todos`, async () => {
    const mock = makeControlledClient([], { messagesResults: [Promise.resolve(unfinishedTodoMessages)] })
    const idleState = enabledIdleState()
    const handler = createRuntimeFallbackEventHandler({ getConfig: scenario.cfg, client: mock.client, idleState })
    const sessionID = `ses_nonretry_${scenario.label.replace(/ /g, "_")}`

    await handler(makeErrorEvent(sessionID, scenario.error, { agent: "orchestrator" }))
    await handler(makeIdleEvent(sessionID))

    assert.equal(mock.messages, 0)
    assert.equal(continuationCalls(mock.calls).length, 0)
  })
}

for (const scenario of [
  { label: "404", error: { status: 404, isRetryable: false } },
  { label: "pattern-retryable 400", error: { status: 400, message: "rate limit", isRetryable: false } },
  {
    label: "pattern-retryable upstream 400",
    error: { status: 400, message: "Error from provider: upstream request failed", isRetryable: false },
  },
  {
    label: "pattern-retryable upstream 422",
    error: { status: 422, message: "Error from provider: upstream request failed", isRetryable: false },
  },
] as const) {
  test(`idle continuation: a ${scenario.label} request error does not stop the continuation`, async () => {
    const mock = makeControlledClient([], { messagesResults: [Promise.resolve(unfinishedTodoMessages)] })
    const idleState = enabledIdleState()
    const cfg = makeConfig({ enabled: true, dispatch: false })
    const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client: mock.client, idleState })
    const sessionID = `ses_not_stopped_${scenario.label.replace(/ /g, "_")}`

    await handler(makeErrorEvent(sessionID, scenario.error, { agent: "orchestrator" }))
    await handler(makeIdleEvent(sessionID))

    assert.equal(continuationCalls(mock.calls).length, 1)
  })
}

test("idle continuation: does not continue when no client", async () => {
  const idleState = enabledIdleState()
  const cfg = makeConfig({ enabled: true })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, idleState })
  await handler(makeIdleEvent("ses_1"))
})

test("idle continuation: does not continue when maxContinuations reached", async () => {
  const { client, calls } = makeMockClient()
  const idleState = enabledIdleState()
  const cfg = makeConfig({ enabled: true })
  const cfgWithMax = { ...cfg, idleContinuation: { ...cfg.idleContinuation, enabled: true, maxContinuations: 5 } }
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfgWithMax, client, idleState })
  await handler(makeCreatedEvent("ses_1"))
  idleState.sessionData.set("ses_1", { aborted: false, continuationCount: 5 })

  await handler(makeIdleEvent("ses_1"))

  assert.equal(calls.length, 0)
  assert.equal(idleState.sessionData.has("ses_1"), false)
})

test("idle continuation: continues for OpenCode todowrite tool-invocation todos", async () => {
  const mock = makeControlledClient([], { messagesResults: [Promise.resolve(unfinishedTodoMessages)] })
  const idleState = enabledIdleState()
  const cfg = makeConfig({ enabled: true })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client: mock.client, idleState })

  await handler(makeIdleEvent("ses_1"))

  assert.equal(mock.calls.length, 1)
  assert.equal(mock.calls[0]?.sessionID, "ses_1")
  assert.deepEqual(mock.calls[0]?.body.parts, [{ type: "text", text: DEFAULT_CONTINUATION_PROMPT }])
  assert.equal(idleState.sessionData.get("ses_1")?.continuationCount, 1)
})

test("idle continuation: completed background child without unfinished todos emits no prompt", async () => {
  const childSessionID = "ses_background_child"
  const parentSessionID = "ses_background_parent"
  const completedChildMessages = {
    data: [{
      role: "assistant",
      parts: [{
        type: "text",
        text: "Inspection complete.",
      }],
    }],
  }
  const mock = makeControlledClient([], {
    messagesResults: [Promise.resolve(completedChildMessages)],
  })
  const idleState = enabledIdleState()
  const handler = createRuntimeFallbackEventHandler({
    getConfig: () => makeConfig({ enabled: true }),
    client: mock.client,
    idleState,
  })

  await handler(makeCreatedEvent(childSessionID, { parentID: parentSessionID }))
  await handler(makeIdleEvent(childSessionID))

  assert.equal(mock.messages, 1)
  assert.equal(continuationCalls(mock.calls).length, 0)
  assert.equal(idleState.sessionData.has(childSessionID), false)
  assert.equal(idleState.activeLeases.has(childSessionID), false)
})

test("idle continuation: session.deleted clears idle state", async () => {
  const idleState = enabledIdleState()
  idleState.sessionOverrides.set("ses_1", true)
  idleState.sessionData.set("ses_1", { aborted: false, continuationCount: 2 })
  const cfg = makeConfig({ enabled: true })
  const { client } = makeMockClient()
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client, idleState })
  await handler({ event: { type: "session.deleted", properties: { sessionID: "ses_1" } } })
  assert.equal(idleState.sessionOverrides.has("ses_1"), false)
  assert.equal(idleState.sessionData.has("ses_1"), false)
  assert.equal(idleState.sessionLifecycleKinds.get("ses_1"), "deleted")
})

test("session.deleted calls injected clearSessionIntent", async () => {
  const { client } = makeMockClient()
  const cfg = makeConfig()
  const cleared: string[] = []
  const handler = createRuntimeFallbackEventHandler({
    getConfig: () => cfg,
    client,
    clearSessionIntent: (id) => { cleared.push(id) },
  })
  await handler({ event: { type: "session.deleted", properties: { sessionID: "ses_clear" } } })
  assert.deepEqual(cleared, ["ses_clear"])
})

test("session.idle calls injected clearSessionIntent", async () => {
  const { client } = makeMockClient()
  const cfg = makeConfig({ enabled: true })
  const idleState = createIdleContinuationState()
  idleState.globalEnabled = false // disabled => handleIdleContinuation is a no-op
  const cleared: string[] = []
  const handler = createRuntimeFallbackEventHandler({
    getConfig: () => cfg,
    client,
    idleState,
    clearSessionIntent: (id) => { cleared.push(id) },
  })
  await handler(makeIdleEvent("ses_idle"))
  assert.deepEqual(cleared, ["ses_idle"])
})

test("session.idle preserves accepted pending fallback until target-model evidence", async () => {
  const { client, calls } = makeMockClient()
  const cfg = makeConfig()
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client })

  // First error: primary-model fails -> dispatches fallback-a
  await handler(makeErrorEvent("ses_1", { status: 503 }, {
    agent: "orchestrator",
    model: { providerID: "hoo", modelID: "primary-model" },
  }))
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.body.modelID, "fallback-a")

  // session.idle - must NOT delete fallback state
  await handler(makeIdleEvent("ses_1"))

  // A model-less error is not proof that the accepted target ran, so it must
  // preserve pending ownership and avoid a duplicate prompt.
  await handler(makeErrorEvent("ses_1", { status: 503 }, { agent: "orchestrator" }))
  assert.equal(calls.length, 1)

  // Explicit evidence for the pending target reconciles ownership and permits
  // the next fallback transition.
  await handler(makeErrorEvent("ses_1", { status: 503 }, {
    agent: "orchestrator",
    model: { providerID: "hoo", modelID: "fallback-a" },
  }))
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.body.modelID, "fallback-b")
})

test("idle continuation: deletion during the todo read fences the stale work and the deleted session stays inactive", async () => {
  const messagesGate = deferred<unknown>()
  const mock = makeControlledClient([], {
    messagesResults: [messagesGate.promise, Promise.resolve(unfinishedTodoMessages)],
  })
  const idleState = enabledIdleState()
  const cfg = makeConfig({ enabled: true })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client: mock.client, idleState })
  const sessionID = "ses_delete_read"

  const pendingIdle = handler(makeIdleEvent(sessionID))
  await handler(makeDeletedEvent(sessionID))
  messagesGate.resolve(unfinishedTodoMessages)
  await pendingIdle
  assert.equal(mock.calls.length, 0, "the stale todo read must not prompt")

  await handler(makeErrorEvent(sessionID, { isAbort: true }, { agent: "orchestrator" }))
  await handler(makeIdleEvent(sessionID))
  assert.equal(mock.messages, 1, "a delayed idle on a deleted session must not read todos again")
  assert.equal(mock.calls.length, 0)
})

test("idle continuation: delete and recreate isolates the old todo read from the replacement session's work", async () => {
  const oldMessages = deferred<unknown>()
  const mock = makeControlledClient([], {
    messagesResults: [oldMessages.promise, Promise.resolve(unfinishedTodoMessages)],
  })
  const idleState = enabledIdleState()
  const cfg = makeConfig({ enabled: true })
  const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client: mock.client, idleState })
  const sessionID = "ses_recreate_read"
  await handler(makeCreatedEvent(sessionID))

  const oldIdle = handler(makeIdleEvent(sessionID))
  await handler(makeDeletedEvent(sessionID))
  await handler(makeCreatedEvent(sessionID))
  await handler(makeIdleEvent(sessionID))
  oldMessages.resolve(unfinishedTodoMessages)
  await oldIdle

  assert.equal(mock.messages, 2)
  assert.equal(mock.calls.length, 1, "only the replacement session's todo read prompts")
})

for (const settlement of ["resolve", "reject"] as const) {
  test(`idle continuation: a stale prompt ${settlement} after delete and recreate leaves the replacement session's continuation budget intact`, async () => {
    const oldPrompt = deferred<unknown>()
    const mock = makeControlledClient(
      [oldPrompt.promise, Promise.resolve(), Promise.resolve(), Promise.resolve()],
      { messagesResults: Array.from({ length: 4 }, () => Promise.resolve(unfinishedTodoMessages)) },
    )
    const idleState = enabledIdleState()
    // Two continuations exhaust the budget, so a reset by the stale prompt
    // settlement would surface as an extra prompt on the final idle.
    const cfg = { ...makeConfig({ enabled: true }), idleContinuation: { enabled: true, maxContinuations: 2 } }
    const handler = createRuntimeFallbackEventHandler({ getConfig: () => cfg, client: mock.client, idleState })
    const sessionID = `ses_prompt_${settlement}`
    await handler(makeCreatedEvent(sessionID))

    const oldIdle = handler(makeIdleEvent(sessionID))
    await flush()
    assert.equal(mock.calls.length, 1, "the old prompt is in flight")
    await handler(makeDeletedEvent(sessionID))
    await handler(makeCreatedEvent(sessionID))
    await handler(makeIdleEvent(sessionID))
    assert.equal(mock.calls.length, 2, "the replacement session continues on its own lease")

    if (settlement === "resolve") oldPrompt.resolve(undefined)
    else oldPrompt.reject(new Error("stale prompt rejected"))
    await oldIdle
    assert.equal(mock.calls.length, 2, "the stale settlement must not prompt")

    await handler(makeIdleEvent(sessionID))
    assert.equal(mock.calls.length, 3)
    await handler(makeIdleEvent(sessionID))
    assert.equal(mock.calls.length, 3, "the replacement's continuation count must reach the budget, not reset")
  })
}
