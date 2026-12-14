// Error codes arrive from the worker as plain strings; this table is the only place that decides
// what a person reads next to them. It lives apart from the DOM glue so it can be tested directly.
import type { PanelError } from './state.ts'

const HINTS: Record<string, string> = {
  auth_failed: 'PAT 无效或缺少 contents 权限，请到设置里更新令牌。',
  repo_not_found: '仓库不存在或令牌无权访问，请检查 owner 与 repo。',
  network_error: '网络不可达，请检查代理后重试。',
  git_missing: '未找到 git 可执行文件，请先安装 Git。',
  invalid_config: '同步仓库配置不完整，请先补全 owner 与 repo。',
  push_protection:
    '请打开 GitHub 给出的放行链接确认后重试；也可以从 Bot 的 MCP 配置里移除明文凭据，或在仓库 Settings → Code security 关闭 Push Protection。',
  invalid_params: '参数不被接受，请检查所选内容后重试。',
  duplicate_conflict: '该 Bot 与其它 Bot 同名（或多个目录同名），已阻止同步；请在列表中点击「处理重名」清理多余副本后再操作。',
  timeout: 'worker 响应超时，可稍后重试。',
  unavailable: '插件 worker 未运行，稍后重试。',
  unknown_method: 'worker 尚未注册该请求，请重启插件。',
}

export function describeError(error: unknown): PanelError {
  const candidate = error as { code?: unknown; message?: unknown } | null
  const code = typeof candidate?.code === 'string' ? candidate.code : undefined
  const message =
    typeof candidate?.message === 'string' && candidate.message.length > 0
      ? candidate.message
      : String(error ?? '未知错误')
  return { code, message, hint: code ? HINTS[code] : undefined }
}
