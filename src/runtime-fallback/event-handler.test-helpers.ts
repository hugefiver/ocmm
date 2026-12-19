import assert from "node:assert/strict"
import type { OcmmClient } from "./dispatcher.ts"
import type { Subagent429Scheduler, Subagent429Target } from "./subagent-429-controller.ts"
import { OcmmConfigSchema, defaultConfig } from "../config/schema.ts"
import type { EffectiveRouteRegistry } from "../routing/route-registry.ts"
import type { EffectiveModelRoute, ModelRequirement } from "../shared/types.ts"

export type PromptCall = { sessionID: string; body: Record<string, unknown> }
export type ControlledClient = {
  client: OcmmClient
  calls: PromptCall[]
  setMessages(response: unknown): void
  failNextPrompt(error?: unknown): void
}

export function makeControlledClient(): ControlledClient {
  const calls: PromptCall[] = []
  let messages: unknown = { messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }] }
  let promptError: unknown
  const client: OcmmClient = {
    session: {
      async abort() {},
      async messages() { return messages },
      async prompt(args) {
        calls.push({ sessionID: args.path.id, body: args.body })
        if (promptError !== undefined) {
          const error = promptError
          promptError = undefined
          throw error
        }
      },
    },
  }
  return {
    client,
    calls,
    setMessages(response) { messages = response },
    failNextPrompt(error = new Error("dispatch failed")) { promptError = error },
  }
}

export function makeMockClient(): { client: OcmmClient; calls: PromptCall[] } {
  const controlled = makeControlledClient()
  return { client: controlled.client, calls: controlled.calls }
}

export function makeConfig(overrides: Record<string, unknown> = {}) {
  return OcmmConfigSchema.parse({
    agents: { orchestrator: { model: "hoo/primary-model", fallbackModels: ["hoo/fallback-a"] } },
    runtimeFallback: overrides,
  })
}

export function makeHandlerConfig(
  chain: Array<{ providers: string[]; model: string; variant?: "low" | "medium" | "high" }>,
  runtimeFallback: Record<string, unknown> = {},
  requirementOptions: Record<string, unknown> = {},
  idleContinuation: Record<string, unknown> = {},
) {
  return OcmmConfigSchema.parse({
    agents: { worker: { requirement: { fallbackChain: chain, ...requirementOptions } } },
    runtimeFallback,
    idleContinuation,
  })
}

export function standardHandlerChain() {
  return [
    { providers: ["provider-a"], model: "primary", variant: "high" as const },
    { providers: ["provider-b"], model: "fallback-a", variant: "medium" as const },
    { providers: ["provider-c"], model: "fallback-b", variant: "low" as const },
  ]
}

export function makeErrorEvent(sessionID: string, error: unknown, extras: Record<string, unknown> = {}) {
  return { event: { type: "session.error", properties: { sessionID, error, ...extras } } }
}
export function makeIdleEvent(sessionID: string) { return { event: { type: "session.idle", properties: { sessionID } } } }
export function makeStatusEvent(sessionID: string, status: Record<string, unknown>, extras: Record<string, unknown> = {}) {
  return { event: { type: "session.status", properties: { sessionID, status, ...extras } } }
}
export function makeCreatedEvent(sessionID: string, parent: Record<string, string> = {}) {
  return { event: { type: "session.created", properties: { sessionID, ...parent } } }
}

export type ScheduledTask = { delayMs: number; run: () => Promise<void>; cancelled: boolean }
export class FakeScheduler implements Subagent429Scheduler {
  readonly tasks: ScheduledTask[] = []
  schedule(delayMs: number, run: () => Promise<void>): () => void {
    const task = { delayMs, run, cancelled: false }
    this.tasks.push(task)
    return () => { task.cancelled = true }
  }
  async run(index: number): Promise<void> {
    const task = this.tasks[index]
    assert.ok(task)
    if (!task.cancelled) await task.run()
  }
}

export function target(providerID = "provider-a", modelID = "model-a"): Subagent429Target {
  return { providerID, modelID, entry: { providers: [providerID], model: modelID } }
}
export function runtimeConfig(overrides: Partial<ReturnType<typeof defaultConfig>["runtimeFallback"]> = {}) {
  const base = defaultConfig().runtimeFallback
  return { ...base, ...overrides, subagent429: { ...base.subagent429, ...overrides.subagent429 } }
}

export function publishRouteSnapshot(
  registry: EffectiveRouteRegistry,
  agent: string,
  model: string,
  fallbackChain: ModelRequirement["fallbackChain"],
  requirementOptions: Omit<ModelRequirement, "fallbackChain"> = {},
): number {
  const generation = registry.beginBuild()
  const routes = new Map<string, EffectiveModelRoute>([[agent, {
    model,
    requirement: { fallbackChain, ...requirementOptions },
    requirementSource: "user-config",
    primarySource: "user-requirement",
    fastPath: { kind: "off" },
  }]])
  assert.equal(registry.publish(generation, routes), true)
  return registry.snapshot().snapshotId
}

export const unfinishedTodos = {
  data: [{ role: "assistant", parts: [{ type: "tool-invocation", toolInvocation: {
    state: "result", toolName: "todowrite", args: { todos: [{ content: "continue", status: "pending" }] },
  } }] }],
}
export const completedTodos = {
  data: [{ role: "assistant", parts: [{ type: "tool-invocation", toolInvocation: {
    state: "result", toolName: "todowrite", args: { todos: [{ content: "done", status: "completed" }] },
  } }] }],
}

export async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await Promise.resolve()
}
