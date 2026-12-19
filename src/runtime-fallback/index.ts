import {
  createRuntimeFallbackRuntime as createRuntimeFallbackRuntimeInternal,
  type RuntimeFallbackRuntime,
} from "./event-handler.ts"
import type { OcmmConfig } from "../config/schema.ts"
import type { EffectiveRouteRegistry } from "../routing/route-registry.ts"
import type { OcmmClient } from "./dispatcher.ts"
import type { IdleContinuationState } from "./idle-state.ts"
import type { Subagent429Scheduler } from "./subagent-429-controller.ts"

export type { RuntimeFallbackRuntime } from "./event-handler.ts"

export type RuntimeFallbackDeps = {
  getConfig: () => OcmmConfig
  client?: OcmmClient
  directory?: string
  idleState?: IdleContinuationState
  clearSessionIntent?: (sessionID: string) => void
  routeRegistry?: EffectiveRouteRegistry
  scheduler?: Subagent429Scheduler
  clock?: () => number
  random?: () => number
}

export function createRuntimeFallbackRuntime(deps: RuntimeFallbackDeps): RuntimeFallbackRuntime {
  return createRuntimeFallbackRuntimeInternal(deps)
}
