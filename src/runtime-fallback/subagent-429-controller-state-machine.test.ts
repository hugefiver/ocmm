import assert from "node:assert/strict"
import { test } from "node:test"

import type { Subagent429Target } from "./subagent-429-controller.ts"
import {
  createHarness,
  deferred,
  errorInput,
  flush,
  idle,
  runtimeConfig,
  target,
} from "./subagent-429-controller-fixture.ts"
import { createSubagent429Controller } from "./subagent-429-controller.ts"

test("tracks only child sessions and clears an initial successful idle", () => {
  const { controller } = createHarness({ dispatchRetry: async () => true })

  controller.onSessionCreated("root", false)
  assert.deepEqual(controller.on429(errorInput("root")), { handled: false })
  assert.deepEqual(controller.onIdle("root"), idle("untracked", false))

  controller.onSessionCreated("child", true)
  assert.deepEqual(controller.onIdle("child"), idle("initial-succeeded", false))
  assert.deepEqual(controller.onIdle("child"), idle("untracked", false))
})

test("known error idle does not cancel a dispatch and an early successful idle cleans up", async () => {
  const result = deferred<boolean>()
  const { controller, scheduler, dispatches } = createHarness({ dispatchRetry: async () => result.promise })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child", { recoveryDelayMs: 50 }))
  controller.onIdle("child")
  await scheduler.run(0)
  assert.equal(dispatches.length, 1)
  assert.deepEqual(controller.getActiveDispatchTarget("child"), target())
  assert.deepEqual(controller.onIdle("child"), idle("dispatch-idle-observed", true))
  assert.deepEqual(controller.getActiveDispatchTarget("child"), target())
  result.resolve(true)
  await flush()
  assert.equal(controller.getActiveDispatchTarget("child"), undefined)
})

test("delete and recreate invalidate stale timers, completions, and queued handoffs", async () => {
  const result = deferred<boolean>()
  const handoffs: Subagent429Target[] = []
  const { controller, scheduler, dispatches } = createHarness({ dispatchRetry: async () => result.promise })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child"))
  controller.onDeleted("child")
  await scheduler.run(0, true)
  assert.equal(dispatches.length, 0)

  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child"))
  controller.onIdle("child")
  await scheduler.run(1)
  controller.onOtherError({ sessionID: "child", runGenericFallback: async (active) => { handoffs.push(active) } })
  controller.onDeleted("child")
  controller.onSessionCreated("child", true)
  result.resolve(true)
  await flush()
  assert.deepEqual(handoffs, [])
  assert.deepEqual(controller.onIdle("child"), idle("initial-succeeded", false))
})

test("outside an active dispatch, other errors stop dedicated state and remain unhandled", () => {
  const { controller, scheduler } = createHarness({ dispatchRetry: async () => true })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child"))
  assert.deepEqual(controller.onOtherError({ sessionID: "child", runGenericFallback: async () => {} }), {
    handled: false,
  })
  assert.equal(scheduler.tasks[0]?.cancelled, true)
})

test("snapshot changes discard queued 429 and other outcomes after a deferred dispatch", async () => {
  for (const kind of ["429", "other"] as const) {
    const dispatchResult = deferred<boolean>()
    const handoffs: Subagent429Target[] = []
    let prepares = 0
    const h = createHarness({ dispatchRetry: async () => dispatchResult.promise })
    h.controller.onSessionCreated(`queued-${kind}`, true, 0)
    h.controller.on429(errorInput(`queued-${kind}`, { snapshotId: 0 }))
    h.controller.onIdle(`queued-${kind}`, 0)
    await h.scheduler.run(0)

    if (kind === "429") {
      h.controller.on429(errorInput(`queued-${kind}`, {
        snapshotId: 0,
        prepareSwitch: () => {
          prepares++
          return { ok: false, reason: "no-next-model" }
        },
      }))
    } else {
      h.controller.onOtherError({
        sessionID: `queued-${kind}`,
        snapshotId: 0,
        runGenericFallback: async (active) => { handoffs.push(active) },
      })
    }

    h.currentSnapshotId = 1
    dispatchResult.resolve(false)
    await flush()
    assert.equal(h.dispatches.length, 1, `${kind}: no second dispatch`)
    assert.equal(prepares, 0, `${kind}: no stale prepare`)
    assert.deepEqual(handoffs, [], `${kind}: no stale generic handoff`)
    assert.deepEqual(h.controller.onIdle(`queued-${kind}`, 1), idle("untracked", false))
  }
})

