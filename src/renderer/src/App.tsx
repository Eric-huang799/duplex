import { useCallback, useEffect, useRef, useState } from 'react'
import type { CollaborationState, DevToolsToolbar, LoadErrorInfo, MirrorEvent, TabInfo } from '../../shared/protocol'
import type { I18nKey } from '../../shared/i18n'
import { useI18n } from './i18n'
import { matchesBinding, parseBinding } from '../../shared/hotkeys'
import { DEFAULT_SHORTCUTS, SHORTCUT_DEFS, isPermissionShortcut, PERMISSION_SHORTCUTS, type PermissionShortcut, type ShortcutAction } from '../../shared/shortcuts'
import type { PermissionRequest } from './components/PermissionCard'
import { TabBar } from './components/TabBar'
import { Toolbar } from './components/Toolbar'
import { SidePanel, type PanelMode } from './components/SidePanel'
import { StartPage } from './components/StartPage'
import { BrowserPanel } from './components/BrowserPanel'
import type { BrowserDataSnapshot, DownloadRecord } from '../../shared/protocol'
import { PermissionBar } from './components/PermissionBar'
import { SettingsPanel } from './components/SettingsPanel'
import { SiteRiskBar, type SiteRiskNotice } from './components/SiteRiskBar'
import { UpdateDialog } from './components/UpdateDialog'
import { CommandPalette, type PaletteCommand } from './components/CommandPalette'
import { DevToolsSplitter } from './components/DevToolsSplitter'
import type { PermissionAnswer, PermissionAskRequest } from '../../shared/permissions'

export interface LocalMessage {
  id: string
  text: string
  ts: number
}

function mergeMirror(prev: MirrorEvent[], ev: MirrorEvent): MirrorEvent[] {
  if (ev.kind === 'text' || ev.kind === 'reasoning' || ev.kind === 'tool' || ev.kind === 'task-report') {
    const idx = prev.findIndex(
      (p) => p.kind === ev.kind && (p as { partID?: string }).partID === ev.partID
    )
    if (idx >= 0) {
      const next = prev.slice()
      next[idx] = ev
      return next
    }
  }
  const next = [...prev, ev]
  return next.length > 600 ? next.slice(next.length - 600) : next
}

/** Last panel mode the user explicitly picked; null when never chosen. */
function savedPanelMode(): PanelMode | null {
  const saved = localStorage.getItem('duplex-panel-mode')
  return saved === 'agent' || saved === 'external' || saved === 'opencode' ? saved : null
}

interface EmergencyStopEvent {
  via?: string
  aborted?: boolean | number
  killed?: number
  dropped?: number
  tasks?: number
}

type TFn = (key: I18nKey, vars?: Record<string, string | number>) => string

function emergencyStopText(t: TFn, s: EmergencyStopEvent): string {
  const ops = typeof s.aborted === 'number' ? s.aborted : null
  const killed = typeof s.killed === 'number' ? s.killed : null
  const dropped = typeof s.dropped === 'number' ? s.dropped : null
  if (ops == null && killed == null && dropped == null) return t('app.stopAll')
  return t('app.stopDetail', { killed: killed ?? 0, dropped: dropped ?? 0, tasks: s.tasks ?? 0 })
}

