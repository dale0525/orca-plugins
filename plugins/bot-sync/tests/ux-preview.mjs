#!/usr/bin/env node
// UX preview server for the Bot 同步管理 panel.
//
// Zero npm dependencies: it serves the real production panel (`src/panel/index.html`,
// `src/panel/styles.css` and the `.ts` modules with their types stripped by Node itself), plus an
// in-memory `window.orca` mock and Orca's `--orca-*` theme tokens, so a Playwright `ux-audit` run can
// walk all five views in both themes against the same code Orca loads.
//
//   node plugins/bot-sync/tests/ux-preview.mjs --port 0
//   open "http://127.0.0.1:<port>/?scenario=diff-files&theme=dark"
//
// Scenarios: onboarding, list, diff-soul, diff-files, diff-meta-avatar, diff-mcp, pending-restart,
// conflict, error, push-protection, mcp-headers, duplicate, duplicate-many, duplicate-multi-local,
// duplicate-error, diff-files-scope, diff-files-unsynced, diff-files-residue,
// diff-files-cleanup-local, residue-error, list-scope-badges. Every demo value is generic: no
// personal paths, Bot names, tokens or repository names.
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { detectPushProtection } from '../src/core/git-engine.ts'

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(pluginDir, 'src')
const panelDir = join(srcDir, 'panel')

// ---------------------------------------------------------------------------- theme tokens

const THEME_TOKENS = {
  light: {
    background: '#ffffff',
    foreground: '#18181b',
    card: '#ffffff',
    'card-foreground': '#18181b',
    popover: '#ffffff',
    'popover-foreground': '#18181b',
    primary: '#2563eb',
    'primary-foreground': '#f8fafc',
    secondary: '#f4f4f5',
    'secondary-foreground': '#18181b',
    muted: '#f4f4f5',
    'muted-foreground': '#52525b',
    accent: '#e4e4e7',
    'accent-foreground': '#18181b',
    destructive: '#b91c1c',
    'destructive-foreground': '#fef2f2',
    border: '#e4e4e7',
    input: '#d4d4d8',
    ring: '#2563eb',
    radius: '8px',
    'font-sans': 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    'font-mono': 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace',
  },
  dark: {
    background: '#1b1b1f',
    foreground: '#f4f4f5',
    card: '#232327',
    'card-foreground': '#f4f4f5',
    popover: '#26262b',
    'popover-foreground': '#f4f4f5',
    primary: '#3b82f6',
    'primary-foreground': '#0b1120',
    secondary: '#2a2a30',
    'secondary-foreground': '#f4f4f5',
    muted: '#2a2a30',
    'muted-foreground': '#a1a1aa',
    accent: '#35353c',
    'accent-foreground': '#f4f4f5',
    destructive: '#f87171',
    'destructive-foreground': '#1b1b1f',
    border: '#3a3a42',
    input: '#44444d',
    ring: '#60a5fa',
    radius: '8px',
    'font-sans': 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    'font-mono': 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace',
  },
}

function themeStyle(scheme) {
  const tokens = THEME_TOKENS[scheme]
  const lines = Object.entries(tokens).map(([name, value]) => `        --orca-${name}: ${value};`)
  return `    <style>\n      html.${scheme} {\n${lines.join('\n')}\n        color-scheme: ${scheme};\n      }\n    </style>`
}

// ---------------------------------------------------------------------------- generated PNG

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuffer = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