test("snapshot changes cancel timer-first and idle-first gates without suppressing the current idle", async () => {
  const timerFirst = createHarness({ dispatchRetry: async () => true })
  timerFirst.controller.onSessionCreated("timer-first-stale", true, 0)
  timerFirst.controller.on429(errorInput("timer-first-stale", { recoveryDelayMs: 100, snapshotId: 0 }))
  await timerFirst.scheduler.run(0)
  timerFirst.currentSnapshotId = 1
  assert.deepEqual(
    timerFirst.controller.onIdle("timer-first-stale", 1),
    idle("untracked", false),
  )
  assert.equal(timerFirst.dispatches.length, 0)

  const idleFirst = createHarness({ dispatchRetry: async () => true })
  idleFirst.controller.onSessionCreated("idle-first-stale", true, 0)
  idleFirst.controller.on429(errorInput("idle-first-stale", { recoveryDelayMs: 100, snapshotId: 0 }))
  assert.deepEqual(idleFirst.controller.onIdle("idle-first-stale", 0), idle("error-idle-observed", true))
  idleFirst.currentSnapshotId = 1
  await idleFirst.scheduler.run(0, true)
  assert.equal(idleFirst.dispatches.length, 0)
  assert.deepEqual(idleFirst.controller.onIdle("idle-first-stale", 1), idle("untracked", false))
})

test("stops when dispatch is unavailable and observes only when runtime dispatch is disabled", () => {
  const unavailable = createHarness()
  unavailable.controller.onSessionCreated("unavailable", true)
  assert.deepEqual(unavailable.controller.on429(errorInput("unavailable")), {
    handled: true,
    action: "stopped",
    reason: "dispatch-unavailable",
  })
  assert.equal(unavailable.scheduler.tasks.length, 0)

  const observed = createHarness({ dispatchRetry: async () => true })
  observed.controller.onSessionCreated("observed", true)
  assert.deepEqual(observed.controller.on429(errorInput("observed", {
    config: runtimeConfig({ dispatch: false }),
  })), { handled: true, action: "observe-only" })
  assert.equal(observed.scheduler.tasks.length, 0)
  assert.deepEqual(observed.controller.onIdle("observed"), idle("untracked", false))
})

test("constructs with production defaults without scheduler, clock, or logger", () => {
  const controller = createSubagent429Controller({ isCurrentSnapshot: () => true })
  controller.onSessionCreated("child", true, 0)
  controller.onDeleted("child")
  assert.deepEqual(controller.onIdle("child", 0), idle("untracked", false))
})

test("disabled subagent and runtime fallback stop state and remain unhandled", () => {
  const subagentDisabled = createHarness({ dispatchRetry: async () => true })
  subagentDisabled.controller.onSessionCreated("subagent-disabled", true)
  assert.deepEqual(subagentDisabled.controller.on429(errorInput("subagent-disabled", {
    config: runtimeConfig({ subagent429: { enabled: false, maxRetries: 5, providerScopes: {} } }),
  })), { handled: false })
  assert.deepEqual(subagentDisabled.controller.onIdle("subagent-disabled"), idle("untracked", false))

  const runtimeDisabled = createHarness({ dispatchRetry: async () => true })
  runtimeDisabled.controller.onSessionCreated("runtime-disabled", true)
  assert.deepEqual(runtimeDisabled.controller.on429(errorInput("runtime-disabled", {
    config: runtimeConfig({ enabled: false }),
  })), { handled: false })
  assert.deepEqual(runtimeDisabled.controller.onIdle("runtime-disabled"), idle("untracked", false))
})

test("a pending duplicate 429 preserves the original delay and dispatches once", async () => {
  const { controller, scheduler, dispatches } = createHarness({ dispatchRetry: async () => true })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child", { recoveryDelayMs: 123 }))
  assert.deepEqual(controller.on429(errorInput("child", { recoveryDelayMs: 999 })), {
    handled: true,
    action: "duplicate-outcome",
    dispatchGeneration: 0,
  })
  assert.equal(scheduler.tasks.length, 1)
  assert.equal(scheduler.tasks[0]?.delayMs, 123)
  controller.onIdle("child")
  await scheduler.run(0)
  assert.equal(dispatches.length, 1)
})

test("does not schedule or prepare a queued 429 that becomes observe-only", async () => {
  const result = deferred<boolean>()
  const { controller, scheduler } = createHarness({ dispatchRetry: async () => result.promise })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child"))
  controller.onIdle("child")
  await scheduler.run(0)
  let prepares = 0
  controller.on429(errorInput("child", {
    config: runtimeConfig({ dispatch: false }),
    prepareSwitch: () => {
      prepares++
      return { ok: false, reason: "no-next-model" }
    },
  }))
  result.resolve(false)
  await flush()
  assert.equal(prepares, 0)
  assert.equal(scheduler.tasks.length, 1)
})