export default function App(): React.JSX.Element {
  const { t } = useI18n()

  // 站点权限提示条：主进程只在决策为 ask 时推过来，这里只负责显示与回传答案。
  // origin 一律用主进程给的值，渲染层不推断、不拼接。
  const [permAsk, setPermAsk] = useState<PermissionAskRequest | null>(null)

  // Ctrl+K 命令面板：捕获阶段监听，避免被其它处理器的 preventDefault 吃掉
  const [paletteOpen, setPaletteOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      if (e.key.toLowerCase() !== 'k') return
      e.preventDefault()
      setPaletteOpen(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  useEffect(() => {
    const offReq = window.cobrowse.onPermissionRequest((req) => setPermAsk(req))
    const offCancel = window.cobrowse.onPermissionCancel(({ id }) =>
      setPermAsk((cur) => (cur && cur.id === id ? null : cur))
    )
    // 声明"提示条已就绪"：主进程在此之前一律不弹窗（fail-closed）
    void window.cobrowse.permissionUiReady()
    return () => {
      offReq()
      offCancel()
    }
  }, [])
  const answerPermission = useCallback((id: number, answer: PermissionAnswer) => {
    setPermAsk((cur) => (cur && cur.id === id ? null : cur))
    void window.cobrowse.respondPermission(id, answer)
  }, [])

  // 划词即问：主进程推来选中的文字 → 展开侧栏并交给 SidePanel 预填
  const [selectionAsk, setSelectionAsk] = useState<{
    text: string
    url?: string
    title?: string
    ts: number
  } | null>(null)
  useEffect(() => {
    return window.cobrowse.onSelectionAsk((payload) => {
      if (!payload?.text) return
      setSelectionAsk({ ...payload, ts: Date.now() })
      setCollapsed(false)
      localStorage.setItem('duplex-ai-open', 'true')
    })
  }, [])
  const [tabs, setTabs] = useState<TabInfo[]>([])
  const [activeTabId, setActiveTabId] = useState<number | null>(null)
  const [browserData, setBrowserData] = useState<BrowserDataSnapshot>({ bookmarks: [], bookmarkFolders: [], history: [], downloads: [] })
  const [downloads, setDownloads] = useState<DownloadRecord[]>([])
  const [library, setLibrary] = useState<'bookmarks' | 'history' | 'downloads' | null>(null)
  /** 浏览器设置（工具菜单打开；AI 面板不是它的入口）。 */
  /** 真人浏览的可疑站点预警（只提示、不拦截）。 */
  const [siteRisk, setSiteRisk] = useState<SiteRiskNotice | null>(null)
  useEffect(() => {
    return window.cobrowse.onSiteRisk((payload) => setSiteRisk(payload))
  }, [])
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [findTabId, setFindTabId] = useState<number | null>(null)
  const findTabRef = useRef<number | null>(null)
  const activeTabRef = useRef<number | null>(null)
  activeTabRef.current = activeTabId
  const [collaboration, setCollaboration] = useState<CollaborationState>({ tabs: [] })
  const [mirror, setMirror] = useState<MirrorEvent[]>([])
  const [localMsgs, setLocalMsgs] = useState<LocalMessage[]>([])
  const [panelWidth, setPanelWidth] = useState(400)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('duplex-ai-open') !== 'true')
  const [panelMode, setPanelMode] = useState<PanelMode>(() => savedPanelMode() ?? 'agent')
  const [externalTool, setExternalTool] = useState<string>(
    () => localStorage.getItem('duplex-external-tool') ?? 'codex'
  )
  const [agentEvents, setAgentEvents] = useState<MirrorEvent[]>([])
  const [confirms, setConfirms] = useState<PermissionRequest[]>([])
  const [stopKeys, setStopKeys] = useState<string[]>(['F2', 'Ctrl+Shift+K'])
  const [systemStopKeys, setSystemStopKeys] = useState<string[] | null>(null)
  const [hasPendingRevision, setHasPendingRevision] = useState(false)
  const [shortcuts, setShortcuts] = useState<Record<string, string>>(() => ({
    ...DEFAULT_SHORTCUTS
  }))
  const [platform] = useState(() => window.cobrowse.getPlatform())
  const [stopToast, setStopToast] = useState('')
  const [toast, setToast] = useState('')
  const [toastLeaving, setToastLeaving] = useState(false)
  const [updateReady, setUpdateReady] = useState('')
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const [updateNotice, setUpdateNotice] = useState('')
  const updateIgnoredRef = useRef(localStorage.getItem('duplex-update-ignored') ?? '')
  const updateLaterRef = useRef('')
  const [findResult, setFindResult] = useState<{ tabId: number; matches: number; activeMatch: number } | null>(null)
  const [loadError, setLoadError] = useState<LoadErrorInfo | null>(null)
  const [annotationActive, setAnnotationActive] = useState(false)
  const [devToolsToolbar, setDevToolsToolbar] = useState<DevToolsToolbar | null>(null)
  const [aiPaused, setAiPaused] = useState(false)
  const [providersChecked, setProvidersChecked] = useState(() => savedPanelMode() !== null)
  const [initialShowProviders, setInitialShowProviders] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const [contentTop, setContentTop] = useState(84)
  const toggleBookmarkRef = useRef<() => void>(() => {})
  const downloadsRef = useRef<DownloadRecord[]>([])
  const downloadsLoadedRef = useRef(false)
  const toastTimerRef = useRef<number | null>(null)
  const toastLeaveTimerRef = useRef<number | null>(null)
  const stopToastTimerRef = useRef<number | null>(null)
  const loadErrTimerRef = useRef<number | null>(null)
  const pausedRef = useRef(false)
  const setChromeOverlay = useCallback((id: string, open: boolean) => {
    window.cobrowse.setChromeOverlay(id, open)
  }, [])

  const closeFind = useCallback((): void => {
    setFindOpen(false)
    setFindText('')
    setFindResult(null)
    if (findTabRef.current != null) void window.cobrowse.tabAction({ type: 'find', url: '', tabId: findTabRef.current })
    findTabRef.current = null
    setFindTabId(null)
  }, [])

  const openFind = useCallback((): void => {
    if (activeTabRef.current == null) return
    if (findTabRef.current != null) void window.cobrowse.tabAction({ type: 'find', url: '', tabId: findTabRef.current })
    findTabRef.current = activeTabRef.current
    setFindTabId(activeTabRef.current)
    setFindText('')
    setFindResult(null)
    setFindOpen(true)
  }, [])

  const toggleAI = useCallback((): void => {
    setCollapsed((prev) => {
      const next = !prev
      localStorage.setItem('duplex-ai-open', String(!next))
      return next
    })
  }, [])

  const showToast = useCallback((text: string, ms = 3600): void => {
    setToast(text)
    setToastLeaving(false)
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current)
    if (toastLeaveTimerRef.current != null) window.clearTimeout(toastLeaveTimerRef.current)
    toastLeaveTimerRef.current = window.setTimeout(() => {
      toastLeaveTimerRef.current = null
      setToastLeaving(true)
    }, Math.max(0, ms - 160))
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToast('')
      setToastLeaving(false)
    }, ms)
  }, [])

  const applyDownloads = useCallback(
    (rows: DownloadRecord[], initial = false): void => {
      if (!initial && downloadsLoadedRef.current) {
        const prev = new Map(downloadsRef.current.map((d) => [d.id, d] as const))
        for (const row of rows) {
          const before = prev.get(row.id)
          if (row.state === 'completed' && before?.state !== 'completed') {
            showToast(t('app.downloadDone', { name: row.filename }))
          } else if (row.state === 'interrupted' && before?.state !== 'interrupted') {
            showToast(t('app.downloadFailed', { name: row.filename }))
          }
        }
      }
      downloadsLoadedRef.current = true
      downloadsRef.current = rows
      setDownloads(rows)
    },
    [showToast]
  )

  const navigate = useCallback(
    (url: string, tabId = activeTabRef.current ?? undefined): void => {
      void window.cobrowse.tabAction({ type: 'navigate', url, tabId }).then((r) => {
        const res = r as { ok?: boolean; error?: string } | undefined
        if (res && res.ok === false) showToast(res.error || t('app.navigateFailed'))
      })
    },
    [showToast]
  )

  const newTab = useCallback((): void => {
    void window.cobrowse.tabAction({ type: 'newTab' }).then(() => {
      window.setTimeout(() => window.dispatchEvent(new Event('duplex:focus-address')), 0)
    })
  }, [])

  const findNext = useCallback((): void => {
    if (!findText) return
    if (findTabRef.current != null) void window.cobrowse.tabAction({ type: 'findNext', url: findText, tabId: findTabRef.current })
  }, [findText])

  const findPrev = useCallback((): void => {
    if (!findText) return
    if (findTabRef.current != null) void window.cobrowse.tabAction({ type: 'findPrev', url: findText, tabId: findTabRef.current })
  }, [findText])

  const respondConfirm = useCallback((id: number, ok: boolean, roundRead?: boolean): void => {
    void window.cobrowse.agentConfirmRespond(id, ok, roundRead).then(result => {
      if (!result.ok) return
      setConfirms((prev) => {
        const next: PermissionRequest[] = prev.map((c) =>
          c.id === id && c.state === 'pending' ? { ...c, state: ok ? 'allowed' : 'denied' } : c
        )
        // Keep recent decisions in the collapsed history.
        const pending = next.filter((c) => c.state === 'pending')
        const resolved = next.filter((c) => c.state !== 'pending').slice(-30)
        return [...pending, ...resolved]
      })
    })
  }, [])

  useEffect(() => {
    const waiting = confirms.filter(c => c.state === 'pending')
    if (aiPaused || !waiting.length) return
    const handle = (action: PermissionShortcut): void => {
      const focused = document.activeElement?.closest<HTMLElement>('.permission-card.pending')
      const request = waiting.length === 1 ? waiting[0] : waiting.find(c => String(c.id) === focused?.dataset.requestId)
      if (!request) return
      if (document.querySelector('.confirm-overlay, [aria-modal="true"]') ||
          (request.expiresAt && Date.now() >= request.expiresAt) ||
          (action === 'allowRoundRead' && !request.allowRoundRead)) return
      if (collapsed) {
        setCollapsed(false)
        return
      }
      const card = document.querySelector<HTMLElement>(`.permission-card.pending[data-request-id="${request.id}"]`)
      if (!card || card.dataset.requestId !== String(request.id)) return
      const button = card.querySelector<HTMLElement>('[data-permission-action="' + action + '"]')
      if (!button) return
      const rect = button.getBoundingClientRect()
      if (!button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) {
        button.scrollIntoView({ block: 'nearest' })
        return
      }
      respondConfirm(request.id, action !== 'denyRequest', action === 'allowRoundRead')
    }
    const onKey = (event: KeyboardEvent): void => {
      if (!event.isTrusted || event.isComposing || event.defaultPrevented ||
          (event.target as HTMLElement | null)?.closest?.('.stopkey-capture, .confirm-overlay')) return
      const action = PERMISSION_SHORTCUTS.find(key => shortcuts[key] && matchesBinding(shortcuts[key], event, platform))
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) handle(action)
    }
    const off = window.cobrowse.onBrowserShortcut((action, id) => {
      if (waiting.length === 1 && id === waiting[0].id && isPermissionShortcut(action)) handle(action)
    })
    window.addEventListener('keydown', onKey, true)
    return () => { off(); window.removeEventListener('keydown', onKey, true) }
  }, [aiPaused, collapsed, confirms, shortcuts, platform, respondConfirm])

  // 并行内置会话：订阅后台事件维护"运行中 + 各自工具调用次数"。
  // 事件只带 sessionId，不混进当前对话；这里只做状态与徽标。
  const [parallel, setParallel] = useState<{ running: string[]; counts: Record<string, number> }>({
    running: [],
    counts: {}
  })

  useEffect(() => {
    const off = window.cobrowse.onAgentBackground(({ sessionId, event }) => {
      setParallel((prev) => {
        const counts = { ...prev.counts }
        if (event['kind'] === 'tool') counts[sessionId] = (counts[sessionId] ?? 0) + 1
        const running = prev.running.includes(sessionId) ? prev.running : [...prev.running, sessionId]
        return { running, counts }
      })
    })
    const timer = window.setInterval(() => {
      void window.cobrowse.agentParallelRunning().then((running) => {
        setParallel((prev) => {
          const counts: Record<string, number> = {}
          for (const id of running) counts[id] = prev.counts[id] ?? 0
          return { running, counts }
        })
      })
    }, 2000)
    return () => {
      off()
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    setChromeOverlay('library', library !== null)
    return () => setChromeOverlay('library', false)
  }, [library, setChromeOverlay])

  useEffect(() => {
    void window.cobrowse.ready().then((s) => {
      setTabs(s.tabs)
      setActiveTabId(s.activeTabId)
      setMirror(s.mirror)
      setDevToolsToolbar(s.devToolsToolbar)
    })
    const offDevToolsToolbar = window.cobrowse.onDevToolsToolbarChanged(setDevToolsToolbar)
    void window.cobrowse.browserData().then((data) => setBrowserData(data))
    const offBrowserData = window.cobrowse.onBrowserData(setBrowserData)
    void window.cobrowse.downloadsList().then((rows) => applyDownloads(rows, true))
    const offDownloads = window.cobrowse.onDownloads((rows) => applyDownloads(rows))
    const offFindResult = window.cobrowse.onFindResult((r) => {
      if (r.tabId === findTabRef.current) setFindResult(r)
    })
    const offAnnotation = window.cobrowse.onAnnotationState(setAnnotationActive)
    const offLoadError = window.cobrowse.onLoadError((info) => {
      setLoadError(info)
      if (loadErrTimerRef.current != null) window.clearTimeout(loadErrTimerRef.current)
      loadErrTimerRef.current = window.setTimeout(() => {
        loadErrTimerRef.current = null
        setLoadError(null)
      }, 8000)
    })
    const offShortcut = window.cobrowse.onBrowserShortcut((action) => {
      if (action === 'focusAddress') window.dispatchEvent(new Event('duplex:focus-address'))
      if (action === 'bookmark') toggleBookmarkRef.current()
      if (action === 'find') openFind()
      if (action === 'togglePanel') toggleAI()
      if (action === 'annotationToggle') void window.cobrowse.annotationToggle()
      if (action === 'menu:library-bookmarks' || action === 'menu:library-history-full' || action === 'menu:library-downloads') {
        setLibrary(action === 'menu:library-bookmarks' ? 'bookmarks' : action === 'menu:library-downloads' ? 'downloads' : 'history')
      }
      if (action === 'menu:library-history') window.dispatchEvent(new Event('duplex:open-recent-history'))
      if (action === 'menu:browser-settings') {
        setLibrary(null)
        void window.cobrowse.tabAction({ type: 'settings' })
      }
      if (action === 'menu:show-page') {
        setLibrary(null)
      }
      if (action === 'menu:pdf-failed') showToast(t('menu.pdfFailed', { err: '' }))
      if (action === 'menu:screenshot-failed') showToast(t('menu.screenshotFailed'))
      if (action === 'menu:devtools-no-page') showToast(t('menu.devtoolsNoPage'))
      if (action === 'menu:devtools-failed') showToast(t('menu.devtoolsFailed'))
      if (action === 'menu:pdf-done') showToast(t('menu.pdfDone'))
      if (action === 'menu:stopkeys') window.dispatchEvent(new Event('duplex:open-stopkeys'))
      if (action === 'menu:shortcuts') window.dispatchEvent(new Event('duplex:open-shortcuts'))
    if (action === 'menu:copied-link') showToast(t('app.linkCopied'))
    if (action === 'menu:copied-image') showToast(t('app.imageUrlCopied'))
    if (action === 'menu:copied-url') showToast(t('app.pageUrlCopied'))
    if (action === 'menu:copied-markdown') showToast(t('app.copiedMarkdown'))
      if (action.startsWith('menu:bookmarked-all')) {
        const n = Number(action.split(':')[2])
        showToast(Number.isFinite(n) && n > 0 ? t('app.tabsSaved', { n }) : t('app.tabsSavedAll'))
      }
      // QA/automation hook (only reachable via the dev-only debug route):
      // switch the panel mode so end-to-end tests are deterministic.
      if (action.startsWith('panel-mode:')) {
        const m = action.slice('panel-mode:'.length)
        if (m === 'agent' || m === 'opencode' || m === 'external') changeMode(m)
      }
    })
    void window.cobrowse
      .shortcutsGet()
      .then((s) => setShortcuts(s.shortcuts))
      .catch(() => {})
    const offShortcuts = window.cobrowse.onShortcutsChanged((map) => {
      if (map) setShortcuts(map)
    })
    const onToast = (e: Event): void => {
      const detail = (e as CustomEvent).detail
      if (typeof detail === 'string' && detail) showToast(detail)
    }
    window.addEventListener('duplex:toast', onToast)
    // No explicit mode chosen yet: default to the built-in agent (opencode is
    // opt-in) and open the provider setup when nothing is configured.
    if (savedPanelMode() === null) {
      void window.cobrowse
        .agentProviders()
        .then((s) => {
          if (!(s.providers.length > 0 && s.activeId)) setInitialShowProviders(true)
        })
        .catch(() => setInitialShowProviders(true))
        .finally(() => setProvidersChecked(true))
    }
    // built-in agent stream (restored across panel reloads)
    void window.cobrowse.agentEvents().then((evs) => {
      if (Array.isArray(evs) && evs.length > 0) {
        // collapse by (kind, partID) — legacy logs may contain streaming snapshots
        setAgentEvents(
          (evs as MirrorEvent[]).reduce((acc, ev) => mergeMirror(acc, ev), [] as MirrorEvent[])
        )
      }
    })
    const offTabs = window.cobrowse.onTabs((t, active) => {
      setTabs(t)
      setActiveTabId(active)
    })
    const offMirror = window.cobrowse.onMirror((ev) => {
      if (ev.kind === 'session-info' && ev.reason !== 'listed') {
        // session switched (select / create / restored): reset the stream so
        // the panel only shows the newly connected session's context
        setMirror([ev])
        setLocalMsgs([])
        return
      }
      setMirror((prev) => mergeMirror(prev, ev))
    })
    const offAgent = window.cobrowse.onAgent((ev) => {
      const info = (ev as { info?: string }).info
      if (info === 'reset' || info === 'switched') {
        // session created/switched: reload the full event log for that session
        void window.cobrowse.agentEvents().then((evs) =>
          setAgentEvents(
            (evs as MirrorEvent[]).reduce((acc, ev) => mergeMirror(acc, ev), [] as MirrorEvent[])
          )
        )
        return
      }
      setAgentEvents((prev) => mergeMirror(prev, ev))
    })
    const offConfirm = window.cobrowse.onAgentConfirm((req) => {
      if (req.kind === 'browser') {
        setInitialShowProviders(false)
        setCollapsed(false)
      }
      setConfirms((prev) => {
        const next = [...prev.filter((c) => c.id !== req.id), { ...req, state: 'pending' as const }]
        return [...next.filter(c => c.state === 'pending'), ...next.filter(c => c.state !== 'pending').slice(-30)]
      })
      showToast(t('app.aiWaitingConfirm'))
    })
    const offConfirmCancel = window.cobrowse.onAgentConfirmCancel((s) => {
      setConfirms((prev) =>
        prev.map((c) => {
          if (c.state !== 'pending') return c
          if (s && s.id != null && c.id !== s.id) return c
          return { ...c, state: s.state ?? (s.id != null ? 'expired' : 'stopped') }
        })
      )
    })
    return () => {
      offTabs()
      offMirror()
      offAgent()
      offConfirm()
      offConfirmCancel()
      offDownloads()
      offFindResult()
      offAnnotation()
      offLoadError()
      offDevToolsToolbar()
      offShortcut()
      offShortcuts()
      offBrowserData()
      window.removeEventListener('duplex:toast', onToast)
    }
  }, [])

  useEffect(() => {
    const runShortcut = (action: ShortcutAction): void => {
      switch (action) {
        case 'focusAddress':
          window.dispatchEvent(new Event('duplex:focus-address'))
          break
        case 'newTab':
          newTab()
          break
        case 'reopenClosed':
          void window.cobrowse.tabAction({ type: 'reopenClosed' })
          break
        case 'closeTab':
          if (tabs.length) {
            void window.cobrowse.tabAction({ type: 'closeTab', tabId: activeTabId ?? undefined })
          }
          break
        case 'reload':
          void window.cobrowse.tabAction({ type: 'reload' })
          break
        case 'bookmark':
          toggleBookmarkRef.current()
          break
        case 'find':
          openFind()
          break
        case 'togglePanel':
          toggleAI()
          break
        case 'annotationToggle':
          void window.cobrowse.annotationToggle()
          break
        case 'nextTab':
          cycleTab(1)
          break
        case 'prevTab':
          cycleTab(-1)
          break
        case 'zoomIn':
          void window.cobrowse.tabAction({ type: 'zoom', value: 0.5 })
          break
        case 'zoomOut':
          void window.cobrowse.tabAction({ type: 'zoom', value: -0.5 })
          break
        case 'zoomReset':
          void window.cobrowse.tabAction({ type: 'zoom', value: 0 })
          break
        case 'back':
          void window.cobrowse.tabAction({ type: 'back' })
          break
        case 'forward':
          void window.cobrowse.tabAction({ type: 'forward' })
          break
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      // Ctrl+1..9 stay fixed tab shortcuts (rebinding them is rejected)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[1-9]$/.test(e.key)) {
        e.preventDefault()
        const target = tabs[e.key === '9' ? tabs.length - 1 : Number(e.key) - 1]
        if (target) void window.cobrowse.tabAction({ type: 'switchTab', tabId: target.id })
        return
      }
      const like = {
        key: e.key,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey
      }
      const editing = (e.target as HTMLElement | null)?.matches?.('input,textarea,[contenteditable="true"]') === true
      for (const def of SHORTCUT_DEFS) {
        if (isPermissionShortcut(def.id)) continue
        const binding = shortcuts[def.id]
        if (!binding || !matchesBinding(binding, like, platform)) continue
        // typing in a field keeps plain-app shortcuts (find / panel) out of the way
        if ((def.id === 'find' || def.id === 'togglePanel') && editing) continue
        e.preventDefault()
        runShortcut(def.id)
        return
      }
    }
    const onEscape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (library) { setLibrary(null); return }
      if (findOpen) { closeFind(); return }
      const waiting = confirms.filter(c => c.state === 'pending')
      if (!e.repeat && waiting.length === 1 && !document.querySelector('.confirm-overlay')) respondConfirm(waiting[0].id, false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keydown', onEscape)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keydown', onEscape) }
  }, [tabs, activeTabId, browserData, findOpen, library, closeFind, toggleAI, newTab, confirms, respondConfirm, shortcuts, platform])

  const cycleTab = (step: number): void => {
    if (!tabs.length) return
    const index = Math.max(0, tabs.findIndex((t) => t.id === activeTabId))
    const target = tabs[(index + step + tabs.length) % tabs.length]
    if (target) void window.cobrowse.tabAction({ type: 'switchTab', tabId: target.id })
  }

  const toggleBookmark = async (): Promise<void> => {
    if (!activeTab || !/^https?:\/\//i.test(activeTab.url)) return
    await window.cobrowse.bookmarkToggle({ url: activeTab.url, title: activeTab.title, favicon: activeTab.favicon })
    setBrowserData(await window.cobrowse.browserData())
  }

  // keep the toolbar-shortcut callback pointing at the latest active tab
  useEffect(() => {
    toggleBookmarkRef.current = (): void => {
      void toggleBookmark()
    }
  })

  useEffect(() => {
    void window.cobrowse
      .emergencyKeysGet()
      .then((s) => {
        if (Array.isArray(s.keys) && s.keys.length > 0) setStopKeys(s.keys)
        setSystemStopKeys(s.systemKeys)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const update = (tasks: Awaited<ReturnType<typeof window.cobrowse.agentTasks>>): void => {
      setHasPendingRevision(tasks.some(task => task.revisionStatus && !task.handoff))
    }
    const off = window.cobrowse.onAgentTasks(update)
    void window.cobrowse.agentTasks().then(update).catch(() => undefined)
    return off
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const binding = stopKeys.find((b) => matchesBinding(b, e))
      if (!binding) return
      // let the capture input in the hotkey settings dialog record keys instead
      const t = e.target as HTMLElement | null
      if (t?.closest?.('.stopkey-capture')) return
      // in an editable field a bare single key (F2) stays with the editor;
      // any combination with Ctrl/Alt/Shift/Meta still fires the emergency stop
      if (t?.matches?.('input,textarea,[contenteditable="true"]')) {
        const parsed = parseBinding(binding)
        if (!parsed || !(parsed.ctrl || parsed.alt || parsed.shift || parsed.meta)) return
      }
      e.preventDefault()
      e.stopPropagation()
      // emergency stop: the main process aborts in-flight operations, kills
      // external children and latches the AI off until the user resumes
      window.cobrowse.emergencyTakeover()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [stopKeys])

  // 急停状态会跨重启保留（settings.aiPaused），必须主动拉取一次：
  // 只监听事件的话，重启后是"隐形急停"——工具全被拒绝，界面却没有恢复入口。
  useEffect(() => {
    void window.cobrowse
      .emergencyState()
      .then((s) => {
        setAiPaused(!!s.paused)
        pausedRef.current = !!s.paused
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const offState = window.cobrowse.onEmergencyState((s) => {
      const paused = !!s.paused
      setAiPaused(paused)
      if (!paused && pausedRef.current) showToast(t('app.aiResumed'))
      pausedRef.current = paused
    })
    const offStop = window.cobrowse.onEmergencyStop((s) => {
      setStopToast(t('app.stoppedPrefix', { detail: emergencyStopText(t, s) }))
      if (stopToastTimerRef.current != null) window.clearTimeout(stopToastTimerRef.current)
      stopToastTimerRef.current = window.setTimeout(() => {
        stopToastTimerRef.current = null
        setStopToast('')
      }, 3600)
    })
    return () => {
      offState()
      offStop()
    }
  }, [showToast])

  useEffect(() => {
    let alive = true
    const apply = (status: { state: string; version?: string }): void => {
      if (!alive) return
      if (status.state === 'available' && status.version &&
        status.version !== updateIgnoredRef.current && status.version !== updateLaterRef.current) {
        setUpdateNotice(status.version)
      }
      if (status.state === 'ready') setUpdateReady(status.version ?? '—')
    }
    const poll = async (): Promise<void> => {
      try {
        apply(await window.cobrowse.updateStatus())
      } catch {
        /* updater disabled or offline */
      }
    }
    const onOnline = (): void => {
      void window.cobrowse.updateCheck().then(apply).catch(() => undefined)
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 60_000)
    window.addEventListener('online', onOnline)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('online', onOnline)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current)
      if (stopToastTimerRef.current != null) window.clearTimeout(stopToastTimerRef.current)
      if (loadErrTimerRef.current != null) window.clearTimeout(loadErrTimerRef.current)
    }
  }, [])

  // keep the main process aligned with the panel mode (including on startup)
  useEffect(() => {
    void window.cobrowse.setPanelMode(panelMode)
  }, [panelMode])

  // initialShowProviders is a first-mount hint only: drop it once the panel
  // actually rendered so collapsing/reopening does not reopen provider setup
  useEffect(() => {
    if (!collapsed && providersChecked && initialShowProviders) setInitialShowProviders(false)
  }, [collapsed, providersChecked, initialShowProviders])

  const changeMode = (m: PanelMode): void => {
    setPanelMode(m)
    localStorage.setItem('duplex-panel-mode', m)
    void window.cobrowse.agentsSetMirrorSource(m === 'external' ? 'external' : 'opencode')
  }

  const changeExternalTool = (id: string): void => {
    setExternalTool(id)
    localStorage.setItem('duplex-external-tool', id)
    changeMode('external')
  }

  // Remove optimistic local messages once the same user message arrives through
  // the mirror. A queued send can echo long after 60s, so the match never
  // expires; it only requires an echo that is not older than the send.
  useEffect(() => {
    let changed = false
    const remaining = localMsgs.filter((lm) => {
      const hit = mirror.some(
        (ev) =>
          ev.kind === 'text' &&
          ev.role === 'user' &&
          (ev.text ?? '').trim() === lm.text &&
          ev.ts >= lm.ts - 2000
      )
      if (hit) changed = true
      return !hit
    })
    if (changed) setLocalMsgs(remaining)
  }, [mirror, localMsgs])

  // Report the web-content area to the main process (WebContentsView overlay).
  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const report = (): void => {
      const r = el.getBoundingClientRect()
      setContentTop(el.offsetTop)
      window.cobrowse.setContentBounds({
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height)
      })
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    window.addEventListener('resize', report)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [panelWidth, collapsed])

  useEffect(() => {
    let received = false
    const off = window.cobrowse.onCollaborationState((state) => {
      received = true
      setCollaboration(state)
    })
    void window.cobrowse.collaborationGet().then((state) => { if (!received) setCollaboration(state) })
    return off
  }, [])

  useEffect(() => {
    if (findOpen && !tabs.some((tab) => tab.id === findTabId)) closeFind()
  }, [tabs, findTabId, findOpen, closeFind])

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null
  const showStartPage = !activeTab || !activeTab.url || activeTab.url === 'about:blank'

  const startDrag = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = panelWidth
    const onMove = (ev: MouseEvent): void => {
      const w = Math.min(Math.max(startW + (startX - ev.clientX), 280), 760)
      setPanelWidth(w)
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const send = async (text: string): Promise<void> => {
    const lm: LocalMessage = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text, ts: Date.now() }
    setLocalMsgs((prev) => [...prev, lm])
    try {
      const res = await window.cobrowse.sendChat(text)
      if (!res.ok) {
        setLocalMsgs((prev) => prev.filter((m) => m.id !== lm.id))
        showToast(t('app.sendFailed'))
        return
      }
      if (res.warning) showToast(t('app.opencodeQueued'))
    } catch {
      setLocalMsgs((prev) => prev.filter((m) => m.id !== lm.id))
      showToast(t('app.sendFailedMain'))
    }
  }

  const paletteCommands: PaletteCommand[] = [
    { id: 'newTab', label: t('cmd.newTab'), hint: 'Ctrl+T', run: () => newTab() },
    {
      id: 'newIncognito',
      label: t('cmd.newIncognito'),
      hint: 'Ctrl+Shift+N',
      run: () => void window.cobrowse.tabAction({ type: 'newTabIncognito' })
    },
    {
      id: 'reopenClosed',
      label: t('cmd.reopenClosed'),
      hint: 'Ctrl+Shift+T',
      run: () => void window.cobrowse.tabAction({ type: 'reopenClosed' })
    },
    ...(activeTabId != null
      ? [
          {
            id: 'closeTab',
            label: t('cmd.closeTab'),
            hint: 'Ctrl+W',
            run: () => void window.cobrowse.tabAction({ type: 'closeTab', tabId: activeTabId })
          },
          {
            id: 'reload',
            label: t('menu.reload'),
            hint: 'Ctrl+R',
            run: () => void window.cobrowse.tabAction({ type: 'reload', tabId: activeTabId })
          }
        ]
      : []),
    {
      id: 'toggleAi',
      label: t('cmd.toggleAi'),
      hint: 'AI',
      run: () => {
        const next = !collapsed
        setCollapsed(next)
        localStorage.setItem('duplex-ai-open', String(!next))
      }
    },
    {
      id: 'annotation',
      label: t('menu.annotation'),
      hint: '✎',
      run: () => void window.cobrowse.annotationToggle()
    },
    {
      id: 'clearHistory',
      label: t('cmd.clearHistory'),
      hint: '⌫',
      run: () => void window.cobrowse.historyClear()
    },
    ...tabs.slice(0, 8).map((tab) => ({
      id: `tab-${tab.id}`,
      label: t('cmd.switchTo', { title: tab.title || tab.url || `#${tab.id}` }),
      hint: tab.url,
      run: () => void window.cobrowse.tabAction({ type: 'switchTab', tabId: tab.id })
    }))
  ]

  return (
    <div className="app">
      {permAsk && <PermissionBar request={permAsk} onAnswer={answerPermission} />}
      {siteRisk && <SiteRiskBar notice={siteRisk} onDismiss={() => setSiteRisk(null)} />}
      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        onClose={() => setPaletteOpen(false)}
      />
      {updateNotice && (
        <UpdateDialog
          version={updateNotice}
          onDismiss={(ignore) => {
            if (ignore) {
              localStorage.setItem('duplex-update-ignored', updateNotice)
              updateIgnoredRef.current = updateNotice
            } else {
              updateLaterRef.current = updateNotice
            }
            setUpdateNotice('')
          }}
          onReady={(version) => setUpdateReady(version)}
        />
      )}
      <div className="left-col">
        <TabBar
          tabs={tabs}
          activeTabId={activeTabId}
          onSwitch={(id) => void window.cobrowse.tabAction({ type: 'switchTab', tabId: id })}
          onClose={(id) => void window.cobrowse.tabAction({ type: 'closeTab', tabId: id })}
          onNew={newTab}
          onNewIncognito={() => void window.cobrowse.tabAction({ type: 'newTabIncognito' })}
        />
        <Toolbar
          active={activeTab}
          onAction={(a, url, tabId) => {
            if (a === 'navigate' && url) navigate(url, tabId)
            else if (a === 'home') {
              setLibrary(null)
              navigate('about:blank', tabId)
            }
            else void window.cobrowse.tabAction({ type: a, url, tabId: activeTabId ?? undefined })
          }}
          onStopKeysChanged={(keys) => {
            setStopKeys(keys)
            void window.cobrowse.emergencyKeysGet().then(s => setSystemStopKeys(s.systemKeys)).catch(() => undefined)
          }}
          bookmarked={browserData.bookmarks.some((b) => b.url === activeTab?.url)}
          onToggleAI={toggleAI}
          aiOpen={!collapsed}
          aiWorking={collaboration.tabs.some(tab => tab.tabId === activeTabId && tab.owner !== null)}
          onChromeOverlayChange={setChromeOverlay}
          annotationActive={annotationActive}
          onToggleAnnotation={() => void window.cobrowse.annotationToggle()}
          bookmarks={browserData.bookmarks}
          history={browserData.history}
          onOpenHistory={() => setLibrary('history')}
        />
        {(aiPaused || hasPendingRevision || systemStopKeys?.length === 0 || (collapsed && confirms.some((c) => c.state === 'pending')) || collaboration.tabs.some((tab) => tab.paused)) && (
          <div className="collaboration-bar" role="status">
            {(aiPaused || hasPendingRevision) && <span>{t(aiPaused ? 'app.aiPausedBanner' : 'app.taskRevisionWaiting')} <button onClick={() => window.cobrowse.resumeAi()}>{t('app.resumeAi')}</button></span>}
            {systemStopKeys?.length === 0 && <span>{t('app.noSystemStopKey')}</span>}
            {collapsed && confirms.some((c) => c.state === 'pending') && <button onClick={() => { setCollapsed(false); localStorage.setItem('duplex-ai-open', 'true') }}>{t('app.viewPending')}</button>}
            {collaboration.tabs
              .filter((tab) => tab.paused)
              // 当前标签排最前：用户最关心的是"我现在这页谁在开"
              .sort((a, b) => Number(b.tabId === activeTabId) - Number(a.tabId === activeTabId))
              .map((state) => (
                <span key={state.tabId} style={state.tabId === activeTabId ? { fontWeight: 600 } : undefined}>
                  {state.tabId === activeTabId ? '› ' : ''}
                  {t('app.taskTab', { id: state.tabId })} ·{' '}
                  {t('app.humanTakeover')}{state.reason ? ` (${state.reason})` : ''}
                  {!aiPaused && <button
                    onClick={() => {
                      void window.cobrowse.collaborationResume(state.tabId).then((r) => {
                        if (!r.ok) showToast(r.error || t('app.resumeFailed'))
                      })
                    }}
                  >
                    {t('app.resumeTabAi')}
                  </button>}
                </span>
              ))}
          </div>
        )}
        {findOpen && (
          <div className="findbar findbar-flow">
            <input
              autoFocus
              placeholder={t('app.findPlaceholder')}
              value={findText}
              onChange={(e) => {
                setFindText(e.target.value)
                if (findTabId != null) void window.cobrowse.tabAction({ type: 'find', url: e.target.value, tabId: findTabId })
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (e.shiftKey) findPrev()
                  else findNext()
                }
              }}
            />
            <span className="find-count">
              {findResult ? `${findResult.activeMatch}/${findResult.matches}` : ''}
            </span>
            {findTabId !== activeTabId && <button onClick={() => void window.cobrowse.tabAction({ type: 'switchTab', tabId: findTabId ?? undefined })}>{t('app.findTab', { id: findTabId ?? 0 })}</button>}
            <button type="button" title={t('app.prev')} onClick={findPrev}>↑</button>
            <button type="button" title={t('app.next')} onClick={findNext}>↓</button>
            <button type="button" onClick={closeFind}>{t('common.close')}</button>
          </div>
        )}
        <div className="content" ref={contentRef}>
          {activeTab?.settingsSection && <SettingsPanel
            section={activeTab.settingsSection}
            onSection={section => void window.cobrowse.tabAction({ type: 'settingsSection', url: section, tabId: activeTab.id })}
          />}
          {showStartPage && (
            <StartPage
              onNavigate={navigate}
              bookmarks={browserData.bookmarks}
              history={browserData.history}
              onRemoveBookmark={(url) => {
                void window.cobrowse.bookmarkRemove(url).then(() => window.cobrowse.browserData()).then(setBrowserData)
              }}
              onRemoveHistory={(url, visitedAt) => {
                void window.cobrowse.historyRemove(url, visitedAt).then(() => window.cobrowse.browserData()).then(setBrowserData)
              }}
            />
          )}
        </div>
        {library && <div className="library-overlay" style={{ top: contentTop }}><BrowserPanel
          section={library} data={browserData} downloads={downloads} onClose={() => setLibrary(null)}
          onNavigate={(url) => { setLibrary(null); navigate(url) }}
          onRefresh={() => { void window.cobrowse.browserData().then(setBrowserData) }}
          onRemoveHistory={(url, visitedAt) => { void window.cobrowse.historyRemove(url, visitedAt).then(() => window.cobrowse.browserData()).then(setBrowserData) }}
          onClearHistory={() => { void window.cobrowse.historyClear().then(() => window.cobrowse.browserData()).then(setBrowserData) }}
          onCancelDownload={(id) => { void window.cobrowse.downloadsCancel(id) }}
          onClearDownloads={() => { void window.cobrowse.downloadsClear().then(() => window.cobrowse.downloadsList()).then((rows) => applyDownloads(rows, true)) }}
          onOpenDownload={(id) => { void window.cobrowse.downloadsOpen(id).then((r) => { if (!r.ok) showToast(r.error || t('app.openFailed')) }) }}
          onResumeDownload={(id) => { void window.cobrowse.downloadsResume(id).then((r) => { if (!r.ok) showToast(r.error || t('dl.resumeFailed')) }) }}
          onRevealDownload={(id) => { void window.cobrowse.downloadsReveal(id).then((r) => { if (!r.ok) showToast(r.error || t('app.revealFailed')) }) }}
        /></div>}
      </div>

      {collapsed ? (
        <button className="panel-expand" title={t('app.expandPanel')} onClick={() => { setCollapsed(false); localStorage.setItem('duplex-ai-open', 'true') }}>
          AI
        </button>
      ) : (
        <>
          <div className="panel-divider" onMouseDown={startDrag} />
          {providersChecked && (
            <SidePanel
              width={panelWidth}
              tabs={tabs}
              events={mirror}
              localMsgs={localMsgs}
              onSend={(t) => void send(t)}
              onCollapse={() => { setCollapsed(true); localStorage.setItem('duplex-ai-open', 'false') }}
              mode={panelMode}
              onModeChange={changeMode}
              agentEvents={agentEvents}
              externalTool={externalTool}
              onExternalToolChange={changeExternalTool}
              confirms={confirms}
              permissionKeys={shortcuts}
              aiPaused={aiPaused}
              onConfirmRespond={respondConfirm}
              initialShowProviders={initialShowProviders}
              parallel={parallel}
              selectionAsk={selectionAsk}
              onAgentSessionDeleted={() => setAgentEvents([])}
            />
          )}
        </>
      )}

      {devToolsToolbar && <DevToolsSplitter key={`${devToolsToolbar.id}:${devToolsToolbar.dock}`} {...devToolsToolbar} />}

      {devToolsToolbar && (
        <div className="devtools-dock-toolbar" role="group" aria-label={t('menu.devtools')}
          style={{ left: devToolsToolbar.bounds.x, top: devToolsToolbar.bounds.y,
            width: devToolsToolbar.bounds.width, height: devToolsToolbar.bounds.height }}>
          <span>{t('menu.devtools')}</span>
          {(['right', 'bottom'] as const).map(dock => (
            <button key={dock} type="button" data-dock={dock} aria-pressed={devToolsToolbar.dock === dock}
              onClick={() => void window.cobrowse.devToolsToolbarAction(devToolsToolbar.id, dock)}>
              {t(dock === 'right' ? 'menu.devtoolsRight' : 'menu.devtoolsBottom')}
            </button>
          ))}
          <button type="button" data-dock="close" title={t('menu.devtoolsClose')}
            aria-label={t('menu.devtoolsClose')}
            onClick={() => void window.cobrowse.devToolsToolbarAction(devToolsToolbar.id, 'close')}>×</button>
        </div>
      )}

      {(stopToast || toast || loadError) && (
        <div className="toast-stack">
          {stopToast && <div className="stop-toast">{stopToast}</div>}
          {toast && <div className={`stop-toast${toastLeaving ? ' leaving' : ''}`}>{toast}</div>}
          {updateReady && !updateDismissed && !updateNotice && (
            <div className="update-toast" role="status">
              <span>{t('app.updateReady', { version: updateReady })}</span>
              <button
                type="button"
                className="update-toast__go"
                onClick={() => void window.cobrowse.updateInstall()}
              >
                {t('app.updateRestart')}
              </button>
              <button
                type="button"
                className="update-toast__close"
                aria-label={t('common.close')}
                onClick={() => setUpdateDismissed(true)}
              >
                ×
              </button>
            </div>
          )}
          {loadError && (
            <div className="stop-toast" style={{ pointerEvents: 'auto' }}>
              {t('app.loadError', { desc: loadError.desc, url: loadError.url })}
              <button
                style={{ pointerEvents: 'auto', marginLeft: 8, cursor: 'pointer' }}
                onClick={() => {
                  setLoadError(null)
                  void window.cobrowse.tabAction({ type: 'reload', tabId: loadError.tabId })
                }}
              >
                {t('app.retry')}
              </button>
            </div>
          )}
        </div>
      )}

      {confirms.some((c) => c.state === 'pending') && (
        <div className="sr-only" aria-live="polite">
          {t('app.aiPermissionWaiting')}
        </div>
      )}
    </div>
  )
}
