import { log as defaultLog } from "../shared/logger.ts"
import type { FallbackEntry } from "../shared/types.ts"
import type { FallbackCandidateBlocker, PeekResult } from "./fallback-state.ts"
import type { RuntimeFallbackConfig } from "../config/schema.ts"
import { canonicalizeReviewAgentName } from "../review-agents/names.ts"

export type Subagent429Scope = "model" | "provider"
export type Subagent429Target = { providerID: string; modelID: string; entry: FallbackEntry }
export type Subagent429Scheduler = { schedule(delayMs: number, run: () => Promise<void>): () => void }
export type Subagent429DispatchInput = {
  sessionID: string
  snapshotId: number
  agent?: string
  target: Subagent429Target
  reason: string
}
export type Subagent429PreparedSwitch = {
  target: Subagent429Target
  attempt: number
  snapshotId: number
  commit: () => void
}
export type Subagent429PrepareFailure = Extract<PeekResult, { ok: false }>["reason"] | "dispatch-failed"
export type Subagent429PrepareResult =
  | { ok: true; prepared: Subagent429PreparedSwitch }
  | { ok: false; reason: Subagent429PrepareFailure }
export type Subagent429ErrorInput = {
  sessionID: string
  snapshotId: number
  agent?: string
  target: Subagent429Target
  classification: { reason: string; recoveryDelayMs?: number }
  runtimeConfig: RuntimeFallbackConfig
  prepareSwitch: (
    failedTarget: Subagent429Target,
    isCandidateBlocked: FallbackCandidateBlocker,
  ) => Subagent429PrepareResult
}
export type Subagent429GenericHandoff = (activeTarget: Subagent429Target) => Promise<void>
export type Subagent429OtherErrorInput = {
  sessionID: string
  snapshotId: number
  runGenericFallback: Subagent429GenericHandoff
}
export type Queued429 = {
  kind: "429"
  snapshotId: number
  dispatchGeneration: number
  input: Subagent429ErrorInput
  errorIdleObserved: boolean
}
export type QueuedOtherError = {
  kind: "other"
  snapshotId: number
  dispatchGeneration: number
  runGenericFallback: Subagent429GenericHandoff
}
export type QueuedOutcome = Queued429 | QueuedOtherError
export type Subagent429Decision =
  | { handled: false }
  | { handled: true; action: "retry-gated"; delayMs: number; retryOrdinal: number; scope: Subagent429Scope }
  | { handled: true; action: "switch-gated"; attempt: number; target: Subagent429Target }
  | { handled: true; action: "queued-429"; dispatchGeneration: number }
  | { handled: true; action: "duplicate-outcome"; dispatchGeneration: number }
  | { handled: true; action: "observe-only" }
  | { handled: true; action: "stopped"; reason: Subagent429PrepareFailure | "dispatch-unavailable" }
export type Subagent429OtherErrorDecision =
  | { handled: false }
  | { handled: true; action: "queued-other-error"; dispatchGeneration: number }
  | { handled: true; action: "duplicate-outcome"; dispatchGeneration: number }
export type Subagent429IdleResult = {
  kind:
    | "untracked"
    | "initial-succeeded"
    | "error-idle-observed"
    | "dispatch-idle-observed"
    | "queued-error-idle-observed"
    | "retry-succeeded"
  suppressIdleContinuation: boolean
}

// --- Durable interruption correlation types (additive) ---

export type SubagentInterruptionCorrelation = {
  childSessionID: string
  parentSessionID: string
  callID?: string
  agent?: string
  taskID?: string
  explicitlyAborted: boolean
}

export type SubagentSessionLineageInput = {
  childSessionID: string
  parentSessionID: string
  agent?: string
}

export type SubagentTaskPartEvidence = {
  childSessionID: string
  parentSessionID: string
  parentPartID?: string
  callID?: string
  agent?: string
  taskID?: string
}

export type SubagentCorrelationLookup = {
  childSessionID?: string
  parentSessionID?: string
  parentPartID?: string
  taskID?: string
}