test("uses a switch immediately when maxRetries is zero and routes a post-settlement 429", async () => {
  const result = deferred<boolean>()
  const fallback = target("provider-b", "model-b")
  const successor = target("provider-c", "model-c")
  let commits = 0
  const config = runtimeConfig({ subagent429: { enabled: true, maxRetries: 0, providerScopes: {} } })
  const { controller, scheduler, dispatches } = createHarness({ dispatchRetry: async () => result.promise })
  controller.onSessionCreated("child", true)
  const decision = controller.on429(
    errorInput("child", {
      config,
      prepareSwitch: () => ({
        ok: true,
        prepared: { target: fallback, attempt: 1, commit: () => { commits++ } },
      }),
    }),
  )
  assert.deepEqual(decision, { handled: true, action: "switch-gated", attempt: 1, target: fallback })
  controller.onIdle("child")
  await scheduler.run(0)
  assert.deepEqual(dispatches[0]?.target, fallback)
  result.resolve(true)
  await flush()
  assert.equal(commits, 1)

  const next = controller.on429(errorInput("child", {
    target: fallback,
    config,
    prepareSwitch: (failed) => {
      assert.deepEqual(failed, fallback)
      return { ok: true, prepared: { target: successor, attempt: 2, commit: () => {} } }
    },
  }))
  assert.deepEqual(next, { handled: true, action: "queued-429", dispatchGeneration: 1 })
  await flush()
  assert.equal(scheduler.tasks[1]?.delayMs, 0)
  controller.onIdle("child")
  await scheduler.run(1)
  assert.deepEqual(dispatches[1]?.target, successor)
})

test("gives a switched target a fresh retry budget in its new scope", async () => {
  const primaryResult = deferred<boolean>()
  const fallbackResult = deferred<boolean>()
  const fallback = target("provider-b", "model-b")
  const config = runtimeConfig({ subagent429: { enabled: true, maxRetries: 1, providerScopes: {} } })
  let dispatchCount = 0
  const { controller, scheduler, dispatches } = createHarness({
    dispatchRetry: async () => {
      dispatchCount++
      return dispatchCount === 1 ? primaryResult.promise : fallbackResult.promise
    },
  })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child", { config }))
  controller.onIdle("child")
  await scheduler.run(0)
  primaryResult.resolve(true)
  await flush()

  controller.on429(errorInput("child", {
    config,
    prepareSwitch: () => ({ ok: true, prepared: { target: fallback, attempt: 1, commit: () => {} } }),
  }))
  controller.onIdle("child")
  await scheduler.run(1)
  assert.deepEqual(dispatches[1]?.target, fallback)
  fallbackResult.resolve(true)
  await flush()

  controller.on429(errorInput("child", { target: fallback, config }))
  await flush()
  assert.equal(scheduler.tasks[2]?.delayMs, 500)
})

test("commits a proven switch exactly once and does not commit a bare false dispatch", async () => {
  const switched = target("provider-b", "model-b")
  const first = deferred<boolean>()
  let commits = 0
  const config = runtimeConfig({ subagent429: { enabled: true, maxRetries: 0, providerScopes: {} } })
  const { controller, scheduler } = createHarness({ dispatchRetry: async () => first.promise })
  controller.onSessionCreated("switch", true)
  controller.on429(errorInput("switch", {
    config,
    prepareSwitch: () => ({ ok: true, prepared: { target: switched, attempt: 1, commit: () => { commits++ } } }),
  }))
  controller.onIdle("switch")
  await scheduler.run(0)
  controller.on429(errorInput("switch", { config }))
  first.resolve(false)
  await flush()
  assert.equal(commits, 1)

  const bare = createHarness({ dispatchRetry: async () => false })
  let bareCommits = 0
  bare.controller.onSessionCreated("bare", true)
  bare.controller.on429(errorInput("bare", {
    config,
    prepareSwitch: () => ({ ok: true, prepared: { target: switched, attempt: 2, commit: () => { bareCommits++ } } }),
  }))
  bare.controller.onIdle("bare")
  await bare.scheduler.run(0)
  await flush()
  assert.equal(bareCommits, 0)
  assert.equal(bare.controller.getActiveDispatchTarget("bare"), undefined)
})

test("gives queued 429 priority over idle and uses the active switch target", async () => {
  const first = deferred<boolean>()
  const fallback = target("provider-b", "model-b")
  const next = target("provider-c", "model-c")
  const config = runtimeConfig({ subagent429: { enabled: true, maxRetries: 0, providerScopes: {} } })
  const preparedFor: Subagent429Target[] = []
  const { controller, scheduler } = createHarness({ dispatchRetry: async () => first.promise })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child", {
    config,
    prepareSwitch: (failed) => {
      preparedFor.push(failed)
      return { ok: true, prepared: { target: fallback, attempt: 1, commit: () => {} } }
    },
  }))
  controller.onIdle("child")
  await scheduler.run(0)
  controller.on429(errorInput("child", {
    target: target("provider-a", "stale-model"),
    config,
    prepareSwitch: (failed) => {
      preparedFor.push(failed)
      return { ok: true, prepared: { target: next, attempt: 2, commit: () => {} } }
    },
  }))
  controller.onIdle("child")
  first.resolve(false)
  await flush()
  assert.deepEqual(preparedFor, [target(), fallback])
  assert.equal(scheduler.tasks.length, 2)
})

