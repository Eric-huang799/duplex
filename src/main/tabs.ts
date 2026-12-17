import { BrowserWindow, WebContentsView, type Session } from 'electron'
import type { ContentBounds, LoadErrorInfo, SettingsSection, TabInfo } from '../shared/protocol'
import { matchesBinding } from '../shared/hotkeys'
import { isPermissionShortcut, type PermissionShortcut, BROWSER_MENU_KEYS, DEFAULT_SHORTCUTS, type ShortcutAction } from '../shared/shortcuts'
import { isAllowedNavigationUrl } from '../shared/url'
import { markAgentDownloadSource, isAgentDownloadSource } from './agent-downloads'
import { TabDevTools } from './tab-devtools'

export interface ConsoleEntry {
  level: string
  message: string
  ts: number
}

/** Fields the page context menu needs from Electron's `context-menu` event. */
export interface PageContextMenuInfo {
  /** Window coordinates (the page view's own offset is already applied). */
  x: number
  y: number
  /** 页面内坐标：`inspectElement` 需要这个，不能用窗口坐标。 */
  px: number
  py: number
  linkURL: string
  srcURL: string
  mediaType: 'none' | 'image' | 'audio' | 'video' | 'canvas' | 'file' | 'plugin'
  selectionText: string
  isEditable: boolean
  /** 拼错的词（Chromium 拼写检查结果）；空串表示没有拼写错误。 */
  misspelledWord: string
  /** 该词的词典建议，用于右键菜单的"替换为"。 */
  dictionarySuggestions: string[]
  editFlags: {
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canSelectAll: boolean
  }
}

export interface Tab {
  id: number
  view: WebContentsView
  logs: ConsoleEntry[]
  favicon?: string
  /** Latest audibility reported by the tab's webContents. */
  audioPlaying?: boolean
  /** In-memory session (no persistence, no history recording). */
  incognito?: boolean
  /** 设计画布标签：由我们自己的本地页面提供，不允许导航离开。 */
  canvas?: boolean
  settings?: { sections: SettingsSection[]; index: number; returnTab: number | null }
}

/** A tab URL remembered for the "recently closed" list. */
export interface ClosedTabEntry {
  url: string
  title: string
}

export class TabManager {
  readonly devTools: TabDevTools
  private tabs = new Map<number, Tab>()
  private nextId = 1
  activeId: number | null = null
  private closedTabs: ClosedTabEntry[] = []
  private chromeOverlays = new Set<string>()
  private splitPair: [number, number] | null = null
  private bounds: ContentBounds = { x: 0, y: 88, width: 1200, height: 760 }
  private watchdog: ReturnType<typeof setInterval> | null = null
  /** 设计画布：preload 与页面路径由主进程注入（避免构造函数加参数）。 */
  private canvasPreload: string | null = null
  private canvasHtml: string | null = null
  /** 画布快捷键（撤销/重做）由主进程处理：菜单角色会截走 Ctrl+Z，页面收不到。 */
  private canvasShortcut: ((action: 'undo' | 'redo') => void) | null = null
  private shortcutsMap: Record<ShortcutAction, string> = { ...DEFAULT_SHORTCUTS }