export type Subagent429Controller = {
  onSessionCreated(sessionID: string, isChild: boolean, snapshotId: number): void
  on429(input: Subagent429ErrorInput): Subagent429Decision
  onOtherError(input: Subagent429OtherErrorInput): Subagent429OtherErrorDecision
  onIdle(sessionID: string, snapshotId: number): Subagent429IdleResult
  onDeleted(sessionID: string): void
  getActiveDispatchTarget(sessionID: string, snapshotId: number): Subagent429Target | undefined
  recordSessionLineage(input: SubagentSessionLineageInput): "recorded" | "untracked"
  recordTaskPart(input: SubagentTaskPartEvidence): "recorded" | "duplicate" | "untracked"
  markExplicitAbort(childSessionID: string): void
  getInterruptionCorrelation(input: SubagentCorrelationLookup): Readonly<SubagentInterruptionCorrelation> | undefined
  claimInterruptionNotice(input: SubagentCorrelationLookup): boolean
}
export type Subagent429ControllerDeps = {
  isCurrentSnapshot: (snapshotId: number) => boolean
  scheduler?: Subagent429Scheduler
  clock?: () => number
  random?: () => number
  dispatchRetry?: (input: Subagent429DispatchInput) => Promise<boolean>
  logger?: Pick<typeof defaultLog, "debug" | "info" | "warn">
}

const MAX_RECOVERY_HINT_MS = 600_000
type ScopeInfo = { key: string; scope: Subagent429Scope }
function scopeFor(target: Subagent429Target, config: RuntimeFallbackConfig): ScopeInfo {
  const scope = config.subagent429.providerScopes[target.providerID] ?? "model"
  return scope === "provider"
    ? { key: `provider:${target.providerID}`, scope }
    : { key: `model:${target.providerID}/${target.modelID}`, scope }
}
function scheduleDelay(retriesUsed: number, recoveryDelayMs: number | undefined, random: () => number): number {
  if (recoveryDelayMs !== undefined) return recoveryDelayMs > MAX_RECOVERY_HINT_MS ? 0 : Math.max(0, Math.floor(recoveryDelayMs))
  const raw = Math.min(30_000, 1_000 * 2 ** retriesUsed)
  return Math.floor(raw / 2 + random() * raw / 2)
}
function recoveryDeadline(observedAt: number, recoveryDelayMs: number | undefined): number | undefined {
  return recoveryDelayMs !== undefined && recoveryDelayMs > 0 ? observedAt + recoveryDelayMs : undefined
}
function blockedUntil(last: number | undefined, now: number, cooldownSeconds: number): number {
  return last !== undefined && last > now ? last : now + cooldownSeconds * 1_000
}
function candidateBlocker(blocked: ReadonlyMap<string, number>, config: RuntimeFallbackConfig, clock: () => number): FallbackCandidateBlocker {
  return (entry) => {
    const target: Subagent429Target = { providerID: entry.providers[0] ?? "", modelID: entry.model, entry }
    return (blocked.get(scopeFor(target, config).key) ?? 0) > clock()
  }
}

type Session429Deps = {
  scheduler: Subagent429Scheduler
  clock: () => number
  random: () => number
  isCurrentSnapshot: (snapshotId: number) => boolean
  dispatchRetry?: (input: Subagent429DispatchInput) => Promise<boolean>
  logger: { debug(...args: unknown[]): void; info(...args: unknown[]): void; warn(...args: unknown[]): void }
}

const defaultScheduler: Subagent429Scheduler = {
  schedule(delayMs, run) {
    const handle = setTimeout(() => { void run() }, delayMs)
    return () => clearTimeout(handle)
  },
}

const INACTIVE_CORRELATION_GRACE_MS = 5 * 60_000
const MAX_INACTIVE_CORRELATION_RECORDS = 256

type DurableChildRecord = {
  correlation?: SubagentInterruptionCorrelation
  retry?: Session429State
  inactiveSince?: number
  seenParentParts: Set<string>
  parentEvidenceIDs: Set<string>
  claimedNotices: Set<string>
}

