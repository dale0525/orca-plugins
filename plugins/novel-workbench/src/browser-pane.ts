import { execFile } from 'node:child_process'

export type SplitDirection = 'right' | 'left' | 'down' | 'up'

export type BrowserPaneOptions = {
  serverUrl: string
  workspaceId: string
  workspacePath: string
  /** Window selector: `folder:<uuid>` for a Bot window, `path:<dir>` otherwise. */
  worktreeSelector?: string
  splitDirection?: SplitDirection
  theme?: string
  orcaCli?: string
  run?: (args: string[]) => Promise<CliResult>
}

export type CliResult = {
  ok: boolean
  stdout: string
  stderr: string
  code: number | null
}

export type CloseStaleOptions = {
  worktreeSelector?: string
  orcaCli?: string
  run?: (args: string[]) => Promise<CliResult>
}

export type CloseStaleResult = {
  ok: boolean
  closed: string[]
  reason?: string
  stderr?: string
}

function runCli(cli: string, args: string[], timeout: number): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(cli, args, { maxBuffer: 16 * 1024 * 1024, env: process.env, timeout }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number'
        ? Number((error as { code: number }).code)
        : (error ? 1 : 0)
      resolve({
        ok: !error,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        code,
      })
    })
  })
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin
  } catch {
    return false
  }
}

function parseJson(text: string): Record<string, any> | null {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

function targetUrl(serverUrl: string, workspaceId: string, theme: string): string {
  const url = new URL(`${serverUrl.replace(/\/+$/, '')}/`)
  url.searchParams.set('workspace_id', workspaceId)
  url.searchParams.set('theme', theme)
  return url.toString()
}

function tabMatches(tab: Record<string, any>, serverUrl: string, workspaceId: string): boolean {
  if (!tab || typeof tab.url !== 'string' || typeof tab.browserPageId !== 'string') return false
  if (!sameOrigin(tab.url, serverUrl)) return false
  try {
    return new URL(tab.url).searchParams.get('workspace_id') === workspaceId
  } catch {
    return false
  }
}

export async function openWorkbench(options: BrowserPaneOptions): Promise<Record<string, unknown>> {
  const cli = options.orcaCli || process.env.ORCA_CLI_COMMAND || 'orca'
  const run = options.run ?? ((args: string[]) => runCli(cli, args, 15000))
  const worktree = options.worktreeSelector || `path:${options.workspacePath}`
  const serverUrl = options.serverUrl.replace(/\/+$/, '')
  const theme = options.theme || 'auto'
  const listed = await run(['tab', 'list', '--worktree', worktree, '--json'])
  const listPayload = parseJson(listed.stdout)
  if (!listed.ok || listPayload?.ok !== true) {
    return {
      ok: false,
      reused: false,
      reason: 'tab_list_failed',
      stderr: listed.stderr.trim(),
    }
  }
  const tabs = Array.isArray(listPayload?.result?.tabs) ? listPayload.result.tabs : []
  const existing = tabs.find((tab: Record<string, any>) => tabMatches(tab, serverUrl, options.workspaceId))
  if (existing) {
    const switched = await run([
      'tab', 'switch',
      '--page', existing.browserPageId,
      '--worktree', worktree,
      '--focus',
      '--json',
    ])
    const switchPayload = parseJson(switched.stdout)
    if (!switched.ok || switchPayload?.ok !== true) {
      return {
        ok: false,
        reused: true,
        browserPageId: existing.browserPageId,
        reason: 'tab_switch_failed',
        stderr: switched.stderr.trim(),
      }
    }
    return {
      ok: true,
      reused: true,
      browserPageId: existing.browserPageId,
    }
  }

  const url = targetUrl(serverUrl, options.workspaceId, theme)
  const split = options.splitDirection || 'right'
  const created = await run([
    'tab', 'create',
    '--url', url,
    '--worktree', worktree,
    '--split', split,
    '--focus',
    '--json',
  ])
  const createdPayload = parseJson(created.stdout)
  if (created.ok && createdPayload?.ok === true) {
    return {
      ok: true,
      reused: false,
      split,
      browserPageId: createdPayload?.result?.browserPageId ?? null,
    }
  }

  const retried = await run([
    'tab', 'create',
    '--url', url,
    '--worktree', worktree,
    '--focus',
    '--json',
  ])
  const retriedPayload = parseJson(retried.stdout)
  if (retried.ok && retriedPayload?.ok === true) {
    return {
      ok: true,
      reused: false,
      split: null,
      browserPageId: retriedPayload?.result?.browserPageId ?? null,
    }
  }

  return {
    ok: false,
    reused: false,
    reason: 'tab_create_failed',
    stderr: `${created.stderr}\n${retried.stderr}`.trim(),
  }
}

/**
 * Close browser tabs left pointing at an old workbench origin after a restart moved the port.
 *
 * Only tabs whose URL has the old origin and this workspace's `workspace_id` query are closed,
 * so a tab opened by hand, another workspace's tab, or a tab on the new origin is left alone.
 * Failures are reported, never thrown: closing stale tabs must not block the restart flow.
 *
 * @param oldOrigin - the origin the previous server listened on, e.g. `http://127.0.0.1:4173`.
 * @param workspaceId - the workspace the tabs belong to.
 * @param options - optional worktree selector and CLI stubs, used by tests.
 * @returns which page ids were closed, and whether the tab list could be read.
 */
export async function closeStaleWorkbenchTabs(
  oldOrigin: string,
  workspaceId: string,
  options: CloseStaleOptions = {},
): Promise<CloseStaleResult> {
  const cli = options.orcaCli || process.env.ORCA_CLI_COMMAND || 'orca'
  const run = options.run ?? ((args: string[]) => runCli(cli, args, 15000))
  const listArgs = ['tab', 'list']
  if (options.worktreeSelector) listArgs.push('--worktree', options.worktreeSelector)
  listArgs.push('--json')
  const listed = await run(listArgs)
  const listPayload = parseJson(listed.stdout)
  if (!listed.ok || listPayload?.ok !== true) {
    return { ok: false, closed: [], reason: 'tab_list_failed', stderr: listed.stderr.trim() }
  }
  const tabs = Array.isArray(listPayload?.result?.tabs) ? listPayload.result.tabs : []
  const stale = tabs.filter((tab: Record<string, any>) => {
    if (!tab || typeof tab.url !== 'string' || typeof tab.browserPageId !== 'string') return false
    if (!sameOrigin(tab.url, oldOrigin)) return false
    try {
      return new URL(tab.url).searchParams.get('workspace_id') === workspaceId
    } catch {
      return false
    }
  })
  const closed: string[] = []
  for (const tab of stale) {
    const closeArgs = ['tab', 'close', '--page', tab.browserPageId]
    if (options.worktreeSelector) closeArgs.push('--worktree', options.worktreeSelector)
    closeArgs.push('--json')
    const result = await run(closeArgs)
    if (!result.ok) continue
    const closePayload = parseJson(result.stdout)
    if (!closePayload || closePayload.ok !== false) closed.push(tab.browserPageId)
  }
  return { ok: true, closed }
}