  constructor(
    private win: BrowserWindow,
    private overlayPreload: string | null,
    private onChanged: () => void,
    private onNavigate: (url: string, title: string, favicon?: string, incognito?: boolean) => void,
    private onShortcut: (action: string) => void,
    private onMetadata: (url: string, title: string, favicon?: string, incognito?: boolean) => void,
    private onLoadError?: (info: LoadErrorInfo) => void,
    private onFindResult?: (result: { tabId: number; matches: number; activeMatch: number }) => void,
    private onPageContextMenu?: (tab: Tab, info: PageContextMenuInfo) => void,
    /** 页面内的浏览器快捷键（打印 / 另存 PDF / 开发者工具），由主进程实现。 */
    private onPageShortcut?: (tab: Tab, action: 'print' | 'savePdf' | 'devtools') => void,
    /** 隐身标签的独立内存分区交给主进程挂权限策略（规则不落盘）。 */
    private onEphemeralSession?: (ses: Session) => void,
    private onPermissionKey?: (action: PermissionShortcut, repeat: boolean) => boolean
  ) {
    this.devTools = new TabDevTools(win, () => this.activateView(), () => this.onShortcut('menu:devtools-failed'))
    // Chromium can leave a WebContentsView "hidden" (suspended rendering,
    // rAF stopped) after the window was minimized/occluded. Nudge the active
    // view back alive on window-state events, plus a periodic watchdog.
    this.win.on('show', () => this.activateView())
    this.win.on('restore', () => this.activateView())
    this.win.on('focus', () => this.activateView())
    this.watchdog = setInterval(() => void this.reviveActiveView(), 30_000)
    // the watchdog must never keep the process alive on its own
    this.watchdog.unref?.()
    // shortcuts must also work while the app's own UI (address bar, panels,
    // AI chat) has keyboard focus — page-level handlers can't see those keys
    this.attachUiShortcuts()
  }

  /** If the active view lost its visibility (Electron quirk after occlusion),
   *  re-kick it so Chromium resumes painting and rAF. */
  private async reviveActiveView(): Promise<void> {
    try {
      if (!this.win.isVisible() || this.win.isMinimized()) return
      const active = this.activeId != null ? this.tabs.get(this.activeId) : null
      if (!active || this.isBlank(active)) return
      const state = await active.view.webContents.executeJavaScript(
        'document.visibilityState',
        true
      )
      if (state === 'hidden') {
        active.view.setVisible(false)
        setTimeout(() => {
          // Always schedule the restore: while a chrome overlay (library /
          // find) is open the view stays hidden, but it must become visible
          // again once the overlay closes — never leave it stuck hidden.
          try {
            this.activateView()
          } catch {
            /* view already torn down */
          }
        }, 80)
      }
    } catch {
      /* ignore */
    }
  }

  createTab(url?: string, options: { background?: boolean; incognito?: boolean; agentDownloadSource?: boolean; settings?: Tab['settings'] } = {}): Tab {
    const incognito = options.incognito === true
    const view = new WebContentsView({
      webPreferences: {
        // no `persist:` prefix → in-memory partition: cookies/storage die with the tab
        partition: incognito
          ? `incognito-${this.nextId}-${Date.now().toString(36)}`
          : 'persist:cobrowse',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        // Chromium 内置拼写检查：这是消费级浏览器基本功，缺了英文输入用户立刻有感知。
        // 词库走 Chromium 自带，无需额外依赖；右键菜单的"拼写建议"由主进程提供。
        spellcheck: true,
        ...(this.overlayPreload ? { preload: this.overlayPreload } : {})
      }
    })
    const tab: Tab = {
      id: this.nextId++,
      view,
      logs: [],
      audioPlaying: false,
      ...(options.settings ? { settings: options.settings } : {}),
      ...(incognito ? { incognito: true } : {})
    }
    this.tabs.set(tab.id, tab)
    this.win.contentView.addChildView(view)
    view.setBounds(this.bounds)
    view.setVisible(false)
    if (options.agentDownloadSource) markAgentDownloadSource(view.webContents)
    if (incognito) this.onEphemeralSession?.(view.webContents.session)
    this.wireEvents(tab)

    view.webContents.setWindowOpenHandler(({ url: openUrl }) => {
      if (openUrl && /^https?:/i.test(openUrl)) this.createTab(openUrl, { incognito, agentDownloadSource: isAgentDownloadSource(view.webContents) })
      return { action: 'deny' }
    })

    if (!options.background || this.activeId == null) this.setActive(tab.id)
    // Only http(s)/about:blank may be loaded: a file URL would let an AI-driven
    // page read local files (endpoint token, provider keys, SSH keys).
    const requested = (url ?? 'about:blank').trim() || 'about:blank'
    const target = isAllowedNavigationUrl(requested) ? requested : 'about:blank'
    if (target !== requested) {
      try {
        this.onLoadError?.({ tabId: tab.id, url: requested, code: -3, desc: 'blocked: unsupported URL scheme' })
      } catch {
        /* best effort */
      }
    }
    view.webContents.on('will-navigate', (event, next) => {
      if (!isAllowedNavigationUrl(next)) event.preventDefault()
    })
    void view.webContents.loadURL(target)
    this.emit()
    return tab
  }