/** A real, valid PNG so `diff.getAvatarChunk` assembly is proven against an actual image. */
function makePng(width, height, from, to) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x += 1) {
      const ratio = (x + y) / (width + height)
      const pixel = row + 1 + x * 3
      for (let channel = 0; channel < 3; channel += 1) {
        raw[pixel + channel] = Math.round(from[channel] + (to[channel] - from[channel]) * ratio)
      }
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function imagePayload(buffer) {
  const base64 = buffer.toString('base64')
  const chunks = []
  const chunkSize = 8192
  for (let index = 0; index < base64.length; index += chunkSize) {
    chunks.push(base64.slice(index, index + chunkSize))
  }
  return {
    chunks,
    bytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  }
}

const IMAGES = {
  local: imagePayload(makePng(96, 96, [181, 227, 216], [37, 99, 235])),
  remote: imagePayload(makePng(96, 96, [251, 191, 36], [180, 83, 9])),
}

// ---------------------------------------------------------------------------- demo data

const MASCOT = { kind: 'mascot', value: 'mascot:R3', color: '#b5e3d8', outfit: 'detective', revision: 3 }
const UPLOAD_LOCAL = {
  kind: 'upload',
  value: 'upload:0123456789abcdef',
  color: '#b5e3d8',
  outfit: null,
  revision: 2,
  byteLength: IMAGES.local.bytes,
  sha256: IMAGES.local.sha256,
}
const UPLOAD_REMOTE = {
  kind: 'upload',
  value: 'upload:fedcba9876543210',
  color: '#fbbf24',
  outfit: null,
  revision: 4,
  byteLength: IMAGES.remote.bytes,
  sha256: IMAGES.remote.sha256,
}

const NO_DIFF = { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 }

const BOTS = [
  {
    identityKey: 'a'.repeat(64),
    name: 'Code Reviewer',
    description: 'Reviews pull requests for correctness and maintainability.',
    specialty: 'Reviews pull requests for correctness and maintainability.',
    presence: 'both',
    enabledLocally: true,
    status: 'modified',
    localBotId: 'bot-local-1',
    localFolder: 'code-reviewer',
    remoteSlug: 'code-reviewer-aaaaaaaa',
    avatar: MASCOT,
    diffCounts: { soulHunks: 3, filesChanged: 6, metaFields: 2, avatarChanged: true, mcpServers: 3 },
    localHttpMcpCount: 2,
    updatedAt: 1_700_000_000_000,
  },
  {
    identityKey: 'b'.repeat(64),
    name: 'Docs Curator',
    description: 'Keeps long-form documentation tidy and cross-linked.',
    specialty: 'Keeps long-form documentation tidy and cross-linked.',
    presence: 'both',
    enabledLocally: true,
    status: 'synced',
    localBotId: 'bot-local-2',
    localFolder: 'docs-curator',
    remoteSlug: 'docs-curator-bbbbbbbb',
    avatar: UPLOAD_LOCAL,
    diffCounts: { ...NO_DIFF },
    updatedAt: 1_700_000_000_000,
  },
  {
    identityKey: 'c'.repeat(64),
    name: 'Release Notes',
    description: 'Turns merged pull requests into release notes.',
    specialty: 'Turns merged pull requests into release notes.',
    presence: 'remote-only',
    enabledLocally: false,
    status: 'remote-only',
    remoteSlug: 'release-notes-cccccccc',
    avatar: { kind: 'emoji', value: '🚀', color: null, outfit: null, revision: 1 },
    diffCounts: { soulHunks: 0, filesChanged: 12, metaFields: 3, avatarChanged: false, mcpServers: 0 },
    updatedAt: 1_700_000_000_000,
  },
  {
    identityKey: 'd'.repeat(64),
    name: 'Sketch Pad',
    description: 'Drafts rough ideas before they become specs.',
    specialty: 'Drafts rough ideas before they become specs.',
    presence: 'local-only',
    enabledLocally: true,
    status: 'local-only',
    localBotId: 'bot-local-4',
    localFolder: 'sketch-pad',
    avatar: { kind: 'mascot', value: 'mascot:K2', color: '#fde68a', outfit: null, revision: 2 },
    diffCounts: { soulHunks: 0, filesChanged: 3, metaFields: 0, avatarChanged: false, mcpServers: 0 },
    localHttpMcpCount: 1,
    updatedAt: 1_700_000_000_000,
  },
  {
    identityKey: 'e'.repeat(64),
    name: 'Market Scout',
    description: 'Collects competitive signals from public sources.',
    specialty: 'Collects competitive signals from public sources.',
    presence: 'remote-only',
    enabledLocally: false,
    status: 'pending-create',
    remoteSlug: 'market-scout-eeeeeeee',
    avatar: { kind: 'mascot', value: 'mascot:S9', color: '#bfdbfe', outfit: null, revision: 1 },
    diffCounts: { soulHunks: 1, filesChanged: 4, metaFields: 0, avatarChanged: false, mcpServers: 1 },
    pendingOpId: 'op-create-1',
    pendingOpKind: 'create-bot',
    updatedAt: 1_700_000_000_000,
  },
  {
    identityKey: 'f'.repeat(64),
    name: 'Duplicate Bot',
    description: 'Appears once locally and twice in the repository.',
    specialty: 'Appears once locally and twice in the repository.',
    presence: 'both',
    enabledLocally: true,
    status: 'duplicate',
    localFolder: 'duplicate-bot',
    remoteSlug: 'duplicate-bot-ffffffff',
    duplicate: {
      localFolders: ['duplicate-bot'],
      remoteDirs: ['bots/duplicate-bot-ffffffff', 'bots/duplicate-bot-archive'],
    },
    avatar: { kind: 'mascot', value: 'mascot:Q1', color: '#fecaca', outfit: null, revision: 1 },
    diffCounts: { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 },
    updatedAt: 1_700_000_000_000,
  },
  {
    identityKey: 'g'.repeat(64),
    name: 'Gallery Bot',
    description: 'Has five copies, enough to scroll the candidate list.',
    specialty: 'Has five copies, enough to scroll the candidate list.',
    presence: 'both',
    enabledLocally: true,
    status: 'duplicate',
    localFolder: 'gallery-bot',
    duplicate: {
      localFolders: ['gallery-bot', 'gallery-bot-2'],
      remoteDirs: ['bots/gallery-bot-11111111', 'bots/gallery-bot-22222222', 'bots/gallery-bot-33333333'],
    },
    avatar: { kind: 'emoji', value: '🖼', color: null, outfit: null, revision: 1 },
    diffCounts: { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 },
    updatedAt: 1_700_000_000_000,
  },
  {
    identityKey: 'h'.repeat(64),
    name: 'Helper Bot',
    description: 'Two local folders share this name, one without usable metadata.',
    specialty: 'Two local folders share this name, one without usable metadata.',
    presence: 'both',
    enabledLocally: true,
    status: 'duplicate',
    localFolder: 'helper-bot',
    duplicate: {
      localFolders: ['helper-bot', 'helper-bot-2'],
      remoteDirs: ['bots/helper-bot-99999999', 'bots/helper-bot-backup'],
    },
    avatar: { kind: 'mascot', value: 'mascot:H4', color: '#bfdbfe', outfit: null, revision: 1 },
    diffCounts: { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 },
    updatedAt: 1_700_000_000_000,
  },
]

// Duplicate-resolution demo data, keyed by identity. `bi` keeps the preview honest: the copy cards,
// the summary and the removal set all come from this one list.
const DUPLICATE_AVATARS = {
  left: { kind: 'mascot', value: 'mascot:Q1', color: '#fecaca', outfit: 'detective', revision: 3 },
  right: { kind: 'mascot', value: 'mascot:A7', color: '#fde68a', outfit: null, revision: 2 },
}

function duplicateCopy(input) {
  return {
    description: input.description ?? '一位克制严谨的发布助手。',
    specialty: input.description ?? '一位克制严谨的发布助手。',
    fileCount: input.fileCount ?? 10,
    totalBytes: input.totalBytes ?? 39 * 1024,
    mcpSummary: input.mcpSummary ?? 'MCP: stitch (1)',
    mcpServerCount: input.mcpServerCount ?? 1,
    updatedAt: input.updatedAt ?? '2026-12-10T09:15:00.000Z',
    ...input,
  }
}

const DUPLICATE_SETS = {
  ['f'.repeat(64)]: {
    identityKey: 'f'.repeat(64),
    name: 'Duplicate Bot',
    copies: [
      duplicateCopy({
        copyId: 'local:duplicate-bot',
        side: 'local',
        path: 'duplicate-bot',
        description: '一位沉稳的发布助手：整理变更、核对发布清单、撰写发布说明，并在发布后回顾事故记录与待办事项，偏好简短、可核对的条目。',
        fileCount: 12,
        totalBytes: 48 * 1024 + 200,
        updatedAt: '2026-12-14T11:20:00.000Z',
      }),
      duplicateCopy({
        copyId: 'remote:bots/duplicate-bot-ffffffff',
        side: 'remote',
        path: 'bots/duplicate-bot-ffffffff',
        description: '一位沉稳的发布助手：每周整理一次版本说明，偏好简短条目。',
        fileCount: 10,
        totalBytes: 39 * 1024 + 600,
        commitSubject: 'bot-sync: update Duplicate Bot',
      }),
      duplicateCopy({
        copyId: 'remote:bots/duplicate-bot-archive',
        side: 'remote',
        path: 'bots/duplicate-bot-archive',
        description: '通用发布助手（历史初始化备份）。',
        fileCount: 4,
        totalBytes: 11 * 1024 + 400,
        mcpSummary: 'MCP: 无',
        mcpServerCount: 0,
        updatedAt: '2026-11-28T18:40:00.000Z',
        commitSubject: 'bot-sync: seed Duplicate Bot',
      }),
    ],
  },
  ['g'.repeat(64)]: {
    identityKey: 'g'.repeat(64),
    name: 'Gallery Bot',
    copies: [
      duplicateCopy({ copyId: 'local:gallery-bot', side: 'local', path: 'gallery-bot', fileCount: 9 }),
      duplicateCopy({ copyId: 'local:gallery-bot-2', side: 'local', path: 'gallery-bot-2', fileCount: 7 }),
      duplicateCopy({
        copyId: 'remote:bots/gallery-bot-11111111',
        side: 'remote',
        path: 'bots/gallery-bot-11111111',
        fileCount: 9,
        commitSubject: 'bot-sync: update Gallery Bot',
      }),
      duplicateCopy({
        copyId: 'remote:bots/gallery-bot-22222222',
        side: 'remote',
        path: 'bots/gallery-bot-22222222',
        description: '通用画廊助手（第二份历史备份）。',
        fileCount: 5,
        updatedAt: '2026-11-20T08:05:00.000Z',
        commitSubject: 'bot-sync: archive Gallery Bot',
      }),
      duplicateCopy({
        copyId: 'remote:bots/gallery-bot-33333333',
        side: 'remote',
        path: 'bots/gallery-bot-33333333',
        description: '通用画廊助手（早期实验版本）。',
        fileCount: 3,
        updatedAt: '2026-10-02T14:30:00.000Z',
        commitSubject: 'bot-sync: seed Gallery Bot',
      }),
    ],
  },
  ['h'.repeat(64)]: {
    identityKey: 'h'.repeat(64),
    name: 'Helper Bot',
    copies: [
      duplicateCopy({ copyId: 'local:helper-bot', side: 'local', path: 'helper-bot', fileCount: 8 }),
      duplicateCopy({
        copyId: 'local:helper-bot-2',
        side: 'local',
        path: 'helper-bot-2',
        description: '同名本机副本：目录仍保留旧的 SOUL.md，但没有可证明归属的 bot.json，无法自动删除，需要在文件系统里手动处理。',
        fileCount: 6,
        metadataMissing: true,
        updatedAt: '2026-11-30T07:10:00.000Z',
      }),
      duplicateCopy({
        copyId: 'remote:bots/helper-bot-99999999',
        side: 'remote',
        path: 'bots/helper-bot-99999999',
        commitSubject: 'bot-sync: update Helper Bot',
      }),
      duplicateCopy({
        copyId: 'remote:bots/helper-bot-backup',
        side: 'remote',
        path: 'bots/helper-bot-backup',
        description: '通用助手（历史备份）。',
        fileCount: 4,
        updatedAt: '2026-11-10T16:45:00.000Z',
        commitSubject: 'bot-sync: archive Helper Bot',
      }),
    ],
  },
}

for (const entry of Object.values(DUPLICATE_SETS)) {
  entry.localCount = entry.copies.filter((copy) => copy.side === 'local').length
  entry.remoteCount = entry.copies.filter((copy) => copy.side === 'remote').length
}

const FILES = (() => {
  const items = []
  const push = (relPath, category, change, localSize, remoteSize, flags = {}) => {
    items.push({
      relPath,
      category,
      change,
      localSize,
      remoteSize,
      localSha256: createHash('sha256').update(`local:${relPath}`).digest('hex'),
      remoteSha256: createHash('sha256').update(`remote:${relPath}`).digest('hex'),
      isBinary: flags.isBinary === true,
      isLargeText: flags.isLargeText === true,
    })
  }
  for (let index = 1; index <= 8; index += 1) {
    push(`skills/review-${index}/SKILL.md`, 'skill', index % 3 === 0 ? 'added-remote' : 'modified', 1800 + index * 120, 2400 + index * 160)
  }
  // The single-side and summary demos sit inside the first page, so a preview can be opened from the
  // default file list without paging.
  push('notes/scratch.md', 'other', 'added-local', 512, undefined)
  push('notes/old-plan.md', 'other', 'deleted-remote', undefined, 2048)
  push('templates/report.html', 'other', 'modified', 4096, 4608)
  push('corpus/datasets/handbook.pdf', 'corpus', 'modified', 12_582_912, 12_582_912, { isBinary: true })
  push('corpus/datasets/transcript.txt', 'corpus', 'modified', 786_432, 1_048_576, { isLargeText: true })
  for (let index = 1; index <= 92; index += 1) {
    push(
      `corpus/notes/entry-${String(index).padStart(3, '0')}.md`,
      'corpus',
      index % 7 === 0 ? 'added-local' : 'modified',
      3200 + index * 40,
      3000 + index * 60,
    )
  }
  return items
})()

const SOUL_HUNKS = [
  {
    id: 'h0:1a2b3c4d',
    oldStart: 1,
    oldCount: 3,
    newStart: 1,
    newCount: 3,
    header: '@@ -1,3 +1,3 @@',
    lines: [
      { kind: 'remove', oldLine: 1, text: 'Reviews pull requests for correctness.' },
      { kind: 'add', newLine: 1, text: 'Reviews pull requests for correctness and maintainability.' },
      { kind: 'context', oldLine: 2, newLine: 2, text: '' },
      { kind: 'context', oldLine: 3, newLine: 3, text: '# Rules' },
    ],
  },
  {
    id: 'h1:5e6f7a8b',
    oldStart: 8,
    oldCount: 6,
    newStart: 8,
    newCount: 7,
    header: '@@ -8,6 +8,7 @@',
    lines: [
      { kind: 'context', oldLine: 8, newLine: 8, text: '- Read the diff before the description.' },
      { kind: 'context', oldLine: 9, newLine: 9, text: '- Prefer fewer, sharper comments.' },
      { kind: 'remove', oldLine: 10, text: '- Never approve without a test.' },
      { kind: 'add', newLine: 10, text: '- Never approve without a test.' },
      { kind: 'add', newLine: 11, text: '- Call out missing migrations explicitly.' },
      { kind: 'context', oldLine: 11, newLine: 12, text: '' },
      { kind: 'context', oldLine: 12, newLine: 13, text: '## Tone' },
    ],
  },
  {
    id: 'h2:9c0d1e2f',
    oldStart: 21,
    oldCount: 4,
    newStart: 22,
    newCount: 4,
    header: '@@ -21,4 +22,4 @@',
    lines: [
      { kind: 'context', oldLine: 21, newLine: 22, text: 'Be brief.' },
      { kind: 'remove', oldLine: 22, text: 'Avoid em dashes.' },
      { kind: 'add', newLine: 23, text: 'Avoid em dashes and exclamation marks.' },
      { kind: 'context', oldLine: 23, newLine: 24, text: '' },
      { kind: 'context', oldLine: 24, newLine: 25, text: 'Never invent file paths.' },
    ],
  },
]

const DUPLICATE_COMPARE = {
  sameCopy: false,
  soulHunks: SOUL_HUNKS.slice(0, 2),
  soulTotalHunks: 2,
  fileDiffs: [
    { relPath: 'skills/release/SKILL.md', status: 'modified', leftSize: 2400, rightSize: 2680, isBinary: false },
    { relPath: 'rules/release-checklist.md', status: 'only-left', leftSize: 1200, isBinary: false },
    { relPath: 'templates/release-note.md', status: 'only-right', rightSize: 900, isBinary: false },
    { relPath: 'corpus/history.pdf', status: 'modified', leftSize: 204800, rightSize: 210944, isBinary: true },
  ],
  avatarDiff: { changed: true, left: DUPLICATE_AVATARS.left, right: DUPLICATE_AVATARS.right },
}

const META_ITEMS = [
  { field: 'agent', label: 'Agent 运行时', localValue: 'pi', remoteValue: 'pi', requiresRestart: true },
  {
    field: 'launch.model',
    label: '模型',
    // The Bot has no `bot.launch.model`, so Orca starts it on the `pi` Agent default.
    localValue: 'example-provider/model-a',
    remoteValue: 'example-provider/model-b',
    requiresRestart: true,
    localSource: 'agent-default',
    localAgent: 'pi',
  },
  {
    field: 'launch.options',
    label: '启动参数',
    localValue: { effort: 'medium' },
    remoteValue: { effort: 'high', temperature: '0.2' },
    requiresRestart: true,
    localSource: 'bot',
  },
  { field: 'itemsStale', label: 'itemsStale', localValue: null, remoteValue: 'never', requiresRestart: true },
  {
    field: 'lookAround',
    label: 'lookAround',
    localValue: { on: false, every: 'every-4h', weekdaysOnly: true, focus: '' },
    remoteValue: { on: true, every: 'mornings', weekdaysOnly: false, focus: 'changelog' },
    requiresRestart: true,
  },
]

const LONG_BEARER =
  'Bearer example-plaintext-token-for-ux-preview-0123456789abcdef0123456789abcdef'

// A server whose credentials are long enough to test wrapping in both columns and in the preview:
// one long `Authorization: Bearer …`, three `env` keys and a managed `headers` block.
const PRIVATE_TOOLS_LOCAL = {
  name: 'private-tools',
  transport: 'http',
  url: 'http://127.0.0.1:41742/mcp',
  headers: { Authorization: LONG_BEARER, 'X-API-Key': 'example-api-key-for-ux-preview' },
  env: {
    GITHUB_TOKEN: 'example-github-token-for-ux-preview',
    API_KEY: 'example-env-api-key-for-ux-preview',
    DEBUG: '1',
  },
}

const PRIVATE_TOOLS_REMOTE = {
  ...PRIVATE_TOOLS_LOCAL,
  headers: { Authorization: `${LONG_BEARER}-remote`, 'X-API-Key': 'example-api-key-remote-for-ux-preview' },
  env: { ...PRIVATE_TOOLS_LOCAL.env, DEBUG: '0' },
}

// One HTTP server whose only difference is its managed request headers: saving the remote values
// through the editor removes it from the diff, which is what the preview has to prove.
const UX_AUDIT_LOCAL_HEADERS = { Authorization: 'Bearer example-local' }
const UX_AUDIT_REMOTE_HEADERS = { Authorization: 'Bearer example-remote', 'X-API-Key': 'example-key' }

// What the header editor reads: every local non-plugin HTTP MCP server, keyed by the Bot it belongs to.
const SYNC_HEADERS_REVIEWER = [
  {
    serverName: 'ux-audit',
    url: 'http://127.0.0.1:41740/mcp',
    hasLocalCredential: true,
    headers: { ...UX_AUDIT_LOCAL_HEADERS },
  },
  {
    serverName: 'private-tools',
    url: 'http://127.0.0.1:41742/mcp',
    hasLocalCredential: false,
    headers: { ...PRIVATE_TOOLS_LOCAL.headers },
  },
]

const SYNC_HEADERS_SKETCH = [
  {
    serverName: 'sketch-tools',
    url: 'http://127.0.0.1:41743/mcp',
    hasLocalCredential: false,
    headers: { 'X-Workspace': 'sketch' },
  },
]

const MCP_ITEMS = [
  {
    serverName: 'magpie',
    change: 'modified',
    localLogical: { name: 'magpie', transport: 'http', url: 'magpie://local/mcp/magpie/hub', headers: { Authorization: 'Bearer local-example' } },
    remoteLogical: { name: 'magpie', transport: 'http', url: 'magpie://local/mcp/magpie/hub', headers: { Authorization: 'Bearer local-example' } },
    resolvedRemotePreview: null,
    warnings: [
      { serverName: 'magpie', kind: 'magpie-unresolved', field: 'url', detail: '未探测到本机 magpie 端口，需手动指定后才能还原为 http://127.0.0.1:<port>/mcp/magpie/hub' },
    ],
  },
  {
    serverName: 'ux-audit',
    change: 'modified',
    localLogical: {
      name: 'ux-audit',
      transport: 'http',
      url: 'http://127.0.0.1:41740/mcp',
      headers: UX_AUDIT_LOCAL_HEADERS,
    },
    remoteLogical: {
      name: 'ux-audit',
      transport: 'http',
      url: 'http://127.0.0.1:41740/mcp',
      headers: UX_AUDIT_REMOTE_HEADERS,
    },
    resolvedRemotePreview: {
      name: 'ux-audit',
      transport: 'http',
      url: 'http://127.0.0.1:41740/mcp',
      headers: UX_AUDIT_REMOTE_HEADERS,
    },
    warnings: [],
  },
  {
    serverName: 'filesystem',
    change: 'added-remote',
    localLogical: null,
    remoteLogical: {
      name: 'filesystem',
      command: '/opt/custom-tools/mcp.js',
      args: ['--root', 'C:\\Tools\\workspace'],
    },
    resolvedRemotePreview: {
      name: 'filesystem',
      command: '/opt/custom-tools/mcp.js',
      args: ['--root', 'C:\\Tools\\workspace'],
    },
    warnings: [
      { serverName: 'filesystem', kind: 'platform-abs-path', field: 'command', detail: '检测到 POSIX 绝对路径 /opt/custom-tools/mcp.js，跨平台设备可能不存在该路径' },
      { serverName: 'filesystem', kind: 'platform-abs-path', field: 'args[1]', detail: '检测到 Windows 盘符路径 C:\\Tools\\workspace，跨平台设备可能不存在该路径' },
    ],
  },
  {
    serverName: 'private-tools',
    change: 'modified',
    localLogical: PRIVATE_TOOLS_LOCAL,
    remoteLogical: PRIVATE_TOOLS_REMOTE,
    resolvedRemotePreview: PRIVATE_TOOLS_REMOTE,
    warnings: [],
  },
]

const OVERVIEW = {
  identityKey: 'a'.repeat(64),
  name: 'Code Reviewer',
  soul: {
    identical: false,
    eolOnlyDifference: false,
    hasBareCrWarning: true,
    totalHunks: SOUL_HUNKS.length,
    offset: 0,
    hunks: SOUL_HUNKS,
  },
  files: { total: FILES.length, offset: 0, limit: 50, items: FILES.slice(0, 50) },
  meta: { items: META_ITEMS },
  avatar: { changed: true, local: UPLOAD_LOCAL, remote: UPLOAD_REMOTE },
  mcp: {
    items: MCP_ITEMS,
    localHttpServers: SYNC_HEADERS_REVIEWER,
    magpie: { found: false, baseUrl: null, source: 'none', warning: '未读取到 ~/.config/magpie/gateway.json，也未能通过 HTTP 指纹校验' },
  },
}

const PENDING_OPS = [
  {
    id: 'op-create-1',
    kind: 'create-bot',
    identityKey: 'e'.repeat(64),
    botName: 'Market Scout',
    targetFolder: 'market-scout',
    summary: '在本机创建 Bot「Market Scout」',
    createdAt: 1_700_000_000_000,
  },
  {
    id: 'op-update-2',
    kind: 'update-bot',
    identityKey: 'a'.repeat(64),
    botName: 'Code Reviewer',
    botId: 'bot-local-1',
    targetFolder: 'code-reviewer',
    summary: '更新「Code Reviewer」的元数据与头像',
    createdAt: 1_700_000_050_000,
  },
  {
    id: 'op-delete-3',
    kind: 'delete-bot',
    identityKey: 'f'.repeat(64),
    botName: 'Draft Bot',
    botId: 'bot-local-9',
    folderWorkspaceId: 'ws-local-9',
    targetFolder: 'draft-bot',
    summary: '从本机删除 Bot「Draft Bot」',
    createdAt: 1_700_000_090_000,
  },
]

const LAST_APPLY_RESULT = {
  jobId: 'job-demo-previous',
  status: 'succeeded',
  appliedCount: 2,
  appliedSummaries: ['在本机创建 Bot「Market Scout」', '更新「Code Reviewer」的元数据与头像'],
  backupPath: '/opt/orca/profiles/default/profile-state.db.backup.1700000100000-bot-sync-job-demo.db',
  finishedAt: 1_700_000_100_000,
}

const UNBLOCK_URL =
  'https://github.com/dale0525/example-bots/security/secret-scanning/unblock-secret/example0unblock0token0preview'

// Built by the real `detectPushProtection`, so the preview can never drift from what the panel shows.
// The unblock token above is an obvious example, never one that could bypass a real repository rule.
const PUSH_PROTECTION_MESSAGE =
  detectPushProtection(
    [
      'remote: error: GH013: Repository rule violations found for refs/heads/main.',
      'remote: - Push cannot contain secrets',
      `remote:   ${UNBLOCK_URL}`,
      ' ! [remote rejected] HEAD -> main (push declined due to repository rule violations)',
      "error: failed to push some refs to 'https://github.com/dale0525/example-bots.git'",
    ].join('\n'),
  )?.message ?? 'GitHub Push Protection 拦截了本次推送'

// ---------------------------------------------------------------------------- sync scope demo data

function scopeDemo(input = {}) {
  return {
    summary: {
      defaultInclude: ['skills', 'corpus'],
      include: input.include ?? [],
      exclude: input.exclude ?? [],
    },
    remote: input.remote ?? { schemaVersion: 1, include: [], exclude: [] },
    conflict: input.conflict ?? false,
  }
}

const SCOPE_DEMO = scopeDemo({
  include: ['references'],
  exclude: ['templates'],
  remote: { schemaVersion: 1, include: [], exclude: [] },
})

function unsyncedItemsFor(path, count, baseSize) {
  return Array.from({ length: count }, (_, index) => ({
    relPath: `${path}/${path}-${String(index + 1).padStart(3, '0')}.md`,
    size: baseSize + index * 37,
  }))
}

const UNSYNCED_DEMO = {
  total: 67,
  groups: [
    { path: 'references', kind: 'dir', fileCount: 12, totalBytes: 88 * 1024 },
    { path: 'templates', kind: 'dir', fileCount: 9, totalBytes: 31 * 1024 },
    { path: 'reports', kind: 'dir', fileCount: 45, totalBytes: 210 * 1024 },
    { path: 'notes.md', kind: 'file', fileCount: 1, totalBytes: 2048 },
  ],
}

const UNSYNCED_DETAILS_DEMO = {
  references: unsyncedItemsFor('references', 12, 1024),
  templates: unsyncedItemsFor('templates', 9, 900),
  reports: unsyncedItemsFor('reports', 45, 2048),
  'notes.md': [{ relPath: 'notes.md', size: 2048 }],
}

const RESIDUE_DEMO = {
  total: 23,
  groups: [
    { path: 'references/old', kind: 'dir', fileCount: 14, totalBytes: 64 * 1024 },
    { path: 'templates/legacy', kind: 'dir', fileCount: 8, totalBytes: 22 * 1024 },
    { path: 'reports/2024', kind: 'dir', fileCount: 1, totalBytes: 3 * 1024 },
  ],
}

const CLEANUP_PROMPTS_DEMO = [
  {
    path: 'references',
    cleanupId: 'cl-demo-1',
    cleanedAt: '2026-12-01T08:00:00.000Z',
    localFileCount: 6,
    newOrModifiedCount: 0,
    safe: true,
    coarse: false,
  },
  {
    path: 'templates',
    cleanupId: 'cl-demo-2',
    cleanedAt: '2026-12-02T09:30:00.000Z',
    localFileCount: 9,
    newOrModifiedCount: 3,
    safe: false,
    coarse: false,
  },
  {
    path: 'reports',
    cleanupId: 'cl-demo-3',
    cleanedAt: '2026-12-03T11:20:00.000Z',
    localFileCount: 12,
    newOrModifiedCount: 12,
    safe: false,
    coarse: true,
  },
]

const SCOPE_BADGE_BOTS = BOTS.map((bot, index) => {
  if (index === 0) return { ...bot, residueCount: 12, unsyncedCount: 5, localOldCopyCount: 2 }
  if (index === 1) return { ...bot, residueCount: 0, unsyncedCount: 0, localOldCopyCount: 0 }
  if (index === 2) return { ...bot, residueCount: 3 }
  if (index === 3) return { ...bot, unsyncedCount: 7 }
  return bot
})

const BASE_SCENARIO = {
  configured: true,
  config: { owner: 'octo-org', repo: 'bots-repo', branch: 'main', folder: 'bots' },
  tokenConfigured: true,
  secretProtection: 'os-keyring',
  git: { available: true, version: 'git version 2.45.1' },
  magpie: { found: true, baseUrl: 'http://127.0.0.1:43123', source: 'gateway-live' },
  lastSyncAt: 1_700_000_000_000,
  repoHeadSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  bots: BOTS,
  pendingOps: [],
  lastApplyResult: null,
  conflict: { active: false },
  failRefresh: null,
}

const ROUTE_CONFLICTS = [
  { profile: 'default', local: { agent: 'example_agent', model: 'provider/model_local' }, remote: { agent: 'example_agent', model: 'provider/model_remote' } },
  { profile: 'review_agent', local: { agent: 'review_agent', model: 'provider/model_local' }, remote: { agent: 'review_agent', model: 'provider/model_remote' } },
  { profile: 'docs_writer', local: null, remote: { agent: 'docs_writer' } },
]
const ROUTE_IDLE = { enabled: true, confirmed: true, status: 'idle', conflicts: [], local: null, remote: null, lastSyncAt: 1_700_000_200_000 }
const ROUTE_CONFLICT = { enabled: true, confirmed: true, status: 'conflict', conflicts: ROUTE_CONFLICTS, local: null, remote: null, lastSyncAt: 1_700_000_200_000 }

const SCENARIOS = {
  onboarding: {
    ...BASE_SCENARIO,
    configured: false,
    config: { owner: '', repo: '', branch: 'main', folder: '' },
    tokenConfigured: false,
    lastSyncAt: null,
    repoHeadSha: null,
    magpie: { found: false, baseUrl: null, source: 'none', warning: '尚未探测到本机 magpie 端口' },
  },
  list: { ...BASE_SCENARIO, lastApplyResult: LAST_APPLY_RESULT },
  'routes-disabled': { ...BASE_SCENARIO, routes: { enabled: false, confirmed: false, status: 'disabled', conflicts: [], local: null, remote: null, lastSyncAt: null } },
  'routes-normal': { ...BASE_SCENARIO, routes: ROUTE_IDLE },
  'routes-conflict': { ...BASE_SCENARIO, routes: ROUTE_CONFLICT },
  'routes-error': { ...BASE_SCENARIO, routes: { ...ROUTE_IDLE, status: 'error', message: '私仓校验失败，路由同步已暂停' } },
  'routes-resolve-error': { ...BASE_SCENARIO, routes: ROUTE_CONFLICT, routeFailure: 'resolve' },
  'routes-disable-error': { ...BASE_SCENARIO, routes: ROUTE_IDLE, routeFailure: 'disable' },
  'diff-soul': { ...BASE_SCENARIO },
  'diff-files': { ...BASE_SCENARIO },
  'diff-meta-avatar': { ...BASE_SCENARIO },
  'diff-mcp': {
    ...BASE_SCENARIO,
    magpie: { found: false, baseUrl: null, source: 'none', warning: '未读取到 magpie 运行时状态文件' },
  },
  // The MCP tab plus the request-header editor opened on a real server, so a UX audit can walk it.
  'mcp-headers': { ...BASE_SCENARIO },
  'pending-restart': { ...BASE_SCENARIO, pendingOps: PENDING_OPS },
  conflict: {
    ...BASE_SCENARIO,
    conflict: {
      active: true,
      message: '远端分支 bots 与本地缓存分叉：远端有 2 个未合并提交，本地缓存有 1 个未推送提交。',
    },
  },
  error: {
    ...BASE_SCENARIO,
    failRefresh: '网络不可达：无法连接 github.com（演示环境不联网）',
  },
  // The multi-line Push Protection rejection: guidance, the allow link and GitHub's own output.
  'push-protection': {
    ...BASE_SCENARIO,
    failRefresh: { code: 'push_protection', message: PUSH_PROTECTION_MESSAGE },
  },
  // 1 local + 2 cloud copies; the walk ends in the sync diff after the cleanup.
  duplicate: { ...BASE_SCENARIO },
  // Five copies: the candidate list has to scroll inside its own 280px box.
  'duplicate-many': { ...BASE_SCENARIO },
  // Two local copies (one with unusable metadata) + two cloud copies; cleanup ends back on the list.
  'duplicate-multi-local': { ...BASE_SCENARIO },
  // The first cleanup push fails, the retry succeeds.
  'duplicate-error': { ...BASE_SCENARIO, failDuplicateResolve: true },
  // Scope summary + expanded manager: exclude skills (hint), reset, include, revoke, invalid draft.
  'diff-files-scope': { ...BASE_SCENARIO, scope: SCOPE_DEMO },
  // Local unsynced candidates: collapsed section expanded, details paged, one group included.
  'diff-files-unsynced': {
    ...BASE_SCENARIO,
    scope: scopeDemo({}),
    unsynced: UNSYNCED_DEMO,
    unsyncedDetails: UNSYNCED_DETAILS_DEMO,
  },
  // Cloud residue banner: keep-and-include one group, then batch clean with the checkbox ticked.
  'diff-files-residue': { ...BASE_SCENARIO, scope: scopeDemo({}), residue: RESIDUE_DEMO },
  // 2A local old-copy prompts: safe (green) and unsafe (warning) cards, second warning in confirm.
  'diff-files-cleanup-local': {
    ...BASE_SCENARIO,
    scope: scopeDemo({}),
    cleanupPrompts: CLEANUP_PROMPTS_DEMO,
  },
  // Residue cleanup push fails once (rollback error bar), then retry succeeds.
  'residue-error': {
    ...BASE_SCENARIO,
    scope: scopeDemo({}),
    residue: RESIDUE_DEMO,
    failResidueOnce: true,
  },
  // List cards with mild scope badges; Bots with zero counts render no badge placeholder.
  'list-scope-badges': { ...BASE_SCENARIO, bots: SCOPE_BADGE_BOTS },
}

const DRIVES = {
  'diff-soul': [
    '[data-action="view-diff"]',
    '[data-action="direction"][data-id="h1:5e6f7a8b"][data-direction="remote-to-local"]',
  ],
  'diff-files': [
    '[data-action="view-diff"]',
    '[data-action="tab"][data-tab="files"]',
    '[data-action="preview-toggle"][data-path="notes/scratch.md"]',
    '[data-action="preview-toggle"][data-path="skills/review-1/SKILL.md"]',
  ],
  'diff-meta-avatar': [
    '[data-action="view-diff"]',
    '[data-action="tab"][data-tab="meta"]',
    '[data-action="meta-direction"][data-id="launch.model"][data-direction="remote-to-local"]',
  ],
  'diff-mcp': [
    '[data-action="view-diff"]',
    '[data-action="tab"][data-tab="mcp"]',
    '[data-action="direction"][data-scope="mcp"][data-id="filesystem"][data-direction="local-to-remote"]',
    '[data-action="direction"][data-scope="mcp"][data-id="private-tools"][data-direction="remote-to-local"]',
  ],
  'mcp-headers': [
    '[data-action="view-diff"]',
    '[data-action="tab"][data-tab="mcp"]',
    '[data-action="headers-open"][data-id="ux-audit"]',
  ],
  'pending-restart': ['[data-action="restart-open"]'],
  error: ['[data-action="refresh"]'],
  'push-protection': ['[data-action="refresh"]'],
  duplicate: [
    `[data-action="resolve-duplicate"][data-id="${'f'.repeat(64)}"]`,
    '[data-action="duplicate-keep"][data-id="remote:bots/duplicate-bot-ffffffff"]',
    '[data-action="duplicate-expand"][data-id="local:duplicate-bot"]',
    '[data-action="duplicate-tab"][data-tab="files"]',
    '[data-action="duplicate-tab"][data-tab="soul"]',
    '[data-action="duplicate-confirmed"]',
    '[data-action="duplicate-confirm"]',
  ],
  'duplicate-many': [
    `[data-action="resolve-duplicate"][data-id="${'g'.repeat(64)}"]`,
    '[data-action="duplicate-keep"][data-id="remote:bots/gallery-bot-11111111"]',
  ],
  'duplicate-multi-local': [
    `[data-action="resolve-duplicate"][data-id="${'h'.repeat(64)}"]`,
    '[data-action="duplicate-keep"][data-id="remote:bots/helper-bot-99999999"]',
    '[data-action="duplicate-expand"][data-id="local:helper-bot-2"]',
    '[data-action="duplicate-confirmed"]',
    '[data-action="duplicate-confirm"]',
  ],
  'duplicate-error': [
    `[data-action="resolve-duplicate"][data-id="${'f'.repeat(64)}"]`,
    '[data-action="duplicate-keep"][data-id="remote:bots/duplicate-bot-ffffffff"]',
    '[data-action="duplicate-confirmed"]',
    '[data-action="duplicate-confirm"]',
  ],
  'diff-files-scope': [
    `[data-action="view-diff"][data-id="${'a'.repeat(64)}"]`,
    '[data-action="tab"][data-tab="files"]',
    '[data-action="scope-toggle"]',
    '[data-action="scope-exclude"][data-path="skills"]',
    '[data-action="scope-reset"][data-path="skills"]',
    { selector: '[data-action="scope-draft"]', value: 'templates' },
    '[data-action="scope-include"]',
    '[data-action="scope-reset"][data-path="templates"]',
    { selector: '[data-action="scope-draft"]', value: '../outside' },
    '[data-action="scope-include"]',
  ],
  'diff-files-unsynced': [
    `[data-action="view-diff"][data-id="${'a'.repeat(64)}"]`,
    '[data-action="tab"][data-tab="files"]',
    '[data-action="unsynced-toggle"]',
    '[data-action="unsynced-detail"][data-path="references"]',
    '[data-action="unsynced-include"][data-path="templates"]',
    '[data-action="unsynced-detail"][data-path="reports"]',
    '[data-action="unsynced-detail-page"][data-path="reports"][data-offset="20"]',
  ],
  'diff-files-residue': [
    `[data-action="view-diff"][data-id="${'a'.repeat(64)}"]`,
    '[data-action="tab"][data-tab="files"]',
    '[data-action="residue-clean"][data-path="references/old"]',
    '[data-action="residue-cancel"]',
    '[data-action="residue-include"][data-path="reports/2024"]',
    '[data-action="residue-clean-all"]',
    '[data-action="residue-confirmed"]',
  ],
  'diff-files-cleanup-local': [
    `[data-action="view-diff"][data-id="${'a'.repeat(64)}"]`,
    '[data-action="tab"][data-tab="files"]',
    '[data-action="cleanup-clean-open"][data-path="templates"]',
    '[data-action="cleanup-confirmed"][data-path="templates"]',
  ],
  'residue-error': [
    `[data-action="view-diff"][data-id="${'a'.repeat(64)}"]`,
    '[data-action="tab"][data-tab="files"]',
    '[data-action="residue-clean"][data-path="references/old"]',
    '[data-action="residue-confirmed"]',
    '[data-action="residue-confirm"]',
    { wait: 600 },
    '[data-action="residue-retry"]',
  ],
  'list-scope-badges': [],
}

const PREVIEW_DATA = {
  scenarios: SCENARIOS,
  drives: DRIVES,
  duplicates: DUPLICATE_SETS,
  duplicateCompare: DUPLICATE_COMPARE,
  duplicateAvatars: DUPLICATE_AVATARS,
  files: FILES,
  overview: OVERVIEW,
  images: IMAGES,
  routeConflicts: ROUTE_CONFLICTS,
  syncHeaders: {
    ['a'.repeat(64)]: SYNC_HEADERS_REVIEWER,
    ['d'.repeat(64)]: SYNC_HEADERS_SKETCH,
  },
}

// ---------------------------------------------------------------------------- mock bridge
// Serialized with `toString()` and run as a classic script before the panel module, so it must stay
// self-contained: only `window`, `document`, `location` and timers.

function previewMock() {
  'use strict'
  const data = window.__BS_PREVIEW_DATA__
  const params = new URLSearchParams(window.location.search)
  const scenarioName = params.get('scenario') || 'list'
  const scenario = data.scenarios[scenarioName] || data.scenarios.list

  const listeners = { progress: [], completed: [], state: [], theme: [] }
  const emit = (kind, payload) => {
    for (const handler of listeners[kind].slice()) {
      try {
        handler(payload)
      } catch (error) {
        console.error('[preview] listener failed', error)
      }
    }
  }
  const delay = (ms) => new Promise((done) => setTimeout(done, ms))

  // An original, dependency-free stand-in for Orca's Mascot artwork: a rounded tile, a face and the
  // id, tinted with the Bot's colour. Nothing is copied from Orca's own SVG assets.
  const mascotSvg = (mascotId, color) => {
    if (!/^[A-Z]\d+$/.test(mascotId || '')) return null
    const background = /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#b3dbf4'
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img">',
      `<rect width="64" height="64" rx="14" fill="${background}"/>`,
      '<circle cx="23" cy="27" r="4.5" fill="#18181b" opacity="0.78"/>',
      '<circle cx="41" cy="27" r="4.5" fill="#18181b" opacity="0.78"/>',
      '<path d="M21 41 Q32 49 43 41" fill="none" stroke="#18181b" stroke-width="3.5" stroke-linecap="round" opacity="0.78"/>',
      `<text x="32" y="59" text-anchor="middle" font-family="ui-monospace, monospace" font-size="9" fill="#18181b" opacity="0.8">${mascotId}</text>`,
      '</svg>',
    ].join('')
  }
  const clone = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value))
  const count = (choices, direction) => Object.values(choices || {}).filter((value) => value === direction).length

  const state = {
    configured: scenario.configured,
    config: clone(scenario.config),
    tokenConfigured: scenario.tokenConfigured,
    secretProtection: scenario.secretProtection,
    magpie: clone(scenario.magpie),
    lastSyncAt: scenario.lastSyncAt,
    repoHeadSha: scenario.repoHeadSha,
    bots: clone(scenario.bots),
    pendingOps: clone(scenario.pendingOps),
    lastApplyResult: scenario.lastApplyResult ? clone(scenario.lastApplyResult) : null,
    conflict: clone(scenario.conflict),
  }
  const routeState = clone(scenario.routes || { enabled: false, confirmed: false, status: 'disabled', conflicts: [], local: null, remote: null, lastSyncAt: null })
  const routeConflicts = clone(data.routeConflicts || [])
  const routeFailure = scenario.routeFailure || null
  const overview = clone(data.overview)
  const files = clone(data.files)
  const syncHeaders = clone(data.syncHeaders)
  const duplicates = clone(data.duplicates)
  const duplicateCompare = data.duplicateCompare
  const duplicateAvatars = data.duplicateAvatars
  let duplicateFailedOnce = false
  const scopeState = scenario.scope ? clone(scenario.scope) : null
  const unsyncedState = scenario.unsynced ? clone(scenario.unsynced) : null
  const unsyncedDetails = scenario.unsyncedDetails ? clone(scenario.unsyncedDetails) : {}
  const residueState = scenario.residue ? clone(scenario.residue) : null
  let cleanupState = scenario.cleanupPrompts ? clone(scenario.cleanupPrompts) : []
  let residueFailedOnce = false

  const normalizeScopePath = (value) => String(value || '').trim().replace(/\/+$/g, '')
  const localScope = () => ({
    schemaVersion: 1,
    include: [...(scopeState ? scopeState.summary.include : [])],
    exclude: [...(scopeState ? scopeState.summary.exclude : [])],
  })
  function scopePayload() {
    if (!scopeState) return null
    const local = localScope()
    const remote = scopeState.remote || { schemaVersion: 1, include: [], exclude: [] }
    const changed = JSON.stringify(local) !== JSON.stringify(remote)
    const conflict = Boolean(scopeState.conflict)
    return {
      summary: clone(scopeState.summary),
      diff: {
        changed,
        local,
        remote: clone(remote),
        conflict,
        defaultDirection: conflict ? 'skip' : changed ? 'local-to-remote' : 'skip',
      },
    }
  }
  function unsyncedPayload() {
    if (!unsyncedState) return null
    const groups = clone(unsyncedState.groups)
    return { total: groups.reduce((sum, group) => sum + group.fileCount, 0), groups }
  }
  function residuePayload() {
    if (!residueState) return null
    const groups = clone(residueState.groups)
    return { total: groups.reduce((sum, group) => sum + group.fileCount, 0), groups }
  }
  function cleanupPayload() {
    if (!cleanupState || cleanupState.length === 0) return null
    return clone(cleanupState)
  }
  function refreshBotScopeCounts(identityKey) {
    const bot = findBot(identityKey)
    if (!bot) return
    if (unsyncedState) bot.unsyncedCount = unsyncedState.groups.reduce((sum, group) => sum + group.fileCount, 0)
    if (residueState) bot.residueCount = residueState.groups.reduce((sum, group) => sum + group.fileCount, 0)
    bot.localOldCopyCount = cleanupState.length
  }

  const serversFor = (identityKey) => (syncHeaders[identityKey] || []).map((server) => clone(server))
  const sortedPairs = (map) =>
    Object.entries(map || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

  function bootstrapPayload() {
    return {
      configured: state.configured,
      config: state.config,
      tokenConfigured: state.tokenConfigured,
      secretProtection: state.secretProtection,
      git: scenario.git,
      magpie: state.magpie,
      lastSyncAt: state.lastSyncAt,
      repoHeadSha: state.repoHeadSha,
      bots: state.bots,
      pendingOps: state.pendingOps,
      lastApplyResult: state.lastApplyResult,
      activeJob: null,
      conflict: state.conflict,
    }
  }

  function findBot(identityKey) {
    return state.bots.find((bot) => bot.identityKey === identityKey) || null
  }

  function filteredFiles(category, query) {
    const needle = (query || '').toLowerCase()
    return files.filter((item) => {
      if (category && category !== 'all' && item.category !== category) return false
      if (needle && !item.relPath.toLowerCase().includes(needle)) return false
      return true
    })
  }

  function overviewPayload(input) {
    const limit = Math.min(Math.max(Number(input.fileLimit) || 50, 1), 100)
    const soulOffset = Math.max(Number(input.soulHunkOffset) || 0, 0)
    const soulLimit = Math.min(Math.max(Number(input.soulHunkLimit) || 20, 1), 50)
    const hunks = overview.soul.hunks.slice(soulOffset, soulOffset + soulLimit)
    const duplicate = duplicates[input.identityKey]
    const scope = scopePayload()
    const unsynced = unsyncedPayload()
    const residue = residuePayload()
    const cleanupPrompts = cleanupPayload()
    return {
      ...clone(overview),
      identityKey: input.identityKey,
      // After a cleanup the panel jumps into the real diff: name it after the Bot it just resolved.
      ...(duplicate ? { name: duplicate.name } : {}),
      soul: { ...clone(overview.soul), offset: soulOffset, hunks },
      files: { total: files.length, offset: 0, limit, items: files.slice(0, limit) },
      mcp: { ...clone(overview.mcp), localHttpServers: serversFor(input.identityKey) },
      ...(scope ? { scope } : {}),
      ...(unsynced ? { unsynced } : {}),
      ...(residue ? { residue } : {}),
      ...(cleanupPrompts ? { cleanupPrompts } : {}),
    }
  }

  async function progressJob(jobId) {
    const steps = [
      ['fetching', '正在拉取远端', 18],
      ['scanning', '正在扫描本机', 46],
      ['committing', '正在提交', 72],
      ['pushing', '正在推送远端', 91],
    ]
    for (const [phase, message, percent] of steps) {
      emit('progress', { jobId, phase, message, percent })
      await delay(140)
    }
  }

  // A remote cleanup never fetches anything: it removes copies, commits and pushes, so the preview
  // must not reuse the refresh wording ("正在拉取远端").
  async function duplicateProgressJob(jobId) {
    const steps = [
      ['committing', '正在清理多余云端副本', 35],
      ['committing', '清理结果已提交', 65],
      ['pushing', '正在推送清理结果', 85],
    ]
    for (const [phase, message, percent] of steps) {
      emit('progress', { jobId, phase, message, percent })
      await delay(140)
    }
  }

  async function residueProgressJob(jobId) {
    const steps = [
      ['committing', '正在清理云端旧副本', 35],
      ['committing', '清理结果已提交', 65],
      ['pushing', '正在推送清理结果', 85],
    ]
    for (const [phase, message, percent] of steps) {
      emit('progress', { jobId, phase, message, percent })
      await delay(120)
    }
  }

  function finishJob(job) {
    emit('completed', job)
    emit('state', { pendingCount: state.pendingOps.length, syncStatus: 'idle', lastSyncAt: state.lastSyncAt })
    return job
  }

  const requests = {
    async 'routes.getState'() {
      return clone(routeState)
    },
    async 'routes.refresh'() {
      await delay(120)
      routeState.status = 'syncing'
      emit('state', clone(routeState))
      await delay(240)
      routeState.status = 'conflict'
      routeState.conflicts = clone(routeConflicts)
      routeState.message = ''
      return clone(routeState)
    },
    async 'routes.enable'() {
      routeState.enabled = true
      routeState.confirmed = true
      routeState.status = 'idle'
      return clone(routeState)
    },
    async 'routes.disable'() {
      await delay(160)
      if (routeFailure === 'disable') throw Object.assign(new Error('暂停路由同步失败（演示）'), { code: 'route_disable_failed' })
      routeState.enabled = false
      routeState.confirmed = false
      routeState.status = 'disabled'
      return clone(routeState)
    },
    async 'routes.resolve'(input) {
      await delay(220)
      if (routeFailure === 'resolve') throw Object.assign(new Error('远端 HEAD 已变化（演示）'), { code: 'route_resolve_failed' })
      routeState.conflicts = []
      routeState.status = 'idle'
      routeState.message = '合成冲突已解决'
      routeState.lastSyncAt = Date.now()
      return clone(routeState)
    },
    async 'sync.getBootstrap'() {
      await delay(60)
      return bootstrapPayload()
    },
    async 'config.save'(input) {
      await delay(220)
      // Mirrors the worker: clearing the token is a security action that never needs a valid form.
      if (input?.clearToken) {
        state.tokenConfigured = false
        return { ok: true, config: state.config, tokenConfigured: state.tokenConfigured }
      }
      const owner = (input.owner || '').trim()
      const repo = (input.repo || '').trim()
      const branch = (input.branch || '').trim() || 'main'
      const folder = (input.folder || '').trim().replace(/^\/+|\/+$/g, '')
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(repo) || repo.includes('..')) {
        throw Object.assign(new Error('GitHub 仓库配置不合法：请填写合法的所有者与仓库名'), { code: 'invalid_params' })
      }
      if (branch.startsWith('-') || branch.includes('..') || branch.includes('@')) {
        throw Object.assign(new Error('Git 分支名不合法'), { code: 'invalid_params' })
      }
      if (folder.startsWith('-') || folder.split('/').some((segment) => segment === '..' || segment === '.')) {
        throw Object.assign(new Error('子目录路径不合法'), { code: 'invalid_params' })
      }
      state.config = { owner, repo, branch, folder }
      state.configured = Boolean(state.config.owner && state.config.repo)
      if (typeof input.token === 'string' && input.token.trim()) state.tokenConfigured = true
      return { ok: true, config: state.config, tokenConfigured: state.tokenConfigured }
    },
    async 'config.testConnection'(input) {
      await delay(420)
      const owner = (input.owner || '').trim()
      const repo = (input.repo || '').trim()
      const branch = (input.branch || '').trim() || 'main'
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(repo) || repo.includes('..')) {
        return {
          ok: false,
          errorCode: 'invalid_config',
          message: '请填写合法的仓库所有者与仓库名（演示数据不会返回假的连接成功）',
        }
      }
      if (branch.startsWith('-') || branch.includes('..') || branch.includes('@')) {
        return { ok: false, errorCode: 'invalid_config', message: 'Git 分支名不合法' }
      }
      return {
        ok: true,
        branchExists: true,
        remoteHeadSha: state.repoHeadSha,
        message: '已连通远端仓库，分支存在（演示数据，未真正联网）',
      }
    },
    async 'sync.refresh'() {
      await delay(80)
      if (scenario.failRefresh) {
        const failure = scenario.failRefresh
        const message = typeof failure === 'string' ? failure : failure.message
        const code = typeof failure === 'string' ? 'network_error' : failure.code
        throw Object.assign(new Error(message), { code })
      }
      await progressJob('job-refresh')
      state.lastSyncAt = Date.now()
      return finishJob({
        jobId: 'job-refresh',
        status: 'done',
        result: {
          bots: state.bots,
          repoHeadSha: state.repoHeadSha,
          lastSyncAt: state.lastSyncAt,
          pendingOps: state.pendingOps,
          warnings: [],
          conflict: state.conflict,
        },
      })
    },
    async 'sync.getJobStatus'(input) {
      return { jobId: input.jobId, status: 'done' }
    },
    async 'diff.getOverview'(input) {
      await delay(120)
      return overviewPayload(input)
    },
    async 'diff.getFilePage'(input) {
      await delay(90)
      const matched = filteredFiles(input.category, input.query)
      const offset = Math.max(Number(input.offset) || 0, 0)
      const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 100)
      return { total: matched.length, offset, limit, items: matched.slice(offset, offset + limit) }
    },
    async 'diff.getFilePreview'(input) {
      await delay(110)
      const item = files.find((entry) => entry.relPath === input.relPath)
      if (!item) throw Object.assign(new Error('没有该文件的差异'), { code: 'invalid_params' })
      if (item.isBinary) {
        return {
          kind: 'binary',
          relPath: item.relPath,
          localSize: item.localSize,
          remoteSize: item.remoteSize,
          localSha256: item.localSha256,
          remoteSha256: item.remoteSha256,
          note: '二进制文件按整文件替换，不展示逐行差异。',
        }
      }
      if (item.isLargeText) {
        return {
          kind: 'large-summary',
          relPath: item.relPath,
          localSize: item.localSize,
          remoteSize: item.remoteSize,
          localSha256: item.localSha256,
          remoteSha256: item.remoteSha256,
          note: '超过 512 KiB 的大文本只展示体积与摘要，避免撑爆面板应答预算。',
        }
      }
      // A file only one side has is rendered as a one-sided diff: every line is red (`added-local`)
      // or green (`added-remote`), which is exactly what the single-side badge has to explain.
      const singleSide = item.change === 'added-local' || item.change === 'added-remote'
      const sideLine = (index, text) =>
        item.change === 'added-local'
          ? { kind: 'remove', oldLine: index, text }
          : { kind: 'add', newLine: index, text }
      const hunks = singleSide
        ? [
            {
              id: `p0:${item.relPath}`,
              oldStart: 1,
              oldCount: 3,
              newStart: 1,
              newCount: 3,
              header: '@@ -1,3 +1,3 @@',
              lines: [
                sideLine(1, '## Checklist'),
                sideLine(2, '- Run the tests once.'),
                sideLine(3, '- Mention the diff.'),
              ],
            },
          ]
        : [
            {
              id: `p0:${item.relPath}`,
              oldStart: 3,
              oldCount: 3,
              newStart: 3,
              newCount: 3,
              header: '@@ -3,3 +3,3 @@',
              lines: [
                { kind: 'context', oldLine: 3, newLine: 3, text: '## Checklist' },
                { kind: 'remove', oldLine: 4, text: '- Run the tests once.' },
                { kind: 'add', newLine: 4, text: '- Run the full test suite once, at the end.' },
                { kind: 'context', oldLine: 5, newLine: 5, text: '' },
              ],
            },
            {
              id: `p1:${item.relPath}`,
              oldStart: 12,
              oldCount: 2,
              newStart: 12,
              newCount: 2,
              header: '@@ -12,2 +12,2 @@',
              lines: [
                { kind: 'remove', oldLine: 12, text: '- Mention the diff.' },
                { kind: 'add', newLine: 12, text: '- Mention the diff and the verification command.' },
                { kind: 'context', oldLine: 13, newLine: 13, text: '  ' },
              ],
            },
          ]
      return {
        kind: 'text-diff',
        relPath: item.relPath,
        totalHunks: hunks.length,
        offset: 0,
        truncatedByByteBudget: false,
        hunks,
      }
    },
    async 'duplicate.getOverview'(input) {
      await delay(110)
      const entry = duplicates[input.identityKey]
      if (!entry) throw Object.assign(new Error('该 Bot 没有重名冲突，无需处理'), { code: 'invalid_params' })
      return {
        identityKey: entry.identityKey,
        name: entry.name,
        localCount: entry.copies.filter((copy) => copy.side === 'local').length,
        remoteCount: entry.copies.filter((copy) => copy.side === 'remote').length,
        copies: clone(entry.copies),
      }
    },
    async 'duplicate.compare'(input) {
      await delay(90)
      const entry = duplicates[input.identityKey]
      if (!entry) throw Object.assign(new Error('该 Bot 没有重名冲突，无需对比'), { code: 'invalid_params' })
      const left = entry.copies.find((copy) => copy.copyId === input.leftCopyId)
      const right = entry.copies.find((copy) => copy.copyId === input.rightCopyId)
      if (!left || !right) {
        throw Object.assign(new Error('所选副本不属于当前重名冲突'), { code: 'invalid_params' })
      }
      if (input.leftCopyId === input.rightCopyId) {
        return {
          leftCopyId: input.leftCopyId,
          rightCopyId: input.rightCopyId,
          sameCopy: true,
          soulHunks: [],
          soulTotalHunks: 0,
          fileDiffs: [],
          avatarDiff: { changed: false, left: duplicateAvatars.left, right: duplicateAvatars.left },
        }
      }
      return { leftCopyId: input.leftCopyId, rightCopyId: input.rightCopyId, ...clone(duplicateCompare) }
    },
    async 'duplicate.resolveRemote'(input) {
      const jobId = `job-duplicate-${Date.now()}`
      await duplicateProgressJob(jobId)
      // The error scenario proves both the rollback promise and that a retry is one click away.
      if (scenario.failDuplicateResolve && !duplicateFailedOnce) {
        duplicateFailedOnce = true
        // The real worker answers a failed cleanup as an envelope; the preview must not throw.
        return finishJob({
          jobId,
          status: 'failed',
          error: {
            code: 'push_protection',
            message: '推送被 GitHub 拒绝：Push Protection 拦截了本次提交（演示数据，未联网）。',
            rolledBack: true,
          },
        })
      }
      const entry = duplicates[input.identityKey]
      if (!entry) throw Object.assign(new Error('该 Bot 没有重名冲突，无需清理'), { code: 'invalid_params' })
      const remove = Array.isArray(input.removeRemoteDirs) ? input.removeRemoteDirs : []
      entry.copies = entry.copies.filter(
        (copy) => !(copy.side === 'remote' && remove.includes(copy.path)),
      )
      const localCount = entry.copies.filter((copy) => copy.side === 'local').length
      const remoteCount = entry.copies.filter((copy) => copy.side === 'remote').length
      const bot = findBot(input.identityKey)
      if (bot) {
        bot.diffCounts = { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 }
        if (localCount > 1 || remoteCount > 1) {
          bot.status = 'duplicate'
          bot.duplicate = {
            localFolders: entry.copies.filter((copy) => copy.side === 'local').map((copy) => copy.path),
            remoteDirs: entry.copies.filter((copy) => copy.side === 'remote').map((copy) => copy.path),
          }
        } else {
          delete bot.duplicate
          bot.status =
            localCount > 0 && remoteCount > 0 ? 'modified' : localCount > 0 ? 'local-only' : 'remote-only'
        }
        bot.presence = localCount > 0 && remoteCount > 0 ? 'both' : localCount > 0 ? 'local-only' : 'remote-only'
        bot.enabledLocally = localCount > 0
        if (localCount > 0) bot.localFolder = entry.copies.find((copy) => copy.side === 'local').path
        if (remoteCount > 0) {
          bot.remoteSlug = entry.copies.find((copy) => copy.side === 'remote').path.split('/').pop()
        }
      }
      return finishJob({
        jobId,
        status: 'done',
        result: {
          removedDirs: remove,
          // Only one local and one remote copy left can go straight into the sync diff.
          nextView: localCount === 1 && remoteCount === 1 ? 'diff' : 'list',
          remainingLocalDuplicates: localCount > 1 ? localCount : 0,
          bots: state.bots,
        },
      })
    },
    async 'mcp.getSyncHeaders'(input) {
      await delay(90)
      const bot = findBot(input.identityKey)
      if (!bot) throw Object.assign(new Error('unknown Bot'), { code: 'invalid_params' })
      return { identityKey: bot.identityKey, botName: bot.name, servers: serversFor(bot.identityKey) }
    },
    async 'mcp.saveSyncHeaders'(input) {
      await delay(260)
      const bot = findBot(input.identityKey)
      if (!bot) throw Object.assign(new Error('unknown Bot'), { code: 'invalid_params' })
      const server = (syncHeaders[bot.identityKey] || []).find((entry) => entry.serverName === input.serverName)
      if (!server) {
        throw Object.assign(new Error(`本机没有名为「${input.serverName}」的 HTTP MCP Server`), {
          code: 'invalid_params',
        })
      }
      const headers = input.headers
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
        throw Object.assign(new Error('请求头必须是键值对象'), { code: 'invalid_params' })
      }
      const normalized = {}
      for (const [key, value] of Object.entries(headers)) {
        const name = key.trim()
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
          throw Object.assign(new Error(`请求头名称「${key}」含非法字符`), { code: 'invalid_params' })
        }
        if (typeof value !== 'string' || /[\0\r\n]/.test(value)) {
          throw Object.assign(new Error(`请求头「${name}」的值不合法`), { code: 'invalid_params' })
        }
        normalized[name] = value
      }
      server.headers = normalized
      if (Object.keys(normalized).length > 0) server.hasLocalCredential = false
      // The MCP diff follows what was saved, exactly like the worker recomputing it.
      const item = overview.mcp.items.find((entry) => entry.serverName === server.serverName)
      if (item) {
        const remoteHeaders = (item.remoteLogical && item.remoteLogical.headers) || {}
        const same =
          JSON.stringify(sortedPairs(normalized)) === JSON.stringify(sortedPairs(remoteHeaders))
        if (same) {
          overview.mcp.items = overview.mcp.items.filter((entry) => entry !== item)
        } else {
          item.change = 'modified'
          item.localLogical = { ...(item.localLogical || {}), headers: { ...normalized } }
          if (Object.keys(normalized).length === 0) delete item.localLogical.headers
        }
        bot.diffCounts.mcpServers = overview.mcp.items.length
        bot.status = bot.diffCounts.mcpServers > 0 ? 'modified' : 'synced'
      }
      return { ok: true, headers: { ...normalized }, bots: state.bots }
    },
    async 'avatar.getMascotSvg'(input) {
      const svg = mascotSvg(input.mascotId, input.color)
      if (!svg) return { available: false }
      return { available: true, mimeType: 'image/svg+xml', svg }
    },
    async 'diff.getAvatarChunk'(input) {
      const image = data.images[input.side]
      if (!image) return { available: false, chunkIndex: input.chunkIndex }
      const index = Number(input.chunkIndex) || 0
      if (index < 0 || index >= image.chunks.length) return { available: false, chunkIndex: index }
      return {
        available: true,
        mimeType: 'image/png',
        totalBytes: image.bytes,
        totalChunks: image.chunks.length,
        chunkIndex: index,
        base64Chunk: image.chunks[index],
        sha256: image.sha256,
      }
    },
    async 'sync.applyDiffSelection'(input) {
      await progressJob('job-apply')
      const hot =
        (count(input.soulChoices, 'remote-to-local') > 0 ? 1 : 0) +
        count(input.fileChoices, 'remote-to-local') +
        (input.avatarChoice === 'remote-to-local' && overview.avatar.changed ? 1 : 0) +
        count(input.mcpChoices, 'remote-to-local')
      const cold =
        (count(input.metaChoices, 'remote-to-local') > 0 ? 1 : 0) +
        (input.avatarChoice === 'remote-to-local' && overview.avatar.changed ? 1 : 0)
      const bot = findBot(input.identityKey)
      if (bot) {
        bot.status = 'synced'
        bot.diffCounts = { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 }
      }
      if (cold > 0) {
        state.pendingOps.push({
          id: `op-update-${Date.now()}`,
          kind: 'update-bot',
          identityKey: input.identityKey,
          botName: bot ? bot.name : 'Bot',
          targetFolder: bot && bot.localFolder ? bot.localFolder : 'bot',
          summary: '更新元数据与头像',
          createdAt: Date.now(),
        })
      }
      return finishJob({
        jobId: 'job-apply',
        status: 'done',
        result: {
          hotAppliedCount: hot,
          remotePushedSha: 'd1e2f3a4b5c6d7e8',
          queuedColdOpsCount: cold,
          pendingOps: state.pendingOps,
          warnings: [],
        },
      })
    },
    async 'sync.setBotEnabled'(input) {
      await delay(160)
      const bot = findBot(input.identityKey)
      if (!bot) throw Object.assign(new Error('this Bot is not on either side'), { code: 'invalid_params' })
      if (input.enabled) {
        if (bot.presence === 'remote-only') {
          bot.presence = 'both'
          bot.enabledLocally = true
          bot.status = 'pending-create'
          bot.localFolder = bot.remoteSlug ? bot.remoteSlug.replace(/-[0-9a-f]{8}$/, '') : 'bot'
          bot.pendingOpId = `op-create-${Date.now()}`
          bot.pendingOpKind = 'create-bot'
          state.pendingOps.push({
            id: bot.pendingOpId,
            kind: 'create-bot',
            identityKey: bot.identityKey,
            botName: bot.name,
            targetFolder: bot.localFolder,
            summary: `在本机创建 Bot「${bot.name}」`,
            createdAt: Date.now(),
          })
        }
        return { ok: true, pendingOps: state.pendingOps, bots: state.bots, warnings: [] }
      }
      if (!input.confirmDelete) {
        throw Object.assign(new Error('取消勾选会删除本机目录与注册项，需要二次确认'), { code: 'invalid_params' })
      }
      bot.presence = 'remote-only'
      bot.enabledLocally = false
      bot.status = 'pending-delete'
      bot.localFolder = undefined
      bot.pendingOpId = `op-delete-${Date.now()}`
      bot.pendingOpKind = 'delete-bot'
      state.pendingOps.push({
        id: bot.pendingOpId,
        kind: 'delete-bot',
        identityKey: bot.identityKey,
        botName: bot.name,
        targetFolder: 'deleted-bot',
        summary: `从本机删除 Bot「${bot.name}」`,
        createdAt: Date.now(),
      })
      return { ok: true, pendingOps: state.pendingOps, bots: state.bots, warnings: [] }
    },
    async 'sync.publishLocalBot'(input) {
      await progressJob('job-publish')
      const bot = findBot(input.identityKey)
      if (bot) {
        bot.presence = 'both'
        bot.status = 'synced'
        bot.remoteSlug = `${(bot.localFolder || 'bot').toLowerCase()}-01234567`
        bot.diffCounts = { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 }
      }
      return finishJob({
        jobId: 'job-publish',
        status: 'done',
        result: { remoteSlug: bot ? bot.remoteSlug : 'bot-01234567', pushedSha: 'b1c2d3e4f5061728', bots: state.bots, warnings: [] },
      })
    },
    async 'sync.deleteRemoteBot'(input) {
      await progressJob('job-delete-remote')
      const bot = findBot(input.identityKey)
      if (bot) {
        if (bot.presence === 'local-only') {
          state.bots = state.bots.filter((entry) => entry.identityKey !== bot.identityKey)
        } else {
          bot.presence = 'local-only'
          bot.status = 'local-only'
          bot.remoteSlug = undefined
        }
      }
      return finishJob({ jobId: 'job-delete-remote', status: 'done', result: { pushedSha: 'c1d2e3f405162738', bots: state.bots } })
    },
    async 'sync.resolveConflict'() {
      await progressJob('job-conflict')
      state.conflict = { active: false }
      return finishJob({ jobId: 'job-conflict', status: 'done', result: { bots: state.bots, repoHeadSha: state.repoHeadSha } })
    },
    async 'scope.set'(input) {
      await delay(70)
      if (!scopeState) throw Object.assign(new Error('当前 Bot 没有同步范围信息'), { code: 'invalid_params' })
      const include = Array.isArray(input.include)
        ? input.include.map(normalizeScopePath)
        : scopeState.summary.include
      const exclude = Array.isArray(input.exclude)
        ? input.exclude.map(normalizeScopePath)
        : scopeState.summary.exclude
      for (const path of [...include, ...exclude]) {
        if (!path || path.startsWith('/') || path.split('/').some((segment) => segment === '..' || segment === '.')) {
          throw Object.assign(new Error(`路径「${path}」不合法`), { code: 'invalid_params' })
        }
      }
      scopeState.summary.include = [
        ...new Set(include.filter((path) => !scopeState.summary.defaultInclude.includes(path))),
      ]
      scopeState.summary.exclude = [...new Set(exclude)]
      if (unsyncedState) {
        const inScope = (path) =>
          !scopeState.summary.exclude.includes(path) &&
          (scopeState.summary.defaultInclude.includes(path) || scopeState.summary.include.includes(path))
        unsyncedState.groups = unsyncedState.groups.filter((group) => !inScope(group.path))
      }
      refreshBotScopeCounts(input.identityKey)
      return { ok: true, scope: localScope(), summary: clone(scopeState.summary), bots: state.bots }
    },
    async 'scope.getUnsyncedPage'(input) {
      await delay(80)
      const all = input.path
        ? (unsyncedDetails[input.path] || [])
        : Object.values(unsyncedDetails).flat()
      const offset = Math.max(Number(input.offset) || 0, 0)
      const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 100)
      return { total: all.length, offset, limit, items: clone(all.slice(offset, offset + limit)) }
    },
    async 'residue.clean'(input) {
      const jobId = `job-residue-${Date.now()}`
      await residueProgressJob(jobId)
      if (scenario.failResidueOnce && !residueFailedOnce) {
        residueFailedOnce = true
        return finishJob({
          jobId,
          status: 'failed',
          error: {
            code: 'network_error',
            message: '推送被拒绝：无法连接 github.com（演示数据，未联网）。',
            rolledBack: true,
          },
        })
      }
      if (!residueState) {
        throw Object.assign(new Error('当前 Bot 没有云端残留'), { code: 'invalid_params' })
      }
      const wanted = new Set(Array.isArray(input.paths) ? input.paths : [])
      const removed = residueState.groups
        .filter((group) => wanted.has(group.path))
        .map((group) => group.path)
      residueState.groups = residueState.groups.filter((group) => !wanted.has(group.path))
      const cleanupIds = {}
      // The initiating machine records an ack for every cleanup it performs, so its own overview must
      // not bounce a 2A local old-copy prompt for the same path. Only other machines see that prompt.
      cleanupState = cleanupState.filter((entry) => !removed.includes(entry.path))
      for (const path of removed) {
        cleanupIds[path] = `cl-demo-${Date.now()}-${path}`
      }
      refreshBotScopeCounts(input.identityKey)
      return finishJob({ jobId, status: 'done', result: { removed, cleanupIds, bots: state.bots } })
    },
    async 'residue.include'(input) {
      await delay(80)
      if (!residueState || !scopeState) {
        throw Object.assign(new Error('当前 Bot 没有云端残留或同步范围信息'), { code: 'invalid_params' })
      }
      const paths = Array.isArray(input.paths) ? input.paths.map(normalizeScopePath) : []
      for (const path of paths) {
        if (!scopeState.summary.include.includes(path)) scopeState.summary.include.push(path)
        scopeState.summary.exclude = scopeState.summary.exclude.filter((entry) => entry !== path)
      }
      residueState.groups = residueState.groups.filter((group) => !paths.includes(group.path))
      refreshBotScopeCounts(input.identityKey)
      return { ok: true, scope: localScope(), summary: clone(scopeState.summary), bots: state.bots }
    },
    async 'cleanup.cleanLocal'(input) {
      await delay(110)
      const prompt = cleanupState.find((entry) => entry.path === input.path)
      if (!prompt) {
        throw Object.assign(new Error('该路径没有待清理的本机旧副本'), { code: 'invalid_params' })
      }
      cleanupState = cleanupState.filter((entry) => entry.path !== input.path)
      refreshBotScopeCounts(input.identityKey)
      return { ok: true, removed: true, path: input.path, bots: state.bots }
    },
    async 'cleanup.keepLocal'(input) {
      await delay(110)
      const prompt = cleanupState.find((entry) => entry.path === input.path)
      if (!prompt) {
        throw Object.assign(new Error('该路径没有待清理的本机旧副本'), { code: 'invalid_params' })
      }
      cleanupState = cleanupState.filter((entry) => entry.path !== input.path)
      refreshBotScopeCounts(input.identityKey)
      return { ok: true, bots: state.bots }
    },
    async 'pending.cancel'(input) {
      await delay(120)
      const op = state.pendingOps.find((entry) => entry.id === input.opId)
      state.pendingOps = state.pendingOps.filter((entry) => entry.id !== input.opId)
      if (op) {
        const bot = findBot(op.identityKey)
        if (bot) {
          bot.pendingOpId = undefined
          bot.pendingOpKind = undefined
          if (op.kind === 'create-bot') {
            bot.presence = 'remote-only'
            bot.enabledLocally = false
            bot.status = 'remote-only'
            bot.localFolder = undefined
          } else if (op.kind === 'delete-bot') {
            bot.presence = 'both'
            bot.enabledLocally = true
            bot.status = 'modified'
          }
        }
      }
      return { ok: true, pendingOps: state.pendingOps, bots: state.bots }
    },
    async 'pending.dismissLastResult'() {
      state.lastApplyResult = null
      return { ok: true }
    },
    async 'pending.triggerSafeRestart'() {
      await delay(320)
      return { launched: true, jobId: `job-restart-${Date.now()}`, helperPid: 4242, opCount: state.pendingOps.length }
    },
  }

  window.orca = {
    api: { major: 1, minor: 10 },
    locale: 'zh-CN',
    on(event, handler) {
      if (event === 'theme' && typeof handler === 'function') listeners.theme.push(handler)
      return { dispose() {} }
    },
    plugin: {
      on(event, handler) {
        if (event === 'sync.progress') listeners.progress.push(handler)
        else if (event === 'sync.jobCompleted') listeners.completed.push(handler)
        else if (event === 'sync.stateChanged') listeners.state.push(handler)
        return { dispose() {} }
      },
      async request(name, input) {
        const handler = requests[name]
        if (!handler) throw Object.assign(new Error(`unknown_method: ${name}`), { code: 'unknown_method' })
        return handler(input || {})
      },
    },
    settings: {
      async get() {
        return { ...state.config }
      },
      async set() {},
      onDidChange() {
        return { dispose() {} }
      },
    },
    secrets: {
      async get() {
        return state.tokenConfigured ? 'demo-token-not-real' : null
      },
      async set() {},
      async delete() {},
    },
    storage: {
      async get() {
        return null
      },
      async set() {},
      async delete() {},
      async keys() {
        return []
      },
      onDidChange() {
        return { dispose() {} }
      },
    },
    host: {
      async call() {
        throw Object.assign(new Error('host.call is not part of this preview'), { code: 'unknown_method' })
      },
      has() {
        return false
      },
    },
  }

  const selectors = data.drives[scenarioName] || []
  let step = 0
  const runStep = () => {
    if (step >= selectors.length) return
    const spec = selectors[step]
    step += 1
    if (typeof spec === 'object' && spec !== null && spec.wait !== undefined) {
      setTimeout(runStep, Number(spec.wait) || 0)
      return
    }
    const selector = typeof spec === 'string' ? spec : spec.selector
    const value = typeof spec === 'object' && spec !== null ? spec.value : undefined
    const deadline = Date.now() + 5000
    const attempt = () => {
      const element = document.querySelector(selector)
      if (element) {
        if (value !== undefined && 'value' in element) {
          element.focus()
          element.value = value
          element.dispatchEvent(new Event('input', { bubbles: true }))
        } else {
          element.click()
        }
        setTimeout(runStep, 240)
        return
      }
      if (Date.now() > deadline) {
        console.warn(`[preview] scenario "${scenarioName}" could not find ${selector}`)
        return
      }
      setTimeout(attempt, 80)
    }
    attempt()
  }
  setTimeout(runStep, 140)
}

