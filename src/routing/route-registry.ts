import type { EffectiveModelRoute } from "../shared/types.ts"

export type EffectiveRouteSnapshot = Readonly<{
  published: boolean
  snapshotId: number
  routes: ReadonlyMap<string, EffectiveModelRoute>
}>

export type EffectiveRouteRegistry = {
  beginBuild(): number
  publish(generation: number, routes: ReadonlyMap<string, EffectiveModelRoute>): boolean
  snapshot(): EffectiveRouteSnapshot
  isCurrentSnapshot(snapshotId: number): boolean
}

export function createEffectiveRouteRegistry(): EffectiveRouteRegistry {
  let latestStartedGeneration = 0
  let currentSnapshot: EffectiveRouteSnapshot = {
    published: false,
    snapshotId: 0,
    routes: new Map(),
  }

  function beginBuild(): number {
    latestStartedGeneration += 1
    return latestStartedGeneration
  }

  function publish(generation: number, routes: ReadonlyMap<string, EffectiveModelRoute>): boolean {
    if (generation !== latestStartedGeneration) return false

    currentSnapshot = {
      published: true,
      snapshotId: currentSnapshot.snapshotId + 1,
      routes: new Map(routes),
    }
    return true
  }

  function snapshot(): EffectiveRouteSnapshot {
    return currentSnapshot
  }

  function isCurrentSnapshot(snapshotId: number): boolean {
    return snapshotId === currentSnapshot.snapshotId
  }

  return { beginBuild, publish, snapshot, isCurrentSnapshot }
}
