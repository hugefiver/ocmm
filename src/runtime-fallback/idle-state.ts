export type IdleSessionData = {
  aborted: boolean
  continuationCount: number
  idleStoppedByNonRetryableRequest?: boolean
}

type IdleSessionRecord = {
  generation: number
  lifecycle: "lazy" | "observed" | "deleted"
  data?: IdleSessionData
  leased: boolean
}

export type IdleContinuationState = {
  globalEnabled: boolean
  sessionOverrides: Map<string, boolean>
  records: Map<string, IdleSessionRecord>
  nextGeneration: number
}

export type IdleContinuationLease = {
  isCurrent(): boolean
  release(): void
}

export function createIdleContinuationState(): IdleContinuationState {
  return { globalEnabled: false, sessionOverrides: new Map(), records: new Map(), nextGeneration: 0 }
}

export function isIdleContinuationEnabled(state: IdleContinuationState, sessionID: string): boolean {
  return state.sessionOverrides.get(sessionID) ?? state.globalEnabled
}

function recordFor(state: IdleContinuationState, sessionID: string): IdleSessionRecord {
  let record = state.records.get(sessionID)
  if (!record) {
    record = { generation: ++state.nextGeneration, lifecycle: "lazy", leased: false }
    state.records.set(sessionID, record)
  }
  return record
}

export function getSessionData(state: IdleContinuationState, sessionID: string): IdleSessionData {
  const record = recordFor(state, sessionID)
  return (record.data ??= { aborted: false, continuationCount: 0 })
}

export function beginIdleSession(state: IdleContinuationState, sessionID: string): void {
  const record = recordFor(state, sessionID)
  if (record.lifecycle === "observed") return
  record.generation = ++state.nextGeneration
  record.data = undefined
  record.leased = false
  record.lifecycle = "observed"
}

export function invalidateIdleSession(state: IdleContinuationState, sessionID: string): void {
  const record = recordFor(state, sessionID)
  record.generation = ++state.nextGeneration
  record.data = undefined
  record.leased = false
  record.lifecycle = "deleted"
  state.sessionOverrides.delete(sessionID)
}

export function acquireIdleContinuationLease(
  state: IdleContinuationState,
  sessionID: string,
): IdleContinuationLease | undefined {
  const record = recordFor(state, sessionID)
  if (record.lifecycle === "deleted" || record.leased) return undefined
  const generation = record.generation
  record.leased = true
  const isCurrent = (): boolean => {
    const current = state.records.get(sessionID)
    return current === record && current.generation === generation && current.leased
  }
  return {
    isCurrent,
    release() {
      if (isCurrent()) record.leased = false
    },
  }
}

export function markSessionAborted(state: IdleContinuationState, sessionID: string): void {
  const record = recordFor(state, sessionID)
  if (record.lifecycle === "deleted") return
  record.generation = ++state.nextGeneration
  record.leased = false
  getSessionData(state, sessionID).aborted = true
}

export function markSessionIdleStoppedByNonRetryableRequest(
  state: IdleContinuationState,
  sessionID: string,
): void {
  const record = recordFor(state, sessionID)
  if (record.lifecycle === "deleted") return
  record.generation = ++state.nextGeneration
  record.leased = false
  getSessionData(state, sessionID).idleStoppedByNonRetryableRequest = true
}

export function clearSession(state: IdleContinuationState, sessionID: string): void {
  state.records.delete(sessionID)
  state.sessionOverrides.delete(sessionID)
}

export const DEFAULT_CONTINUATION_PROMPT =
  "Your todo list has unfinished items. Continue with the next pending or in-progress task. Do not ask for confirmation — proceed."
