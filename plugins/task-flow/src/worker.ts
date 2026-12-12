// The thin worker entry Orca calls once. Everything else lives in `src/runtime.ts`, so the runtime
// can be mounted in tests with a fake `orca` CLI.
import type { OrcaWorkerApi } from 'orca/worker'
import { createWorkerRuntime, type WorkerRuntime } from './runtime.ts'

let runtime: WorkerRuntime | null = null

export default function activate(orca: OrcaWorkerApi): void {
  runtime = createWorkerRuntime(orca)
}

export function deactivate(): void {
  runtime?.dispose()
  runtime = null
}
