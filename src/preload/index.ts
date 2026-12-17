import { contextBridge, ipcRenderer } from 'electron'
import type { BrowserPermissionProfile, CodexBrowserPermissionLevel } from '../shared/codex-browser-permissions'
import type { AgentTask, BrowserDataSnapshot, BrowserMenuAction, BrowserMenuState, BrowserToolsSide, ChatSendResult, CollaborationState, ContentBounds, DevToolsDock, DevToolsToolbar, DownloadRecord, ExternalSessionState, LoadErrorInfo, StartPageBackground, StartPageBackgroundMode, StartPageBackgroundResult, ToolbarPopupAnchor } from '../shared/protocol'
import type { PermissionAnswer, PermissionAskRequest } from '../shared/permissions'
import type { FeatureInfo, FeatureStatusEntry } from '../shared/features'
import type { ApprovalMode } from '../shared/approval'

type TabAction = { type: string; url?: string; tabId?: number; value?: number }

const api = {
  ready: () => ipcRenderer.invoke('ui:ready') as Promise<unknown>,
  devToolsToolbarAction: (id: number, action: DevToolsDock | 'close'): Promise<void> =>
    ipcRenderer.invoke('devtools:toolbar-action', id, action),
  devToolsResize: (id: number, dock: DevToolsDock, position: number): void =>
    ipcRenderer.send('devtools:resize', id, dock, position),
  onDevToolsToolbarChanged: (cb: (state: DevToolsToolbar | null) => void): (() => void) => {
    const listener = (_event: unknown, state: DevToolsToolbar | null): void => cb(state)
    ipcRenderer.on('devtools:toolbar-changed', listener)
    return () => ipcRenderer.removeListener('devtools:toolbar-changed', listener)
  },
  onTabs: (cb: (tabs: unknown, activeTabId: number | null) => void): (() => void) => {
    const listener = (_e: unknown, tabs: unknown, activeTabId: number | null): void =>
      cb(tabs, activeTabId)
    ipcRenderer.on('tabs:update', listener)
    return () => ipcRenderer.removeListener('tabs:update', listener)
  },
  onMirror: (cb: (ev: unknown) => void): (() => void) => {
    const listener = (_e: unknown, ev: unknown): void => cb(ev)
    ipcRenderer.on('mirror:event', listener)
    return () => ipcRenderer.removeListener('mirror:event', listener)
  },
  // ── 站点权限（提示条 + 设置页）─────────────────────────────────────────
  // 渲染层挂载完提示条后必须调用一次；主进程在此之前一律不弹窗（fail-closed）。
  permissionUiReady: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('permission:ui-ready'),
  onPermissionRequest: (cb: (req: PermissionAskRequest) => void): (() => void) => {
    const listener = (_e: unknown, req: unknown): void => cb(req as PermissionAskRequest)
    ipcRenderer.on('permission:request', listener)
    return () => ipcRenderer.removeListener('permission:request', listener)
  },
  onPermissionCancel: (cb: (payload: { id: number }) => void): (() => void) => {
    const listener = (_e: unknown, payload: unknown): void => cb(payload as { id: number })
    ipcRenderer.on('permission:cancel', listener)
    return () => ipcRenderer.removeListener('permission:cancel', listener)
  },
  // 划词即问：主进程把网页里选中的文字推过来
  onSelectionAsk: (
    cb: (payload: { text: string; url?: string; title?: string }) => void
  ): (() => void) => {
    const listener = (_e: unknown, payload: unknown): void =>
      cb(payload as { text: string; url?: string; title?: string })
    ipcRenderer.on('agent:selection', listener)
    return () => ipcRenderer.removeListener('agent:selection', listener)
  },
  respondPermission: (id: number, answer: PermissionAnswer): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('permission:respond', { id, answer }),
  sitePermissions: (): Promise<{
    global: Record<string, string>
    origins: Array<{
      origin: string
      decisions: Record<string, string>
      source: string
      updatedAt: number
    }>
  }> => ipcRenderer.invoke('site-permissions:get'),
  sitePermissionsClear: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('site-permissions:clear'),
  sitePermissionSet: (payload: {
    origin: string
    category: string
    decision: 'allow' | 'ask' | 'deny'
  }): Promise<{ ok: boolean; changed?: boolean; error?: string }> =>
    ipcRenderer.invoke('site-permissions:set', payload),
  sitePermissionRemove: (payload: {
    origin: string
    category?: string
  }): Promise<{ ok: boolean; removed: number }> =>
    ipcRenderer.invoke('site-permissions:remove', payload),
  probeProvider: (payload: {
    baseUrl: string
    model: string
  }): Promise<{ tools: boolean; contextLength: number | null } | null> =>
    ipcRenderer.invoke('provider:capabilities', payload),
  timelineRecent: (limit?: number): Promise<
    Array<{ ts: number; kind: string; tabId?: number; name?: string; ok?: boolean; detail?: string }>
  > => ipcRenderer.invoke('timeline:recent', limit),
  timelineExport: (): Promise<{ ok: boolean; file?: string; error?: string }> =>
    ipcRenderer.invoke('timeline:export'),
  setContentBounds: (b: ContentBounds): void => {
    ipcRenderer.send('ui:bounds', b)
  },
  setChromeOverlay: (id: string, open: boolean): void => {
    ipcRenderer.send('browser:chrome-overlay', id, open)
  },
  tabAction: (action: TabAction) => ipcRenderer.invoke('tabs:action', action) as Promise<unknown>,
  browserData: () => ipcRenderer.invoke('browser:data') as Promise<BrowserDataSnapshot>,
  showFavorites: (anchor: { right: number; bottom: number }): void => {
    ipcRenderer.send('favorites:open', anchor)
  },
  favoritesState: (): Promise<(Pick<BrowserDataSnapshot, 'bookmarks' | 'bookmarkFolders'> & { currentUrl: string | null }) | null> =>
    ipcRenderer.invoke('favorites:state'),
  favoritesAction: (action: 'close' | 'manage' | 'save' | 'open', url?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('favorites:action', action, url),
  onBrowserData: (cb: (data: BrowserDataSnapshot) => void): (() => void) => {
    const listener = (_e: unknown, data: BrowserDataSnapshot): void => cb(data)
    ipcRenderer.on('browser:data-update', listener)
    return () => ipcRenderer.removeListener('browser:data-update', listener)
  },
  bookmarkToggle: (record: { url: string; title: string; favicon?: string }) =>
    ipcRenderer.invoke('browser:bookmark-toggle', record) as Promise<{ bookmarked: boolean }>,
  historyRemove: (url: string, visitedAt: number) =>
    ipcRenderer.invoke('browser:history-remove', url, visitedAt) as Promise<{ ok: boolean }>,
  historyClear: () => ipcRenderer.invoke('browser:history-clear') as Promise<{ ok: boolean }>,
  downloadsList: () => ipcRenderer.invoke('downloads:list') as Promise<DownloadRecord[]>,
  downloadsCancel: (id: string) => ipcRenderer.invoke('downloads:cancel', id) as Promise<{ ok: boolean }>,
  downloadsResume: (id: string) =>
    ipcRenderer.invoke('downloads:resume', id) as Promise<{ ok: boolean; error?: string }>,
  downloadsCanResume: (id: string) => ipcRenderer.invoke('downloads:can-resume', id) as Promise<boolean>,
  // ── 浏览器设置 ──────────────────────────────────────────────────────────
  settingsAdblockStatus: (): Promise<{
    enabled: boolean
    domains: number
    regex: number
    cosmetic: number
  }> => ipcRenderer.invoke('settings:adblock-status'),
  settingsAdblockSet: (enabled: boolean): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('settings:adblock-set', enabled),
  settingsAdblockRefresh: (): Promise<{
    ok: boolean
    enabled: boolean
    domains: number
    regex: number
    cosmetic: number
  }> => ipcRenderer.invoke('settings:adblock-refresh'),
  settingsRestorePreAi: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('settings:restore-pre-ai'),
  settingsConsents: (): Promise<{ consents: Array<{ actor: string; origin: string }> }> =>
    ipcRenderer.invoke('settings:consents'),
  settingsConsentRevoke: (
    actor: string,
    origin: string
  ): Promise<{ ok: boolean; removed: boolean }> =>
    ipcRenderer.invoke('settings:consent-revoke', actor, origin),
  settingsConsentTrust: (): Promise<{ trusted: boolean }> =>
    ipcRenderer.invoke('settings:consent-trust'),
  settingsSetConsentTrust: (
    enabled: boolean
  ): Promise<{ ok: boolean; trusted: boolean; canceled?: boolean }> =>
    ipcRenderer.invoke('settings:consent-trust-set', enabled),
  // ── 关于与更新 ──────────────────────────────────────────────────────────
  appVersion: (): Promise<{ version: string; packaged: boolean }> => ipcRenderer.invoke('app:version'),
  updateStatus: (): Promise<{ state: string; version?: string; error?: string; percent?: number }> =>
    ipcRenderer.invoke('app:update-status'),
  updateCheck: (): Promise<{ state: string; version?: string; error?: string; percent?: number }> =>
    ipcRenderer.invoke('app:update-check'),
  updateDownload: (): Promise<{ state: string; version?: string; error?: string; percent?: number }> =>
    ipcRenderer.invoke('app:update-download'),
  updateInstall: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('app:update-install'),
  transcriptExport: (payload: {
    events: unknown[]
    title?: string
    startedAt?: number
    model?: string
    externalSession?: { toolId: string; id: string }
  }): Promise<{ ok: boolean; file?: string; error?: string }> =>
    ipcRenderer.invoke('transcript:export', payload),
  // 真人浏览的可疑站点预警（提示，不拦截）
  onSiteRisk: (
    cb: (payload: { url: string; level: 'notice' | 'warn'; reasons: string[] }) => void
  ): (() => void) => {
    const listener = (_e: unknown, payload: unknown): void =>
      cb(payload as { url: string; level: 'notice' | 'warn'; reasons: string[] })
    ipcRenderer.on('site:risk', listener)
    return () => ipcRenderer.removeListener('site:risk', listener)
  },
  downloadsClear: () => ipcRenderer.invoke('downloads:clear') as Promise<{ ok: boolean }>,
  downloadsOpen: (id: string) =>
    ipcRenderer.invoke('downloads:open', id) as Promise<{ ok: boolean; error?: string }>,
  downloadsReveal: (id: string) =>
    ipcRenderer.invoke('downloads:reveal', id) as Promise<{ ok: boolean; error?: string }>,
  onDownloads: (cb: (rows: DownloadRecord[]) => void): (() => void) => {
    const listener = (_e: unknown, rows: DownloadRecord[]): void => cb(rows)
    ipcRenderer.on('downloads:update', listener)
    return () => ipcRenderer.removeListener('downloads:update', listener)
  },
  onBrowserShortcut: (cb: (action: string, requestId?: number) => void): (() => void) => {
    const listener = (_e: unknown, action: string, requestId?: number): void => cb(action, requestId)
    ipcRenderer.on('browser:shortcut', listener)
    return () => ipcRenderer.removeListener('browser:shortcut', listener)
  },
  getPlatform: (): string => process.platform,
  onFindResult: (cb: (r: { tabId: number; matches: number; activeMatch: number }) => void): (() => void) => {
    const listener = (_e: unknown, r: { tabId: number; matches: number; activeMatch: number }): void => cb(r)
    ipcRenderer.on('browser:find-result', listener)
    return () => ipcRenderer.removeListener('browser:find-result', listener)
  },
  showTabContextMenu: (tabId: number, x: number, y: number): void => {
    ipcRenderer.send('tabs:context-menu', tabId, x, y)
  },
  showEngineMenu: (x: number, y: number): void => {
    ipcRenderer.send('search:engine-menu', x, y)
  },
  showToolsMenu: (anchor: ToolbarPopupAnchor): void => ipcRenderer.send('tools:menu', anchor),
  browserMenuState: (): Promise<BrowserMenuState | null> => ipcRenderer.invoke('tools:state'),
  browserToolsOpen: (rowTop: number, focus: boolean): void => ipcRenderer.send('tools:submenu-open', rowTop, focus),
  browserToolsPointer: (inside: boolean): void => ipcRenderer.send('tools:submenu-pointer', inside),
  browserToolsClose: (): void => ipcRenderer.send('tools:submenu-close'),
  onBrowserToolsChanged: (cb: (side: BrowserToolsSide | null, restore: boolean) => void): (() => void) => {
    const listener = (_event: unknown, side: BrowserToolsSide | null, restore?: boolean): void => cb(side, restore === true)
    ipcRenderer.on('tools:submenu-changed', listener)
    return () => ipcRenderer.removeListener('tools:submenu-changed', listener)
  },
  browserMenuAction: (action: BrowserMenuAction, targetTabId?: number): Promise<{ ok: boolean; zoom?: number }> =>
    ipcRenderer.invoke('tools:action', action, targetTabId),
  onSearchEngineChanged: (cb: (engine: string) => void): (() => void) => {
    const listener = (_e: unknown, engine: string): void => cb(engine)
    ipcRenderer.on('search:engine-changed', listener)
    return () => ipcRenderer.removeListener('search:engine-changed', listener)
  },
  downloadConfirmGet: () =>
    ipcRenderer.invoke('downloads:confirm-get') as Promise<{ enabled: boolean }>,
  downloadConfirmSet: (enabled: boolean) =>
    ipcRenderer.invoke('downloads:confirm-set', enabled) as Promise<{ ok: boolean; error?: string }>,
  agentAutoContinueGet: () =>
    ipcRenderer.invoke('agent:auto-continue-get') as Promise<{ rounds: number }>,
  agentAutoContinueSet: (rounds: number) =>
    ipcRenderer.invoke('agent:auto-continue-set', rounds) as Promise<{ ok: boolean; error?: string }>,
  shortcutsGet: () =>
    ipcRenderer.invoke('shortcuts:get') as Promise<{
      shortcuts: Record<string, string>
      defaults: Record<string, string>
    }>,
  shortcutsSet: (partial: Record<string, string | null>) =>
    ipcRenderer.invoke('shortcuts:set', partial) as Promise<{
      ok: boolean
      error?: string
      shortcuts?: Record<string, string>
    }>,
  onShortcutsChanged: (cb: (map: Record<string, string>) => void): (() => void) => {
    const listener = (_e: unknown, map: Record<string, string>): void => cb(map)
    ipcRenderer.on('shortcuts:changed', listener)
    return () => ipcRenderer.removeListener('shortcuts:changed', listener)
  },
  bookmarkAdd: (record: { url: string; title: string; favicon?: string; folder?: string }) =>
    ipcRenderer.invoke('browser:bookmark-add', record) as Promise<{ ok: boolean; error?: string }>,
  bookmarkImport: () =>
    ipcRenderer.invoke('browser:bookmark-import') as Promise<{
      ok: boolean
      added?: number
      skipped?: number
      canceled?: boolean
      error?: string
    }>,
  bookmarkImportLocal: () =>
    ipcRenderer.invoke('browser:bookmark-import-local') as Promise<{
      ok: boolean
      added?: number
      skipped?: number
      sources?: Array<{ browser: string; profile: string; count: number }>
      error?: string
    }>,
  bookmarkUpdate: (url: string, patch: { title?: string; url?: string; folder?: string }) =>
    ipcRenderer.invoke('browser:bookmark-update', url, patch) as Promise<{
      ok: boolean
      error?: string
    }>,
  bookmarkRemove: (url: string) =>
    ipcRenderer.invoke('browser:bookmark-remove', url) as Promise<{ ok: boolean }>,
  bookmarkFolderAdd: (name: string) =>
    ipcRenderer.invoke('browser:bookmark-folder-add', name) as Promise<{
      ok: boolean
      error?: string
    }>,
  bookmarkFolderRemove: (name: string) =>
    ipcRenderer.invoke('browser:bookmark-folder-remove', name) as Promise<{ ok: boolean }>,
  bookmarkFolderRename: (oldName: string, newName: string) =>
    ipcRenderer.invoke('browser:bookmark-folder-rename', oldName, newName) as Promise<{
      ok: boolean
      error?: string
    }>,
  onLoadError: (cb: (info: LoadErrorInfo) => void): (() => void) => {
    const listener = (_e: unknown, info: LoadErrorInfo): void => cb(info)
    ipcRenderer.on('browser:load-error', listener)
    return () => ipcRenderer.removeListener('browser:load-error', listener)
  },
  setPanelMode: (mode: 'opencode' | 'agent' | 'external') =>
    ipcRenderer.invoke('ui:panel-mode', mode) as Promise<{ ok: boolean }>,
  sendChat: (text: string) => ipcRenderer.invoke('chat:send', text) as Promise<ChatSendResult>,
  annotationToggle: () =>
    ipcRenderer.invoke('annotation:toggle') as Promise<{ ok: boolean; active: boolean }>,
  onAnnotationState: (cb: (active: boolean) => void): (() => void) => {
    const listener = (_e: unknown, active: boolean): void => cb(!!active)
    ipcRenderer.on('annotation:state', listener)
    return () => ipcRenderer.removeListener('annotation:state', listener)
  },
  getTheme: () => ipcRenderer.invoke('theme:get') as Promise<{ theme: 'system' | 'light' | 'dark' }>,
  startBackgroundGet: (): Promise<StartPageBackground> => ipcRenderer.invoke('start-background:get'),
  startBackgroundSet: (mode: StartPageBackgroundMode): Promise<StartPageBackgroundResult> =>
    ipcRenderer.invoke('start-background:set', mode),
  startBackgroundPick: (): Promise<StartPageBackgroundResult> => ipcRenderer.invoke('start-background:pick'),
  setTheme: (theme: 'system' | 'light' | 'dark') =>
    ipcRenderer.invoke('theme:set', theme) as Promise<{ ok: boolean; theme?: string; error?: string }>,
  sessionCommand: (cmd: { action: string; sessionID?: string | null; title?: string }) =>
    ipcRenderer.invoke('session:command', cmd) as Promise<unknown>,
  sessionState: () => ipcRenderer.invoke('session:state') as Promise<unknown>,
  onAgent: (cb: (ev: unknown) => void): (() => void) => {
    const listener = (_e: unknown, ev: unknown): void => cb(ev)
    ipcRenderer.on('agent:event', listener)
    return () => ipcRenderer.removeListener('agent:event', listener)
  },
  /** 并行内置会话：启动一个后台会话（不打断当前对话）。 */
  agentParallelStart: (text: string, sessionId?: string) =>
    ipcRenderer.invoke('agent:parallel-start', text, sessionId) as Promise<
      { ok: true; sessionId: string } | { ok: false; error: string }
    >,
  agentParallelRunning: () => ipcRenderer.invoke('agent:parallel-running') as Promise<string[]>,
  /** 后台会话事件（带 sessionId），用于显示"运行中"与会话级日志。 */
  onAgentBackground: (
    cb: (payload: { sessionId: string; event: Record<string, unknown> }) => void
  ): (() => void) => {
    const listener = (_e: unknown, payload: { sessionId: string; event: Record<string, unknown> }): void =>
      cb(payload)
    ipcRenderer.on('agent:background-event', listener)
    return () => ipcRenderer.removeListener('agent:background-event', listener)
  },
  agentSend: (text: string, options?: { interrupt?: boolean; revisionTask?: { id: string; backgroundSessionId?: string } }) =>
    ipcRenderer.invoke('agent:send', text, options) as Promise<unknown>,
  agentTasks: () => ipcRenderer.invoke('agent:tasks') as Promise<AgentTask[]>,
  agentConfirmReport: (partID: string) => ipcRenderer.invoke('agent:report-confirm', partID) as Promise<boolean>,
  agentVerifySubmission: (partID: string, pendingId: string) => ipcRenderer.invoke('agent:submission-verified', partID, pendingId) as Promise<boolean>,
  agentPauseTask: (id: string, paused: boolean, backgroundSessionId?: string) =>
    ipcRenderer.invoke('agent:task-pause', id, paused, backgroundSessionId) as Promise<boolean>,
  onAgentTasks: (callback: (tasks: AgentTask[]) => void): (() => void) => {
    const listener = (_event: unknown, tasks: AgentTask[]): void => callback(tasks)
    ipcRenderer.on('agent:tasks-state', listener)
    return () => ipcRenderer.removeListener('agent:tasks-state', listener)
  },
  agentAbort: () => ipcRenderer.invoke('agent:abort') as Promise<unknown>,
  agentReset: () => ipcRenderer.invoke('agent:reset') as Promise<unknown>,
  agentNewSession: () => ipcRenderer.invoke('agent:new-session') as Promise<unknown>,
  agentSessions: () => ipcRenderer.invoke('agent:sessions') as Promise<unknown>,
  /** 打开设计画布标签（本地页面，不随网页导航）。 */
  designOpenCanvas: () => ipcRenderer.invoke('design:open-canvas') as Promise<{ ok: boolean; tabId?: number; error?: string }>,
  designState: (): Promise<{ ok: boolean; state?: { projectId: string; version: number; dirty: boolean; canUndo: boolean; canRedo: boolean }; name?: string }> =>
    ipcRenderer.invoke('design:state-get'),
  designInsertImage: (assetId: string): Promise<{ ok: boolean; id?: string; error?: string }> =>
    ipcRenderer.invoke('design:insert-image', { assetId }),
  designUndo: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('design:undo'),
  designCommit: (summary: string): Promise<{ ok: boolean; error?: string; skipped?: boolean }> =>
    ipcRenderer.invoke('design:commit', { summary }),
  designExport: (): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('design:export'),
  // ── 功能插件（通用宿主）───────────────────────────────────────────────
  featuresList: (): Promise<{ features: FeatureInfo[]; errors: string[] }> =>
    ipcRenderer.invoke('features:list'),
  featuresSetEnabled: (
    id: string,
    enabled: boolean
  ): Promise<{ ok: boolean; error?: string; features: FeatureInfo[] }> =>
    ipcRenderer.invoke('features:set-enabled', { id, enabled }),
  featuresInstallFolder: (): Promise<{
    ok: boolean
    canceled?: boolean
    error?: string
    feature?: FeatureInfo
    features: FeatureInfo[]
  }> => ipcRenderer.invoke('features:install-folder'),
  featuresInvoke: (
    command: string,
    args?: Record<string, unknown>,
    featureId?: string
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> =>
    ipcRenderer.invoke('features:invoke', { command, args, featureId }),
  featuresStatus: (): Promise<{ statuses: FeatureStatusEntry[] }> =>
    ipcRenderer.invoke('features:status'),
  onFeaturesChanged: (
    cb: (payload: { features: FeatureInfo[]; statuses: FeatureStatusEntry[]; errors?: string[] }) => void
  ): (() => void) => {
    const listener = (
      _e: unknown,
      payload: { features: FeatureInfo[]; statuses: FeatureStatusEntry[]; errors?: string[] }
    ): void => cb(payload)
    ipcRenderer.on('features:changed', listener)
    return () => ipcRenderer.removeListener('features:changed', listener)
  },
  assetsList: (): Promise<{ assets: Array<{ id: string; name: string; mime: string; bytes: number; width?: number; height?: number }> }> =>
    ipcRenderer.invoke('assets:list'),
  assetsImport: (paths: string[]): Promise<{ ok: boolean; imported: string[]; errors?: string[]; assets: Array<{ id: string; name: string }> }> =>
    ipcRenderer.invoke('assets:import', paths),
  assetsImportDialog: (): Promise<{
    ok: boolean
    canceled?: boolean
    imported: string[]
    errors?: string[]
    assets: Array<{ id: string; name: string; mime: string; bytes: number; width?: number; height?: number }>
  }> => ipcRenderer.invoke('assets:import-dialog'),
  assetsPaste: (): Promise<{
    ok: boolean
    imported: string[]
    error?: string
    assets: Array<{ id: string; name: string; mime: string; bytes: number; width?: number; height?: number }>
  }> => ipcRenderer.invoke('assets:paste'),
  showItemInFolder: (target: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('shell:show-item', target),
  copyText: (text: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('clipboard:write', text),
  agentSwitchSession: (id: string) =>
    ipcRenderer.invoke('agent:switch-session', id) as Promise<{ ok: boolean; error?: string }>,
  agentDeleteSession: (id: string) =>
    ipcRenderer.invoke('agent:delete-session', id) as Promise<{ ok: boolean; error?: string }>,
  agentEvents: () => ipcRenderer.invoke('agent:events') as Promise<unknown>,
  agentProviders: () => ipcRenderer.invoke('agent:providers') as Promise<unknown>,
  agentProviderTest: (id: string) => ipcRenderer.invoke('agent:provider-test', id),
  agentProviderSave: (cfg: {
    id?: string
    name?: string
    baseUrl?: string
    apiKey?: string
    model?: string
    protocol?: string
    authType?: string
    authSource?: string
    allowCustomHost?: boolean
    idleTimeoutMs?: number
    imageInput?: boolean
    clearApiKey?: boolean
  }) =>
    ipcRenderer.invoke('agent:provider-save', cfg) as Promise<{
      ok: boolean
      error?: string
      id?: string
    }>,
  agentProviderRemove: (id: string) =>
    ipcRenderer.invoke('agent:provider-remove', id) as Promise<{ ok: boolean; error?: string }>,
  agentProviderActivate: (id: string) =>
    ipcRenderer.invoke('agent:provider-activate', id) as Promise<{ ok: boolean; error?: string }>,
  agentImportOpencode: () => ipcRenderer.invoke('agent:import-opencode') as Promise<unknown>,
  agentImportStatus: (source: string) =>
    ipcRenderer.invoke('agent:import-status', source) as Promise<{
      found: boolean
      path: string
      providers: string[]
      expiresAt?: number
      error?: string
    }>,
  onAgentConfirm: (
    cb: (req: {
      id: number
      command: string
      cwd: string
      skill: string
      tool?: string
      kind?: 'write' | 'command' | 'script' | 'browser'
      preview?: string
      allowRoundRead?: boolean
      expiresAt?: number
    }) => void
  ): (() => void) => {
    const listener = (
      _e: unknown,
      req: { id: number; command: string; cwd: string; skill: string }
    ): void => cb(req)
    ipcRenderer.on('agent:confirm-request', listener)
    return () => ipcRenderer.removeListener('agent:confirm-request', listener)
  },
  agentConfirmRespond: (id: number, ok: boolean, roundRead?: boolean) =>
    ipcRenderer.invoke('agent:confirm-respond', id, ok, roundRead) as Promise<{ ok: boolean }>,
  skillsList: () => ipcRenderer.invoke('skills:list') as Promise<unknown>,
  skillsToggle: (id: string, enabled: boolean) =>
    ipcRenderer.invoke('skills:toggle', id, enabled) as Promise<{ ok: boolean }>,
  skillsRemove: (id: string) =>
    ipcRenderer.invoke('skills:remove', id) as Promise<{ ok: boolean; error?: string }>,
  skillsImportFolder: () =>
    ipcRenderer.invoke('skills:import-folder') as Promise<{ ok: boolean; error?: string }>,
  setupCodexStatus: () => ipcRenderer.invoke('setup:codex-status') as Promise<unknown>,
  setupCodexInstall: () =>
    ipcRenderer.invoke('setup:codex-install') as Promise<{
      ok: boolean
      error?: string
      backupPath?: string
    }>,
  setupClaudeCommand: () =>
    ipcRenderer.invoke('setup:claude-command') as Promise<{
      command: string
      hint: string
      bridgeFound: boolean
    }>,
  agentsList: () => ipcRenderer.invoke('agents:list') as Promise<unknown>,
  agentsAdd: (name: string, dir: string, command?: string, cwd?: string) =>
    ipcRenderer.invoke('agents:add', name, dir, command, cwd) as Promise<{
      ok: boolean
      id?: string
      error?: string
    }>,
  agentsRemove: (id: string) =>
    ipcRenderer.invoke('agents:remove', id) as Promise<{ ok: boolean; error?: string }>,
  agentsSessions: (toolId: string) =>
    ipcRenderer.invoke('agents:sessions', toolId) as Promise<unknown>,
  agentsSessionOpen: (toolId: string, sessionId: string, file: string) =>
    ipcRenderer.invoke('agents:session-open', toolId, sessionId, file) as Promise<{
      ok: boolean
      count?: number
      title?: string
      error?: string
    }>,
  checkBrowserBridge: () => ipcRenderer.invoke('agents:check-bridge'),
  agentsSessionSend: (toolId: string, message: string, sessionId?: string, resume?: boolean) =>
    ipcRenderer.invoke('agents:session-send', toolId, message, sessionId, resume) as Promise<{
      ok: boolean
      error?: string
    }>,
  codexCli: (action: 'check' | 'pick' | 'auto' | 'test') =>
    ipcRenderer.invoke('agents:codex-cli', action) as Promise<import('../shared/protocol').CodexCliStatus | null>,
  agentsModels: (toolId: string) =>
    ipcRenderer.invoke('agents:models', toolId) as Promise<{
      current: string
      candidates: Array<{ id: string; label: string }>
    }>,
  browserPermissionGet: (profile: BrowserPermissionProfile): Promise<CodexBrowserPermissionLevel | null> =>
    ipcRenderer.invoke('agents:browser-permission-get', profile),
  browserPermissionSet: (profile: BrowserPermissionProfile, level: CodexBrowserPermissionLevel): Promise<boolean> =>
    ipcRenderer.invoke('agents:browser-permission-set', profile, level),
  onBrowserPermissionChanged: (cb: (profile: BrowserPermissionProfile, level: CodexBrowserPermissionLevel) => void): (() => void) => {
    const listener = (_event: unknown, profile: BrowserPermissionProfile, level: CodexBrowserPermissionLevel): void => cb(profile, level)
    ipcRenderer.on('agents:browser-permission-changed', listener)
    return () => ipcRenderer.removeListener('agents:browser-permission-changed', listener)
  },
  approvalGet: (): Promise<{ mode: ApprovalMode }> => ipcRenderer.invoke('approval:get'),
  approvalSet: (mode: ApprovalMode): Promise<{ ok: boolean; error?: string; mode?: ApprovalMode }> =>
    ipcRenderer.invoke('approval:set', mode),
  onApprovalChanged: (cb: (mode: ApprovalMode) => void): (() => void) => {
    const listener = (_event: unknown, mode: ApprovalMode): void => cb(mode)
    ipcRenderer.on('approval:changed', listener)
    return () => ipcRenderer.removeListener('approval:changed', listener)
  },
  agentsModelSet: (toolId: string, model: string) =>
    ipcRenderer.invoke('agents:model-set', toolId, model) as Promise<{ ok: boolean; error?: string }>,
  agentsModelSyncGlobal: (toolId: string) =>
    ipcRenderer.invoke('agents:model-sync-global', toolId) as Promise<{
      ok: boolean
      path?: string
      backupPath?: string
      error?: string
    }>,
  agentsSessionClose: () => ipcRenderer.invoke('agents:session-close') as Promise<{ ok: boolean }>,
  externalState: () => ipcRenderer.invoke('external:get') as Promise<ExternalSessionState | null>,
  onExternalState: (cb: (state: ExternalSessionState | null) => void): (() => void) => {
    const listener = (_e: unknown, state: ExternalSessionState | null): void => cb(state)
    ipcRenderer.on('external:state', listener)
    return () => ipcRenderer.removeListener('external:state', listener)
  },
  collaborationGet: () => ipcRenderer.invoke('collaboration:get') as Promise<CollaborationState>,
  collaborationResume: (tabId: number) => ipcRenderer.invoke('collaboration:resume', tabId) as Promise<{ ok: boolean; error?: string }>,
  collaborationPause: (tabId: number) => ipcRenderer.invoke('collaboration:pause', tabId) as Promise<{ ok: boolean; error?: string }>,
  onCollaborationState: (cb: (state: CollaborationState) => void): (() => void) => {
    const listener = (_e: unknown, state: CollaborationState): void => cb(state)
    ipcRenderer.on('collaboration:state', listener)
    return () => ipcRenderer.removeListener('collaboration:state', listener)
  },
  agentsSetMirrorSource: (source: 'opencode' | 'external') =>
    ipcRenderer.invoke('agents:mirror-source', source) as Promise<{ ok: boolean }>,
  agentsStop: (toolId?: string) =>
    ipcRenderer.invoke('agents:stop', toolId) as Promise<{ ok: boolean; killed: number }>,
  emergencyKeysGet: () =>
    ipcRenderer.invoke('emergency:keys-get') as Promise<{ keys: string[]; systemKeys: string[] }>,
  emergencyKeysSet: (keys: string[]) =>
    ipcRenderer.invoke('emergency:keys-set', keys) as Promise<{
      ok: boolean
      keys?: string[]
      error?: string
    }>,
  emergencyTakeover: (): void => {
    ipcRenderer.send('overlay:event', { kind: 'takeover', via: 'hotkey' })
  },
  emergencyState: (): Promise<{ paused: boolean; pausedAt: number }> =>
    ipcRenderer.invoke('emergency:state-get'),
  resumeAi: (): void => {
    ipcRenderer.send('emergency:resume')
  },
  onEmergencyState: (cb: (s: { paused: boolean }) => void): (() => void) => {
    const listener = (_e: unknown, s: { paused: boolean }): void => cb(s)
    ipcRenderer.on('emergency:state', listener)
    return () => ipcRenderer.removeListener('emergency:state', listener)
  },
  onEmergencyStop: (
    cb: (s: { via?: string; aborted?: boolean; killed?: number; dropped?: number; tasks?: number }) => void
  ): (() => void) => {
    const listener = (
      _e: unknown,
      s: { via?: string; aborted?: boolean; killed?: number; dropped?: number; tasks?: number }
    ): void => cb(s)
    ipcRenderer.on('emergency:stop', listener)
    return () => ipcRenderer.removeListener('emergency:stop', listener)
  },
  onAgentConfirmCancel: (cb: (s: { id?: number; state?: 'stopped' | 'expired' }) => void): (() => void) => {
    const listener = (_e: unknown, s: { id?: number; state?: 'stopped' | 'expired' } | undefined): void => cb(s ?? {})
    ipcRenderer.on('agent:confirm-cancel', listener)
    return () => ipcRenderer.removeListener('agent:confirm-cancel', listener)
  },
  agentsChildren: (): Promise<string[]> => ipcRenderer.invoke('agents:children-get'),
  onAgentsChildren: (cb: (count: number, tools: string[]) => void): (() => void) => {
    const listener = (_e: unknown, n: number, tools: string[]): void => cb(Number(n) || 0, tools)
    ipcRenderer.on('agents:children', listener)
    return () => ipcRenderer.removeListener('agents:children', listener)
  },
  onAgentsWatchError: (cb: (s: { toolId: string; error: string }) => void): (() => void) => {
    const listener = (_e: unknown, s: { toolId: string; error: string }): void => cb(s)
    ipcRenderer.on('agents:watch-error', listener)
    return () => ipcRenderer.removeListener('agents:watch-error', listener)
  },
  searchEngineGet: () =>
    ipcRenderer.invoke('search:engine-get') as Promise<{
      engine: string
      engines: Array<{ key: string; name: string }>
    }>,
  languageGet: () =>
    ipcRenderer.invoke('app:language-get') as Promise<{ language: string; systemLocale: string }>,
  languageSet: (language: string) =>
    ipcRenderer.invoke('app:language-set', language) as Promise<{ ok: boolean; error?: string }>,
  onLanguageChanged: (cb: (language: string) => void): (() => void) => {
    const listener = (_e: unknown, language: string): void => cb(language)
    ipcRenderer.on('app:language-changed', listener)
    return () => ipcRenderer.removeListener('app:language-changed', listener)
  },
  searchEngineSet: (engine: string) =>
    ipcRenderer.invoke('search:engine-set', engine) as Promise<{ ok: boolean; error?: string }>,
  agentsStartSession: (toolId: string, message: string) =>
    ipcRenderer.invoke('agents:start-session', toolId, message) as Promise<{
      ok: boolean
      count?: number
      title?: string
      error?: string
    }>
}

contextBridge.exposeInMainWorld('cobrowse', api)

export type CobrowsePreloadApi = typeof api