export function createSubagent429Controller(deps: Subagent429ControllerDeps): Subagent429Controller {
  const sessions = new Map<string, DurableChildRecord>()
  const clock = deps.clock ?? Date.now
  const stateDeps: Session429Deps = {
    scheduler: deps.scheduler ?? defaultScheduler,
    clock,
    random: deps.random ?? Math.random,
    isCurrentSnapshot: deps.isCurrentSnapshot,
    ...(deps.dispatchRetry === undefined ? {} : { dispatchRetry: deps.dispatchRetry }),
    logger: deps.logger ?? defaultLog,
  }

  function markInactive(record: DurableChildRecord): void {
    record.inactiveSince = clock()
  }

  function pruneInactiveRecords(): void {
    const now = clock()
    for (const [sessionID, record] of sessions) {
      if (record.retry !== undefined || record.inactiveSince === undefined) continue
      if (now - record.inactiveSince >= INACTIVE_CORRELATION_GRACE_MS) sessions.delete(sessionID)
    }

    const inactive = [...sessions.entries()]
      .filter(([, record]) => record.retry === undefined)
      .sort(([, left], [, right]) => (left.inactiveSince ?? now) - (right.inactiveSince ?? now))
    for (const [sessionID] of inactive.slice(0, Math.max(0, inactive.length - MAX_INACTIVE_CORRELATION_RECORDS))) {
      sessions.delete(sessionID)
    }
  }

  function createRetryState(sessionID: string, record: DurableChildRecord, snapshotId: number): Session429State {
    let retry!: Session429State
    retry = new Session429State(
      sessionID,
      snapshotId,
      stateDeps,
      () => {
        const current = sessions.get(sessionID)
        return current === record && current.retry === retry
      },
      () => {
        // Stop callback clears only retry state. Preserve durable correlation
        // for the bounded late-event grace window; lazy public-path pruning
        // removes it when OpenCode omits session.deleted.
        const current = sessions.get(sessionID)
        if (current === record && current.retry === retry) {
          current.retry = undefined
          markInactive(current)
        }
      },
    )
    return retry
  }

  function dedupKey(input: SubagentTaskPartEvidence): string {
    const identity = input.parentPartID ?? input.callID ?? input.taskID ?? input.childSessionID
    return `${input.parentSessionID}:${identity}`
  }

  function findRecord(input: SubagentCorrelationLookup): DurableChildRecord | undefined {
    let record = input.childSessionID === undefined ? undefined : sessions.get(input.childSessionID)
    if (!record && input.taskID !== undefined) {
      for (const candidate of sessions.values()) {
        if (candidate.correlation?.taskID === input.taskID) { record = candidate; break }
      }
    }
    if (!record?.correlation) return undefined
    if (input.parentSessionID !== undefined && record.correlation.parentSessionID !== input.parentSessionID) return undefined
    if (input.parentPartID !== undefined && !record.parentEvidenceIDs.has(input.parentPartID)) return undefined
    return record
  }

  function createCorrelation(childSessionID: string, parentSessionID: string, agent?: string): SubagentInterruptionCorrelation {
    const canonical = agent === undefined ? undefined : (canonicalizeReviewAgentName(agent) ?? agent)
    return { childSessionID, parentSessionID, ...(canonical === undefined ? {} : { agent: canonical }), explicitlyAborted: false }
  }

  return {
    onSessionCreated(sessionID, isChild, snapshotId) {
      pruneInactiveRecords()
      // OpenCode can replay session.created while the child remains active.
      // Preserve its retry state and durable correlation in that case. A
      // session.deleted call removes the record, so delete→recreate still
      // starts a fresh lifecycle below.
      if (sessions.has(sessionID)) return
      if (!isChild) return
      const record: DurableChildRecord = {
        seenParentParts: new Set(),
        parentEvidenceIDs: new Set(),
        claimedNotices: new Set(),
      }
      record.retry = createRetryState(sessionID, record, snapshotId)
      sessions.set(sessionID, record)
    },
    on429(input) {
      pruneInactiveRecords()
      const record = sessions.get(input.sessionID)
      const previousRetry = record?.retry
      let retry = previousRetry
      if (retry && (!retry.matchesSnapshot(input.snapshotId) || !deps.isCurrentSnapshot(input.snapshotId))) {
        retry.stop()
        retry = undefined
      }
      if (!retry && previousRetry && record && deps.isCurrentSnapshot(input.snapshotId)) {
        retry = createRetryState(input.sessionID, record, input.snapshotId)
        record.retry = retry
      }
      const decision = retry?.on429(input) ?? { handled: false }
      pruneInactiveRecords()
      return decision
    },
    onOtherError(input) {
      pruneInactiveRecords()
      const retry = sessions.get(input.sessionID)?.retry
      if (retry && (!retry.matchesSnapshot(input.snapshotId) || !deps.isCurrentSnapshot(input.snapshotId))) {
        retry.stop()
        pruneInactiveRecords()
        return { handled: false }
      }
      const decision = retry?.onOtherError(input) ?? { handled: false }
      pruneInactiveRecords()
      return decision
    },
    onIdle(sessionID, snapshotId) {
      pruneInactiveRecords()
      const retry = sessions.get(sessionID)?.retry
      if (retry && (!retry.matchesSnapshot(snapshotId) || !deps.isCurrentSnapshot(snapshotId))) {
        retry.stop()
        pruneInactiveRecords()
        return { kind: "untracked", suppressIdleContinuation: false }
      }
      const result = retry?.onIdle() ?? { kind: "untracked", suppressIdleContinuation: false }
      pruneInactiveRecords()
      return result
    },
    onDeleted(sessionID) {
      pruneInactiveRecords()
      const record = sessions.get(sessionID)
      record?.retry?.stop()
      sessions.delete(sessionID)
    },
    getActiveDispatchTarget(sessionID, snapshotId) {
      pruneInactiveRecords()
      const retry = sessions.get(sessionID)?.retry
      if (!retry) return undefined
      if (!retry.matchesSnapshot(snapshotId) || !deps.isCurrentSnapshot(snapshotId)) {
        retry.stop()
        pruneInactiveRecords()
        return undefined
      }
      return retry.activeTarget()
    },
    recordSessionLineage(input) {
      pruneInactiveRecords()
      const record = sessions.get(input.childSessionID)
      if (!record) return "untracked"
      // Canonicalize a supplied runtime review-agent alias (e.g.
      // oracle-second -> oracle-2nd). Other agent names are preserved.
      const canonicalAgent = input.agent === undefined
        ? undefined
        : (canonicalizeReviewAgentName(input.agent) ?? input.agent)
      record.correlation = createCorrelation(input.childSessionID, input.parentSessionID, canonicalAgent)
      return "recorded"
    },
    recordTaskPart(input) {
      pruneInactiveRecords()
      const record = sessions.get(input.childSessionID)
      if (!record) return "untracked"
      // Require matching child/parent lineage. The correlation must already
      // exist (recordSessionLineage ran first) OR this is the first evidence
      // for an already-tracked child - either way the child/parent must match.
      if (record.correlation) {
        if (record.correlation.childSessionID !== input.childSessionID
          || record.correlation.parentSessionID !== input.parentSessionID) {
          return "untracked"
        }
      } else {
        // No correlation yet - create one from the task part evidence. This
        // supports the "part-first" arrival order where recordSessionLineage
        // ran but the correlation was empty, OR (defensively) a child that
        // was tracked but had no lineage recorded. The child/parent match is
        // implicitly satisfied because the record exists for input.childSessionID.
        record.correlation = createCorrelation(input.childSessionID, input.parentSessionID, input.agent)
      }
      if (record.retry === undefined) markInactive(record)
      const key = dedupKey(input)
      if (record.seenParentParts.has(key)) return "duplicate"
      record.seenParentParts.add(key)
      // Store parent evidence IDs for parentPartID and callID lookups. A
      // provider callID is never stored without the parent-session constraint
      // (the constraint is enforced by the correlation match above).
      if (input.parentPartID !== undefined) record.parentEvidenceIDs.add(input.parentPartID)
      if (input.callID !== undefined) record.parentEvidenceIDs.add(input.callID)
      // Copy taskID only when evidence supplied one - never fabricate from childSessionID.
      if (input.taskID !== undefined) record.correlation.taskID = input.taskID
      if (input.callID !== undefined && record.correlation.callID === undefined) {
        record.correlation.callID = input.callID
      }
      if (input.agent !== undefined && record.correlation.agent === undefined) {
        const canonical = canonicalizeReviewAgentName(input.agent) ?? input.agent
        record.correlation.agent = canonical
      }
      return "recorded"
    },
    markExplicitAbort(childSessionID) {
      pruneInactiveRecords()
      const record = sessions.get(childSessionID)
      if (!record) return
      if (record.correlation) record.correlation.explicitlyAborted = true
      // Stop retry/timers/generation but preserve durable correlation.
      // The identity-checked stop callback clears record.retry only.
      record.retry?.stop()
      if (record.retry === undefined) markInactive(record)
      pruneInactiveRecords()
    },
    getInterruptionCorrelation(input) {
      pruneInactiveRecords()
      return findRecord(input)?.correlation
    },
    claimInterruptionNotice(input) {
      pruneInactiveRecords()
      // Requires a resolved non-aborted correlation and an explicit lookup.taskID.
      if (input.taskID === undefined) return false
      const record = findRecord(input)
      if (!record?.correlation) return false
      const correlation = record.correlation
      if (correlation.explicitlyAborted) return false
      // When correlation already stores a task ID, the explicit value must match.
      if (correlation.taskID !== undefined && correlation.taskID !== input.taskID) {
        return false
      }
      // When correlation has no stored taskID, accept the explicit output-adapter
      // taskID without rewriting it as a child ID.
      const claimKey = `${correlation.parentSessionID}:${input.parentPartID ?? input.taskID}`
      if (record.claimedNotices.has(claimKey)) return false
      record.claimedNotices.add(claimKey)
      return true
    },
  }
}

