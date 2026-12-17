import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type {
  MirrorAnnotationEvent,
  MirrorEvent,
  MirrorSessionInfoEvent,
  AgentTask,
  TabInfo
} from '../../../shared/protocol'
import type { LocalMessage } from '../App'
import { ToolCard } from './ToolCard'
import { WorkspaceTray } from './WorkspaceTray'
import { PermissionCard, type PermissionRequest } from './PermissionCard'
import { MarkdownProse } from './Markdown'
import { ModelAccessPanel } from './ModelAccessPanel'
import { ExternalToolPanel, type AgentToolInfo } from './ExternalToolPanel'
import { useI18n } from '../i18n'
import { mirrorKey } from '../../../shared/mirror-key'
import { PanelWorkspace } from './PanelWorkspace'
import { externalBrowserPermissionProfile } from '../../../shared/codex-browser-permissions'
import type { TranscriptEvent } from '../../../shared/transcript-export'
import type { I18nKey } from '../../../shared/i18n'

type TFn = (key: I18nKey, vars?: Record<string, string | number>) => string

export type PanelMode = 'opencode' | 'agent' | 'external'

const DRAFT_KEYS: Record<PanelMode, string> = {
  agent: 'duplex-draft-agent',
  opencode: 'duplex-draft-opencode',
  external: 'duplex-draft-external'
}

function loadDraft(mode: PanelMode): string {
  try {
    return localStorage.getItem(DRAFT_KEYS[mode]) ?? ''
  } catch {
    return ''
  }
}

function saveDraft(mode: PanelMode, value: string): void {
  try {
    if (value) localStorage.setItem(DRAFT_KEYS[mode], value)
    else localStorage.removeItem(DRAFT_KEYS[mode])
  } catch {
    /* storage may be unavailable */
  }
}

interface Props {
  width: number
  tabs: TabInfo[]
  events: MirrorEvent[]
  localMsgs: LocalMessage[]
  onSend: (text: string) => void
  onCollapse: () => void
  mode: PanelMode
  onModeChange: (m: PanelMode) => void
  agentEvents: MirrorEvent[]
  externalTool: string
  onExternalToolChange: (id: string) => void
  confirms: PermissionRequest[]
  permissionKeys: Record<string, string>
  aiPaused: boolean
  onConfirmRespond: (id: number, ok: boolean, roundRead?: boolean) => void
  onAgentSessionDeleted?: () => void
  initialShowProviders?: boolean
  /** 并行内置会话：运行中的会话 id 与各自的工具调用次数。 */
  parallel?: { running: string[]; counts: Record<string, number> }
  /** 一键启动两个并行会话的演示（验收用）。 */
  /** 划词即问：主进程推来的选中文字（ts 用于去重，同一段只填一次）。 */
  selectionAsk?: { text: string; url?: string; ts: number } | null
}

function timeAgo(t: TFn, ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const m = Math.floor(diff / 60000)
  if (m < 1) return t('time.justNow')
  if (m < 60) return t('time.minutesAgo', { n: m })
  const h = Math.floor(m / 60)
  if (h < 24) return t('time.hoursAgo', { n: h })
  return t('time.daysAgo', { n: Math.floor(h / 24) })
}

function AnnotationNotice({ ev }: { ev: MirrorAnnotationEvent }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="annot-card">
      <div className="annot-head" onClick={() => setOpen((v) => !v)}>
        <span className="annot-icon">✎</span>
        <span className="annot-summary">{ev.summary}</span>
        <span className="annot-toggle">{open ? '▾' : '▸'}</span>
      </div>
      {ev.question && <div className="annot-question">「{ev.question}」</div>}
      {open && <pre className="annot-full">{ev.text}</pre>}
    </div>
  )
}

function MirrorItem({ ev, pendingToolId }: { ev: MirrorEvent; pendingToolId?: number | null }): React.JSX.Element | null {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [reportError, setReportError] = useState(false)
  const [submissionReviewError, setSubmissionReviewError] = useState(false)

  if (ev.kind === 'annotation') {
    return <AnnotationNotice ev={ev} />
  }

  if (ev.kind === 'task-report') {
    const unverified = ev.checks.filter(check => check.result !== 'field-verified').length
    const pendingSubmissionId = ev.pendingSubmissionId
    return (
      <article className="agent-task-report" data-report-id={ev.partID}>
        <details>
          <summary>{t('panel.taskReport')} · {t(`panel.reportState.${ev.state}`)}
            {unverified > 0 && ` · ${t('panel.reportUnverifiedCount', { n: unverified })}`}
          </summary>
          {ev.observations > 0 && <p>{t('panel.reportObservations', { n: ev.observations })}</p>}
          {ev.tabs?.length > 0 && <p>{t('panel.reportTabs', { tabs: ev.tabs.join(', ') })}</p>}
          {ev.checks.length > 0 && <ul>
            {ev.checks.map((check, index) => <li key={`${index}:${check.tool}`}>
              {check.tool}{check.tabId == null ? '' : ` · ${t('app.taskTab', { id: check.tabId })}`} · {t(`panel.reportCheck.${check.result}`)}
            </li>)}
          </ul>}
          {ev.omitted > 0 && <p>{t('panel.reportOmitted', { n: ev.omitted })}</p>}
        </details>
        {pendingSubmissionId && <div>
          <p>{t('panel.pendingSubmission')}</p>
          <button type="button" className="send-btn" data-action="verify-submission" onClick={() => {
            setSubmissionReviewError(false)
            void window.cobrowse.agentVerifySubmission(ev.partID, pendingSubmissionId)
              .then(ok => setSubmissionReviewError(!ok)).catch(() => setSubmissionReviewError(true))
          }}>{t('panel.verifySubmission')}</button>
          {submissionReviewError && <small role="alert">{t('panel.submissionReviewFailed')}</small>}
        </div>}
        {ev.submissionReviewed && <small>{t('panel.submissionReviewed')}</small>}
        {ev.state === 'proposed' && <button type="button" className="send-btn" data-action="confirm-task-done" onClick={() => {
          setReportError(false)
          void window.cobrowse.agentConfirmReport(ev.partID).then(ok => setReportError(!ok)).catch(() => setReportError(true))
        }}>{t('panel.confirmTaskDone')}</button>}
        {reportError && <small role="alert">{t('panel.confirmTaskFailed')}</small>}
      </article>
    )
  }
  if (ev.kind === 'text') {
    const isUser = ev.role === 'user'
    return (
      <div className={`msg ${isUser ? 'user' : 'assistant'}`}>
        {isUser ? <div className="msg-body">{ev.text}</div> : <MarkdownProse text={ev.text} />}
      </div>
    )
  }
  if (ev.kind === 'reasoning') {
    return (
      <details className="reasoning">
        <summary>{t('panel.thinking')}</summary>
        <pre>{ev.text}</pre>
      </details>
    )
  }
  if (ev.kind === 'tool') {
    return (
      <ToolCard
        ev={ev}
        open={open}
        onToggle={() => setOpen((v) => !v)}
        waiting={pendingToolId != null && ev.id === pendingToolId && ev.status === 'running'}
      />
    )
  }
  if (ev.kind === 'session') {
    if (ev.status === 'error') {
      return <div className="session-line err">{t('panel.sessionError', { err: ev.error ?? t('panel.unknownError') })}</div>
    }
    return <div className="session-line">{t('panel.roundEnd')}</div>
  }
  return null
}

