import type { SyncConfig } from '../shared/types.ts'
import type { RouteConflict, RouteSyncState } from '../core/worker-routes-sync.ts'

const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
const profileText = (value: RouteConflict['local']): string => value ? [value.agent, value.model, value.effort].filter(Boolean).join(' · ') : '已删除'
const sideText = (side: 'local' | 'remote', value: RouteConflict['local']): string => value ? profileText(value) : side === 'remote' ? '远端已删除此规则' : '本机已删除此规则'

export function renderRoutesCard(state: RouteSyncState, target: SyncConfig): string {
  const title = state.enabled ? (state.status === 'conflict' ? '存在路由冲突' : state.status === 'error' ? '同步暂停' : state.status === 'syncing' ? '正在同步' : '后台同步已启用') : 'Worker 路由跨机同步'
  const tone = state.status === 'conflict' || state.status === 'error' ? 'warning' : state.enabled ? 'success' : 'info'
  const lastSync = state.lastSyncAt ? `最近同步：${new Date(state.lastSyncAt).toLocaleString('zh-CN')}` : '尚未完成同步'
  const conflictBox = state.status === 'conflict' ? `<div class="bs-warning bs-routes-warning" role="alert"><strong>待解决 ${state.conflicts.length} 项冲突</strong><span>仅路由同步已暂停，不影响其他 Bot 同步。</span><button class="bs-btn bs-btn-primary" data-action="routes-conflicts">逐条解决冲突</button></div>` : ''
  return `<section class="bs-routes-card" aria-label="Worker 路由独立同步"><div class="bs-routes-head"><div><p class="bs-routes-eyebrow">独立通道 · 仅 worker-routes.json</p><h2>${esc(title)}</h2></div><span class="bs-badge bs-badge-${tone}">${state.enabled ? '已启用' : '未启用'}</span></div><p class="bs-routes-copy">仅同步 task-flow/worker-routes.json 到已配置仓库。冲突只暂停路由同步，不影响 Bot 同步。</p>${conflictBox}${!state.enabled ? `<div class="bs-routes-confirm"><p>请确认私有仓库 <strong>${esc(target.owner)}/${esc(target.repo)}</strong> · 分支 <strong>${esc(target.branch)}</strong><br>同步目录 ${esc(target.folder || '/')}<br><code>${target.folder ? esc(target.folder) + '/' : ''}task-flow/worker-routes.json</code></p><button class="bs-btn bs-btn-primary" data-action="routes-enable">确认目标并启用</button></div>` : `<div class="bs-routes-status"><span class="bs-route-switch" role="status" aria-label="自动同步已启用"><span class="bs-route-switch-dot" aria-hidden="true"></span>自动同步已启用</span><span class="bs-muted">${esc(lastSync)}</span></div><div class="bs-routes-actions"><button class="bs-btn${state.status === 'conflict' ? '' : ' bs-btn-primary'}" data-action="routes-refresh"${state.status === 'syncing' ? ' disabled' : ''}>手动同步</button><button class="bs-btn" data-action="routes-disable">暂停路由同步</button></div>`}${state.message ? `<p class="bs-hint" role="alert">${esc(state.message)}</p>` : ''}</section>`
}

export function renderRouteConflicts(state: RouteSyncState, choices: Record<string, 'local' | 'remote' | 'skip'>, busy = false, error = ''): string {
  const cards = state.conflicts.map(entry => {
    const choice = Object.hasOwn(choices, entry.profile) ? choices[entry.profile] : 'skip'
    const selected = choice === 'local' || choice === 'remote'
    const button = (value: 'local' | 'remote' | 'skip', label: string) => `<button data-action="route-choice" data-profile="${esc(entry.profile)}" data-choice="${value}" aria-pressed="${choice === value}"${busy ? ' disabled' : ''}>${label}</button>`
    const relation = entry.local && entry.remote ? '双方修改' : '修改 vs 删除'
    return `<article class="bs-route-conflict"><div class="bs-route-conflict-title"><h3>${esc(entry.profile)}</h3><span class="bs-route-relation">${relation}</span>${entry.profile === 'default' ? '<span class="bs-route-locked" title="default 不可删除" aria-label="default 不可删除">🔒</span>' : ''}</div><div class="bs-route-compare"><div class="${entry.local ? '' : 'bs-route-delete'}"><small>本机版本</small><code>${esc(sideText('local', entry.local))}</code></div><div class="${entry.remote ? '' : 'bs-route-delete'}"><small>远端版本</small><code>${esc(sideText('remote', entry.remote))}</code></div></div><div class="bs-route-segments" role="group" aria-label="${esc(entry.profile)} 冲突解决">${button('local', '保留本机')}${button('remote', '采用远端')}${button('skip', '暂不处理')}</div><p class="bs-route-preview${selected ? ' bs-route-preview-selected' : ''}">生效预览：${selected ? esc(profileText(entry[choice])) : '尚未选择'}</p></article>`
  }).join('')
  const done = state.conflicts.length > 0 && state.conflicts.every(entry => choices[entry.profile] === 'local' || choices[entry.profile] === 'remote')
  const resolved = state.conflicts.filter(entry => choices[entry.profile] === 'local' || choices[entry.profile] === 'remote').length
  const countText = done ? `已解决 ${state.conflicts.length} / ${state.conflicts.length} 条` : `已解决 ${resolved} / ${state.conflicts.length} 条 · 全部解决后可应用`
  const errorBanner = error ? `<div class="bs-warning bs-route-error" role="alert"><strong>应用失败</strong><span>${esc(error)}</span><button class="bs-btn" data-action="routes-apply-retry"${busy ? ' disabled' : ''}>重试</button></div>` : ''
  return `<main class="bs-route-dialog"><header class="bs-route-dialog-head"><button class="bs-btn bs-btn-ghost" data-action="routes-back"${busy ? ' disabled' : ''}>← 返回</button><h2>解决路由配置冲突</h2><strong class="bs-route-brand">bot-sync</strong></header><div class="bs-route-explain"><span class="bs-route-amber">待解决 ${state.conflicts.length} 项冲突</span><span>default 默认不可删除</span></div>${errorBanner}<div class="bs-route-conflicts">${cards}</div><footer class="bs-route-sticky"><span>${busy ? '正在应用并同步…' : countText}</span><button class="bs-btn bs-btn-primary" data-action="routes-apply"${done && !busy ? '' : ' disabled'}>${busy ? '同步中…' : '确认应用并同步'}</button></footer></main>`
}
