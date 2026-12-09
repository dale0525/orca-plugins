import type { ActiveProject } from './workspace-detect.ts'
import type { HookHandler } from 'orca/worker'

export type PromptEvent = {
  agent: string | null
  terminalId: string
  prompt: string
  inputKind: 'driving' | 'orchestration' | 'launch'
}

export type PromptNext = (event?: PromptEvent) => unknown

export function renderActiveWorkContext(active: ActiveProject): string {
  return [
    '当前网文创作工作台正在浏览的作品。此快照覆盖更早的工作台选择。',
    '',
    `作者正在浏览《${active.title}》（project_id: ${active.project_id}），文件位于 ${active.path}。`,
    `除非消息明确提到另一部作品，否则把这部作品当作当前讨论对象，并从 ${active.path}/ 读取文件。`,
  ].join('\n')
}

export type PromptHookOptions = {
  getActiveProject: (terminalId: string) => ActiveProject | null
  isEnabled: () => boolean
}

export function createPromptHook(options: PromptHookOptions): HookHandler<'agent.prompt.before'> {
  return (event, next) => {
    if (!options.isEnabled()) return undefined
    const active = options.getActiveProject(event.terminalId)
    if (!active || !active.path) return undefined
    if (event.prompt.includes(active.path)) return undefined
    return next({
      ...event,
      prompt: `${renderActiveWorkContext(active)}\n\n${event.prompt}`,
    })
  }
}