type RetryDispatch = { kind: "retry"; snapshotId: number; target: Subagent429Target; agent?: string; reason: string; scope: Subagent429Scope; scopeKey: string; retriesUsed: number; retryOrdinal: number }
type SwitchDispatch = { kind: "switch"; snapshotId: number; target: Subagent429Target; agent?: string; reason: string; prepared: Subagent429PreparedSwitch }
type PreparedDispatch = RetryDispatch | SwitchDispatch
type PendingGate = { generation: number; snapshotId: number; delayReady: boolean; errorIdleObserved: boolean; started: boolean; dispatch: PreparedDispatch; cancel?: () => void }
type ActiveDispatch = { generation: number; snapshotId: number; dispatch: PreparedDispatch; idleObserved: boolean; queuedOutcome?: QueuedOutcome; settled: boolean; accounted: boolean }

class Session429State {
  private readonly sessionID: string
  readonly snapshotId: number
  private readonly deps: Session429Deps
  private readonly isLive: () => boolean
  private readonly remove: () => void
  private generation = 0
  private initialPending = true
  private pending?: PendingGate
  private active?: ActiveDispatch
  private readonly retryCounts = new Map<string, number>()
  private readonly blocked = new Map<string, number>()
  private readonly lastRecoveryDeadlines = new Map<string, number>()
  constructor(sessionID: string, snapshotId: number, deps: Session429Deps, isLive: () => boolean, remove: () => void) {
    this.sessionID = sessionID
    this.snapshotId = snapshotId
    this.deps = deps
    this.isLive = isLive
    this.remove = remove
  }

