import type { SyncConfig } from './types.ts'
import type { RouteConflict, RouteSyncState } from '../core/worker-routes-sync.ts'

declare module 'orca' {
  interface PluginPanelEvents { 'routes.stateChanged': RouteSyncState }
  interface PluginRequests {
    'routes.refresh': { input?: Record<string, never>; output: RouteSyncState }
    'routes.getState': { input?: Record<string, never>; output: RouteSyncState }
    'routes.enable': { input: { confirmed: boolean; target: SyncConfig }; output: RouteSyncState }
    'routes.disable': { input?: Record<string, never>; output: RouteSyncState }
    'routes.resolve': { input: { choices: Record<string, 'local' | 'remote' | 'skip'> }; output: RouteSyncState }
  }
}
export type { RouteConflict, RouteSyncState }
