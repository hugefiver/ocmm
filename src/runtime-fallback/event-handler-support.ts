import { entryExactlyMatchesModel, entryMatchesModel } from "../routing/resolver.ts"
import { matchRequirementSuccessor } from "../routing/model-upgrades.ts"
import type { FallbackEntry, ModelRequirement } from "../shared/types.ts"
import type { Subagent429Target } from "./subagent-429-controller.ts"
import { isRecord } from "../shared/logger.ts"
import { resolveSessionLineageProperties } from "../shared/opencode-events.ts"
import { createFallbackState, modelKey, type FallbackState } from "./fallback-state.ts"

export type ModelIdentity = { providerID: string; modelID: string }

export type RetryStatusEvent = {
  providerID: string
  modelID: string
  variant: string
  attempt: string
  message: string
}

export type RuntimeFallbackRetryStatusTracker = {
  accept(sessionID: string, key: string, now: number): boolean
  clear(sessionID: string): void
}

const UNKNOWN_RETRY_STATUS_SEGMENT = "unknown"

function normalizeRetryStatusIdentifier(value: unknown): string {
  if (typeof value !== "string") return UNKNOWN_RETRY_STATUS_SEGMENT
  const normalized = value.trim().toLowerCase()
  return normalized || UNKNOWN_RETRY_STATUS_SEGMENT
}

function retryStatusAttempt(value: unknown): string {
  if (typeof value === "string") return normalizeRetryStatusIdentifier(value)
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) return String(value)
  return UNKNOWN_RETRY_STATUS_SEGMENT
}

export function parseRetryStatusEvent(props: unknown): RetryStatusEvent | null {
  if (!isRecord(props) || !isRecord(props.status) || props.status.type !== "retry") return null

  const status = props.status
  const statusModel = isRecord(status.model) ? status.model : undefined
  const propsModel = isRecord(props.model) ? props.model : undefined
  const providerID = statusModel && typeof statusModel.providerID === "string"
    ? statusModel.providerID
    : propsModel?.providerID
  const modelID = statusModel && typeof statusModel.modelID === "string"
    ? statusModel.modelID
    : propsModel?.modelID
  const variant = typeof status.variant === "string" ? status.variant : statusModel?.variant

  return {
    providerID: normalizeRetryStatusIdentifier(providerID),
    modelID: normalizeRetryStatusIdentifier(modelID),
    variant: normalizeRetryStatusIdentifier(variant),
    attempt: retryStatusAttempt(status.attempt),
    message: typeof status.message === "string" ? status.message : UNKNOWN_RETRY_STATUS_SEGMENT,
  }
}

export function retryStatusKey(status: RetryStatusEvent): string {
  return `${normalizeRetryStatusIdentifier(status.providerID)}/${normalizeRetryStatusIdentifier(status.modelID)}`
    + `|${normalizeRetryStatusIdentifier(status.variant)}`
    + `|${retryStatusAttempt(status.attempt)}`
}

export function createRuntimeFallbackRetryStatusTracker(): RuntimeFallbackRetryStatusTracker {
  const sessions = new Map<string, Set<string>>()

  return {
    accept(sessionID, key, now) {
      let keys = sessions.get(sessionID)
      if (!keys) {
        keys = new Set()
        sessions.set(sessionID, keys)
      }
      if (keys.has(key)) return false
      keys.add(key)
      return true
    },
    clear(sessionID) {
      sessions.delete(sessionID)
    },
  }
}

const ABORT_NAMES = new Set(["AbortError", "DOMException"])

export function isExplicitRuntimeFallbackAbort(error: unknown): boolean {
  return isRecord(error) && error.isAbort === true
}

export function isRuntimeFallbackAbort(error: unknown): boolean {
  if (!isRecord(error)) return false
  const name = typeof error.name === "string" ? error.name : ""
  return ABORT_NAMES.has(name) || isExplicitRuntimeFallbackAbort(error)
}

export function resolveRuntimeFallbackSessionID(props: unknown): string {
  return resolveSessionLineageProperties(props)?.sessionID ?? ""
}

export function resolveRuntimeFallbackAgent(props: unknown): string | undefined {
  if (!isRecord(props)) return undefined
  if (typeof props.agent === "string") return props.agent
  if (isRecord(props.agent) && typeof props.agent.name === "string") return props.agent.name
  return undefined
}

export function resolveEventModelIdentity(props: unknown): ModelIdentity | null {
  if (!isRecord(props) || !isRecord(props.model)) return null
  const providerID = typeof props.model.providerID === "string" ? props.model.providerID : ""
  const modelID = typeof props.model.modelID === "string" ? props.model.modelID : ""
  return providerID && modelID ? { providerID, modelID } : null
}

