import assert from "node:assert/strict"
import { test } from "node:test"
import { createRuntimeFallbackRuntime } from "./event-handler.ts"
import { createSubagentInterruptionOutputAdapter, SUBAGENT_CONTINUATION_NOTICE_PREFIX } from "./interruption-output-adapter.ts"
import { createSubagent429Controller } from "./subagent-429-controller.ts"
import { makeControlledClient, makeHandlerConfig, standardHandlerChain } from "./event-handler.test-helpers.ts"

test("interruption output adapter reads only structured task evidence", async () => {
  let claimed = 0
  const controller = {
    getInterruptionCorrelation: (input: { childSessionID?: string; taskID?: string; parentSessionID?: string; parentPartID?: string }) =>
      input.childSessionID === "child" || input.taskID === "task-1"
        ? { childSessionID: "child", parentSessionID: "parent", taskID: "task-1", explicitlyAborted: false }
        : undefined,
    claimInterruptionNotice: () => { claimed += 1; return true },
  }
  const config = makeHandlerConfig(standardHandlerChain())
  const adapter = createSubagentInterruptionOutputAdapter({ getConfig: () => config, controller })
  const structured = {
    tool: "task", sessionID: "parent", args: { task_id: "task-1" },
  }
  const output = { output: "tool execution was interrupted", metadata: { sessionId: "child", task_id: "task-1" } }
  await adapter(structured, output)
  assert.match(output.output, new RegExp(SUBAGENT_CONTINUATION_NOTICE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.equal(claimed, 1)

  const freeText = { output: "tool execution was interrupted; task_id: guessed-from-text" }
  const before = freeText.output
  await adapter({ tool: "task", sessionID: "parent" }, freeText)
  assert.equal(freeText.output, before)

  const completed = { output: "task completed", metadata: { sessionId: "child", task_id: "task-1" } }
  await adapter(structured, completed)
  assert.equal(completed.output, "task completed")
})

test("task interruption evidence enables child fallback recovery without dispatching from the part event", async () => {
  const client = makeControlledClient()
  const config = makeHandlerConfig(standardHandlerChain())
  const runtime = createRuntimeFallbackRuntime({ getConfig: () => config, client: client.client })

  await runtime.event({ event: { type: "session.created", properties: { sessionID: "child", parentID: "parent" } } })
  await runtime.event({ event: { type: "message.part.updated", properties: {
    sessionID: "parent",
    part: {
      id: "part-1", type: "tool", tool: "task",
      state: {
        status: "error",
        error: "tool execution was interrupted",
        metadata: { sessionId: "child", interrupted: true },
        input: { task_id: "task-1", subagent_type: "worker" },
      },
    },
   } } })
  assert.equal(client.calls.length, 0)

  await runtime.event({ event: { type: "session.error", properties: {
    sessionID: "child", error: { status: 503, message: "service unavailable" },
    model: { providerID: "provider-a", modelID: "primary" },
  } } })
  assert.equal(client.calls.at(-1)?.body.modelID, "fallback-a")

  const output = { output: "tool execution was interrupted", metadata: { sessionId: "child", task_id: "task-1" } }
  await runtime.afterTask({ tool: "task", sessionID: "parent", args: { task_id: "task-1" } }, output)
  assert.match(output.output, new RegExp(SUBAGENT_CONTINUATION_NOTICE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
})

test("normal completion, permission failures, and explicit aborts do not create interruption notices", async () => {
  let claims = 0
  const controller = createSubagent429Controller({
    isCurrentSnapshot: () => true,
    dispatchRetry: async () => true,
  })
  const config = makeHandlerConfig(standardHandlerChain())
  const adapter = createSubagentInterruptionOutputAdapter({
    getConfig: () => config,
    controller: {
      getInterruptionCorrelation: (input) => controller.getInterruptionCorrelation(input),
      claimInterruptionNotice: (input) => { claims += 1; return controller.claimInterruptionNotice(input) },
    },
  })
  const samples = [
    { output: "task completed", metadata: { sessionId: "unknown", task_id: "task" } },
    { output: "permission denied while running task", metadata: { sessionId: "unknown", task_id: "task" } },
    { output: "request aborted", metadata: { sessionId: "unknown", task_id: "task" } },
  ]
  for (const sample of samples) await adapter({ tool: "task", sessionID: "parent", args: { task_id: "task" } }, sample)
  assert.equal(claims, 0)
})
