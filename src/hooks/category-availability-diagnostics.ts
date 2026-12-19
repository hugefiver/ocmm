import { resolveCategoryAvailabilityDiagnostic, type ResolveCategoryAvailabilityDiagnosticArgs } from "../routing/category-availability.ts"
import { log } from "../shared/logger.ts"

export function createCategoryAvailabilityDiagnosticReporter(): (args: ResolveCategoryAvailabilityDiagnosticArgs) => void {
  const emitted = new Set<string>()

  return (args) => {
    const diagnostic = resolveCategoryAvailabilityDiagnostic(args)
    if (emitted.has(diagnostic.key)) return
    emitted.add(diagnostic.key)
    const message = `category availability: ${diagnostic.name} ${diagnostic.status} (${diagnostic.reason})`
    if (diagnostic.status === "dead") log.warn(message)
    else log.info(message)
  }
}