  matchesSnapshot(snapshotId: number): boolean { return this.snapshotId === snapshotId }
  activeTarget(): Subagent429Target | undefined { return this.active?.dispatch.target }
  stop(): void {
    if (!this.isLive()) return
    this.generation += 1
    this.pending?.cancel?.()
    this.pending = undefined
    this.active = undefined
    this.remove()
  }
  on429(input: Subagent429ErrorInput): Subagent429Decision {
    if (!this.matchesSnapshot(input.snapshotId) || this.stopIfSnapshotStale()) return { handled: false }
    const restricted = this.restriction(input)
    if (restricted) return restricted
    if (this.active) return this.queue429(input, this.active)
    if (this.pending) return { handled: true, action: "duplicate-outcome", dispatchGeneration: this.generation }
    return this.process429(input, false)
  }
  onOtherError(input: Subagent429OtherErrorInput): Subagent429OtherErrorDecision {
    if (!this.matchesSnapshot(input.snapshotId) || this.stopIfSnapshotStale()) return { handled: false }
    const active = this.active
    if (!active) { this.stop(); return { handled: false } }
    if (active.queuedOutcome) return { handled: true, action: "duplicate-outcome", dispatchGeneration: active.generation }
    active.queuedOutcome = { kind: "other", snapshotId: input.snapshotId, dispatchGeneration: active.generation, runGenericFallback: input.runGenericFallback }
    if (active.settled) this.processQueued(active)
    return { handled: true, action: "queued-other-error", dispatchGeneration: active.generation }
  }
  onIdle(): Subagent429IdleResult {
    if (this.stopIfSnapshotStale()) return { kind: "untracked", suppressIdleContinuation: false }
    if (this.initialPending) { this.stop(); return { kind: "initial-succeeded", suppressIdleContinuation: false } }
    if (this.pending) { this.pending.errorIdleObserved = true; this.maybeStart(this.pending); return { kind: "error-idle-observed", suppressIdleContinuation: true } }
    const active = this.active
    if (!active) return { kind: "untracked", suppressIdleContinuation: false }
    if (active.queuedOutcome?.kind === "429") {
      active.queuedOutcome.errorIdleObserved = true
      return { kind: "queued-error-idle-observed", suppressIdleContinuation: true }
    }
    active.idleObserved = true
    if (active.settled && !active.queuedOutcome) { this.stop(); return { kind: "retry-succeeded", suppressIdleContinuation: false } }
    return { kind: "dispatch-idle-observed", suppressIdleContinuation: true }
  }
  private restriction(input: Subagent429ErrorInput): Subagent429Decision | undefined {
    const config = input.runtimeConfig
    if (!config.subagent429.enabled || !config.enabled) { this.stop(); return { handled: false } }
    if (!config.dispatch) { this.deps.logger.info("subagent429 observe-only", this.logTarget(input.target)); this.stop(); return { handled: true, action: "observe-only" } }
    if (this.deps.dispatchRetry) return undefined
    this.deps.logger.warn("subagent429 dispatch stopped", { ...this.logTarget(input.target), reason: "dispatch-unavailable" })
    this.stop(); return { handled: true, action: "stopped", reason: "dispatch-unavailable" }
  }
  private process429(input: Subagent429ErrorInput, errorIdleObserved: boolean): Subagent429Decision {
    if (!this.matchesSnapshot(input.snapshotId) || this.stopIfSnapshotStale()) return { handled: false }
    const restricted = this.restriction(input); if (restricted) return restricted
    this.initialPending = false
    const scope = scopeFor(input.target, input.runtimeConfig)
    const retriesUsed = this.retryCounts.get(scope.key) ?? 0
    const now = this.deps.clock(); const deadline = recoveryDeadline(now, input.classification.recoveryDelayMs)
    if (deadline !== undefined) this.lastRecoveryDeadlines.set(scope.key, deadline)
    if (retriesUsed >= input.runtimeConfig.subagent429.maxRetries) {
      this.blocked.set(scope.key, blockedUntil(this.lastRecoveryDeadlines.get(scope.key), now, input.runtimeConfig.cooldownSeconds))
      const prepared = input.prepareSwitch(input.target, candidateBlocker(this.blocked, input.runtimeConfig, this.deps.clock))
      if (!prepared.ok) { this.deps.logger.warn("subagent429 switch stopped", { ...this.logTarget(input.target), reason: prepared.reason }); this.stop(); return { handled: true, action: "stopped", reason: prepared.reason } }
      if (prepared.prepared.snapshotId !== input.snapshotId) { this.stop(); return { handled: false } }
      const dispatch: SwitchDispatch = { kind: "switch", snapshotId: prepared.prepared.snapshotId, target: prepared.prepared.target, ...(input.agent === undefined ? {} : { agent: input.agent }), reason: input.classification.reason, prepared: prepared.prepared }
      this.installGate(dispatch, 0, errorIdleObserved)
      return { handled: true, action: "switch-gated", attempt: prepared.prepared.attempt, target: dispatch.target }
    }
    const delayMs = scheduleDelay(retriesUsed, input.classification.recoveryDelayMs, this.deps.random)
    const dispatch: RetryDispatch = { kind: "retry", snapshotId: input.snapshotId, target: input.target, ...(input.agent === undefined ? {} : { agent: input.agent }), reason: input.classification.reason, scope: scope.scope, scopeKey: scope.key, retriesUsed, retryOrdinal: retriesUsed + 1 }
    this.installGate(dispatch, delayMs, errorIdleObserved)
    return { handled: true, action: "retry-gated", delayMs, retryOrdinal: dispatch.retryOrdinal, scope: dispatch.scope }
  }
  private queue429(input: Subagent429ErrorInput, active: ActiveDispatch): Subagent429Decision {
    if (active.queuedOutcome) return { handled: true, action: "duplicate-outcome", dispatchGeneration: active.generation }
    active.queuedOutcome = { kind: "429", snapshotId: input.snapshotId, dispatchGeneration: active.generation, input, errorIdleObserved: false }
    if (active.settled) this.processQueued(active)
    return { handled: true, action: "queued-429", dispatchGeneration: active.generation }
  }
  private installGate(dispatch: PreparedDispatch, delayMs: number, errorIdleObserved: boolean): void {
    if (!this.matchesSnapshot(dispatch.snapshotId) || this.stopIfSnapshotStale()) return
    this.pending?.cancel?.()
    const generation = ++this.generation
    const gate: PendingGate = { generation, snapshotId: dispatch.snapshotId, delayReady: false, errorIdleObserved, started: false, dispatch }
    this.pending = gate
    gate.cancel = this.deps.scheduler.schedule(delayMs, async () => {
      if (this.stopIfSnapshotStale() || this.pending !== gate || this.generation !== generation) return
      gate.delayReady = true; this.maybeStart(gate)
    })
    this.maybeStart(gate)
  }
  private maybeStart(gate: PendingGate): void {
    if (this.stopIfSnapshotStale() || this.pending !== gate || gate.started || !gate.delayReady || !gate.errorIdleObserved) return
    gate.started = true; gate.cancel?.(); this.pending = undefined
    const active: ActiveDispatch = { generation: ++this.generation, snapshotId: gate.snapshotId, dispatch: gate.dispatch, idleObserved: false, settled: false, accounted: false }
    this.active = active; void this.settle(active)
  }
  private async settle(active: ActiveDispatch): Promise<void> {
    if (!this.isCurrent(active)) { this.stop(); return }
    let dispatched = false
    try { dispatched = await this.deps.dispatchRetry!({ sessionID: this.sessionID, snapshotId: active.snapshotId, ...(active.dispatch.agent === undefined ? {} : { agent: active.dispatch.agent }), target: active.dispatch.target, reason: active.dispatch.reason }) } catch { dispatched = false }
    if (!this.isCurrent(active)) { this.stop(); return }
    active.settled = true
    if ((dispatched || active.queuedOutcome !== undefined) && !active.accounted && !this.account(active)) return
    if (active.queuedOutcome) return this.processQueued(active)
    if (active.idleObserved || !dispatched) this.stop()
  }
  private processQueued(active: ActiveDispatch): void {
    const outcome = active.queuedOutcome; if (!outcome) return
    if (!this.isCurrent(active) || outcome.snapshotId !== active.snapshotId) { this.stop(); return }
    this.active = undefined
    if (outcome.kind === "other") { this.stop(); void outcome.runGenericFallback(active.dispatch.target).catch(() => this.deps.logger.warn("subagent429 generic handoff failed")); return }
    this.process429({ ...outcome.input, snapshotId: outcome.snapshotId, target: active.dispatch.target }, outcome.errorIdleObserved)
  }
  private account(active: ActiveDispatch): boolean {
    if (!this.isCurrent(active)) { this.stop(); return false }
    active.accounted = true
    if (active.dispatch.kind === "retry") this.retryCounts.set(active.dispatch.scopeKey, active.dispatch.retriesUsed + 1)
    else active.dispatch.prepared.commit()
    return true
  }
  private isCurrent(active: ActiveDispatch): boolean { return this.isSnapshotCurrent() && this.active === active && active.generation === this.generation && active.snapshotId === this.snapshotId }
  private isSnapshotCurrent(): boolean { return this.isLive() && this.deps.isCurrentSnapshot(this.snapshotId) }
  private stopIfSnapshotStale(): boolean { if (this.isSnapshotCurrent()) return false; this.stop(); return true }
  private logTarget(target: Subagent429Target): { sessionID: string; providerID: string; modelID: string } { return { sessionID: this.sessionID, providerID: target.providerID, modelID: target.modelID } }
}
