// The panel <-> worker contract, declared once. Both sides import these types through `orca`, so a
// request name and its answer are checked end to end. Nothing here is executed.
import type {
  ApplyHelperResult,
  AvatarDescriptor,
  BotListItem,
  CleanupPrompt,
  DuplicateCompare,
  DuplicateOverview,
  DuplicateResolveResult,
  FileDiffItem,
  LocalHttpMcpHeaderInfo,
  MagpieProbeResult,
  McpServerDiff,
  MetaFieldDiff,
  PendingOp,
  ResidueGroup,
  ScopeDiff,
  ScopeSummary,
  SoulHunk,
  SyncConfig,
  SyncDirection,
  SyncJobEnvelope,
  SyncScope,
  UnsyncedGroup,
} from './types.ts'

declare module 'orca' {
  interface PluginRequests {
    'sync.getBootstrap': {
      input?: Record<string, never>
      output: {
        configured: boolean
        config: SyncConfig
        tokenConfigured: boolean
        secretProtection: 'os-keyring' | 'unavailable'
        git: { available: boolean; version: string | null }
        magpie: MagpieProbeResult
        lastSyncAt: number | null
        repoHeadSha: string | null
        bots: BotListItem[]
        pendingOps: PendingOp[]
        lastApplyResult: ApplyHelperResult | null
        activeJob: SyncJobEnvelope | null
        conflict: { active: boolean; message?: string }
      }
    }

    'config.save': {
      input: {
        owner: string
        repo: string
        branch: string
        folder: string
        token?: string
        clearToken?: boolean
      }
      output: {
        ok: true
        config: SyncConfig
        tokenConfigured: boolean
      }
    }

    'config.testConnection': {
      input: {
        owner?: string
        repo?: string
        branch?: string
        token?: string
      } | undefined
      output: {
        ok: boolean
        branchExists?: boolean
        remoteHeadSha?: string | null
        errorCode?:
          | 'git_missing'
          | 'auth_failed'
          | 'repo_not_found'
          | 'network_error'
          | 'invalid_config'
        message: string
      }
    }

    'sync.refresh': {
      input: { forceFetch?: boolean } | undefined
      output: SyncJobEnvelope<{
        bots: BotListItem[]
        repoHeadSha: string | null
        lastSyncAt: number
        pendingOps: PendingOp[]
        warnings: string[]
        conflict: { active: boolean; message?: string }
      }>
    }

    'sync.getJobStatus': {
      input: { jobId: string }
      output: SyncJobEnvelope
    }

    'diff.getOverview': {
      input: {
        identityKey: string
        soulHunkOffset?: number
        soulHunkLimit?: number
        fileLimit?: number
      }
      output: {
        identityKey: string
        name: string
        soul: {
          identical: boolean
          eolOnlyDifference: boolean
          hasBareCrWarning: boolean
          totalHunks: number
          offset: number
          hunks: SoulHunk[]
          truncatedByByteBudget?: boolean
        }
        files: {
          total: number
          offset: number
          limit: number
          items: FileDiffItem[]
        }
        meta: { items: MetaFieldDiff[] }
        avatar: {
          changed: boolean
          local: AvatarDescriptor
          remote: AvatarDescriptor
        }
        mcp: {
          items: McpServerDiff[]
          magpie: MagpieProbeResult
          /** Every local non-plugin HTTP MCP server, with or without a diff. */
          localHttpServers: LocalHttpMcpHeaderInfo[]
        }
        scope?: { summary: ScopeSummary; diff: ScopeDiff }
        unsynced?: { total: number; groups: UnsyncedGroup[] }
        residue?: { total: number; groups: ResidueGroup[] }
        cleanupPrompts?: CleanupPrompt[]
      }
    }

    'diff.getFilePage': {
      input: {
        identityKey: string
        offset: number
        limit: number
        category?: 'all' | 'skill' | 'corpus' | 'other'
        query?: string
      }
      output: {
        total: number
        offset: number
        limit: number
        items: FileDiffItem[]
      }
    }

    'diff.getFilePreview': {
      input: {
        identityKey: string
        relPath: string
        hunkOffset?: number
        hunkLimit?: number
      }
      output:
        | {
            kind: 'binary' | 'large-summary'
            relPath: string
            localSize?: number
            remoteSize?: number
            localSha256?: string
            remoteSha256?: string
            note: string
          }
        | {
            kind: 'text-diff'
            relPath: string
            totalHunks: number
            offset: number
            hunks: SoulHunk[]
            truncatedByByteBudget: boolean
            /** Text reads line for line the same: only line endings, a trailing newline or a BOM differ. */
            eolOnlyDifference?: boolean
            localEol?: 'LF' | 'CRLF'
            remoteEol?: 'LF' | 'CRLF'
            localTrailingNewline?: boolean
            remoteTrailingNewline?: boolean
            localHasBom?: boolean
            remoteHasBom?: boolean
          }
    }

    'avatar.getMascotSvg': {
      input: { mascotId: string; color?: string | null }
      output: { available: boolean; mimeType?: 'image/svg+xml'; svg?: string }
    }

