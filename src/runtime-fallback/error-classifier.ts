import type { RuntimeFallbackConfig } from "../config/schema.ts"
import { isRecord } from "../shared/logger.ts"

export type ErrorClassification = {
  retryable: boolean
  reason: string
  statusCode?: number
  errorName?: string
  message: string
  recoveryDelayMs?: number
}

export type BoundedErrorShape = { statusCodes: number[]; names: string[]; messages: string[] }

function statusOf(value: unknown): number | undefined {
  if (!isRecord(value)) return undefined
  const raw = value.status ?? value.statusCode ?? value.code
  if (typeof raw === "number") return raw
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) return Number(raw)
  return undefined
}

function walk(error: unknown, visit: (record: Record<string, unknown>) => void, maxDepth = 3): void {
  let current: unknown = error
  for (let depth = 0; depth <= maxDepth && isRecord(current); depth += 1) {
    visit(current)
    current = current.error ?? current.cause ?? current.data
  }
}

export function readBoundedErrorShape(error: unknown, maxDepth = 3): BoundedErrorShape {
  const output: BoundedErrorShape = { statusCodes: [], names: [], messages: [] }
  const add = <T>(values: T[], value: T | undefined): void => {
    if (value !== undefined && !values.includes(value)) values.push(value)
  }
  if (typeof error === "string") output.messages.push(error)
  walk(error, (record) => {
    add(output.statusCodes, statusOf(record))
    if (typeof record.name === "string") add(output.names, record.name)
    if (typeof record.message === "string") add(output.messages, record.message)
  }, maxDepth)
  return output
}

function parseRetryAfter(value: unknown, now: number): number | undefined {
  if (typeof value === "number") return value > 0 ? value * 1000 : undefined
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1000
  const timestamp = Date.parse(trimmed)
  const delay = timestamp - now
  return Number.isFinite(timestamp) && delay > 0 ? delay : undefined
}

export function extractRecoveryDelayMs(error: unknown, now = Date.now()): number | undefined {
  const delays: number[] = []
  walk(error, (record) => {
    const retryAfter = record.retryAfter ?? record.retryAfterMs
    if (retryAfter !== undefined) {
      const delay = record.retryAfterMs !== undefined
        ? (typeof retryAfter === "number" ? retryAfter : Number(retryAfter))
        : parseRetryAfter(retryAfter, now)
      if (delay !== undefined && delay > 0 && Number.isFinite(delay)) delays.push(delay)
    }
    if (typeof record.message === "string") {
      const match = /retry after (\d+(?:\.\d+)?) seconds?/i.exec(record.message)
      if (match?.[1]) delays.push(Number(match[1]) * 1000)
    }
    const response = record.response
    if (isRecord(response) && isRecord(response.headers)) {
      for (const [name, value] of Object.entries(response.headers)) {
        if (name.toLowerCase() === "retry-after") {
          const delay = parseRetryAfter(value, now)
          if (delay !== undefined) delays.push(delay)
        }
      }
    }
  })
  return delays.length > 0 ? Math.max(...delays) : undefined
}

export function extractStatusCode(error: unknown): number | undefined {
  let result: number | undefined
  walk(error, (record) => { result ??= statusOf(record) })
  return result
}

export function extractErrorName(error: unknown): string | undefined {
  let result: string | undefined
  walk(error, (record) => {
    if (result === undefined && typeof record.name === "string") result = record.name
    if (result === undefined && typeof record.type === "string") result = record.type
  })
  return result
}

export function classifyError(error: unknown, cfg: RuntimeFallbackConfig, now = Date.now()): ErrorClassification {
  const shape = readBoundedErrorShape(error)
  const statusCode = shape.statusCodes[0]
  const errorName = shape.names[0]
  const message = shape.messages[0] ?? ""
  const recoveryDelayMs = shape.statusCodes.includes(429) ? extractRecoveryDelayMs(error, now) : undefined
  const extra = recoveryDelayMs === undefined ? {} : { recoveryDelayMs }
  if (shape.names.includes("ContextOverflowError")) {
    return { retryable: false, reason: "context overflow", statusCode, errorName, message, ...extra }
  }
  for (const code of shape.statusCodes) {
    if (cfg.retryOnStatusCodes.includes(code)) {
      return { retryable: true, reason: `status ${code}`, statusCode, errorName, message, ...extra }
    }
  }
  const lower = message.toLowerCase()
  for (const pattern of cfg.retryOnPatterns) {
    try {
      if (new RegExp(pattern, "i").test(lower)) {
        return { retryable: true, reason: `pattern: ${pattern}`, statusCode, errorName, message, ...extra }
      }
    } catch {
      // Invalid user regexes do not classify an error.
    }
  }
  return { retryable: false, reason: "non-retryable", statusCode, errorName, message, ...extra }
}
