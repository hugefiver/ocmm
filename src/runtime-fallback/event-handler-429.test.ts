import assert from "node:assert/strict"
import { test } from "node:test"
import { classifyError, extractRecoveryDelayMs } from "./error-classifier.ts"
import { createRuntimeFallbackEventHandler } from "./event-handler.ts"
import { createSubagent429Controller } from "./subagent-429-controller.ts"
import {
  FakeScheduler,
  makeControlledClient,
  makeCreatedEvent,
  makeErrorEvent,
  makeHandlerConfig,
  makeIdleEvent,
  runtimeConfig,
  standardHandlerChain,
  target,
} from "./event-handler.test-helpers.ts"
import { defaultConfig } from "../config/schema.ts"

test("error classification covers standard Retry-After and retryable status/pattern cases", () => {
  const config = defaultConfig().runtimeFallback
  const cases: Array<{ error: unknown; retryable: boolean; status?: number }> = [
    { error: { status: 429, message: "too many requests", response: { headers: { "retry-after": "2" } } }, retryable: true, status: 429 },
    { error: { status: 503, message: "service unavailable" }, retryable: true, status: 503 },
    { error: { message: "rate limit exceeded" }, retryable: true },
    { error: { status: 400, message: "bad request" }, retryable: false, status: 400 },
    { error: { status: 400, message: "invalid_request" }, retryable: false, status: 400 },
  ]
  for (const entry of cases) {
    const result = classifyError(entry.error, config)
    assert.equal(result.retryable, entry.retryable)
    assert.equal(result.statusCode, entry.status)
  }
  assert.equal(extractRecoveryDelayMs({ response: { headers: { "Retry-After": "3" } } }, 0), 3_000)
  const httpDate = new Date(10_000).toUTCString()
  assert.ok((extractRecoveryDelayMs({ response: { headers: { "retry-after": httpDate } } }, 0) ?? 0) > 0)
})

test("429 event waits for delay and session.idle before retrying the same model", async () => {
  const scheduler = new FakeScheduler()
  const client = makeControlledClient()
  const config = makeHandlerConfig(standardHandlerChain(), { subagent429: { maxRetries: 2 } })
  const handler = createRuntimeFallbackEventHandler({
    getConfig: () => config,
    client: client.client,
    scheduler,
    clock: () => 1_000,
    random: () => 0,
  })

  await handler(makeCreatedEvent("429-child", { parentID: "parent" }))
  await handler(makeErrorEvent("429-child", { status: 429, message: "too many requests" }, {
    agent: "worker", model: { providerID: "provider-a", modelID: "primary" },
  }))
  assert.equal(client.calls.length, 0)
  assert.equal(scheduler.tasks.length, 1)
  await handler(makeIdleEvent("429-child"))
  await scheduler.run(0)
  assert.equal(client.calls.length, 1)
  assert.equal(client.calls[0]?.body.modelID, "primary")
})

test("exhausted 429 retries prepare the next fallback target", async () => {
  const scheduler = new FakeScheduler()
  const dispatches: Array<{ providerID: string; modelID: string }> = []
  let currentSnapshot = 0
  const controller = createSubagent429Controller({
    scheduler,
    clock: () => 1_000,
    random: () => 0,
    isCurrentSnapshot: (snapshotId) => snapshotId === currentSnapshot,
    dispatchRetry: async (input) => {
      dispatches.push({ providerID: input.target.providerID, modelID: input.target.modelID })
      return true
    },
  })
  controller.onSessionCreated("429-direct", true, 0)
  const config = runtimeConfig({ subagent429: { maxRetries: 1 } })
  const prepareSwitch = () => ({
    ok: true as const,
    prepared: {
      target: target("provider-b", "fallback-a"),
      attempt: 1,
      snapshotId: 0,
      commit() {},
    },
  })
  controller.on429({ sessionID: "429-direct", snapshotId: 0, target: target(), classification: { reason: "429" }, runtimeConfig: config, prepareSwitch })
  controller.onIdle("429-direct", 0)
  await scheduler.run(0)
  controller.on429({ sessionID: "429-direct", snapshotId: 0, target: target(), classification: { reason: "429" }, runtimeConfig: config, prepareSwitch })
  controller.onIdle("429-direct", 0)
  await scheduler.run(1)
  assert.deepEqual(dispatches, [
    { providerID: "provider-a", modelID: "model-a" },
    { providerID: "provider-b", modelID: "fallback-a" },
  ])
})

test("abort and snapshot changes cancel a pending 429 retry", async () => {
  const scheduler = new FakeScheduler()
  const client = makeControlledClient()
  const config = makeHandlerConfig(standardHandlerChain())
  const handler = createRuntimeFallbackEventHandler({
    getConfig: () => config, client: client.client, scheduler,
    clock: () => 1_000, random: () => 0,
  })
  await handler(makeCreatedEvent("deleted-429", { parentID: "parent" }))
  await handler(makeErrorEvent("deleted-429", { status: 429, message: "too many requests" }, {
    agent: "worker", model: { providerID: "provider-a", modelID: "primary" },
  }))
  await handler({ event: { type: "session.deleted", properties: { sessionID: "deleted-429" } } })
  await scheduler.run(0)
  assert.equal(client.calls.length, 0)

  let currentSnapshot = 0
  const directScheduler = new FakeScheduler()
  const direct = createSubagent429Controller({
    scheduler: directScheduler, clock: () => 1_000, random: () => 0,
    isCurrentSnapshot: (snapshotId) => snapshotId === currentSnapshot,
    dispatchRetry: async () => true,
  })
  direct.onSessionCreated("stale-429", true, 0)
  direct.on429({ sessionID: "stale-429", snapshotId: 0, target: target(), classification: { reason: "429" }, runtimeConfig: runtimeConfig(), prepareSwitch: () => ({ ok: false, reason: "no-next-model" }) })
  currentSnapshot = 1
  direct.onIdle("stale-429", 0)
  await directScheduler.run(0)
  assert.equal(direct.onIdle("stale-429", 1).kind, "untracked")
})