const MOCK_SOURCE = `window.__BS_PREVIEW_DATA__ = ${JSON.stringify(PREVIEW_DATA)};\n(${previewMock.toString()})();\n`

// ---------------------------------------------------------------------------- http server

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.ts': 'application/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
}

function send(res, status, contentType, body) {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function resolveSource(pathname) {
  const candidates = [join(panelDir, pathname), join(srcDir, pathname)]
  for (const candidate of candidates) {
    const absolute = resolve(candidate)
    if (!absolute.startsWith(panelDir + sep) && !absolute.startsWith(srcDir + sep)) continue
    try {
      const info = await stat(absolute)
      if (info.isFile()) return absolute
    } catch {
      // try the next root
    }
  }
  return null
}

async function renderIndex(url) {
  const theme = url.searchParams.get('theme') === 'dark' ? 'dark' : 'light'
  const html = await readFile(join(panelDir, 'index.html'), 'utf8')
  return html
    .replace('<html lang="zh-CN">', `<html lang="zh-CN" class="${theme}" data-theme="${theme}">`)
    .replace('</head>', `${themeStyle(theme)}\n    <script src="/__preview-mock.js"></script>\n  </head>`)
}

async function handle(req, res) {
  // Collapse a leading `//` first: `new URL('//', base)` is an authority, not a path.
  const raw = (req.url || '/').replace(/^\/+/, '/')
  const url = new URL(raw, 'http://127.0.0.1')
  const pathname = decodeURIComponent(url.pathname)
  if (pathname === '/' || pathname === '/index.html' || pathname === '/panel') {
    send(res, 200, CONTENT_TYPES['.html'], await renderIndex(url))
    return
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204)
    res.end()
    return
  }
  if (pathname === '/__preview-mock.js') {
    send(res, 200, CONTENT_TYPES['.js'], MOCK_SOURCE)
    return
  }
  const extension = pathname.slice(pathname.lastIndexOf('.'))
  if (extension === '.css') {
    const file = await resolveSource(pathname)
    if (!file) {
      send(res, 404, 'text/plain; charset=utf-8', `not found: ${pathname}\n`)
      return
    }
    send(res, 200, CONTENT_TYPES['.css'], await readFile(file, 'utf8'))
    return
  }
  if (extension === '.ts') {
    const file = await resolveSource(pathname)
    if (!file) {
      send(res, 404, 'text/plain; charset=utf-8', `not found: ${pathname}\n`)
      return
    }
    const source = await readFile(file, 'utf8')
    try {
      const javascript = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: pathname })
      send(res, 200, CONTENT_TYPES['.ts'], javascript)
    } catch (error) {
      send(res, 500, 'text/plain; charset=utf-8', `cannot strip ${pathname}: ${String(error)}\n`)
    }
    return
  }
  send(res, 404, 'text/plain; charset=utf-8', `not found: ${pathname}\n`)
}

function parsePort(argv) {
  const index = argv.indexOf('--port')
  if (index === -1) return 0
  const raw = argv[index + 1]
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`--port expects an integer between 0 and 65535, got ${raw ?? '(missing)'}`)
    process.exit(2)
  }
  return port
}

const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: node plugins/bot-sync/tests/ux-preview.mjs [--port <n>]')
  console.log('场景: ' + Object.keys(SCENARIOS).join(', '))
  console.log('主题: ?theme=light | ?theme=dark')
  process.exit(0)
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    send(res, 500, 'text/plain; charset=utf-8', `preview error: ${String(error)}\n`)
  })
})

server.on('error', (error) => {
  console.error(`preview server failed: ${String(error)}`)
  process.exit(1)
})

server.listen(parsePort(argv), '127.0.0.1', () => {
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  console.log(`URL=http://127.0.0.1:${port}/`)
  console.log(`场景: ${Object.keys(SCENARIOS).join(', ')}`)
  console.log(`示例: http://127.0.0.1:${port}/?scenario=diff-files&theme=dark`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 500).unref()
  })
}
