import type { AgentTask, BrowserDataSnapshot, BrowserMenuAction, BrowserMenuState, BrowserToolsSide, ChatSendResult, CollaborationState, ContentBounds, DevToolsDock, DevToolsToolbar, DownloadRecord, ExternalSessionState, LoadErrorInfo, MirrorEvent, SessionSummary, StartPageBackground, StartPageBackgroundMode, StartPageBackgroundResult, TabInfo, ToolbarPopupAnchor } from '../../shared/protocol'
import type { PermissionAnswer, PermissionAskRequest } from '../../shared/permissions'
import type { LlmProtocol, ProviderTestResult } from '../../shared/llm'
import type { BrowserPermissionProfile, CodexBrowserPermissionLevel } from '../../shared/codex-browser-permissions'
import type { FeatureInfo, FeatureStatusEntry } from '../../shared/features'
import type { ApprovalMode } from '../../shared/approval'

interface CobrowseApi {
  ready(): Promise<{ tabs: TabInfo[]; activeTabId: number | null; mirror: MirrorEvent[]; devToolsToolbar: DevToolsToolbar | null }>
  devToolsToolbarAction(id: number, action: DevToolsDock | 'close'): Promise<void>
  devToolsResize(id: number, dock: DevToolsDock, position: number): void
  onDevToolsToolbarChanged(cb: (state: DevToolsToolbar | null) => void): () => void
  onTabs(cb: (tabs: TabInfo[], activeTabId: number | null) => void): () => void
  onBrowserShortcut(cb: (action: string, requestId?: number) => void): () => void
  getPlatform(): string
  onFindResult(cb: (r: { tabId: number; matches: number; activeMatch: number }) => void): () => void
  showTabContextMenu(tabId: number, x: number, y: number): void
  showEngineMenu(x: number, y: number): void
  showToolsMenu(anchor: ToolbarPopupAnchor): void
  browserMenuState(): Promise<BrowserMenuState | null>
  browserToolsOpen(rowTop: number, focus: boolean): void
  browserToolsPointer(inside: boolean): void
  browserToolsClose(): void
  onBrowserToolsChanged(cb: (side: BrowserToolsSide | null, restore: boolean) => void): () => void
  browserMenuAction(action: BrowserMenuAction, targetTabId?: number): Promise<{ ok: boolean; zoom?: number }>
  onSearchEngineChanged(cb: (engine: string) => void): () => void
  downloadConfirmGet(): Promise<{ enabled: boolean }>
  downloadConfirmSet(enabled: boolean): Promise<{ ok: boolean; error?: string }>
  agentAutoContinueGet(): Promise<{ rounds: number }>
  agentAutoContinueSet(rounds: number): Promise<{ ok: boolean; error?: string }>
  shortcutsGet(): Promise<{ shortcuts: Record<string, string>; defaults: Record<string, string> }>
  shortcutsSet(partial: Record<string, string | null>): Promise<{
    ok: boolean
    error?: string
    shortcuts?: Record<string, string>
  }>
  onShortcutsChanged(cb: (map: Record<string, string>) => void): () => void
  bookmarkAdd(record: {
    url: string
    title: string
    favicon?: string
    folder?: string
  }): Promise<{ ok: boolean; error?: string }>
  bookmarkImport(): Promise<{
    ok: boolean
    added?: number
    skipped?: number
    canceled?: boolean
    error?: string
  }>
  bookmarkImportLocal(): Promise<{
    ok: boolean
    added?: number
    skipped?: number
    sources?: Array<{ browser: string; profile: string; count: number }>
    error?: string
  }>
  bookmarkUpdate(
    url: string,
    patch: { title?: string; url?: string; folder?: string }
  ): Promise<{ ok: boolean; error?: string }>
  bookmarkRemove(url: string): Promise<{ ok: boolean }>
  bookmarkFolderAdd(name: string): Promise<{ ok: boolean; error?: string }>
  bookmarkFolderRemove(name: string): Promise<{ ok: boolean }>
  bookmarkFolderRename(oldName: string, newName: string): Promise<{ ok: boolean; error?: string }>
  onLoadError(cb: (info: LoadErrorInfo) => void): () => void
  setPanelMode(mode: 'opencode' | 'agent' | 'external'): Promise<{ ok: boolean }>
  onMirror(cb: (ev: MirrorEvent) => void): () => void
  /** 告诉主进程提示条已就绪；在此之前主进程不会弹任何权限询问。 */
  permissionUiReady(): Promise<{ ok: boolean }>
  onPermissionRequest(cb: (req: PermissionAskRequest) => void): () => void
  onPermissionCancel(cb: (payload: { id: number }) => void): () => void
  onSelectionAsk(cb: (payload: { text: string; url?: string; title?: string }) => void): () => void
  respondPermission(id: number, answer: PermissionAnswer): Promise<{ ok: boolean }>
  sitePermissions(): Promise<{
    global: Record<string, string>
    origins: Array<{
      origin: string
      decisions: Record<string, string>
      source: string
      updatedAt: number
    }>
  }>
  sitePermissionsClear(): Promise<{ ok: boolean }>
  sitePermissionSet(payload: {
    origin: string
    category: string
    decision: 'allow' | 'ask' | 'deny'
  }): Promise<{ ok: boolean; changed?: boolean; error?: string }>
  sitePermissionRemove(payload: {
    origin: string
    category?: string
  }): Promise<{ ok: boolean; removed: number }>
  probeProvider(payload: {
    baseUrl: string
    model: string
  }): Promise<{ tools: boolean; contextLength: number | null } | null>
  timelineRecent(limit?: number): Promise<
    Array<{ ts: number; kind: string; tabId?: number; name?: string; ok?: boolean; detail?: string }>
  >
  timelineExport(): Promise<{ ok: boolean; file?: string; error?: string }>
  setContentBounds(b: ContentBounds): void
  setChromeOverlay(id: string, open: boolean): void
  tabAction(a: { type: string; url?: string; tabId?: number; value?: number }): Promise<unknown>
  browserData(): Promise<BrowserDataSnapshot>
  onBrowserData(cb: (data: BrowserDataSnapshot) => void): () => void
  showFavorites(anchor: { right: number; bottom: number }): void
  favoritesState(): Promise<(Pick<BrowserDataSnapshot, 'bookmarks' | 'bookmarkFolders'> & { currentUrl: string | null }) | null>
  favoritesAction(action: 'close' | 'manage' | 'save' | 'open', url?: string): Promise<{ ok: boolean; error?: string }>
  bookmarkToggle(record: { url: string; title: string; favicon?: string }): Promise<{ bookmarked: boolean }>
  historyRemove(url: string, visitedAt: number): Promise<{ ok: boolean }>
  historyClear(): Promise<{ ok: boolean }>
  downloadsList(): Promise<DownloadRecord[]>
  downloadsCancel(id: string): Promise<{ ok: boolean }>
  downloadsResume(id: string): Promise<{ ok: boolean; error?: string }>
  downloadsCanResume(id: string): Promise<boolean>
  settingsAdblockStatus(): Promise<{ enabled: boolean; domains: number; regex: number; cosmetic: number }>
  settingsAdblockSet(enabled: boolean): Promise<{ ok: boolean; error?: string }>
  settingsAdblockRefresh(): Promise<{
    ok: boolean
    enabled: boolean
    domains: number
    regex: number
    cosmetic: number
  }>
  settingsRestorePreAi(): Promise<{ ok: boolean; error?: string }>
  settingsConsents(): Promise<{ consents: Array<{ actor: string; origin: string }> }>
  settingsConsentTrust(): Promise<{ trusted: boolean }>
  settingsSetConsentTrust(
    enabled: boolean
  ): Promise<{ ok: boolean; trusted: boolean; canceled?: boolean }>
  settingsConsentRevoke(actor: string, origin: string): Promise<{ ok: boolean; removed: boolean }>
  appVersion(): Promise<{ version: string; packaged: boolean }>
  updateStatus(): Promise<{ state: string; version?: string; error?: string; percent?: number }>
  updateCheck(): Promise<{ state: string; version?: string; error?: string; percent?: number }>
  updateDownload(): Promise<{ state: string; version?: string; error?: string; percent?: number }>
  updateInstall(): Promise<{ ok: boolean }>
  transcriptExport(payload: {
    events: unknown[]
    title?: string
    startedAt?: number
    model?: string
    externalSession?: { toolId: string; id: string }
  }): Promise<{ ok: boolean; file?: string; error?: string }>
  onSiteRisk(
    cb: (payload: { url: string; level: 'notice' | 'warn'; reasons: string[] }) => void
  ): () => void
  downloadsClear(): Promise<{ ok: boolean }>
  downloadsOpen(id: string): Promise<{ ok: boolean; error?: string }>
  downloadsReveal(id: string): Promise<{ ok: boolean; error?: string }>
  onDownloads(cb: (rows: DownloadRecord[]) => void): () => void
  sendChat(text: string): Promise<ChatSendResult>
  annotationToggle(): Promise<{ ok: boolean; active: boolean }>
  onAnnotationState(cb: (active: boolean) => void): () => void
  getTheme(): Promise<{ theme: 'system' | 'light' | 'dark' }>
  startBackgroundGet(): Promise<StartPageBackground>
  startBackgroundSet(mode: StartPageBackgroundMode): Promise<StartPageBackgroundResult>
  startBackgroundPick(): Promise<StartPageBackgroundResult>
  setTheme(theme: 'system' | 'light' | 'dark'): Promise<{ ok: boolean; theme?: string; error?: string }>
  sessionCommand(cmd: { action: string; sessionID?: string | null; title?: string }): Promise<unknown>
  sessionState(): Promise<{
    activeSessionID: string | null
    activeTitle: string | null
    sessions: SessionSummary[]
  }>
  onAgent(cb: (ev: MirrorEvent & { info?: string }) => void): () => void
  agentSend(text: string, options?: { interrupt?: boolean; revisionTask?: { id: string; backgroundSessionId?: string } }): Promise<{ ok: boolean; error?: string; reply?: string }>
  agentTasks(): Promise<AgentTask[]>
  agentConfirmReport(partID: string): Promise<boolean>
  agentVerifySubmission(partID: string, pendingId: string): Promise<boolean>
  agentPauseTask(id: string, paused: boolean, backgroundSessionId?: string): Promise<boolean>
  onAgentTasks(callback: (tasks: AgentTask[]) => void): () => void
  agentAbort(): Promise<unknown>
  agentReset(): Promise<unknown>
  agentNewSession(): Promise<{ ok: boolean; error?: string }>
  agentSessions(): Promise<Array<{ id: string; title: string; updatedAt: number; current: boolean }>>
  designOpenCanvas(): Promise<{ ok: boolean; tabId?: number; error?: string }>
  designState(): Promise<{
    ok: boolean
    state?: { projectId: string; version: number; dirty: boolean; canUndo: boolean; canRedo: boolean }
    name?: string
  }>
  designInsertImage(assetId: string): Promise<{ ok: boolean; id?: string; error?: string }>
  designUndo(): Promise<{ ok: boolean; error?: string }>
  designCommit(summary: string): Promise<{ ok: boolean; error?: string; skipped?: boolean }>
  designExport(): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>
  featuresList(): Promise<{ features: FeatureInfo[]; errors: string[] }>
  featuresSetEnabled(
    id: string,
    enabled: boolean
  ): Promise<{ ok: boolean; error?: string; features: FeatureInfo[] }>
  featuresInstallFolder(): Promise<{
    ok: boolean
    canceled?: boolean
    error?: string
    feature?: FeatureInfo
    features: FeatureInfo[]
  }>
  featuresInvoke(
    command: string,
    args?: Record<string, unknown>,
    featureId?: string
  ): Promise<{ ok: boolean; result?: unknown; error?: string }>
  featuresStatus(): Promise<{ statuses: FeatureStatusEntry[] }>
  onFeaturesChanged(
    cb: (payload: { features: FeatureInfo[]; statuses: FeatureStatusEntry[]; errors?: string[] }) => void
  ): () => void
  assetsList(): Promise<{
    assets: Array<{ id: string; name: string; mime: string; bytes: number; width?: number; height?: number }>
  }>
  assetsImport(
    paths: string[]
  ): Promise<{ ok: boolean; imported: string[]; errors?: string[]; assets: Array<{ id: string; name: string }> }>
  assetsImportDialog(): Promise<{
    ok: boolean
    canceled?: boolean
    imported: string[]
    errors?: string[]
    assets: Array<{ id: string; name: string; mime: string; bytes: number; width?: number; height?: number }>
  }>
  assetsPaste(): Promise<{
    ok: boolean
    imported: string[]
    error?: string
    assets: Array<{ id: string; name: string; mime: string; bytes: number; width?: number; height?: number }>
  }>
  showItemInFolder(target: string): Promise<{ ok: boolean }>
  copyText(text: string): Promise<{ ok: boolean }>
  /** 并行内置会话：启动一个后台会话（不打断当前对话）。 */
  agentParallelStart(
    text: string,
    sessionId?: string
  ): Promise<{ ok: true; sessionId: string } | { ok: false; error: string }>
  agentParallelRunning(): Promise<string[]>
  onAgentBackground(
    cb: (payload: { sessionId: string; event: Record<string, unknown> }) => void
  ): () => void
  agentSwitchSession(id: string): Promise<{ ok: boolean; error?: string }>
  agentDeleteSession(id: string): Promise<{ ok: boolean; error?: string }>
  agentEvents(): Promise<Array<MirrorEvent & { info?: string }>>
  agentProviders(): Promise<{
    providers: Array<{
      id: string
      name: string
      baseUrl: string
      model: string
      hasKey: boolean
      protocol: LlmProtocol
      authType: 'key' | 'import'
      authSource?: 'codex' | 'opencode'
      allowCustomHost?: boolean
      idleTimeoutMs?: number
      imageInput?: boolean
    }>
    activeId: string | null
  }>
  agentProviderTest(id: string): Promise<ProviderTestResult>
  agentProviderSave(cfg: {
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
  }): Promise<{ ok: boolean; error?: string; id?: string }>
  agentProviderRemove(id: string): Promise<{ ok: boolean; error?: string }>
  agentProviderActivate(id: string): Promise<{ ok: boolean; error?: string }>
  agentImportOpencode(): Promise<{ ok: boolean; error?: string; added?: number }>
  agentImportStatus(source: string): Promise<{
    found: boolean
    path: string
    providers: string[]
    expiresAt?: number
    error?: string
  }>
  onAgentConfirm(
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
  ): () => void
  agentConfirmRespond(id: number, ok: boolean, roundRead?: boolean): Promise<{ ok: boolean }>
  skillsList(): Promise<
    Array<{
      id: string
      name: string
      description: string
      source: 'duplex' | 'claude'
      dir: string
      enabled: boolean
    }>
  >
  skillsToggle(id: string, enabled: boolean): Promise<{ ok: boolean }>
  skillsRemove(id: string): Promise<{ ok: boolean; error?: string }>
  skillsImportFolder(): Promise<{ ok: boolean; error?: string }>
  setupCodexStatus(): Promise<{
    found: boolean
    path: string
    configured: boolean
    backupPath?: string
  }>
  setupCodexInstall(): Promise<{ ok: boolean; error?: string; backupPath?: string }>
  setupClaudeCommand(): Promise<{ command: string; hint: string; bridgeFound: boolean }>
  agentsList(): Promise<
    Array<{
      id: string
      name: string
      kind: 'opencode' | 'codex' | 'claude' | 'gemini' | 'qwen' | 'deepseek-harness' | 'custom'
      builtin: boolean
      available: boolean
      sessionsDir?: string
      command?: string
      note?: string
    }>
  >
  agentsAdd(
    name: string,
    dir: string,
    command?: string,
    cwd?: string
  ): Promise<{ ok: boolean; id?: string; error?: string }>
  agentsRemove(id: string): Promise<{ ok: boolean; error?: string }>
  agentsSessions(toolId: string): Promise<
    Array<{ id: string; title: string; updatedAt: number; file: string }>
  >
  agentsSessionOpen(
    toolId: string,
    sessionId: string,
    file: string
  ): Promise<{ ok: boolean; count?: number; title?: string; error?: string }>
  checkBrowserBridge(): Promise<{ ok: boolean; count?: number }>
  agentsSessionSend(toolId: string, message: string, sessionId?: string, resume?: boolean): Promise<{ ok: boolean; error?: string }>
  codexCli(action: 'check' | 'pick' | 'auto' | 'test'): Promise<import('../../shared/protocol').CodexCliStatus | null>
  agentsModels(toolId: string): Promise<{
    current: string
    candidates: Array<{ id: string; label: string }>
  }>
  agentsModelSet(toolId: string, model: string): Promise<{ ok: boolean; error?: string }>
  approvalGet(): Promise<{ mode: ApprovalMode }>
  approvalSet(mode: ApprovalMode): Promise<{ ok: boolean; error?: string; mode?: ApprovalMode }>
  onApprovalChanged(cb: (mode: ApprovalMode) => void): () => void
  browserPermissionGet(profile: BrowserPermissionProfile): Promise<CodexBrowserPermissionLevel | null>
  browserPermissionSet(profile: BrowserPermissionProfile, level: CodexBrowserPermissionLevel): Promise<boolean>
  onBrowserPermissionChanged(cb: (profile: BrowserPermissionProfile, level: CodexBrowserPermissionLevel) => void): () => void
  agentsModelSyncGlobal(toolId: string): Promise<{
    ok: boolean
    path?: string
    backupPath?: string
    error?: string
  }>
  agentsSessionClose(): Promise<{ ok: boolean }>
  externalState(): Promise<ExternalSessionState | null>
  onExternalState(cb: (state: ExternalSessionState | null) => void): () => void
  collaborationGet(): Promise<CollaborationState>
  collaborationResume(tabId: number): Promise<{ ok: boolean; error?: string }>
  collaborationPause(tabId: number): Promise<{ ok: boolean; error?: string }>
  onCollaborationState(cb: (state: CollaborationState) => void): () => void
  agentsSetMirrorSource(source: 'opencode' | 'external'): Promise<{ ok: boolean }>
  agentsStop(toolId?: string): Promise<{ ok: boolean; killed: number }>
  agentsChildren(): Promise<string[]>
  onAgentsChildren(cb: (count: number, tools: string[]) => void): () => void
  onAgentsWatchError(cb: (s: { toolId: string; error: string }) => void): () => void
  emergencyKeysGet(): Promise<{ keys: string[]; systemKeys: string[] }>
  emergencyKeysSet(keys: string[]): Promise<{ ok: boolean; keys?: string[]; error?: string }>
  emergencyTakeover(): void
  emergencyState(): Promise<{ paused: boolean; pausedAt: number }>
  resumeAi(): void
  onEmergencyState(cb: (s: { paused: boolean }) => void): () => void
  onEmergencyStop(
    cb: (s: { via?: string; aborted?: boolean; killed?: number; dropped?: number; tasks?: number }) => void
  ): () => void
  onAgentConfirmCancel(cb: (s: { id?: number; state?: 'stopped' | 'expired' }) => void): () => void
  searchEngineGet(): Promise<{ engine: string; engines: Array<{ key: string; name: string }> }>
  searchEngineSet(engine: string): Promise<{ ok: boolean; error?: string }>
  languageGet(): Promise<{ language: string; systemLocale: string }>
  languageSet(language: string): Promise<{ ok: boolean; error?: string }>
  onLanguageChanged(cb: (language: string) => void): () => void
  agentsStartSession(
    toolId: string,
    message: string
  ): Promise<{ ok: boolean; count?: number; title?: string; error?: string }>
}

declare global {
  interface Window {
    cobrowse: CobrowseApi
  }
}

export {}