test("queues only the first active provider outcome and hands off other errors after either dispatch result", async () => {
  for (const dispatched of [true, false]) {
    const result = deferred<boolean>()
    const handoffs: Subagent429Target[] = []
    const { controller, scheduler } = createHarness({ dispatchRetry: async () => result.promise })
    controller.onSessionCreated(`child-${dispatched}`, true)
    controller.on429(errorInput(`child-${dispatched}`))
    controller.onIdle(`child-${dispatched}`)
    await scheduler.run(0)
    assert.deepEqual(controller.onOtherError({
      sessionID: `child-${dispatched}`,
      runGenericFallback: async (active) => { handoffs.push(active) },
    }), { handled: true, action: "queued-other-error", dispatchGeneration: 1 })
    assert.deepEqual(controller.on429(errorInput(`child-${dispatched}`)), {
      handled: true,
      action: "duplicate-outcome",
      dispatchGeneration: 1,
    })
    controller.onIdle(`child-${dispatched}`)
    result.resolve(dispatched)
    await flush()
    assert.deepEqual(handoffs, [target()])
  }
})

test("routes an other error immediately after a settled dispatch", async () => {
  const result = deferred<boolean>()
  const handoffs: Subagent429Target[] = []
  const { controller, scheduler } = createHarness({ dispatchRetry: async () => result.promise })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child"))
  controller.onIdle("child")
  await scheduler.run(0)
  result.resolve(true)
  await flush()

  const decision = controller.onOtherError({
    sessionID: "child",
    runGenericFallback: async (active) => { handoffs.push(active) },
  })
  assert.deepEqual(decision, { handled: true, action: "queued-other-error", dispatchGeneration: 1 })
  await flush()
  assert.deepEqual(handoffs, [target()])
})

test("returns retry-succeeded with idle continuation unsuppressed after a settled retry", async () => {
  const result = deferred<boolean>()
  const { controller, scheduler } = createHarness({ dispatchRetry: async () => result.promise })
  controller.onSessionCreated("child", true)
  controller.on429(errorInput("child"))
  controller.onIdle("child")
  await scheduler.run(0)
  result.resolve(true)
  await flush()
  assert.deepEqual(controller.onIdle("child"), idle("retry-succeeded", false))
})

test("snapshot changes prevent prepared commits before and after a deferred switch, while a current switch commits once", async () => {
  const config = runtimeConfig({ subagent429: { enabled: true, maxRetries: 0, providerScopes: {} } })
  const switched = target("provider-b", "model-b")
  const prepare = (commits: () => void) => () => ({
    ok: true as const,
    prepared: { target: switched, attempt: 1, snapshotId: 0, commit: commits },
  })

  let beforeCommits = 0
  const before = createHarness({ dispatchRetry: async () => true })
  before.controller.onSessionCreated("before", true, 0)
  before.controller.on429(errorInput("before", { config, snapshotId: 0, prepareSwitch: prepare(() => { beforeCommits++ }) }))
  before.currentSnapshotId = 1
  assert.deepEqual(before.controller.onIdle("before", 1), idle("untracked", false))
  await before.scheduler.run(0, true)
  assert.equal(before.dispatches.length, 0)
  assert.equal(beforeCommits, 0)

  const deferredDispatch = deferred<boolean>()
  let deferredCommits = 0
  const during = createHarness({ dispatchRetry: async () => deferredDispatch.promise })
  during.controller.onSessionCreated("during", true, 0)
  during.controller.on429(errorInput("during", { config, snapshotId: 0, prepareSwitch: prepare(() => { deferredCommits++ }) }))
  during.controller.onIdle("during", 0)
  await during.scheduler.run(0)
  during.currentSnapshotId = 1
  deferredDispatch.resolve(true)
  await flush()
  assert.equal(deferredCommits, 0)
  assert.deepEqual(during.controller.onIdle("during", 1), idle("untracked", false))

  let currentCommits = 0
  const current = createHarness({ dispatchRetry: async () => true })
  current.controller.onSessionCreated("current", true, 0)
  current.controller.on429(errorInput("current", { config, snapshotId: 0, prepareSwitch: prepare(() => { currentCommits++ }) }))
  current.controller.onIdle("current", 0)
  await current.scheduler.run(0)
  await flush()
  assert.equal(currentCommits, 1)
})
