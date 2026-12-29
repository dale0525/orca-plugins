// The thin worker entry Orca calls once. Everything else lives in `src/runtime.ts`, so the runtime
// can be mounted in tests with a fake `orca` CLI.
import type { OrcaWorkerApi } from 'orca/worker'
import { TASK_FLOW_MCP_PORT } from './mcp.ts'
import { createWorkerRuntime, type WorkerRuntime } from './runtime.ts'

let runtime: WorkerRuntime | null = null

/** The fixed loopback port declared in `contributes.mcpServers[].url`; env is a test fallback only. */
function resolveMcpPort(): number {
  const raw = process.env.TASK_FLOW_MCP_PORT
  if (raw === undefined || raw.trim() === '') return TASK_FLOW_MCP_PORT
  const port = Number(raw)
  return Number.isInteger(port) && port >= 0 ? port : TASK_FLOW_MCP_PORT
}

export default function activate(orca: OrcaWorkerApi): void {
  runtime = createWorkerRuntime(orca, { mcpPort: resolveMcpPort() })
}

export async function deactivate(): Promise<void> {
  const current = runtime
  runtime = null
  await current?.dispose()
}