  openSettings(section?: SettingsSection): Tab {
    const existing = [...this.tabs.values()].find(tab => tab.settings)
    if (existing?.settings) {
      if (this.activeId !== existing.id) existing.settings.returnTab = this.activeId
      if (section) this.selectSettingsSection(existing, section)
      this.setActive(existing.id)
      return existing
    }
    return this.createTab(undefined, { settings: { sections: [section ?? 'browser'], index: 0, returnTab: this.activeId } })
  }

  selectSettingsSection(tab: Tab, section: SettingsSection): void {
    const state = tab.settings
    if (!state || state.sections[state.index] === section) return
    state.sections.splice(state.index + 1, state.sections.length, section)
    state.index++
    this.emit()
  }

  stepSettings(tab: Tab, direction: -1 | 1): void {
    const state = tab.settings
    if (!state || !state.sections[state.index + direction]) return
    state.index += direction
    this.emit()
  }

  /** 注入设计画布的 preload 与页面（构建产物路径由主进程决定）。 */
  setCanvasSource(preload: string | null, html: string | null): void {
    this.canvasPreload = preload
    this.canvasHtml = html
  }

  /**
   * 打开设计画布标签。
   *
   * 与普通标签的区别：用**专用 preload**（只暴露画布桥）、直接 loadFile 自己的页面、
   * 并且**禁止任何后续导航**——agent 或页面都不能把这个标签变成别的网页。
   */
  createCanvasTab(): Tab | null {
    if (!this.canvasPreload || !this.canvasHtml) return null
    const view = new WebContentsView({
      webPreferences: {
        partition: 'persist:cobrowse',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: false,
        preload: this.canvasPreload
      }
    })
    const tab: Tab = { id: this.nextId++, view, logs: [], audioPlaying: false, canvas: true }
    this.tabs.set(tab.id, tab)
    this.win.contentView.addChildView(view)
    view.setBounds(this.bounds)
    view.setVisible(false)
    this.wireEvents(tab)
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', (event) => event.preventDefault())
    // Ctrl/Cmd+Z / Shift+Z / Y 在画布上必须走设计服务的撤销，而不是 Chromium 的 DOM undo：
    // 后者只回滚页面节点、不回滚文档，会出现"撤销后节点还在、选中没了"的不一致。
    view.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat) return
      if (!(input.control || input.meta)) return
      const key = input.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      event.preventDefault()
      // Electron 的 before-input-event 里 Shift+Z 可能只表现在大写 key 上，两个信号都认
      const wantsRedo = key === 'y' || input.shift === true || input.key === 'Z' || input.key === 'Y'
      this.canvasShortcut?.(wantsRedo ? 'redo' : 'undo')
    })
    void view.webContents.loadFile(this.canvasHtml)
    this.setActive(tab.id)
    this.emit()
    return tab
  }

  /** 是否是设计画布标签。 */
  /** 注入画布的撤销/重做处理（由设计服务实现）。 */
  setCanvasShortcutHandler(handler: ((action: 'undo' | 'redo') => void) | null): void {
    this.canvasShortcut = handler
  }

  isCanvasTab(tabId: number | null | undefined): boolean {
    return tabId != null && this.tabs.get(tabId)?.canvas === true
  }

  /** Resolve a keyboard event to a configured shortcut action, if any. */
  private matchShortcutAction(like: {
    key: string
    ctrlKey: boolean
    altKey: boolean
    shiftKey: boolean
    metaKey: boolean
  }): ShortcutAction | null {
    for (const id of Object.keys(this.shortcutsMap) as ShortcutAction[]) {
      if (matchesBinding(this.shortcutsMap[id], like, process.platform)) return id
    }
    return null
  }

  /**
   * Shortcuts wired onto page webContents only fire while a web page has
   * keyboard focus. Mirror the same handling onto the top-level window so
   * they also work while focus sits in the app's own UI (address bar,
   * library, AI chat…). Keyboard focus is exclusive, so the two handlers
   * never double-fire.
   */
  private attachUiShortcuts(): void {
    // bare window mocks (unit tests) have no webContents; the real
    // BrowserWindow always does — attach only when it actually exists
    this.win.webContents?.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      // 应用 UI 聚焦时（地址栏、AI 面板）：Ctrl+P / Ctrl+Shift+S 不在可自定义
      // 快捷键表里，必须显式处理，否则焦点不在页面时打印会静默失效。
      if ((input.control || input.meta) && !input.alt) {
        const uiKey = (input.key || '').toLowerCase()
        const uiAction =
          !input.shift && uiKey === 'p' ? 'print' : input.shift && uiKey === 's' ? 'savePdf' : null
        const activeTab = this.activeId != null ? (this.tabs.get(this.activeId) ?? null) : null
        if (uiAction && activeTab && this.onPageShortcut) {
          event.preventDefault()
          this.onPageShortcut(activeTab, uiAction)
          return
        }
      }
      if ((input.control || input.meta) && !input.alt && /^[1-9]$/.test(input.key)) {
        event.preventDefault()
        const ids = Array.from(this.tabs.keys())
        const target = input.key === '9' ? ids[ids.length - 1] : ids[Number(input.key) - 1]
        if (target != null) this.setActive(target)
        return
      }
      const keys = {
        key: input.key,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
        metaKey: input.meta
      }
      const action = this.matchShortcutAction(keys)
      if (!action) {
        if (this.dispatchMenuShortcut(keys)) event.preventDefault()
        return
      }
      // Handle approvals in the UI capture listener so the shortcut recorder
      // can also receive these combinations.
      if (isPermissionShortcut(action)) return
      event.preventDefault()
      const active = this.activeId != null ? (this.tabs.get(this.activeId) ?? null) : null
      this.dispatchShortcut(action, active)
    })
  }

  private dispatchMenuShortcut(keys: Parameters<typeof matchesBinding>[1]): boolean {
    for (const [action, binding] of Object.entries(BROWSER_MENU_KEYS)) {
      if (!matchesBinding(binding, keys, process.platform)) continue
      this.onShortcut(`menu:${action}`)
      return true
    }
    return false
  }

  /** Execute a shortcut action; page-scoped ones target the given tab
   *  (the active tab when the keypress came from the app UI). */
  zoom(action: 'zoomIn' | 'zoomOut' | 'zoomReset', tab = this.getActive()): void {
    const wc = tab?.view.webContents
    if (!wc || wc.isDestroyed()) return
    const next = action === 'zoomReset' ? 0 : wc.getZoomLevel() + (action === 'zoomIn' ? 0.5 : -0.5)
    wc.setZoomLevel(Math.max(-5, Math.min(5, next)))
  }

  private dispatchShortcut(action: ShortcutAction, tab: Tab | null): void {
    const wc = tab?.view.webContents
    switch (action) {
      case 'closeTab':
        if (tab) this.closeTab(tab.id)
        break
      case 'reload':
        wc?.reload()
        break
      case 'newTab':
        this.createTab()
        break
      case 'newTabIncognito':
        this.createTab(undefined, { incognito: true })
        break
      case 'reopenClosed':
        this.reopenClosed()
        break
      case 'zoomIn':
      case 'zoomOut':
      case 'zoomReset':
        this.zoom(action, tab)
        break
      case 'back': {
        if (tab?.settings) { this.stepSettings(tab, -1); break }
        if (!wc) break
        const nav = wc.navigationHistory
        if (nav.canGoBack()) nav.goBack()
        break
      }
      case 'forward': {
        if (tab?.settings) { this.stepSettings(tab, 1); break }
        if (!wc) break
        const nav = wc.navigationHistory
        if (nav.canGoForward()) nav.goForward()
        break
      }
      default:
        // app-level shortcuts (mirrors the chrome UI); the main-process
        // handler still expects the legacy 'previousTab' name
        this.onShortcut(action === 'prevTab' ? 'previousTab' : action)
    }
  }

  private wireEvents(tab: Tab): void {
    const wc = tab.view.webContents
    wc.on('focus', () => {
      if (this.visibleSplit()?.includes(tab.id) && this.chromeOverlays.size === 0) this.setActive(tab.id)
    })
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      // Ctrl+1..8 switch to the Nth tab, Ctrl+9 to the last one (fixed/reserved)
      if ((input.control || input.meta) && !input.alt && /^[1-9]$/.test(input.key)) {
        event.preventDefault()
        const ids = Array.from(this.tabs.keys())
        const target = input.key === '9' ? ids[ids.length - 1] : ids[Number(input.key) - 1]
        if (target != null) this.setActive(target)
        return
      }
      const keys = {
        key: input.key,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
        metaKey: input.meta
      }
      const action = this.matchShortcutAction(keys)
      if (!action) {
        if (this.dispatchMenuShortcut(keys)) event.preventDefault()
        return
      }
      if (isPermissionShortcut(action)) {
        if (tab.id === this.activeId && wc.isFocused() && !input.isComposing &&
            this.onPermissionKey?.(action, input.isAutoRepeat)) event.preventDefault()
        return
      }
      event.preventDefault()
      this.dispatchShortcut(action, tab)
    })
    const changed = (): void => {
      if (tab.id === this.activeId || this.splitPair?.includes(tab.id)) this.activateView()
      this.emit()
    }
    wc.on('did-start-loading', changed)
    wc.on('did-stop-loading', changed)
    wc.on('did-navigate', changed)
    wc.on('did-navigate', (_event, url) => {
      tab.favicon = undefined
      this.onNavigate(url, wc.getTitle(), undefined, tab.incognito === true)
    })
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame)
        this.onNavigate(url, wc.getTitle(), tab.favicon, tab.incognito === true)
    })
    wc.on('page-favicon-updated', (_event, icons) => {
      tab.favicon = icons[0]
      this.onMetadata(wc.getURL(), wc.getTitle(), tab.favicon)
      changed()
    })
    wc.on('page-title-updated', (_event, title) => this.onMetadata(wc.getURL(), title, tab.favicon))
    wc.on('found-in-page', (_event, result) => {
      try {
        this.onFindResult?.({
          tabId: tab.id,
          matches: result.matches,
          activeMatch: result.activeMatchOrdinal
        })
      } catch {
        /* find-result reporting must never break the page */
      }
    })
    // 页面内的快捷键：Ctrl+P / F12 / Ctrl+Shift+I。
    // 必须挂在页面 webContents 上——挂在应用窗口上时，焦点在页面里就收不到。
    wc.on('before-input-event', (event, input) => {
      if (!this.onPageShortcut) return
      if (input.type !== 'keyDown') return
      const ctrl = input.control || input.meta
      const key = (input.key || '').toLowerCase()
      let action: 'print' | 'savePdf' | 'devtools' | null = null
      if (input.key === 'F12' || (ctrl && input.shift && key === 'i')) action = 'devtools'
      else if (ctrl && key === 'p') action = 'print'
      else if (ctrl && input.shift && key === 's') action = 'savePdf'
      if (!action) return
      event.preventDefault()
      this.onPageShortcut(tab, action)
    })

    // Page right-click: forward the fields the app-level native menu needs.
    // params.x/y are relative to the page view; translate them into window
    // coordinates so Menu.popup lands under the actual cursor.
    wc.on('context-menu', (_event, params) => {
      if (!this.onPageContextMenu) return
      try {
        const bounds = tab.view.getBounds()
        this.onPageContextMenu(tab, {
          x: params.x + bounds.x,
          y: params.y + bounds.y,
          px: params.x,
          py: params.y,
          linkURL: params.linkURL,
          srcURL: params.srcURL,
          mediaType: params.mediaType,
          selectionText: params.selectionText,
          isEditable: params.isEditable,
          misspelledWord: params.misspelledWord ?? '',
          dictionarySuggestions: Array.isArray(params.dictionarySuggestions)
            ? params.dictionarySuggestions.slice(0, 5)
            : [],
          editFlags: {
            canCut: params.editFlags.canCut,
            canCopy: params.editFlags.canCopy,
            canPaste: params.editFlags.canPaste,
            canSelectAll: params.editFlags.canSelectAll
          }
        })
      } catch {
        /* a broken menu must not take down the page */
      }
    })
    wc.on('audio-state-changed', (event) => {
      tab.audioPlaying = event.audible === true
      this.emit()
    })
    wc.on('did-navigate-in-page', changed)
    wc.on('page-title-updated', changed)
    wc.on('did-fail-load', (_event, code, desc, url, isMainFrame) => {
      // -3 = ERR_ABORTED (a new navigation started or the user stopped the
      // load): not a real failure, keep it out of the error toast.
      if (isMainFrame === false || code === -3) return
      this.onLoadError?.({ tabId: tab.id, url, code, desc })
    })
    wc.on('did-fail-load', changed)
    wc.on('render-process-gone', changed)

    wc.on('console-message', (...args: unknown[]) => {
      const details = args[0] as { level?: string; message?: string } | undefined
      const numLevel = typeof args[1] === 'number' ? (args[1] as number) : undefined
      const message = String(details?.message ?? args[2] ?? '')
      let level = details?.level
      if (!level && numLevel != null) {
        level = ['verbose', 'info', 'warning', 'error'][numLevel] ?? 'info'
      }
      tab.logs.push({ level: level ?? 'info', message: message.slice(0, 500), ts: Date.now() })
      if (tab.logs.length > 500) tab.logs.splice(0, tab.logs.length - 500)
    })

    wc.on('destroyed', () => {
      this.tabs.delete(tab.id)
      if (this.activeId === tab.id) {
        const rest = Array.from(this.tabs.keys())
        this.activeId = rest.length ? rest[rest.length - 1] : null
        if (this.activeId != null) this.activateView()
      }
      this.emit()
    })
  }

  canSplit(tab = this.getActive()): tab is Tab {
    return Boolean(tab && !tab.canvas && !tab.settings && !tab.view.webContents.isDestroyed() &&
      /^https?:\/\//i.test(tab.view.webContents.getURL()))
  }

  splitCandidates(): TabInfo[] {
    const active = this.getActive()
    if (!this.canSplit(active)) return []
    return this.list().filter(info => info.id !== active.id &&
      info.incognito === Boolean(active.incognito) && this.canSplit(this.getTab(info.id)))
  }

  hasActiveSplit(): boolean {
    return this.activeId != null && this.splitPair?.includes(this.activeId) === true
  }

  canStartSplit(): boolean {
    return this.bounds.width >= 480 && this.canSplit()
  }

  startSplit(rightId?: number): boolean {
    const left = this.getActive()
    if (!this.canStartSplit() || !this.canSplit(left)) return false
    const right = rightId == null
      ? this.createTab(left.view.webContents.getURL(), { background: true, incognito: left.incognito })
      : this.getTab(rightId)
    if (!right || right.id === left.id || Boolean(left.incognito) !== Boolean(right.incognito) ||
        (rightId != null && !this.canSplit(right))) return false
    this.splitPair = [left.id, right.id]
    this.activateView()
    this.emit()
    return true
  }

  stopSplit(): void {
    if (!this.hasActiveSplit()) return
    this.splitPair = null
    this.activateView()
    this.emit()
  }

  private visibleSplit(): [number, number] | null {
    return this.bounds.width >= 480 && this.hasActiveSplit() && this.splitPair?.every(id =>
      this.canSplit(this.getTab(id))) ? this.splitPair : null
  }

  private activateView(): void {
    const split = this.visibleSplit()
    const leftWidth = Math.floor((this.bounds.width - 1) / 2)
    let dockVisible = false
    for (const t of this.tabs.values()) {
      try {
        if (t.view.webContents.isDestroyed()) continue
        const side = split?.indexOf(t.id) ?? -1
        const bounds = side === 0 ? { ...this.bounds, width: leftWidth }
          : side === 1 ? {
              ...this.bounds, x: this.bounds.x + leftWidth + 1, width: this.bounds.width - leftWidth - 1
            } : this.bounds
        // Blank tabs stay hidden so the renderer start page shows through.
        const visible = (side >= 0 || t.id === this.activeId) && this.chromeOverlays.size === 0 && !this.isBlank(t)
        const docked = visible && this.devTools.isFor(t.view.webContents)
        t.view.setBounds(docked ? this.devTools.layout(t.view.webContents, bounds) : bounds)
        t.view.setVisible(visible)
        dockVisible ||= docked
      } catch {
        /* view already torn down */
      }
    }
    if (!dockVisible) this.devTools.hide()
  }

  private isBlank(tab: Tab): boolean {
    if (tab.settings) return true
    try {
      const url = tab.view.webContents.getURL()
      return !url || url === 'about:blank'
    } catch {
      return true
    }
  }

  setActive(id: number): void {
    if (!this.tabs.has(id) || this.activeId === id) return
    this.activeId = id
    this.activateView()
    this.emit()
  }

  /** Replace the active shortcut map (effective bindings from settings). */
  setShortcuts(map: Record<ShortcutAction, string>): void {
    this.shortcutsMap = { ...DEFAULT_SHORTCUTS, ...map }
  }

  closeTab(id: number): boolean {
    const tab = this.tabs.get(id)
    if (!tab) return false
    this.devTools.close(tab.view.webContents)
    const closedUrl = tab.view.webContents.getURL()
    // incognito tabs leave no "recently closed" memory
    if (!tab.incognito && /^https?:\/\//i.test(closedUrl)) {
      this.closedTabs.push({ url: closedUrl, title: tab.view.webContents.getTitle() || closedUrl })
      if (this.closedTabs.length > 10) this.closedTabs.shift()
    }
    // capture the tab order BEFORE the closed tab leaves the map so the new
    // active tab is its right neighbor (falling back to the left one)
    const ids = Array.from(this.tabs.keys())
    const index = ids.indexOf(id)
    const remainingSide = this.splitPair?.includes(id) ? this.splitPair.find(side => side !== id) : undefined
    if (remainingSide != null) this.splitPair = null
    this.tabs.delete(id)
    try {
      this.win.contentView.removeChildView(tab.view)
      tab.view.webContents.close()
    } catch {
      /* already gone */
    }
    if (this.activeId === id) {
      const right = index >= 0 ? ids[index + 1] : undefined
      const left = index > 0 ? ids[index - 1] : undefined
      let next: number | null = null
      if (remainingSide != null && this.tabs.has(remainingSide)) next = remainingSide
      else if (tab.settings?.returnTab != null && this.tabs.has(tab.settings.returnTab)) next = tab.settings.returnTab
      else if (right != null && this.tabs.has(right)) next = right
      else if (left != null && this.tabs.has(left)) next = left
      else {
        const rest = Array.from(this.tabs.keys())
        next = rest.length ? rest[rest.length - 1] : null
      }
      this.activeId = next
    }
    this.activateView()
    this.emit()
    return true
  }

  setChromeOverlay(id: string, open: boolean): void {
    if (!id || id.length > 64) return
    if (open) this.chromeOverlays.add(id)
    else this.chromeOverlays.delete(id)
    this.activateView()
  }

  /** Send a command to every tab's page overlay preload (e.g. hotkey config). */
  broadcastOverlay(cmd: unknown): void {
    for (const t of this.tabs.values()) {
      try {
        if (!t.view.webContents.isDestroyed()) t.view.webContents.send('overlay:cmd', cmd)
      } catch {
        /* view is going away */
      }
    }
  }

  /**
   * Reopen a closed tab. Without an index the most recently closed one is
   * reopened; an explicit index picks an entry from `getClosedTabs()`.
   */
  reopenClosed(index?: number): boolean {
    const idx = index == null ? this.closedTabs.length - 1 : index
    if (idx < 0 || idx >= this.closedTabs.length) return false
    const entry = this.closedTabs.splice(idx, 1)[0]
    if (!entry) return false
    this.createTab(entry.url)
    return true
  }

  /** Closed-tab memory, oldest first (the last item is the most recent). */
  getClosedTabs(): ClosedTabEntry[] {
    return this.closedTabs.map((entry) => ({ ...entry }))
  }

  /** True when there is at least one closed tab URL that can be reopened. */
  canReopenClosed(): boolean {
    return this.closedTabs.length > 0
  }

  /** Flip the tab's audio mute state (Chrome-style speaker control). */
  toggleMute(id: number): boolean {
    const tab = this.tabs.get(id)
    if (!tab) return false
    try {
      const wc = tab.view.webContents
      if (wc.isDestroyed()) return false
      wc.setAudioMuted(!wc.isAudioMuted())
      this.emit()
      return true
    } catch {
      return false
    }
  }

  /** Open a new tab with the same URL as the given tab (duplicate). */
  duplicateTab(id: number): boolean {
    const tab = this.tabs.get(id)
    if (!tab) return false
    if (tab.settings) { this.setActive(id); return true }
    try {
      this.createTab(tab.view.webContents.getURL(), { incognito: tab.incognito === true })
      return true
    } catch {
      return false
    }
  }

  closeOthers(keepId: number): void {
    for (const id of Array.from(this.tabs.keys())) if (id !== keepId) this.closeTab(id)
    this.setActive(keepId)
  }

  closeToRight(id: number): void {
    const ids = Array.from(this.tabs.keys())
    const index = ids.indexOf(id)
    for (const next of ids.slice(index + 1)) this.closeTab(next)
  }

  getTab(id?: number | null): Tab | null {
    if (id == null) {
      return this.activeId != null ? (this.tabs.get(this.activeId) ?? null) : null
    }
    return this.tabs.get(id) ?? null
  }

  getActive(): Tab | null {
    return this.getTab(null)
  }

  requireTab(id?: number | null): Tab {
    const tab = this.getTab(id)
    if (tab?.settings) throw new Error('Duplex 设置标签由用户操作。')
    if (!tab) {
      throw new Error(
        id == null
          ? 'No active tab. Open one with new_tab first.'
          : `No tab with id ${id}. Use list_tabs.`
      )
    }
    return tab
  }

  updateBounds(bounds: ContentBounds): void {
    this.bounds = bounds
    this.activateView()
  }

  list(): TabInfo[] {
    const out: TabInfo[] = []
    for (const t of this.tabs.values()) {
      try {
        const wc = t.view.webContents
        if (wc.isDestroyed()) continue
        out.push({
          id: t.id,
          url: t.settings ? `duplex://settings/${t.settings.sections[t.settings.index]}` : wc.getURL(),
          title: t.settings ? 'Duplex Settings' : wc.getTitle(),
          loading: !t.settings && wc.isLoading(),
          active: t.id === this.activeId,
          canGoBack: t.settings ? t.settings.index > 0 : wc.navigationHistory.canGoBack(),
          canGoForward: t.settings ? t.settings.index < t.settings.sections.length - 1 : wc.navigationHistory.canGoForward(),
          favicon: t.favicon,
          audioMuted: wc.isAudioMuted(),
          audioPlaying: t.audioPlaying === true,
          incognito: t.incognito === true,
          ...(t.settings ? { settingsSection: t.settings.sections[t.settings.index] } : {})
        })
      } catch {
        /* skip tabs that are going away */
      }
    }
    return out
  }

  destroy(): void {
    if (this.watchdog) {
      clearInterval(this.watchdog)
      this.watchdog = null
    }
    for (const id of Array.from(this.tabs.keys())) this.closeTab(id)
  }

  private emit(): void {
    // Fires from async webContents events (including during teardown) —
    // a UI-refresh callback must never take down the main process.
    try {
      this.onChanged()
    } catch {
      /* ignore */
    }
  }
}