    'diff.getAvatarChunk': {
      input: {
        identityKey: string
        side: 'local' | 'remote'
        chunkIndex: number
      }
      output: {
        available: boolean
        mimeType?: 'image/png'
        totalBytes?: number
        totalChunks?: number
        chunkIndex: number
        base64Chunk?: string
        sha256?: string
      }
    }

    'mcp.getSyncHeaders': {
      input: { identityKey: string }
      output: {
        identityKey: string
        botName: string
        servers: LocalHttpMcpHeaderInfo[]
      }
    }

    'mcp.saveSyncHeaders': {
      input: {
        identityKey: string
        serverName: string
        headers: Record<string, string>
      }
      output: {
        ok: true
        headers: Record<string, string>
        bots: BotListItem[]
      }
    }

    'duplicate.getOverview': {
      input: { identityKey: string }
      output: DuplicateOverview
    }

    'duplicate.compare': {
      input: {
        identityKey: string
        leftCopyId: string
        rightCopyId: string
      }
      output: DuplicateCompare
    }

    'duplicate.resolveRemote': {
      input: {
        identityKey: string
        keepCopyId: string
        removeRemoteDirs: string[]
      }
      output: SyncJobEnvelope<DuplicateResolveResult>
    }

    'sync.applyDiffSelection': {
      input: {
        identityKey: string
        soulChoices: Record<string, SyncDirection>
        fileChoices: Record<string, SyncDirection>
        metaChoices: Record<MetaFieldDiff['field'], SyncDirection>
        avatarChoice: SyncDirection
        mcpChoices: Record<string, SyncDirection>
        scopeChoices?: SyncDirection
        manualMagpiePort?: number
        commitMessage?: string
      }
      output: SyncJobEnvelope<{
        hotAppliedCount: number
        remotePushedSha: string | null
        queuedColdOpsCount: number
        pendingOps: PendingOp[]
        warnings: string[]
      }>
    }

    'sync.setBotEnabled': {
      input: {
        identityKey: string
        enabled: boolean
        confirmDelete?: boolean
      }
      output: {
        ok: true
        pendingOps: PendingOp[]
        bots: BotListItem[]
        warnings: string[]
      }
    }

    'sync.publishLocalBot': {
      input: {
        identityKey: string
        commitMessage?: string
      }
      output: SyncJobEnvelope<{
        remoteSlug: string
        pushedSha: string
        bots: BotListItem[]
        warnings: string[]
      }>
    }

    'sync.deleteRemoteBot': {
      input: {
        identityKey: string
        confirmDeleteRemote: true
      }
      output: SyncJobEnvelope<{
        pushedSha: string
        bots: BotListItem[]
      }>
    }

    'sync.resolveConflict': {
      input: { strategy: 'abort' | 'reset-to-remote' | 'force-rebase-local' }
      output: SyncJobEnvelope<{ bots: BotListItem[]; repoHeadSha: string | null }>
    }

    'scope.set': {
      input: { identityKey: string; include?: string[]; exclude?: string[] }
      output: { ok: true; scope: SyncScope; summary: ScopeSummary; bots: BotListItem[] }
    }

    'scope.getUnsyncedPage': {
      input: { identityKey: string; path?: string; offset: number; limit: number }
      output: {
        total: number
        offset: number
        limit: number
        items: { relPath: string; size: number }[]
      }
    }

    'residue.clean': {
      input: { identityKey: string; paths: string[]; confirm: true }
      output: SyncJobEnvelope<{
        removed: string[]
        cleanupIds: Record<string, string>
        bots: BotListItem[]
      }>
    }

    'residue.include': {
      input: { identityKey: string; paths: string[] }
      output: { ok: true; scope: SyncScope; summary: ScopeSummary; bots: BotListItem[] }
    }

    'cleanup.cleanLocal': {
      input: { identityKey: string; path: string; confirm: true }
      output: { ok: true; removed: boolean; path: string; bots: BotListItem[] }
    }

    'cleanup.keepLocal': {
      input: { identityKey: string; path: string; cleanupId: string }
      output: { ok: true; bots: BotListItem[] }
    }

    'pending.cancel': {
      input: { opId: string }
      output: { ok: true; pendingOps: PendingOp[]; bots: BotListItem[] }
    }

    'pending.dismissLastResult': {
      input?: Record<string, never>
      output: { ok: true }
    }

    'pending.triggerSafeRestart': {
      input: { confirm: true }
      output: {
        launched: true
        jobId: string
        helperPid: number
        opCount: number
      }
    }
  }

  interface PluginPanelEvents {
    'sync.progress': {
      jobId: string
      phase: 'cloning' | 'fetching' | 'scanning' | 'committing' | 'pushing'
      message: string
      percent?: number
    }
    'sync.jobCompleted': SyncJobEnvelope
    'sync.stateChanged': {
      pendingCount: number
      syncStatus: 'idle' | 'syncing' | 'error' | 'conflict'
      lastSyncAt: number | null
    }
  }
}

export type ProtocolMarker = 'bot-sync-protocol'
export const PROTOCOL_MARKER: ProtocolMarker = 'bot-sync-protocol'
