import { log } from "../shared/logger.ts"
import type { RemovedUnknownKey } from "./tolerant-parse.ts"

const MAX_DIAGNOSTIC_ENTRIES = 20

export type ConfigUnknownKeyDiagnosticEntry = {
  source: string
  path: readonly (string | number)[]
}

export type ConfigDiagnostics = {
  collect(source: string, unknownKeys: readonly RemovedUnknownKey[], prefix?: readonly (string | number)[]): void
  flush(): void
}

export function createConfigDiagnostics(): ConfigDiagnostics {
  const entries: ConfigUnknownKeyDiagnosticEntry[] = []
  const seen = new Set<string>()
  let flushed = false

  return {
    collect(source, unknownKeys, prefix = []) {
      if (flushed) return
      for (const unknownKey of unknownKeys) {
        const path = [...prefix, ...unknownKey.path]
        const identity = JSON.stringify([source, path])
        if (seen.has(identity)) continue
        seen.add(identity)
        entries.push({ source, path })
      }
    },
    flush() {
      if (flushed) return
      flushed = true
      if (entries.length === 0) return
      log.warn({
        code: "OCMM_CONFIG_UNKNOWN_KEYS",
        entries: entries.slice(0, MAX_DIAGNOSTIC_ENTRIES),
        total: entries.length,
        omitted: Math.max(0, entries.length - MAX_DIAGNOSTIC_ENTRIES),
      })
    },
  }
}
