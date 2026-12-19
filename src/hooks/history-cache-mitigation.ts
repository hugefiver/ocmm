import type { OcmmConfig } from "../config/schema.ts"
import { hookDisabled } from "../permissions/index.ts"
import { isRecord } from "../shared/logger.ts"

const TRUNCATION_MARKER = "[ocmm cache mitigation: older tool output truncated"

export function createHistoryCacheMitigationHandler(args: {
  getConfig: () => OcmmConfig
}): (input: unknown, output: unknown) => Promise<void> {
  const patterns = args.getConfig().historyCacheMitigation.models.map(globPattern)
  return async (rawInput, rawOutput) => {
    const config = args.getConfig()
    const options = config.historyCacheMitigation
    if (!options.enabled) return
    if (hookDisabled(config, "history-cache-mitigation", "historyCacheMitigation")) return
    if (!isRecord(rawOutput) || !Array.isArray(rawOutput.messages)) return

    const modelID = currentModelID(rawInput)
    if (!modelID || !patterns.some((pattern) => pattern.test(modelID))) return

    truncateHistoricalToolOutputs(rawOutput.messages, {
      maxToolOutputChars: options.maxToolOutputChars,
      preserveRecentToolResults: options.preserveRecentToolResults,
    })
  }
}

export function truncateHistoricalToolOutputs(
  messages: unknown[],
  options: { maxToolOutputChars: number; preserveRecentToolResults: number },
): void {
  const toolParts: Array<{ state: Record<string, unknown>; output: string }> = []
  for (const message of messages) {
    if (!isRecord(message) || !Array.isArray(message.parts)) continue
    for (const part of message.parts) {
      if (!isRecord(part) || part.type !== "tool") continue
      const state = part.state
      if (!isRecord(state) || state.status !== "completed") continue
      if (typeof state.output !== "string") continue
      toolParts.push({ state, output: state.output })
    }
  }

  const preserveStart = Math.max(0, toolParts.length - options.preserveRecentToolResults)
  for (let i = 0; i < preserveStart; i++) {
    const item = toolParts[i]!
    if (item.output.length <= options.maxToolOutputChars) continue
    if (item.output.includes(TRUNCATION_MARKER)) continue

    const omitted = item.output.length - options.maxToolOutputChars
    item.state.output = `${item.output.slice(0, options.maxToolOutputChars)}\n\n${TRUNCATION_MARKER}; omitted ${omitted} chars. Re-run the tool or read the source again if exact old output is needed.]`
  }
}

function currentModelID(input: unknown): string | null {
  if (!isRecord(input)) return null
  const model = input.model
  if (isRecord(model)) {
    const modelID = stringField(model, "modelID")
    if (modelID) return modelID
  }

  const properties = input.properties
  if (isRecord(properties)) {
    const propertyModel = properties.model
    if (isRecord(propertyModel)) {
      const modelID = stringField(propertyModel, "modelID")
      if (modelID) return modelID
    }
  }

  return null
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === "string" && value.trim() ? value : null
}

function globPattern(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")
  return new RegExp(`^${escaped}$`, "i")
}