export function parseModelIdentity(value: string | null | undefined): ModelIdentity | null {
  if (!value) return null
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return null
  return { providerID: value.slice(0, slash), modelID: value.slice(slash + 1) }
}

export function resolveParentSessionID(props: unknown): string | undefined {
  return resolveSessionLineageProperties(props)?.parentSessionID
}

function matchingEntry(
  requirement: ModelRequirement | null | undefined,
  identity: ModelIdentity,
): FallbackEntry | undefined {
  if (!requirement) return undefined
  return requirement.fallbackChain.find((entry) =>
    entryExactlyMatchesModel(entry, identity.providerID, identity.modelID),
  )
    ?? matchRequirementSuccessor(requirement, identity.providerID, identity.modelID)
    ?? requirement.fallbackChain.find((entry) =>
      entryMatchesModel(entry, identity.providerID, identity.modelID),
    )
}

export function applyRequirementDefaults(
  requirement: ModelRequirement | null | undefined,
  entry: FallbackEntry,
): FallbackEntry {
  let resolved = entry
  if (resolved.reasoning === undefined && requirement?.reasoning !== undefined) {
    resolved = { ...resolved, reasoning: requirement.reasoning }
  }
  if (resolved.variant === undefined && requirement?.variant !== undefined) {
    resolved = { ...resolved, variant: requirement.variant }
  }
  return resolved
}

/**
 * Build a retry target that retains the selected chain entry's inference
 * metadata while pinning dispatch to the provider/model that actually failed.
 */
export function resolveRetryTarget(
  requirement: ModelRequirement | null | undefined,
  identity: ModelIdentity,
): Subagent429Target {
  const template = matchingEntry(requirement, identity)
  const base = applyRequirementDefaults(
    requirement,
    template ?? { providers: [identity.providerID], model: identity.modelID },
  )
  const entry: FallbackEntry = { ...base, providers: [identity.providerID], model: identity.modelID }
  return { providerID: identity.providerID, modelID: identity.modelID, entry }
}

export function chainHeadIdentity(requirement: ModelRequirement | null): ModelIdentity | null {
  const head = requirement?.fallbackChain[0]
  const providerID = head?.providers[0]
  return head && providerID ? { providerID, modelID: head.model } : null
}

export function getOrCreateFallbackState(
  sessionStates: Map<string, FallbackState>,
  sessionID: string,
  requirement: ModelRequirement,
  identity: ModelIdentity,
  snapshotId: number,
): FallbackState {
  const existing = sessionStates.get(sessionID)
  if (existing?.snapshotId === snapshotId) return existing

  const initialKey = modelKey(identity.providerID, identity.modelID)
  const state = createFallbackState(initialKey, snapshotId)
  state.activeModel = initialKey
  const matched = matchingEntry(requirement, identity)
  // A synthesized successor is deliberately not an in-chain entry, so indexOf
  // preserves -1 and starts the next fallback at the effective chain head.
  state.fallbackIndex = matched ? requirement.fallbackChain.indexOf(matched) : -1
  sessionStates.set(sessionID, state)
  return state
}

export type RuntimeFallbackSessionLifecycle = {
  beginSession: (sessionID: string) => number
  hasSession: (sessionID: string) => boolean
  invalidateSession: (sessionID: string) => void
  currentGeneration: (sessionID: string) => number
  isCurrent: (sessionID: string, generation: number) => boolean
  trackDispatch: <T>(sessionID: string, generation: number, promise: Promise<T>) => Promise<T>
}

export function createRuntimeFallbackSessionLifecycle(): RuntimeFallbackSessionLifecycle {
  const sessionGenerations = new Map<string, number>()
  let nextGeneration = 0
  const beginSession = (sessionID: string): number => {
    const generation = ++nextGeneration
    sessionGenerations.set(sessionID, generation)
    return generation
  }
  const hasSession = (sessionID: string): boolean => sessionGenerations.has(sessionID)
  const invalidateSession = (sessionID: string): void => {
    nextGeneration++
    sessionGenerations.delete(sessionID)
  }
  const currentGeneration = (sessionID: string): number =>
    sessionGenerations.get(sessionID) ?? beginSession(sessionID)
  const isCurrent = (sessionID: string, generation: number): boolean =>
    sessionGenerations.get(sessionID) === generation
  const trackDispatch = <T>(_sessionID: string, _generation: number, promise: Promise<T>): Promise<T> => promise

  return {
    beginSession,
    hasSession,
    invalidateSession,
    currentGeneration,
    isCurrent,
    trackDispatch,
  }
}
