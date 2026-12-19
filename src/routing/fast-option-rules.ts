import type { FastOptionRule } from "../config/schema.ts"

export type FastOptionMatchContext = {
  provider: string
  model: string
  sdk?: string
}

export type FastOptionMergeResult = {
  options: Record<string, unknown>
  matchedRuleIndexes: number[]
}

const DEFAULT_FAST_OPTION_EXCLUDED_MODEL_TOKENS = new Set([
  "nano",
  "pro",
  "realtime",
  "audio",
  "transcribe",
  "image",
  "search",
  "tts",
  "vision",
  "codex",
])
const UNSAFE_OPTION_KEYS = new Set(["__proto__", "constructor", "prototype"])

function globMatches(pattern: string, value: string): boolean {
  let source = ""
  for (const character of pattern) {
    if (character === "*") {
      source += ".*"
    } else if (character === "?") {
      source += "."
    } else {
      source += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    }
  }
  return new RegExp(`^(?:${source})(?![\\s\\S])`, "su").test(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function copyOptions(options: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).filter(([key]) => !UNSAFE_OPTION_KEYS.has(key)))
}

export function mergeFastOptions(
  baseOptions: Readonly<Record<string, unknown>>,
  overrideOptions: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged = copyOptions(baseOptions)
  for (const [key, ruleValue] of Object.entries(overrideOptions)) {
    if (UNSAFE_OPTION_KEYS.has(key)) continue
    const baseValue = merged[key]
    merged[key] = isPlainObject(baseValue) && isPlainObject(ruleValue)
      ? mergeFastOptions(baseValue, ruleValue)
      : ruleValue
  }
  return merged
}

function supportsDefaultFastOptions(model: string): boolean {
  const match = /^gpt-(\d+)/u.exec(model)
  if (match === null || Number(match[1]) < 4) return false
  return !model.split(/[._-]/u).some((token) => DEFAULT_FAST_OPTION_EXCLUDED_MODEL_TOKENS.has(token))
}

export function resolveDefaultFastOptions(
  context: FastOptionMatchContext,
): Record<string, unknown> | undefined {
  if (!supportsDefaultFastOptions(context.model)) return undefined
  if (context.sdk === "@ai-sdk/openai") return { serviceTier: "priority" }
  if (context.sdk === "@ai-sdk/openai-compatible") return { service_tier: "priority" }
  return undefined
}

export function matchesFastOptionRule(
  rule: FastOptionRule,
  context: FastOptionMatchContext,
): boolean {
  const { match } = rule
  if (match.provider !== undefined && !globMatches(match.provider, context.provider)) return false
  if (match.model !== undefined && !globMatches(match.model, context.model)) return false
  if (match.sdk !== undefined && (context.sdk === undefined || !globMatches(match.sdk, context.sdk))) return false
  return true
}

export function mergeFastOptionRules(
  baseOptions: Readonly<Record<string, unknown>>,
  rules: readonly FastOptionRule[],
  context: FastOptionMatchContext,
): FastOptionMergeResult {
  let options = copyOptions(baseOptions)
  const matchedRuleIndexes: number[] = []
  for (const [index, rule] of rules.entries()) {
    if (!matchesFastOptionRule(rule, context)) continue
    options = mergeFastOptions(options, rule.options)
    matchedRuleIndexes.push(index)
  }
  return { options, matchedRuleIndexes }
}