/**
 * 流式快照每来一次都会生成**新的** `ev.id`，而 `partID` 才是"同一条消息"的
 * 稳定身份。用 id 当 key 会让 React 每次卸载重建这个组件——展开的工具卡自动
 * 收起、思考块闪断、整段 Markdown 重新解析（issue #4）。
 *
 * 实现已抽到 `src/shared/mirror-key.ts`，并由 `tests/mirror-key.test.ts` 钉住，
 * 防止后续改动又退回 `ev.id`。
 */

/**
 * 未变化的条目 `ev` 引用保持不变（`mergeMirror` 只替换命中的那一条），
 * 所以 memo 能真正跳过它们的重新渲染（含 Markdown 重解析）。
 */
const MirrorItemRow = memo(MirrorItem)

export function SidePanel({
  width,
  tabs,
  events,
  localMsgs,
  onSend,
  onCollapse,
  mode,
  onModeChange,
  agentEvents,
  externalTool,
  onExternalToolChange,
  confirms,
  permissionKeys,
  aiPaused,
  onConfirmRespond,
  onAgentSessionDeleted,
  initialShowProviders,
  parallel,
  selectionAsk
}: Props): React.JSX.Element {
  const { t } = useI18n()
  const [draft, setDraft] = useState(() => loadDraft(mode))
  const draftRef = useRef(draft)
  const draftModeRef = useRef(mode)
  const [autoScroll, setAutoScroll] = useState(true)
  const [sessionMenu, setSessionMenu] = useState(false)
  /** 合并后的「模型与授权」面板（原来的模型配置 / 站点授权 / 技能三合一）。 */
  const [showModelAccess, setShowModelAccess] = useState(initialShowProviders ?? false)
  /** 头部模型下拉的数据源：切换模型是高频动作，不展开面板。 */
  const [providers, setProviders] = useState<Array<{ id: string; name?: string; model: string }>>([])
  const [activeProviderId, setActiveProviderId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [tools, setTools] = useState<AgentToolInfo[]>([])
  const [externalErr, setExternalErr] = useState('')
  const [externalPending, setExternalPending] = useState(false)
  const [externalOpened, setExternalOpened] = useState<{ id: string; title: string; interrupted?: boolean } | null>(null)
  const [creatingSession, setCreatingSession] = useState(false)
  const [runningTools, setRunningTools] = useState<string[]>([])
  const [stopping, setStopping] = useState(false)
  const [pendingTool, setPendingTool] = useState('')
  const runningTool = runningTools[0] || (externalPending ? pendingTool : '')
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addDir, setAddDir] = useState('')
  const [addCmd, setAddCmd] = useState('')
  const [addCwd, setAddCwd] = useState('')
  const [addErr, setAddErr] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  const [dismissedAgentSessionErrTs, setDismissedAgentSessionErrTs] = useState<number | null>(null)
  const [tasks, setTasks] = useState<AgentTask[]>([])
  const [revisionTarget, setRevisionTarget] = useState('')
  const [revisionReplies, setRevisionReplies] = useState<Record<string, string>>({})
  const [revisionSending, setRevisionSending] = useState(false)
  const taskKey = (task: AgentTask): string => `${task.backgroundSessionId ?? 'main'}:${task.id}`
  const revisionTasks = tasks.filter(task => aiPaused || task.revisionStatus ||
    (task.handoff && taskKey(task) === revisionTarget))
  const revisionTask = revisionTasks.find(task => taskKey(task) === revisionTarget) ?? revisionTasks[0]
  const composerRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let current = true
    const unsubscribe = window.cobrowse.onAgentTasks((tasks) => {
      current = false
      setTasks(tasks)
    })
    void window.cobrowse.agentTasks().then((tasks) => { if (current) setTasks(tasks) })
    return () => { current = false; unsubscribe() }
  }, [])

  // 划词即问：把选中的文字以引用块的形式追加到草稿开头，光标留在输入框，
  // 让用户补一句自己的问题再发送（不替他做决定）。
  const lastSelectionTs = useRef(0)
  useEffect(() => {
    if (!selectionAsk || !selectionAsk.text) return
    if (selectionAsk.ts === lastSelectionTs.current) return
    lastSelectionTs.current = selectionAsk.ts
    const quoted = selectionAsk.text
      .split(/\n+/)
      .map((line) => `> ${line}`)
      .join('\n')
    const current = draftRef.current
    const next = current.trim() ? `${quoted}\n\n${current}` : `${quoted}\n\n`
    updateDraft(next)
    composerRef.current?.focus()
  }, [selectionAsk])
  const agentDelTimerRef = useRef<number | null>(null)

  const updateDraft = (value: string): void => {
    draftRef.current = value
    setDraft(value)
    saveDraft(mode, value)
  }

  const clearDraftIfUnchanged = (sent: string): void => {
    if (draftModeRef.current !== mode) return
    if (draftRef.current.trim() !== sent) return
    updateDraft('')
  }

  // Drafts are per-mode and persist across panel collapse; switching the mode
  // saves the current draft and restores the target mode's own draft.
  useEffect(() => {
    if (draftModeRef.current === mode) return
    saveDraft(draftModeRef.current, draftRef.current)
    draftModeRef.current = mode
    draftRef.current = loadDraft(mode)
    setDraft(draftRef.current)
  }, [mode])

  useEffect(() => {
    return () => {
      if (agentDelTimerRef.current != null) window.clearTimeout(agentDelTimerRef.current)
    }
  }, [])

  const refreshTools = async (): Promise<void> => {
    try {
      const list = (await window.cobrowse.agentsList()) as AgentToolInfo[]
      setTools(Array.isArray(list) ? list : [])
      // if the selected external tool disappeared, fall back to opencode
      if (
        mode === 'external' &&
        externalTool &&
        Array.isArray(list) &&
        !list.some((t) => t.id === externalTool)
      ) {
        onModeChange('opencode')
      }
    } catch {
      /* ignore */
    }
  }

  const addToolFlow = (): void => {
    setAddName('')
    setAddDir('')
    setAddCmd('')
    setAddCwd('')
    setAddErr('')
    setAddOpen(true)
  }

  const submitAddTool = async (): Promise<void> => {
    if (addBusy) return
    const name = addName.trim()
    const dir = addDir.trim()
    if (!name || !dir) return
    setAddBusy(true)
    setAddErr('')
    const r = await window.cobrowse.agentsAdd(
      name,
      dir,
      addCmd.trim() || undefined,
      addCwd.trim() || undefined
    )
    setAddBusy(false)
    if (!r.ok) {
      setAddErr(r.error ?? t('panel.addFailed'))
      return
    }
    setAddOpen(false)
    await refreshTools()
    if (r.id) onExternalToolChange(r.id)
  }

  const onAddInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Enter') return
    if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return
    e.preventDefault()
    void submitAddTool()
  }

  useEffect(() => {
    void refreshTools()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Composer grows with its content (1–2 rows up to ~8 rows) without jumping.
  useEffect(() => {
    const el = composerRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxHeight = 164
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [draft])

  useEffect(() => {
    let current = true
    const off = window.cobrowse.onAgentsChildren((_count, tools) => { current = false; setRunningTools(tools) })
    void window.cobrowse.agentsChildren().then(tools => { if (current) setRunningTools(tools) })
    return () => { current = false; off() }
  }, [])
  const [agentReady, setAgentReady] = useState(false)
  const [agentError, setAgentError] = useState('')
  const [agentSessionMenu, setAgentSessionMenu] = useState(false)
  const [agentSessions, setAgentSessions] = useState<
    Array<{ id: string; title: string; updatedAt: number; current: boolean }>
  >([])
  const [confirmAgentDel, setConfirmAgentDel] = useState<{
    id: string
    stage: number
  } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Esc closes the session pickers and the add-tool dialog.
  useEffect(() => {
    if (!sessionMenu && !agentSessionMenu && !addOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (addOpen) {
        setAddOpen(false)
        return
      }
      setSessionMenu(false)
      setAgentSessionMenu(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sessionMenu, agentSessionMenu, addOpen])

  const isAgent = mode === 'agent'

  const refreshAgentReady = useCallback((): void => {
    void window.cobrowse.agentProviders().then((s) => {
      setAgentReady(s.providers.length > 0)
      setProviders(
        (s.providers as Array<{ id: string; name?: string; model: string }>).map((p) => ({
          id: p.id,
          name: p.name,
          model: p.model
        }))
      )
      setActiveProviderId(s.activeId ?? s.providers[0]?.id ?? null)
    })
  }, [])

  useEffect(() => {
    window.addEventListener('duplex:providers-changed', refreshAgentReady)
    return () => window.removeEventListener('duplex:providers-changed', refreshAgentReady)
  }, [refreshAgentReady])

  /** 头部下拉切换模型：走与面板里同一套 IPC（会持久化 activeProviderId）。 */
  const switchProvider = async (id: string): Promise<void> => {
    if (!id || id === activeProviderId) return
    const result = await window.cobrowse.agentProviderActivate(id)
    if (result?.ok) setActiveProviderId(id)
    refreshAgentReady()
  }

  const toggleAgentSessions = (): void => {
    const next = !agentSessionMenu
    setAgentSessionMenu(next)
    // 头部下拉互斥：开一个就关掉其它，避免面板堆叠
    if (next) {
      setSessionMenu(false)
      setShowModelAccess(false)
    }
    if (next) void window.cobrowse.agentSessions().then(setAgentSessions)
  }

  const armAgentDelReset = (id: string): void => {
    if (agentDelTimerRef.current != null) window.clearTimeout(agentDelTimerRef.current)
    agentDelTimerRef.current = window.setTimeout(
      () => setConfirmAgentDel((c) => (c && c.id === id ? null : c)),
      4000
    )
  }

  const switchAgentSession = (id: string): void => {
    setAgentError('')
    void window.cobrowse.agentSwitchSession(id).then((r) => {
      if (!r.ok) {
        if (r.error) setAgentError(r.error)
        return
      }
      setAgentSessionMenu(false)
    })
  }

  const deleteAgentSession = (id: string): void => {
    if (!confirmAgentDel || confirmAgentDel.id !== id) {
      setConfirmAgentDel({ id, stage: 1 })
      armAgentDelReset(id)
      return
    }
    if (confirmAgentDel.stage === 1) {
      setConfirmAgentDel({ id, stage: 2 })
      armAgentDelReset(id)
      return
    }
    if (agentDelTimerRef.current != null) {
      window.clearTimeout(agentDelTimerRef.current)
      agentDelTimerRef.current = null
    }
    setConfirmAgentDel(null)
    const wasCurrent = agentSessions.find((s) => s.id === id)?.current === true
    void window.cobrowse.agentDeleteSession(id).then((r) => {
      if (!r.ok) {
        if (r.error) setAgentError(r.error)
        return
      }
      void window.cobrowse.agentSessions().then(setAgentSessions)
      // only reset the visible transcript when the CURRENT session was deleted
      if (wasCurrent) onAgentSessionDeleted?.()
    })
  }

  const newAgentSession = (): void => {
    setAgentError('')
    void window.cobrowse.agentNewSession().then((r) => {
      if (!r.ok) {
        if (r.error) setAgentError(r.error)
        return
      }
      setAgentSessionMenu(false)
    })
  }

  useEffect(() => {
    if (isAgent) refreshAgentReady()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAgent])

  const displayEvents = isAgent ? agentEvents : events

  /** 把当前会话映射成导出事件并写成 Markdown（文件名与落盘都在主进程）。 */
  const exportTranscript = async (): Promise<void> => {
    const mapped: TranscriptEvent[] = []
    let startedAt = 0
    const externalSession = mode === 'external' && externalOpened
      ? { toolId: externalTool, id: externalOpened.id } : undefined
    for (const raw of externalSession ? [] : displayEvents) {
      const ev = raw as unknown as Record<string, unknown>
      const ts = typeof ev.ts === 'number' ? ev.ts : 0
      if (!startedAt && ts) startedAt = ts
      if (ev.kind === 'text') {
        mapped.push({
          kind: 'text',
          role: ev.role === 'user' ? 'user' : 'assistant',
          ...(typeof ev.partID === 'string' ? { partID: ev.partID } : {}),
          text: typeof ev.text === 'string' ? ev.text : '',
          ...(ts ? { at: ts } : {})
        })
      } else if (ev.kind === 'tool') {
        mapped.push({
          kind: 'tool',
          tool: typeof ev.tool === 'string' ? ev.tool : 'tool',
          ...(typeof ev.status === 'string' ? { status: ev.status } : {}),
          ...(ev.input !== undefined ? { args: ev.input } : {}),
          ...(typeof ev.output === 'string'
            ? { result: ev.output }
            : typeof ev.error === 'string'
              ? { result: ev.error }
              : {}),
          ...(ts ? { at: ts } : {})
        })
      } else if (ev.kind === 'session') {
        mapped.push({
          kind: 'session',
          ...(typeof ev.status === 'string' ? { status: ev.status } : {}),
          ...(ts ? { at: ts } : {})
        })
      }
    }
    const result = await window.cobrowse.transcriptExport({
      events: mapped,
      externalSession,
      model: isAgent ? providers.find(provider => provider.id === activeProviderId)?.model : undefined,
      ...(startedAt ? { startedAt } : {})
    })
    setNotice(
      result.ok && result.file
        ? t('panel.exported', { path: result.file })
        : t('panel.exportFailed', { err: result.error ?? '?' })
    )
  }

  useEffect(() => {
    if (autoScroll && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [displayEvents, localMsgs, autoScroll])

  const onScroll = (): void => {
    const el = listRef.current
    if (!el) return
    setAutoScroll(el.scrollHeight - el.scrollTop - el.clientHeight < 60)
  }

  const extToolInfo = mode === 'external' ? tools.find((t) => t.id === externalTool) : undefined
  const extKind = extToolInfo?.kind
  const externalCanStart =
    !!extToolInfo?.available &&
    (extKind === 'codex' ||
      extKind === 'claude' ||
      extKind === 'gemini' ||
      extKind === 'qwen' ||
      extKind === 'deepseek-harness' ||
      (extKind === 'custom' && !!extToolInfo?.command))
  /** Codex / Claude Code sessions can be continued from the panel. */
  const extCanReply = extKind === 'codex' || extKind === 'claude' || extKind === 'deepseek-harness'
  const extReplyReady = extCanReply && !!externalOpened

  const interrupted = mode === 'external' && extReplyReady && externalOpened?.interrupted
  const send = (resume = false): void => {
    const text = draft.trim()
    if (!text && !resume) return
    if (mode === 'external') {
      if (externalPending || runningTools.length || aiPaused || (!extReplyReady && !externalCanStart)) return
      if (resume && !interrupted) return
      setPendingTool(externalTool)
      setExternalErr('')
      setExternalPending(true)
      const request = extReplyReady
        ? window.cobrowse.agentsSessionSend(externalTool, text, externalOpened?.id, resume)
        : window.cobrowse.agentsStartSession(externalTool, text)
      void request.then(r => {
        if (!r.ok) setExternalErr(r.error ?? t('panel.sendFailed'))
        else clearDraftIfUnchanged(text)
      }).catch(() => setExternalErr(t('panel.sendFailed'))).finally(() => setExternalPending(false))
      return
    }
    if (isAgent) {
      setAgentError('')
      if (aiPaused || revisionTask) {
        if (!revisionTask || revisionSending) return
        setRevisionSending(true)
        void window.cobrowse.agentSend(text, { revisionTask }).then((result) => {
          if (result.ok) {
            setRevisionReplies(replies => ({ ...replies, [taskKey(revisionTask)]: result.reply ?? '' }))
            clearDraftIfUnchanged(text)
          } else {
            setAgentError(result.error ?? t('panel.sendFailed'))
          }
        }).catch(() => setAgentError(t('panel.sendFailed'))).finally(() => setRevisionSending(false))
        return
      }
      void window.cobrowse.agentSend(text).then((res) => {
        if (res.ok) {
          clearDraftIfUnchanged(text)
          return
        }
        if (res.error) setAgentError(res.error)
      })
      return
    }
    updateDraft('')
    onSend(text)
  }

  useEffect(() => {
    window.cobrowse.setChromeOverlay('panel-add-tool', addOpen)
    return () => window.cobrowse.setChromeOverlay('panel-add-tool', false)
  }, [addOpen])

  // ------- opencode-mode derived state -------
  // Busy = the most recent state-defining event (tool status or session
  // status). Later events override older stuck states — e.g. a tool whose
  // "completed" event was dropped while the panel was mirroring an external
  // tool would otherwise keep this permanently "working".
  let busy = false
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.kind === 'tool') {
      busy = e.status === 'running' || e.status === 'pending'
      break
    }
    if (e.kind === 'session') {
      busy = e.status === 'busy'
      break
    }
  }
  const lastTs = events.length ? events[events.length - 1].ts : 0
  const connected = Date.now() - lastTs < 120_000

  const annotationTexts = new Set(
    displayEvents
      .filter((e): e is MirrorAnnotationEvent => e.kind === 'annotation')
      .map((e) => e.text)
  )
  const visibleEvents = events.filter(
    (e) =>
      e.kind !== 'session-info' &&
      !(e.kind === 'text' && e.role === 'user' && annotationTexts.has(e.text))
  )

  let sessionInfo: MirrorSessionInfoEvent | undefined
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.kind === 'session-info') {
      sessionInfo = e
      break
    }
  }

  // once the newly created session shows up, clear the "creating" state
  useEffect(() => {
    if (creatingSession && sessionInfo?.activeSessionID) setCreatingSession(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creatingSession, sessionInfo?.activeSessionID])

  const toggleSessionMenu = (): void => {
    const next = !sessionMenu
    setSessionMenu(next)
    if (next) {
      setAgentSessionMenu(false)
      setShowModelAccess(false)
    }
    if (next) void window.cobrowse.sessionCommand({ action: 'list' })
  }

  const toggleModelAccess = (): void => {
    const next = !showModelAccess
    setShowModelAccess(next)
    if (next) {
      setSessionMenu(false)
      setAgentSessionMenu(false)
    }
  }

  const pickSession = (id: string | null, title?: string): void => {
    void window.cobrowse.sessionCommand({ action: 'select', sessionID: id, title })
    setSessionMenu(false)
  }

  const createSession = (): void => {
    if (creatingSession) return
    setCreatingSession(true)
    setSessionMenu(false)
    void window.cobrowse.sessionCommand({ action: 'create' })
    // safety net: never leave the pending state stuck
    window.setTimeout(() => setCreatingSession(false), 8000)
  }

  // ------- agent-mode derived state -------
  let agentSessionState: 'idle' | 'busy' = 'idle'
  let agentSessionError = ''
  let agentSessionErrorTs = 0
  for (let i = agentEvents.length - 1; i >= 0; i--) {
    const e = agentEvents[i]
    if (e.kind === 'session') {
      agentSessionState = e.status === 'busy' ? 'busy' : 'idle'
      if (e.status === 'error') {
        agentSessionError = e.error ?? ''
        agentSessionErrorTs = e.ts
      }
      break
    }
  }
  const sessionErrVisible =
    !!agentSessionError && agentSessionErrorTs !== dismissedAgentSessionErrTs
  const agentErrText = agentError || (sessionErrVisible ? agentSessionError : '')
  const agentConfigured = agentReady
  const agentVisible = agentEvents.filter(
    (e) =>
      e.kind !== 'session' &&
      !(e.kind === 'text' && e.role === 'user' && annotationTexts.has(e.text))
  )
  // While a permission request is pending, only the most recent running tool
  // card with the same tool name shows "waiting for your permission"; when the
  // same tool runs concurrently the older cards keep their own state.
  const pendingConfirmTool = confirms.find((c) => c.state === 'pending')?.tool
  /** 已处理的确认（允许/拒绝/超时）：收进折叠汇总，不再一条条占着对话区。 */
  const pendingConfirms = confirms.filter(c => c.state === 'pending')
  const resolvedConfirms = confirms.filter((c) => c.state !== 'pending')
  let pendingToolId: number | null = null
  if (pendingConfirmTool) {
    for (let i = displayEvents.length - 1; i >= 0; i--) {
      const e = displayEvents[i]
      if (e.kind === 'tool' && e.tool === pendingConfirmTool && e.status === 'running') {
        pendingToolId = e.id
        break
      }
    }
  }

  const activeTask = tasks.find(task => task.running && !task.backgroundSessionId)
  const stopExternal = async (): Promise<void> => {
    setStopping(true)
    try {
      if (!runningTool) return
      const result = await window.cobrowse.agentsStop(runningTool)
      if (!result.ok) setExternalErr(t('panel.stopFailed'))
    } catch (e) { setExternalErr((e as Error).message) }
    finally { setStopping(false) }
  }
  const selectedTool = mode === 'external' ? tools.find(tool => tool.id === externalTool) : undefined
  const permissionProfile = isAgent ? 'builtin' : externalBrowserPermissionProfile(selectedTool?.kind)

  return (
    <div className="panel" style={{ width }}>
      <div className="mode-bar">
        <button
          className={mode === 'agent' ? 'on' : ''}
          onClick={() => onModeChange('agent')}
          title={t('panel.builtinTitle')}
        >
          {t('panel.builtin')}
          {agentSessionState === 'busy' && mode !== 'agent' && (
            <span
              className="dot busy"
              style={{ display: 'inline-block', marginLeft: 5, verticalAlign: 'middle' }}
            />
          )}
        </button>
        <select
          className="tool-select"
          title={t('panel.switchTool')}
          onMouseDown={() => void refreshTools()}
          value={mode === 'agent' ? '__placeholder__' : mode === 'external' ? externalTool : 'opencode'}
          onChange={(e) => {
            const v = e.target.value
            if (v === '__placeholder__') return
            if (v === '__add__') {
              addToolFlow()
              return
            }
            if (v === 'opencode') {
              onModeChange('opencode')
              return
            }
            onExternalToolChange(v)
          }}
        >
          <option value="__placeholder__" disabled>
            {mode === 'agent' ? t('panel.switchToolOption') : t('panel.externalToolOption')}
          </option>
          <option value="opencode">{t('panel.opencodeMirror')}</option>
          {tools
            .filter((tool) => tool.id !== 'opencode')
            .map((tool) => (
              <option key={tool.id} value={tool.id}>
                {tool.name}
                {tool.available ? '' : t('panel.notDetected')}
              </option>
            ))}
          <option value="__add__">{t('panel.addCustomTool')}</option>
        </select>
      </div>

      {isAgent ? (<>
        <div className="panel-header">
          <span className={`dot ${agentSessionState === 'busy' ? 'busy' : agentConfigured ? 'ok' : 'idle'}`} />
          <span className="panel-status">
            {agentSessionState === 'busy'
              ? t('panel.agentBusy')
              : agentConfigured
                ? t('panel.agentReady')
                : t('panel.agentUnconfigured')}
          </span>
          {parallel && parallel.running.length > 0 && (
            <span
              className="panel-parallel"
              title={`并行会话：${parallel.running.join(', ')}`}
            >
              ⚡{parallel.running.length}
            </span>
          )}
          <button type="button"
            className="session-btn panel-export"
            data-panel-toggle="export-transcript"
            onClick={() => void exportTranscript()}
            title={t('panel.exportTranscript')}
            aria-label={t('panel.exportTranscript')}
            disabled={!displayEvents.some(event => event.kind === 'text' || event.kind === 'tool')}
          >
            ↓ MD
          </button>
          <button className="session-btn" onClick={toggleAgentSessions} title={t('panel.historyChats')}>
            ☰
          </button>
          <button className="panel-collapse" title={t('panel.collapse')} onClick={onCollapse}>
            »
          </button>
        </div>
        <div className="model-row">
          <label className="model-row-label" htmlFor="builtin-model">{t('ext.model')}</label>
          <select id="builtin-model" className="model-select" value={activeProviderId ?? ''}
            disabled={!providers.length} onChange={event => void switchProvider(event.target.value)}>
            {!activeProviderId && <option value="">{t('panel.agentUnconfigured')}</option>}
            {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name || provider.model}</option>)}
          </select>
          <button type="button" className="model-sync" data-panel-toggle="model-access"
            onClick={toggleModelAccess} title={t('panel.modelAccess')}>{t('panel.modelAccess')}</button>
        </div>
      </>) : mode === 'external' ? (
        <ExternalToolPanel
          toolId={externalTool}
          tool={selectedTool ?? null}
          refreshTools={refreshTools}
          onCollapse={onCollapse}
          onExport={() => void exportTranscript()}
          onOpenedChange={setExternalOpened}
          onToolRemoved={() => {
            void refreshTools()
            onModeChange('opencode')
          }}
        />
      ) : (<>
        <div className="panel-header">
          <span className={`dot ${busy ? 'busy' : connected ? 'ok' : 'idle'}`} />
          <span className="panel-status">
            {creatingSession
              ? t('panel.creatingChat')
              : busy
                ? t('panel.aiWorking')
                : connected
                  ? t('panel.aiConnected')
                  : t('panel.aiWaiting')}
          </span>
          <button type="button" className="session-btn panel-export" data-panel-toggle="export-transcript"
            title={t('panel.exportTranscript')} aria-label={t('panel.exportTranscript')}
            disabled={!visibleEvents.some(event => event.kind === 'text' || event.kind === 'tool')}
            onClick={() => void exportTranscript()}>↓ MD</button>
          <button
            className="session-btn"
            onClick={toggleSessionMenu}
            title={t('panel.selectOpencodeChat')}
          >
            <span className="session-btn-label">
              {sessionInfo?.activeSessionID ? sessionInfo.activeTitle || t('panel.selectedChat') : t('panel.auto')}
            </span>
            <span className="session-btn-caret">▾</span>
          </button>
          <button className="panel-collapse" title={t('panel.collapse')} onClick={onCollapse}>
            »
          </button>
        </div>
      </>)}

      {!isAgent && mode !== 'external' && sessionMenu && (
        <>
          <div className="session-menu-backdrop" onClick={() => setSessionMenu(false)} />
          <div className="session-menu">
            <div className="session-menu-title">{t('panel.connectedOpencode')}</div>
            <button className="session-item session-new-top" onClick={createSession}>
              {t('panel.newChat')}
            </button>
            <button
              className={`session-item ${!sessionInfo?.activeSessionID ? 'on' : ''}`}
              onClick={() => pickSession(null)}
            >
              <span className="session-item-title">{t('panel.autoFollow')}</span>
            </button>
            {(sessionInfo?.sessions ?? []).map((s) => (
              <button
                key={s.id}
                className={`session-item ${sessionInfo?.activeSessionID === s.id ? 'on' : ''}`}
                onClick={() => pickSession(s.id, s.title)}
              >
                <span className="session-item-title">{s.title}</span>
                <span className="session-item-time">{timeAgo(t, s.updated)}</span>
              </button>
            ))}
            {(sessionInfo?.sessions ?? []).length === 0 && (
              <div className="session-empty">{t('panel.noChats')}</div>
            )}
          </div>
        </>
      )}

      {isAgent && agentSessionMenu && (
        <>
          <div className="session-menu-backdrop" onClick={() => setAgentSessionMenu(false)} />
          <div className="session-menu">
            <div className="session-menu-title">{t('panel.historyChatsLocal')}</div>
            <button className="session-item session-new-top" onClick={newAgentSession}>
              {t('panel.newChat')}
            </button>
            {agentSessions.length === 0 && <div className="session-empty">{t('panel.noHistory')}</div>}
            {agentSessions.map((s) => (
              <button
                key={s.id}
                className={`session-item ${s.current ? 'on' : ''}`}
                onClick={() => switchAgentSession(s.id)}
              >
                <span className="session-item-title">{s.title}</span>
                <span className="session-item-time">{timeAgo(t, s.updatedAt)}</span>
                <span
                  className={`session-del ${confirmAgentDel?.id === s.id ? 'danger' : ''}`}
                  title={t('panel.deleteChat')}
                  onClick={(e) => {
                    e.stopPropagation()
                    e.preventDefault()
                    deleteAgentSession(s.id)
                  }}
                >
                  {confirmAgentDel?.id === s.id
                    ? confirmAgentDel.stage === 1
                      ? t('panel.confirmOne')
                      : t('panel.confirmAgain')
                    : '✕'}
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {/* 头部下拉：浮在内容之上，点击遮罩关闭；同一时刻只开一个 */}
      {showModelAccess && (
        <>
          <div
            className="panel-pop-backdrop"
            onClick={() => setShowModelAccess(false)}
          />
          <div className="panel-pop">
            <ModelAccessPanel onClose={() => setShowModelAccess(false)} onChanged={refreshAgentReady} />
          </div>
        </>
      )}

      {notice && (
        <div style={{ padding: '4px 12px', fontSize: 11, color: 'var(--text-faint, #9aa4b2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={notice}>
          {notice}
        </div>
      )}

      <PanelWorkspace key={permissionProfile} profile={permissionProfile}>
        {isAgent && <WorkspaceTray />}
      </PanelWorkspace>

      <div className="panel-list" ref={listRef} onScroll={onScroll}>
        {isAgent ? (
          <>
            {agentVisible.length === 0 && (
              <div className="empty">
                {agentConfigured ? (
                  <>
                    {t('panel.agentIntro')}
                    <div className="empty-suggestions">
                      {[t('panel.example1'), t('panel.example2'), t('panel.example3')].map((text) => (
                        <button
                          key={text}
                          className="suggestion-btn"
                          onClick={() => {
                            updateDraft(text)
                            composerRef.current?.focus()
                          }}
                        >
                          {text}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    {t('panel.noProviders')}
                    <div className="empty-action">
                      <button className="send-btn" onClick={() => setShowModelAccess(true)}>
                        {t('panel.openConfig')}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {agentVisible.map((ev) => (
              <MirrorItemRow key={mirrorKey(ev)} ev={ev} pendingToolId={pendingToolId} />
            ))}
          </>
        ) : (
          <>
            {visibleEvents.length === 0 && localMsgs.length === 0 && (
              <div className="empty">
                {mode === 'external'
                  ? t('panel.agentEmptyHint')
                  : t('panel.aiEmptyHint')}
              </div>
            )}
            {visibleEvents.map((ev) => (
              <MirrorItemRow key={mirrorKey(ev)} ev={ev} pendingToolId={pendingToolId} />
            ))}
            {localMsgs.map((lm) => (
              <div key={lm.id} className="msg user pending-send">
                <div className="msg-body">{lm.text}</div>
              </div>
            ))}
          </>
        )}
        {/*
          权限历史不能平铺在对话里：跑一小时就有几十条"已允许执行 …"，
          把正文挤没了。待处理的照常弹卡片；已处理的收进一个默认折叠的汇总，
          需要时展开仍可逐条查看。
        */}
        {pendingConfirms.map((c) => (
            <PermissionCard key={c.id} req={c} onRespond={onConfirmRespond}
              shortcuts={permissionKeys} requireFocus={pendingConfirms.length > 1} />
          ))}
        {resolvedConfirms.length > 0 && (
          <details className="perm-log">
            <summary>
              {t('panel.permissionLog', { n: resolvedConfirms.length })}
            </summary>
            <div className="perm-log-list">
              {resolvedConfirms.map((c) => (
                <PermissionCard key={c.id} req={c} onRespond={onConfirmRespond} />
              ))}
            </div>
          </details>
        )}
      </div>

      {(agentErrText || externalErr) && (
        <div className="agent-error skill-err">
          <span>
            {agentErrText ? t('panel.agentErr', { err: agentErrText }) : t('panel.externalErr', { err: externalErr ?? '' })}
          </span>
          <button
            type="button"
            title={t('panel.clearError')}
            onClick={() => {
              setAgentError('')
              setExternalErr('')
              if (agentSessionError) setDismissedAgentSessionErrTs(agentSessionErrorTs)
            }}
          >
            ×
          </button>
        </div>
      )}

      {addOpen && (
        <div
          className="confirm-overlay"
          onClick={(e) => {
            e.stopPropagation()
            if (e.target === e.currentTarget) setAddOpen(false)
          }}
        >
          <div className="confirm-box">
            <div className="confirm-title">{t('panel.addToolTitle')}</div>
            <label className="add-tool-field">
              <span>{t('panel.toolName')}</span>
              <input
                value={addName}
                spellCheck={false}
                placeholder={t('panel.toolNamePlaceholder')}
                onChange={(e) => setAddName(e.target.value)}
                onKeyDown={onAddInputKeyDown}
              />
            </label>
            <label className="add-tool-field">
              <span>{t('panel.sessionsDir')}</span>
              <input
                value={addDir}
                spellCheck={false}
                placeholder={t('panel.sessionsDirPlaceholder')}
                onChange={(e) => setAddDir(e.target.value)}
                onKeyDown={onAddInputKeyDown}
              />
            </label>
            <label className="add-tool-field">
              <span>{t('panel.launchCmd')}</span>
              <input
                value={addCmd}
                spellCheck={false}
                placeholder={t('panel.launchCmdPlaceholder')}
                onChange={(e) => setAddCmd(e.target.value)}
                onKeyDown={onAddInputKeyDown}
              />
            </label>
            <label className="add-tool-field">
              <span>{t('panel.workdir')}</span>
              <input
                value={addCwd}
                spellCheck={false}
                placeholder={t('panel.workdirPlaceholder')}
                onChange={(e) => setAddCwd(e.target.value)}
                onKeyDown={onAddInputKeyDown}
              />
            </label>
            {addErr && <div className="agent-form-err">{addErr}</div>}
            <div className="confirm-row">
              <button className="import-btn" onClick={() => setAddOpen(false)}>
                {t('common.cancel')}
              </button>
              <button
                className="send-btn"
                disabled={!addName.trim() || !addDir.trim() || addBusy}
                onClick={() => void submitAddTool()}
              >
                {addBusy ? t('panel.adding') : t('common.add')}
              </button>
            </div>
          </div>
        </div>
      )}

      {isAgent && agentSessionState === 'busy' && (
        <div className="composer-progress" role="status">
          <span className="composer-progress__bar" />
          <span className="composer-progress__label">
            {t('panel.generating')} · {t('panel.generatingHint')}
          </span>
        </div>
      )}


      {isAgent && tasks.length > 0 && (
        <ul className="agent-task-list" aria-label={t('panel.tasks')}>
          {tasks.map(task => (
            <li key={`${task.backgroundSessionId ?? 'main'}:${task.id}`} className={task.handoff ? 'agent-task-list__handoff' : undefined}>
              <div className="agent-task-list__detail">
                <span title={task.text}>
                  {task.backgroundSessionId && `${t('panel.taskBackground')} · `}
                  {t(task.handoff ? 'panel.handoffTask' : task.running ? 'panel.taskRunning' : task.paused ? 'panel.taskPaused' : 'panel.taskQueued')} · {task.text}
                </span>
                {task.handoff && (
                  <dl>
                    <dt>{t('panel.handoffCompleted')}</dt><dd>{task.handoff.completed}</dd>
                    <dt>{t('panel.handoffStep')}</dt><dd>{task.handoff.step}</dd>
                    {task.handoff.uncertain && <><dt>{t('panel.handoffUncertain')}</dt><dd>{task.handoff.uncertain}</dd></>}
                  </dl>
                )}
                {(task.tabId != null || task.lastTool) && <small className="agent-task-context">
                  {[
                    task.tabId != null ? (tabs.find(tab => tab.id === task.tabId)?.title || t('panel.taskTab', { n: task.tabId })) : '',
                    task.lastTool ? t('panel.taskLastTool', { tool: task.lastTool }) : ''
                  ].filter(Boolean).join(' · ')}
                </small>}
                {task.submissionUnverified && <small className="agent-task-context">{t('panel.taskSubmissionUnverified')}</small>}
                {task.handoffBlocked && <small className="agent-task-context" role="status">
                  {t(task.handoffBlocked === 'changed' ? 'panel.handoffPageChanged' : 'panel.handoffPageClosed')}
                </small>}
                {task.stoppedAt && <small className="agent-task-context">
                  {t(task.stoppedAt.tool ? 'panel.stoppedAtTool' : 'panel.stoppedDuringPlanning', { tool: task.stoppedAt.tool ?? '' })}
                  {task.stoppedAt.resultUnverified && ` · ${t('panel.stoppedResultUnverified')}`}
                </small>}
                {task.revisionStatus === 'needs-detail' && <small>{t('panel.taskNeedsDetail')}</small>}
              </div>
              {!task.handoff && !aiPaused && task !== activeTask && (
                <button type="button" className={task.running ? 'send-btn stop' : 'send-btn'}
                  onClick={() => void window.cobrowse.agentPauseTask(task.id, !task.paused, task.backgroundSessionId)}>
                  {t(task.paused ? 'panel.resumeTask' : task.running ? 'panel.stopCurrent' : 'panel.pauseTask')}
                </button>
              )}
              {task.handoff && (
                <button type="button" className="send-btn" onClick={() => {
                  if (task.handoff) void window.cobrowse.tabAction({ type: 'switchTab', tabId: task.handoff.tabId })
                }}>{t('panel.handoffOpenTab')}</button>
              )}
              {task.handoff && !aiPaused && <>
                <button type="button" className="send-btn" data-handoff-revise
                  onClick={() => {
                    setRevisionTarget(taskKey(task))
                    composerRef.current?.focus()
                  }}>
                  {t('panel.reviseStoppedTask')}
                </button>
                <button type="button" className="send-btn"
                  disabled={revisionSending || Boolean(task.revisionStatus && task.revisionStatus !== 'ready')}
                  onClick={() => void window.cobrowse.agentPauseTask(task.id, false, task.backgroundSessionId)
                    .then(returned => { if (returned) setRevisionTarget('') })}>
                  {t('panel.handoffReturn')}
                </button>
              </>}
            </li>
          ))}
        </ul>
      )}
      {isAgent && revisionTask && <div className="composer">
        <label>
          {t('panel.reviseStoppedTask')}
          <select value={taskKey(revisionTask)} onChange={event => setRevisionTarget(event.target.value)} disabled={revisionSending}>
            {revisionTasks.map(task => <option key={taskKey(task)} value={taskKey(task)}>{task.text}</option>)}
          </select>
        </label>
        {revisionReplies[taskKey(revisionTask)] && <p role="status">{revisionReplies[taskKey(revisionTask)]}</p>}
      </div>}
      {interrupted && !runningTool && <div className="external-hint" role="status">
        {t(aiPaused ? 'panel.externalPaused' : 'panel.externalHeld')}
        <button className="model-sync" type="button" data-resume-external disabled={aiPaused}
          onClick={() => send(true)}>{t('panel.resumeExternal')}</button>
      </div>}
      <div className="composer">
        <textarea
          ref={composerRef}
          rows={1}
          value={draft}
          disabled={
            mode === 'external' && (externalPending || (!extReplyReady && !externalCanStart))
          }
          placeholder={
            isAgent
              ? agentConfigured
                ? t(revisionTask ? 'panel.enterTaskChanges' : 'panel.inputAgent')
                : t('panel.configureFirst')
              : mode === 'external'
                ? extReplyReady
                  ? t('panel.replySession')
                  : externalCanStart
                    ? t('panel.firstMessage')
                    : t('panel.readOnlyMirror')
                : t('panel.sendToAi')
          }
          onChange={(e) => updateDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey) return
            if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return
            e.preventDefault()
            send()
          }}
        />
        {isAgent && !aiPaused && !revisionTask && activeTask ? (
          <>
            {draft.trim() && <button className="send-btn" onClick={() => send()}>{t('panel.queueFollowup')}</button>}
            <button type="button" className="send-btn stop" data-stop-current
              onClick={() => void window.cobrowse.agentPauseTask(activeTask.id, true)}>
              {t('panel.stopCurrent')}
            </button>
          </>
        ) : mode === 'external' && runningTool ? (
          <button type="button" className="send-btn stop" data-stop-current data-running-tool={runningTool} disabled={stopping}
            title={t(externalPending && !extReplyReady ? 'panel.starting' : 'panel.externalRunning')}
            onClick={() => void stopExternal()}>{runningTool === externalTool ? t('panel.stopCurrent') :
              t('panel.stopOther', { name: tools.find(tool => tool.id === runningTool)?.name || runningTool })}</button>
        ) : mode === 'opencode' && busy && !aiPaused ? (
          <button type="button" className="send-btn stop" title={t('panel.emergencyStopTitle')}
            onClick={() => window.cobrowse.emergencyTakeover()}>{t('panel.stopAll')}</button>
        ) : (
          <button
            className="send-btn"
            onClick={() => send()}
            disabled={
              !draft.trim() ||
              (isAgent && (!agentConfigured || revisionSending || (aiPaused && !revisionTask))) ||
              (mode === 'external' && (aiPaused || externalPending || runningTools.length > 0 || (!extReplyReady && !externalCanStart)))
            }
          >
            {t('panel.send')}
          </button>
        )}
      </div>
    </div>
  )
}
