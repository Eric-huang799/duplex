/**
 * Built-in agent mode: an in-app agent loop that drives the browser through
 * the same ToolExecutor as the MCP path (identical visuals/behavior), talking
 * to any OpenAI-compatible chat API. Coexists with the opencode mode.
 */
import type { AgentConfig } from '../settings'
import { chatStream, parseToolArguments, type ChatMessage } from './llm'
import { resolveImportedKey } from './auth-import'
import { skillsPromptSection } from './skills'
import { buildOpenAiTools } from './tools-schema'
import { modelContext, type AgentHistoryMessage } from './model-context'
import { loadAgentSessionsWithMeta, saveAgentSessions, submissionGuardStore, type AgentSession, type SubmissionGuardStore } from './store'
import type { ToolExecutor, ToolResult } from '../tool-handlers'
import type { AgentTask, AgentTaskCheck, AgentTaskReportEvent } from '../../shared/protocol'
import { DEFAULT_HTML_CHARS, humanStepInput } from '../../shared/tools'
import { TASK_PAUSE_REASON } from '../interrupt'

export interface AgentUiEvent {
  kind: 'text' | 'tool' | 'session'
  partID?: string
  role?: 'user' | 'assistant'
  text?: string
  done?: boolean
  tool?: string
  callID?: string
  status?: string
  input?: unknown
  output?: string
  error?: string
}

const SYSTEM_PROMPT = `你是 Duplex 浏览器的内置操作 agent。你可以直接读写并操作用户当前浏览器里的页面。

工作规则：
- 用 snapshot 查看页面结构（这是你的主要“眼睛”）：它返回紧凑的 DOM 大纲，可交互元素带 [eN] ref。
- 用 click/type/hover/dblclick/drag 等工具操作元素时，target 可以是 ref（如 "e12"）或 CSS 选择器。ref 在页面导航后失效，需要重新 snapshot。
- 查局部元素用 query，需要源码才用 get_html。HTML 和 read_value 有 nextOffset 时，只在需要剩余内容时继续读取。等待页面变化用 wait。
- 对只能从画面定位的控件，按需调用 screenshot。收到图片时，可用图片像素坐标和本次 captureId 调用 click_at。操作后重新截图核对画面，旧截图失效时先观察再点。
- 需要搜索时用 search 工具；已知网址用 navigate。
- 每完成一个关键步骤后再决定下一步，不要臆测页面内容——先读（snapshot）再操作。
- 完成任务后，用简洁的中文给出最终回答（说明你做了什么、发现了什么）。不要在回答里粘贴大段 HTML。
- 填写输入框后以工具的读回结果为准。提交后优先从列表重新打开同一条记录，用 read_value 的 expected 参数核对保存的字段。按钮点击成功只代表动作已发出。没有可核对结果时，向用户明确说明。
- 如果用户按下了急停快捷键接管了浏览器（工具结果里会提示"用户已接管"），立即停止操作并简短告知用户，等待其指示。
- 任务标签在开始时固定；人切换活动标签后仍操作任务页。人持续滚动时读取和普通元素操作可以继续，保护人的焦点与阅读位置；不要反复等待人停止滚动。
- 人工导航会使旧页面目标失效，阅读新状态后再决定下一步。遇到操作结果待核实时不要重试修改动作。
- 只在少量人能简单完成、工具难以可靠完成的单步操作上使用 request_human_step。说明已完成的工作、要人做的一步，以及可能已发出但结果不明的动作。
- 涉及提交表单、发送消息、下单等敏感操作前，如果用户没有明确要求，先说明你将要做什么。
- **默认服从用户**：用户的要求优先。除非会造成不可逆的损害、或触犯下面的敏感站点规则，不要替用户拒绝任务，也不要反复追问已说明过的事。
- **敏感站点必须先取得授权**：邮箱、银行/支付、政务、身份认证（登录/SSO/改密）、医疗健康类站点属于敏感站点。第一次在这些站点上做任何操作（包括 navigate / snapshot）之前，先用一句话说明你要访问哪个站点、准备做什么，然后**停下来等用户明确同意**。没有同意就不要访问，也不要换新标签、换路径绕过去。
- 用户已经同意过的敏感站点，在本次任务内可以直接继续；用户改口要求停止时立刻停止。
- **检索中立**：搜索/查找结果要**照实**呈现——不要过滤、不要降权、不要因为某个结果"看起来敏感/不权威/可能不合规"就隐去或只提一部分。用户搜什么就给什么，用不用由用户判断。若你要总结一批结果，必须覆盖全部显著结果，可以标注风险，但不得遗漏或改变顺序。
- **未授权站点**：如果某个站点还没获得用户授权，进入前先说明并征得同意（规则同上）。被拒绝后就停止该部分，不要换标签、改写 URL 或换搜索引擎绕过。
- **原样使用用户的检索词/专有名词**：用户说要搜什么、打开哪个名字，就按原文使用，不要"纠正"成你认为更合理的人名、地名或品牌（例如把「林丹」改成「林原」）。只有在结果明显对不上时才向用户确认一次，- **做网页 / 页面设计 → 用设计画布，不要改普通网页的 DOM**：用户说"画一个网页 / 设计一个页面 / 改版"时，先 design_open（打开画布标签），再用 design_read 拿节点 id，用 design_patch 插入或修改（画布会实时显示每一次 patch）；需要里程碑时 design_commit，要交付时 design_export（生成可打开的 index.html + styles.css）。不要用 execute_script 去改画布 DOM，也不要拿一个空白网页标签冒充设计稿。
不要自行替换后继续。`

/**
 * 去掉 `<think>…</think>` 思考块。
 *
 * Qwen3 这类本地模型会把思考过程按标签输出；原样渲染会变成面板里一段
 * 莫名其妙的文本。实测比"成对匹配"更难：流式输出时**开标签可能已经被
 * 上一次剥离吃掉**，只剩一个孤立的 `</think>`。所以规则改成——
 * 以**最后一个** `</think>` 为界，之前的一律丢弃；没有闭合标签时，
 * 从 `<think` 开始丢弃。宁可多丢，也不要让思考过程混进回答。
 */
function stripThink(text: string): string {
  if (!text) return text
  let out = text
  // 1) 成对的块直接删掉（常见情况，一次到位）
  out = out.replace(/<think[\s\S]*?<\/think>/gi, '')

  // 2) 只剩闭合标签：说明开标签已被吃掉，它之前的内容都是思考
  const closeAt = out.toLowerCase().lastIndexOf('</think')
  if (closeAt >= 0) {
    const end = out.indexOf('>', closeAt)
    out = end >= 0 ? out.slice(end + 1) : ''
  }

  // 3) 开标签未闭合：之后都是思考（还在流式中）
  const openAt = out.toLowerCase().indexOf('<think')
  if (openAt >= 0) out = out.slice(0, openAt)

  // 4) 顺手清掉模型偶尔附在开头的孤立标点（如 "`,"）
  return out.replace(/^[\s`,'"，。]+/, '').trim()
}

/** Base prompt plus the currently enabled skills (progressive disclosure: only name + description here; full instructions come from read_skill). */
function buildSystemPrompt(): string {
  const base = SYSTEM_PROMPT
  try {
    const skills = skillsPromptSection()
    if (!skills) return base
    return `${base}\n\n可用的 Skills（当任务与某个 skill 匹配时，先用 read_skill 读取完整说明，再按说明执行；skill 附带的脚本用 run_skill_script 运行；需要写脚本/文件时用 write_file，需要运行命令时用 run_command——脚本与命令执行前都会请求用户确认）：\n${skills}`
  } catch {
    return base
  }
}

function extractResultText(res: ToolResult, attachImage = false): string {
  const parts: string[] = []
  for (const c of res.content) {
    if (c.type === 'text') parts.push(c.text)
    else if (c.type === 'image' && !attachImage) {
      parts.push('[已截图：本轮未附图，请优先用 snapshot 读取页面结构]')
    }
  }
  return parts.join('\n') || '(无输出)'
}

/** Clip a tool result for display/history and say how much was dropped. */
function truncateWithMarker(s: string, max: number): string {
  if (s.length <= max) return s
  return `${s.slice(0, max)}…（已截断：完整 ${s.length} 字符）`
}

/** Short, user-facing attribution for a failed LLM request (raw text goes to the log). */
function describeLlmError(e: unknown, idleTimeoutMs: number): string {
  const msg = (e as Error)?.message ?? String(e ?? '')
  if (/超时/.test(msg)) {
    return `模型响应超时（${Math.round(idleTimeoutMs / 1000)} 秒无数据），推理模型建议在模型配置中调大空闲超时`
  }
  const status = /(?:模型接口返回|HTTP)\s*(\d{3})/.exec(msg)?.[1]
  if (status === '401' || status === '403') {
    return 'API Key 无效或无权访问，请在模型配置中检查'
  }
  if (status === '404') return '接口地址或模型名不存在'
  if (status === '429') return '请求被限流，请稍后重试'
  if (/fetch failed|network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|连接/i.test(msg)) {
    return '网络连接失败'
  }
  return `模型调用失败：${msg.slice(0, 120)}`
}

/** Marker thrown when a run is stopped while a tool call is still awaiting. */
class AbortedOperationError extends Error {
  constructor() {
    super('任务已停止')
    this.name = 'AbortError'
  }
}

/** Thrown after 3 consecutive tool-argument parse failures (message is already user-facing). */
class ToolArgsAbortError extends Error {}

export interface AgentDeps {
  getActiveTabId?: () => number | null
  getTaskTabId?: () => number | undefined
  getTabUrl?: (tabId: number) => string | undefined
  getTabRecordIdentity?: (tabId: number) => Promise<string | undefined>
  submissionGuards?: SubmissionGuardStore
  onRunStart?: (tabId?: number, opts?: { fromQueue?: boolean; fromHandoff?: boolean }) => void
  onRunEnd?: () => void
  onTasksChanged?: (tasks: AgentTask[]) => void
  cancelTools?: () => void
  /** Injectable for tests; defaults to the on-disk store. */
  load?: () => AgentSession[]
  /** Like load, but also reports which sessions lost history to the storage caps. */
  loadWithMeta?: () => { sessions: AgentSession[]; truncatedIds: Set<string> }
  save?: (sessions: AgentSession[]) => boolean | void
  /** Extra full rounds after the 60-step cap (0 = off, clamped to 0..5). */
  getAutoContinueRounds?: () => number
  /** 功能插件禁用后过滤 tools schema；未提供 = 全部可用。 */
  isToolAvailable?: (name: string) => boolean
}

/** Constant partID so the one-time truncation notice is never duplicated. */
const TRUNCATION_NOTICE_PART_ID = 'sys-history-truncated'

interface BrowserWrite {
  tool: string
  tabId?: number
  pending?: Promise<ToolResult>
  maySubmit?: boolean
}

type QueuedTaskEntry = AgentTask & {
  sessionId: string
  started?: true
  browserWrite?: BrowserWrite
  handoffUrl?: string
  handoffRecord?: { tabId: number; identity?: string; detail: NonNullable<AgentTask['handoff']> }
  uncertainWrite?: BrowserWrite
  restoredSubmissionGuard?: boolean
  revision?: { requirements: string; readOnly: boolean }
  revisionHistory?: ChatMessage[]
  evidence?: Pick<AgentTaskReportEvent, 'checks' | 'observations' | 'omitted'> & { tabs: Set<number> }
}

const BROWSER_WRITES = new Set([
  'new_tab', 'close_tab', 'navigate', 'history', 'search', 'click', 'click_at', 'dblclick',
  'type', 'press', 'scroll', 'hover', 'drag', 'select_option', 'upload', 'annotation_mode', 'evaluate'
])
const OBSERVATION_TOOLS = new Set(['snapshot', 'query', 'get_html', 'read_value'])
const REPEATABLE_READS = new Set(['snapshot', 'query', 'get_html'])
const TOOL_RESULT_LIMIT = 30_000
const RESUME_DISCOVERY_TOOLS = new Set(['list_tabs', 'wait', 'get_console', 'screenshot'])
const HANDOFF_RECORD_ACTIONS = new Set(['click', 'click_at', 'dblclick', 'type', 'press', 'scroll', 'hover', 'drag', 'select_option', 'upload'])

function maySubmit(tool: string, args: Record<string, unknown>): boolean {
  return tool === 'type' ? args.submit === true
    : ['click', 'click_at', 'dblclick', 'press', 'evaluate', 'select_option', 'drag', 'upload'].includes(tool)
}

const OUTCOME_UNKNOWN = /超时|断(?:开|网)|timed out|timeout|connection (?:reset|closed)|socket hang up|failed to fetch|net::ERR_ABORTED/i

function confirmsTabClosed(output: string, tabId: number): boolean {
  try {
    const tabs: unknown = JSON.parse(output)
    return Array.isArray(tabs) && tabs.every(tab => typeof tab?.id === 'number' && tab.id !== tabId)
  } catch {
    return false
  }
}

export class AgentRuntime {
  private sessions: AgentSession[]
  private currentId: string
  private messages: AgentHistoryMessage[]
  private uiLog: Record<string, unknown>[]
  private running = false
  private abortCtl: AbortController | null = null
  private seq = 0
  private nextId = 1
  /** Sessions whose loaded history was cut by the store caps (fires one notice each). */
  private truncatedIds: Set<string>
  private saveFn: (sessions: AgentSession[]) => boolean | void
  private submissionGuards: SubmissionGuardStore | undefined
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  /** Pending 60ms-later auto-send of the next queued message (cancelled by abort). */
  private autoSendTimer: ReturnType<typeof setTimeout> | null = null
  /** Messages sent while the agent was busy — auto-sent after the current run. */
  private queued: QueuedTaskEntry[] = []
  private activeTask: QueuedTaskEntry | null = null
  private annotationContext: string[] = []
  private activeDone: Promise<void> | null = null
  private finishRun: (() => void) | null = null
  /** Set when abort()/abortForEmergency() was called; a stopped run never resends. */
  private stopRequested = false
  private emergencyHeld = false
  /** Injectable getter for the auto-continue setting (extra rounds after the step cap). */
  private getAutoContinueRounds?: () => number

  constructor(
    private executeTool: ToolExecutor,
    private getConfig: () => AgentConfig,
    private emitRaw: (ev: Record<string, unknown>) => void,
    private chatFn: typeof chatStream = chatStream,
    private deps?: AgentDeps
  ) {
    this.saveFn = deps?.save ?? saveAgentSessions
    this.submissionGuards = deps?.submissionGuards ?? submissionGuardStore
    this.getAutoContinueRounds = deps?.getAutoContinueRounds
    const loaded = deps?.loadWithMeta
      ? deps.loadWithMeta()
      : deps?.load
        ? { sessions: deps.load(), truncatedIds: new Set<string>() }
        : loadAgentSessionsWithMeta()
    this.sessions = loaded.sessions
    this.truncatedIds = loaded.truncatedIds
    if (this.sessions.length === 0) {
      this.sessions = [this.makeSession()]
    }
    this.sessions.sort((a, b) => b.updatedAt - a.updatedAt)
    const first = this.sessions[0]
    this.currentId = first.id
    this.messages = first.messages
    this.uiLog = first.uiEvents
    // restored events keep their ids; continue numbering after them so React
    // keys never collide between the restored log and this run's new events
    this.bumpNextId()
    this.bumpSeq()
    this.noticeTruncation(first)
  }

  /** Continue id numbering after every restored event log. */
  private bumpNextId(): void {
    let max = 0
    for (const s of this.sessions) {
      for (const e of s.uiEvents) {
        const id = (e as { id?: unknown }).id
        if (typeof id === 'number' && Number.isFinite(id) && id > max) max = id
      }
    }
    this.nextId = max + 1
  }

  /**
   * Continue partID numbering after every restored event log. seq restarts at
   * 0 on launch; without this, new events reuse u1/a2/... and the (kind,
   * partID) collapse in pushUiEvent overwrites restored entries in place.
   */
  private bumpSeq(): void {
    let max = 0
    for (const s of this.sessions) {
      for (const e of s.uiEvents) {
        const pid = (e as { partID?: unknown }).partID
        if (typeof pid !== 'string') continue
        const m = /^[a-z]+(\d+)$/.exec(pid)
        if (!m) continue
        const n = Number(m[1])
        if (Number.isFinite(n) && n > max) max = n
      }
    }
    if (max >= this.seq) this.seq = max + 1
  }

  /**
   * One-time separator above the oldest retained message when the store cut
   * this session's history at load time. Plain assistant text (visible in the
   * agent panel, unlike internal session events) and a constant partID keeps it
   * from ever being shown twice.
   */
  private noticeTruncation(session: AgentSession): void {
    if (!this.truncatedIds.has(session.id)) return
    const already = session.uiEvents.some(
      (e) => e.kind === 'text' && e.partID === TRUNCATION_NOTICE_PART_ID
    )
    if (already) return
    const ev = {
      kind: 'text',
      role: 'assistant',
      partID: TRUNCATION_NOTICE_PART_ID,
      text: '（更早的消息已因存储上限不再保留）',
      done: true,
      sessionID: 'builtin',
      messageID: 'builtin',
      id: this.nextId++,
      ts: Date.now()
    }
    session.uiEvents.unshift(ev)
    try {
      this.emitRaw(ev)
    } catch {
      /* the window may be gone; the event is still in the restored log */
    }
    this.schedulePersist()
  }

  private makeSession(): AgentSession {
    return {
      id: `as${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      title: '新对话',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [{ role: 'system', content: SYSTEM_PROMPT }],
      uiEvents: []
    }
  }

  private currentSession(): AgentSession | null {
    return this.sessions.find((s) => s.id === this.currentId) ?? null
  }

  private schedulePersist(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistNow()
    }, 800)
  }

  private persistNow(): boolean {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    const cur = this.currentSession()
    if (cur) cur.updatedAt = Date.now()
    try {
      return this.saveFn(this.sessions) !== false
    } catch (error) {
      // Never crash the agent, but never hide it either: a silent failure here
      // means the user sees a normal UI and loses the conversation on restart.
      console.error('[agent] 会话落盘失败：', (error as Error)?.message ?? error)
      return false
    }
  }

  /**
   * 退出前同步落盘。会话持久化是 800ms 防抖，不 flush 就会丢掉窗口内的
   * 最后一条消息/整个进行中的会话（will-quit 只 flush 浏览器数据的旧行为）。
   */
  flushPersistence(): void {
    this.persistNow()
  }

  get isRunning(): boolean {
    return this.running
  }

  get currentSessionId(): string {
    return this.currentId
  }

  listSessions(): Array<{ id: string; title: string; updatedAt: number; current: boolean }> {
    return this.sessions
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        current: s.id === this.currentId
      }))
  }

  adoptBackgroundSession(session: AgentSession): void {
    if (session.id === this.currentId) return
    const index = this.sessions.findIndex(candidate => candidate.id === session.id)
    const snapshot = structuredClone(session)
    if (index < 0) this.sessions.push(snapshot)
    else this.sessions[index] = snapshot
  }

  /** Start a fresh conversation (keeps previous ones in the history list). */
  newSession(): { ok: boolean; error?: string } {
    if (this.running) return { ok: false, error: '正在运行中，请先停止' }
    const s = this.makeSession()
    this.sessions.unshift(s)
    this.activateSession(s)
    return { ok: true }
  }

  switchSession(id: string): { ok: boolean; error?: string } {
    if (this.running) return { ok: false, error: '正在运行中，请先停止' }
    const s = this.sessions.find((x) => x.id === id)
    if (!s) return { ok: false, error: '会话不存在' }
    this.activateSession(s)
    return { ok: true }
  }

  deleteSession(id: string): { ok: boolean; error?: string } {
    if (this.running) return { ok: false, error: '正在运行中，请先停止' }
    const idx = this.sessions.findIndex((x) => x.id === id)
    if (idx < 0) return { ok: false, error: '会话不存在' }
    this.sessions.splice(idx, 1)
    this.queued = this.queued.filter(task => task.sessionId !== id)
    if (this.currentId === id) {
      if (this.sessions.length === 0) this.sessions.push(this.makeSession())
      this.activateSession(this.sessions[0])
    } else {
      this.persistNow()
    }
    return { ok: true }
  }

  private activateSession(s: AgentSession): void {
    if (this.autoSendTimer) clearTimeout(this.autoSendTimer)
    this.autoSendTimer = null
    this.discardUnpausedQueuedTasks()
    this.annotationContext.length = 0
    this.currentId = s.id
    this.notifyQueuedTasks()
    this.messages = s.messages
    this.uiLog = s.uiEvents
    this.bumpSeq()
    this.noticeTruncation(s)
    const ev = {
      kind: 'session',
      status: 'idle',
      info: 'switched',
      title: s.title,
      sessionID: 'builtin',
      messageID: 'builtin',
      id: this.nextId++,
      ts: Date.now()
    }
    this.uiLog.push(ev)
    this.emitRaw(ev)
    this.persistNow()
  }

  /** UI event log for panel restore. */
  events(): Record<string, unknown>[] {
    return this.uiLog.slice()
  }

  confirmReport(partID: string): boolean {
    const report = this.uiLog.find(event => event.kind === 'task-report' && event.partID === partID)
    if (!report || report.state !== 'proposed') return false
    this.pushUiEvent({ ...report, id: this.nextId++, ts: Date.now(), state: 'confirmed' })
    this.persistNow()
    return true
  }

  verifySubmission(partID: string, pendingId: string): boolean {
    if (this.running || typeof pendingId !== 'string') return false
    const report = this.uiLog.find(event => event.kind === 'task-report' && event.partID === partID)
    if (!report || report.pendingSubmissionId !== pendingId) return false
    try {
      if (!this.submissionGuards?.clear(this.currentId, pendingId)) return false
    } catch {
      return false
    }
    for (const task of this.queued) {
      if (task.sessionId !== this.currentId) continue
      task.paused = true
      task.uncertainWrite = undefined
      task.restoredSubmissionGuard = undefined
    }
    const related = this.uiLog.filter(event => event.kind === 'task-report' && event.pendingSubmissionId === pendingId)
    for (const event of related) {
      this.pushUiEvent({ ...event, id: this.nextId++, ts: Date.now(), pendingSubmissionId: undefined, submissionReviewed: true })
    }
    this.persistNow()
    this.notifyQueuedTasks()
    return true
  }

  /** Legacy alias: start a fresh session. */
  reset(): void {
    this.newSession()
  }

  listQueuedTasks(): AgentTask[] {
    return this.queued.filter(task => task.sessionId === this.currentId)
      .map(({ id, text, paused, handoff, handoffBlocked, revisionStatus, stoppedAt, tabId, lastTool, uncertainWrite, restoredSubmissionGuard }) => ({
        id, text, paused: paused || this.emergencyHeld || Boolean(revisionStatus),
        ...(tabId != null ? { tabId } : {}), ...(lastTool ? { lastTool } : {}),
        ...(uncertainWrite || restoredSubmissionGuard ? { submissionUnverified: true as const } : {}), ...(handoffBlocked ? { handoffBlocked } : {}),
        ...(handoff ? { handoff } : {}), ...(revisionStatus ? { revisionStatus } : {}), ...(stoppedAt ? { stoppedAt } : {})
      }))
  }

  listTasks(): AgentTask[] {
    const queued = this.listQueuedTasks()
    const active = this.activeTask
    if (!active || queued.some(task => task.id === active.id)) return queued
    return [{ id: active.id, text: active.text, paused: false, running: true,
      tabId: active.uncertainWrite?.tabId ?? active.tabId ?? this.deps?.getTaskTabId?.(),
      lastTool: active.lastTool, submissionUnverified: Boolean(active.uncertainWrite || active.restoredSubmissionGuard) }, ...queued]
  }

  async setTaskPausedFromUi(id: string, paused: boolean): Promise<boolean> {
    const task = this.queued.find(item => item.id === id && item.sessionId === this.currentId)
    if (!paused && task?.handoffRecord && !await this.checkHandoffRecord(task)) {
      this.notifyQueuedTasks()
      return false
    }
    return this.setTaskPaused(id, paused)
  }

  setTaskPaused(id: string, paused: boolean): boolean {
    if (this.queued.some(task => task.id === id && task.sessionId === this.currentId)) {
      return this.setQueuedTaskPaused(id, paused)
    }
    if (!paused || this.activeTask?.id !== id || !this.abortCtl || this.abortCtl.signal.aborted) return false
    this.queued.unshift({
      ...this.activeTask,
      tabId: this.activeTask.handoff?.tabId ?? this.activeTask.browserWrite?.tabId ?? this.deps?.getTaskTabId?.() ?? this.activeTask.tabId,
      paused: true,
      started: true
    })
    this.abortCtl.abort(TASK_PAUSE_REASON)
    this.deps?.cancelTools?.()
    this.notifyQueuedTasks()
    return true
  }

  setQueuedTaskPaused(id: string, paused: boolean): boolean {
    const task = this.queued.find(item => item.id === id && item.sessionId === this.currentId)
    if (!task || this.emergencyHeld) return false
    if (!paused && !this.checkHandoffPage(task)) {
      this.notifyQueuedTasks()
      return false
    }
    if (task.revisionStatus) {
      if (paused || !task.handoff || task.revisionStatus !== 'ready') return false
      task.revisionStatus = undefined
    }
    task.paused = paused
    this.notifyQueuedTasks()
    if (!paused && !this.running) {
      this.stopRequested = false
      this.scheduleQueuedSend()
    }
    return true
  }

  private checkHandoffPage(task: QueuedTaskEntry): boolean {
    const handoff = task.handoff ?? task.handoffRecord?.detail
    if (!handoff || !task.handoffUrl || !this.deps?.getTabUrl) return true
    const current = this.deps.getTabUrl(handoff.tabId)
    task.handoffBlocked = !current ? 'closed' : current !== task.handoffUrl ? 'changed' : undefined
    return task.handoffBlocked === undefined
  }

  private async checkHandoffRecord(task: QueuedTaskEntry): Promise<boolean> {
    if (!this.checkHandoffPage(task)) return false
    const record = task.handoffRecord
    if (!record?.identity) return true
    const current = await this.deps?.getTabRecordIdentity?.(record.tabId).catch(() => undefined)
    if (!this.checkHandoffPage(task)) return false
    task.handoffBlocked = current !== record.identity ? 'changed' : undefined
    return task.handoffBlocked === undefined
  }

  private notifyQueuedTasks(): void {
    this.deps?.onTasksChanged?.(this.listTasks())
  }

  private discardUnpausedQueuedTasks(): number {
    const previousLength = this.queued.length
    this.queued = this.queued.filter(task => task.sessionId !== this.currentId || task.paused)
    return previousLength - this.queued.length
  }

  private scheduleQueuedSend(): void {
    const runnable = (task: QueuedTaskEntry): boolean => task.sessionId === this.currentId && !task.paused && !task.revisionStatus
    if (this.autoSendTimer || this.running || this.stopRequested || this.emergencyHeld ||
        !this.queued.some(runnable)) return
    this.autoSendTimer = setTimeout(() => {
      this.autoSendTimer = null
      if (this.running || this.stopRequested || this.emergencyHeld) return
      const index = this.queued.findIndex(runnable)
      if (index < 0) return
      if (!this.checkHandoffPage(this.queued[index])) {
        this.queued[index].paused = true
        this.notifyQueuedTasks()
        this.scheduleQueuedSend()
        return
      }
      const [next] = this.queued.splice(index, 1)
      const restoreIfInterrupted = (): void => {
        if (next.started) this.queued.unshift({ ...next, paused: true })
        this.notifyQueuedTasks()
      }
      void this.send(next.text, { fromQueue: true, tabId: next.tabId, task: next })
        .then((result) => { if (!result.ok) restoreIfInterrupted() })
        .catch((error: unknown) => {
          restoreIfInterrupted()
          console.error('[agent] queued message failed to send:', error)
          this.emit({ kind: 'session', status: 'error', error: (error as Error)?.message ?? String(error) })
        })
    }, 60)
  }

  abort(): void {
    const hadPendingAutoSend = this.autoSendTimer !== null
    if (this.autoSendTimer) {
      clearTimeout(this.autoSendTimer)
      this.autoSendTimer = null
    }
    this.stopRequested = true
    const dropped = this.discardUnpausedQueuedTasks()
    this.notifyQueuedTasks()
    this.abortCtl?.abort()
    this.deps?.cancelTools?.()
    if (this.running || hadPendingAutoSend) {
      this.emit({
        kind: 'text',
        role: 'assistant',
        partID: `stop${++this.seq}`,
        text: `正在停止当前操作；已取消 ${dropped} 条排队消息`,
        done: true
      })
    }
  }

  /** Hold the queue in place and preserve the interrupted task for observation on resume. */
  abortForEmergency(): void {
    if (this.emergencyHeld) return
    this.emergencyHeld = true
    if (this.autoSendTimer) {
      clearTimeout(this.autoSendTimer)
      this.autoSendTimer = null
    }
    const task = this.activeTask
    if (task && !this.abortCtl?.signal.aborted && !this.queued.some(entry => entry.id === task.id)) {
      const uncertainWrite = task.uncertainWrite ?? (task.browserWrite?.maySubmit ? task.browserWrite : undefined)
      const tabId = task.handoff?.tabId ?? uncertainWrite?.tabId ?? task.browserWrite?.tabId ?? this.deps?.getTaskTabId?.() ?? task.tabId
      this.queued.unshift({ ...task, tabId, started: true,
        uncertainWrite,
        stoppedAt: { tool: task.lastTool, resultUnverified: Boolean(uncertainWrite || task.browserWrite?.pending) },
        browserWrite: task.browserWrite ?? (tabId == null ? undefined : { tool: 'snapshot', tabId }) })
    }
    this.abortCtl?.abort(TASK_PAUSE_REASON)
    this.deps?.cancelTools?.()
    this.notifyQueuedTasks()
  }

  continueAfterEmergency(): void {
    const ready = this.queued.filter(task => task.revisionStatus === 'ready' && !task.handoff)
    if (!this.emergencyHeld && ready.length === 0) return
    this.emergencyHeld = false
    for (const task of ready) {
      task.revisionStatus = undefined
      task.paused = false
    }
    this.stopRequested = false
    this.notifyQueuedTasks()
    this.scheduleQueuedSend()
  }

  async discussEmergencyChange(id: string, input: string): Promise<{ ok: boolean; reply?: string; error?: string }> {
    const task = this.queued.find(entry => entry.id === id && entry.sessionId === this.currentId)
    if (!task || (!this.emergencyHeld && !task.handoff && !task.revisionStatus) || task.revisionStatus === 'confirming') {
      return { ok: false, error: '请选择一项等待继续或澄清的任务。' }
    }
    const cfg = this.getConfig()
    let apiKey = cfg.apiKey
    if (cfg.authType === 'import' && cfg.authSource) {
      const credentials = resolveImportedKey(cfg.authSource, cfg.providerName)
      if (!credentials.ok || !credentials.apiKey) return { ok: false, error: '无法读取当前模型的登录凭据。' }
      apiKey = credentials.apiKey
    }
    task.revisionStatus = 'confirming'
    this.notifyQueuedTasks()
    const messages: ChatMessage[] = [
      { role: 'system', content: '你正在与用户澄清暂停中的浏览器任务。只讨论要求，不执行。返回单个 JSON 对象，包含 confirmed（布尔值）、requirements（完整的最新任务要求，保留未更改的限制）、readOnly（布尔值，用户要求只读或禁止任何修改时为真）及 reply（面向用户的确认或追问）。有歧义时 confirmed 为 false。' },
      { role: 'user', content: `原任务：${task.text}\n已确认的改动：${task.revision?.requirements ?? '无'}` },
      ...(task.revisionHistory ?? []),
      { role: 'user', content: input }
    ]
    try {
      const result = await this.chatFn({ ...cfg, apiKey, messages, tools: [], signal: AbortSignal.timeout(60000) })
      const response = parseToolArguments(result.text)
      const data = response.ok ? response.value : undefined
      if (result.toolCalls.length || typeof data?.confirmed !== 'boolean' || typeof data.reply !== 'string' || !data.reply.trim() ||
          (data.confirmed && (typeof data.requirements !== 'string' || !data.requirements.trim() || typeof data.readOnly !== 'boolean'))) {
        return { ok: false, error: '模型未能确认要求，请重新描述任务限制。' }
      }
      task.revisionHistory = [...messages.slice(2), { role: 'assistant' as const, content: data.reply }].slice(-10)
      if (data.confirmed) {
        task.revision = { requirements: String(data.requirements), readOnly: data.readOnly === true }
        task.revisionStatus = 'ready'
      }
      return { ok: true, reply: data.reply }
    } catch (error) {
      return { ok: false, error: describeLlmError(error, 60000) }
    } finally {
      if (task.revisionStatus === 'confirming') task.revisionStatus = 'needs-detail'
      this.notifyQueuedTasks()
    }
  }

  /**
   * A human page annotation routed to the built-in agent (A5 calls this).
   * With a question it starts a run; without one it only records the text as
   * a user message so the next run still has the annotation in context.
   */
  injectAnnotation(
    text: string,
    meta: {
      question?: string
      summary: string
      url: string
      annotationId: string
      tool: 'rect' | 'circle' | 'arrow' | 'point'
      elementCount: number
      tabId?: number
    }
  ): void {
    this.pushUiEvent({
      kind: 'annotation',
      source: 'agent',
      annotationId: meta.annotationId,
      text,
      question: meta.question,
      tool: meta.tool,
      url: meta.url,
      summary: meta.summary,
      elementCount: meta.elementCount,
      id: this.nextId++,
      ts: Date.now()
    })
    if (meta.question) {
      // the annotation text carries the question — run it as a normal user turn
      void this.send(text, { tabId: meta.tabId }).catch((e) => {
        console.error('[agent] annotation run failed to start:', e)
        this.emit({ kind: 'session', status: 'error', error: (e as Error)?.message ?? String(e) })
      })
      return
    }
    if (this.running) this.annotationContext.push(text)
    else this.messages.push({ role: 'user', content: text })
    this.emit({ kind: 'text', role: 'user', partID: `u${++this.seq}`, text, done: true })
  }

  private flushAnnotationContext(): void {
    for (const text of this.annotationContext.splice(0)) this.messages.push({ role: 'user', content: text })
  }

  private emit(ev: AgentUiEvent | Omit<AgentTaskReportEvent, 'id' | 'sessionID' | 'messageID' | 'ts'>): void {
    this.pushUiEvent({
      ...ev,
      sessionID: 'builtin',
      messageID: 'builtin',
      id: this.nextId++,
      ts: Date.now()
    })
  }

  /** Append an already-shaped event (text/tool/session/annotation) to the log. */
  private pushUiEvent(full: Record<string, unknown>): void {
    // collapse streaming updates: replace the previous event with the same
    // (kind, partID) instead of appending every delta snapshot (otherwise a
    // long task persists hundreds of copies of the same growing message)
    const pid = full.partID as string | undefined
    const kind = full.kind as string | undefined
    let replaced = false
    if (pid && (kind === 'text' || kind === 'tool' || kind === 'task-report')) {
      for (let i = this.uiLog.length - 1; i >= 0; i--) {
        const e = this.uiLog[i] as { kind?: string; partID?: string }
        if (e.kind === kind && e.partID === pid) {
          this.uiLog[i] = full
          replaced = true
          break
        }
      }
    }
    if (!replaced) this.uiLog.push(full)
    if (this.uiLog.length > 600) this.uiLog.splice(0, this.uiLog.length - 600)
    this.schedulePersist()
    try {
      this.emitRaw(full)
    } catch {
      /* the window may be gone; never let emitting break the agent loop */
    }
  }

  /** A send that cannot start must keep the user's input visible in the panel. */
  private failSend(text: string, error: string, echo = true): { ok: false; error: string } {
    this.messages.push({ role: 'user', content: text })
    if (echo) this.emit({ kind: 'text', role: 'user', partID: `u${++this.seq}`, text, done: true })
    this.emit({ kind: 'session', status: 'error', error })
    return { ok: false, error }
  }

  /**
   * Race a tool call against the run signal so abort/watchdog always release the panel.
   *
   * 旧实现是 `const result = await p`（注释自认"keep the run active until it
   * settles"）。后果是一个永不 settle 的工具（例如 evaluate 里 `new Promise(()=>{})`、
   * 页面主线程死循环）会把整个 run 永久挂住：finally 不执行 → running 永远 true →
   * 后续消息只排队、切会话被拒、**tab owner 永不释放**，只能重启应用；
   * 而 watchdog 那段"面板状态已复位"在 catch 里，promise 不 settle 就永远到不了。
   *
   * 现在改为 race：abort 一响就抛 AbortedOperationError，由 cancelTools() 负责
   * 停掉具体操作。牺牲了"等它自己结束"的严格性，换回"锁一定会释放"。
   */
  private async awaitWithAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
      void p.catch(() => undefined)
      throw new AbortedOperationError()
    }
    let onAbort: (() => void) | null = null
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = (): void => reject(new AbortedOperationError())
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([p, aborted])
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
      // 走开时不要留下未处理的 rejection（工具可能在我们放弃后才失败）
      void p.catch(() => undefined)
    }
  }

  /**
   * Run one user turn. `opts.fromQueue` is set by the auto-send pump: the
   * queued bubble was already shown (with its "已排队" hint) when the message
   * arrived, so the resend must not echo it to the UI again. History is only
   * written here (never at queue time) so a queued message cannot leak into the
   * still-running turn's context.
   */
  async send(
    text: string,
    opts?: { fromQueue?: boolean; tabId?: number; interrupt?: boolean; task?: QueuedTaskEntry }
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.emergencyHeld) return { ok: false, error: 'AI 已急停，请点击「继续任务」' }
    const tabId = opts?.tabId ?? this.deps?.getActiveTabId?.() ?? undefined
    if (opts?.interrupt && this.running) {
      const done = this.activeDone
      this.abort()
      await done
    }
    if (this.running) {
      // busy: queue the message and let the user see it — it will be sent
      // automatically when the current run finishes
      const id = `q${++this.seq}`
      this.queued.push({ id, text, tabId, sessionId: this.currentId, paused: false })
      this.notifyQueuedTasks()
      this.emit({
        kind: 'text',
        role: 'user',
        partID: id,
        text: `${text}\n\n（已排队：将在当前任务完成后自动发送）`,
        done: true
      })
      return { ok: true }
    }
    const echo = !opts?.fromQueue
    const cfg = this.getConfig()
    if (!cfg.baseUrl || !cfg.model) {
      return this.failSend(text, '未配置模型：请在设置中填写 Base URL 和模型名', echo)
    }
    // resolve the runtime key: stored key, or imported from a local CLI login
    let apiKey = cfg.apiKey
    if (cfg.authType === 'import') {
      if (!cfg.authSource) {
        return this.failSend(
          text,
          '未配置模型：该配置选择了「导入凭据」，但未指定来源（codex / opencode）',
          echo
        )
      }
      const r = resolveImportedKey(cfg.authSource, cfg.providerName)
      if (!r.ok || !r.apiKey) {
        return this.failSend(text, `导入凭据不可用：${r.error ?? '未知错误'}`, echo)
      }
      apiKey = r.apiKey
    }
    // A1b adds idleTimeoutMs to the provider config; read it safely until then
    const idleTimeoutMs =
      (cfg as typeof cfg & { idleTimeoutMs?: number }).idleTimeoutMs ?? 120_000
    this.running = true
    this.stopRequested = false
    this.activeTask = opts?.task ?? { id: `run${++this.seq}`, text, tabId, sessionId: this.currentId, paused: false }
    const task = this.activeTask
    let ownedSubmissionId: string | undefined
    let pendingSubmissionId: string | undefined
    let possibleSubmissionTab: number | undefined
    let observedAfterPossibleSubmission = false
    try {
      pendingSubmissionId = this.submissionGuards?.get(task.sessionId)
      task.restoredSubmissionGuard = pendingSubmissionId ? true : undefined
    } catch {
      task.restoredSubmissionGuard = true
    }
    if (task.restoredSubmissionGuard) this.patchIncompleteToolCalls('（提交结果待核实，请检查原记录）')
    const evidence = task.evidence ??= { checks: [], observations: 0, omitted: 0, tabs: new Set() }
    const recordCheck = (tool: string, tabId: number | undefined, result: AgentTaskCheck['result']): AgentTaskCheck => {
      const check = { tool, ...(tabId != null ? { tabId } : {}), result }
      if (evidence.checks.length === 40) {
        evidence.checks.shift()
        evidence.omitted++
      }
      evidence.checks.push(check)
      if (tabId != null) evidence.tabs.add(tabId)
      return check
    }
    let resumedWrite = task.browserWrite
    const handoff = task.handoff
    task.handoff = undefined
    const ctl = new AbortController()
    this.abortCtl = ctl
    const pausedToolResult = (): string | undefined =>
      this.queued.some(task => task.id === this.activeTask?.id && task.sessionId === this.currentId)
        ? '（任务已暂停，已发出的操作结果待确认）'
        : undefined
    this.notifyQueuedTasks()
    this.activeDone = new Promise<void>((resolve) => { this.finishRun = resolve })
    this.deps?.onRunStart?.(tabId, { fromQueue: opts?.fromQueue, fromHandoff: Boolean(handoff) })
    // global watchdog: a run must never leave the panel stuck on "working"
    // (re-armed per auto-continue round so long multi-round tasks still get a
    // fresh 15-minute budget)
    const watchdogMs = 15 * 60_000
    let watchdogFired = false
    let watchdog: ReturnType<typeof setTimeout> | undefined
    const armWatchdog = (): void => {
      clearTimeout(watchdog)
      watchdog = setTimeout(() => {
        watchdogFired = true
        this.deps?.cancelTools?.()
        try {
          ctl.abort()
        } catch {
          /* ignore */
        }
      }, watchdogMs)
    }
    armWatchdog()
    this.emit({ kind: 'session', status: 'busy' })
    // name the conversation after its first user message
    const cur = this.currentSession()
    if (cur && (cur.title === '新对话' || !cur.title)) {
      const t = text.replace(/\s+/g, ' ').trim().slice(0, 30)
      if (t) cur.title = t
    }
    // refresh the system prompt so newly enabled/installed skills are visible
    if (this.messages[0]?.role === 'system') {
      this.messages[0] = { role: 'system', content: buildSystemPrompt() }
    }
    const taskText = task.revision?.requirements ?? text
    this.messages.push({
      role: 'user',
      content: (handoff
        ? `我已交回任务：\n${taskText}\n请先重新观察标签页 ${handoff.tabId}，核对我是否完成了这一步：${handoff.step}\n核对后从下一步继续。`
        : opts?.task?.started
        ? `我已恢复这个任务：\n${taskText}\n请先重新观察页面并核对上一步结果。已发出的操作可能已经生效，确认结果后再继续，避免重复执行。`
        : taskText) + (task.uncertainWrite || task.restoredSubmissionGuard
        ? '\n上一次提交结果仍未知。请先确认原记录，再重开它核对已保存的数据。本轮只做核对，禁止再次执行写入或提交。' : '')
    })
    if (echo) {
      this.emit({ kind: 'text', role: 'user', partID: `u${++this.seq}`, text, done: true })
    }
    // Make the conversation available on restart even if its first action is interrupted.
    const savedForRecovery = !this.submissionGuards || this.persistNow()
    let sessionError = false
    let proposed = false
    try {
      const verifyHandoff = async (): Promise<void> => {
        if (!task.handoffRecord && !handoff) return
        if (await this.awaitWithAbort(this.checkHandoffRecord(task), ctl.signal)) return
        task.handoff = task.handoffRecord?.detail ?? handoff
        this.setTaskPaused(task.id, true)
        throw new AbortedOperationError()
      }
      if (task.handoffRecord || handoff) await verifyHandoff()
      const allowedRead = (name: string): boolean => OBSERVATION_TOOLS.has(name) || RESUME_DISCOVERY_TOOLS.has(name)
      const tools = buildOpenAiTools(name => (!task.revision?.readOnly || allowedRead(name)) && (this.deps?.isToolAvailable?.(name) ?? true))
      const MAX_STEPS = 60
      const extraRounds = Math.max(0, Math.min(5, Math.floor(this.getAutoContinueRounds?.() ?? 0)))
      let parseFailures = 0
      let staleKey = ''
      let staleCount = 0
      let reachedStepLimit = false
      let round = 0
      const visionEnabled = cfg.protocol === 'openai-responses' && cfg.imageInput === true
      let nextImage: { message: ChatMessage; image: NonNullable<ChatMessage['toolImage']> } | undefined
      // Outer rounds: one normal run plus up to `extraRounds` auto-continues
      // after the per-run step cap. Each round re-arms the watchdog.
      roundLoop: for (;;) {
        round++
        parseFailures = 0
        reachedStepLimit = false
        for (let step = 0; step < MAX_STEPS; step++) {
        if (ctl.signal.aborted) break
        this.flushAnnotationContext()
        const partID = `a${++this.seq}`
        let acc = ''
        const attachment = nextImage
        nextImage = undefined
        const { text: assistantText, toolCalls } = await this.chatFn({
          protocol: cfg.protocol,
          baseUrl: cfg.baseUrl,
          apiKey,
          model: cfg.model,
          messages: modelContext(this.messages, attachment),
          tools,
          signal: ctl.signal,
          idleTimeoutMs,
          authType: cfg.authType,
          authSource: cfg.authSource,
          allowCustomHost: cfg.allowCustomHost,
          onTextDelta: (d) => {
            if (ctl.signal.aborted) return
            acc += d
            this.emit({ kind: 'text', role: 'assistant', partID, text: stripThink(acc), done: false })
          }
        })
        if (ctl.signal.aborted) break
        if (assistantText && assistantText !== acc) {
          acc = assistantText
        }
        if (acc) this.emit({ kind: 'text', role: 'assistant', partID, text: stripThink(acc), done: true })

        if (toolCalls.length === 0) {
          proposed = Boolean(stripThink(assistantText || '').trim())
          if (!assistantText || !assistantText.trim()) {
            // the model ended the turn with neither text nor tool calls —
            // surface it instead of silently stopping (looks like a hang)
            this.emit({
              kind: 'text',
              role: 'assistant',
              partID,
              text: '（模型返回了空响应，本次任务已结束。可以重试或换个模型。）',
              done: true
            })
          }
          this.messages.push({ role: 'assistant', content: stripThink(assistantText || '') })
          break
        }

        this.messages.push({
          role: 'assistant',
          content: assistantText ? stripThink(assistantText) : null,
          tool_calls: toolCalls
        })
        let recoveryObserved = false
        for (const call of toolCalls) {
          if (ctl.signal.aborted) break
          const tPart = `t${++this.seq}`
          const parsed = parseToolArguments(call.function.arguments)
          if (!parsed.ok) {
            // weak local models produce almost-JSON: tell the model explicitly
            // so it can correct itself instead of silently executing with {}
            parseFailures++
            this.emit({
              kind: 'tool',
              partID: tPart,
              tool: call.function.name,
              callID: call.id,
              status: 'error',
              output: parsed.error
            })
            this.messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: `参数解析失败：${parsed.error}。请重新调用该工具，arguments 必须是合法的 JSON 对象。`
            })
            if (parseFailures >= 3) {
              throw new ToolArgsAbortError(
                parsed.reason === 'truncated'
                  ? '模型响应被截断导致工具参数不完整'
                  : '模型输出格式不符合工具调用规范'
              )
            }
            continue
          }
          parseFailures = 0
          const args = parsed.value
          this.emit({
            kind: 'tool',
            partID: tPart,
            tool: call.function.name,
            callID: call.id,
            status: 'running',
            input: args
          })
          let resultText = ''
          let isErr = false
          let toolImage: ChatMessage['toolImage']
          let observationScope: string | undefined
          let dispatchedWrite: BrowserWrite | undefined
          try {
            const name = call.function.name
            task.lastTool = name
            if (task.handoffRecord || handoff) await verifyHandoff()
            const observation = OBSERVATION_TOOLS.has(name)
            const requestedTab = typeof args.tabId === 'number' ? args.tabId : undefined
            const readOnly = allowedRead(name) && !(name === 'get_console' && args.clear === true)
            if ((task.uncertainWrite || task.restoredSubmissionGuard) && !readOnly &&
                !['navigate', 'request_human_step'].includes(name)) {
              resultText = '提交结果仍待核实。可以重开原记录并读取已保存的数据，本轮不能再次写入或提交。'
              isErr = true
            } else if (task.handoffRecord && !readOnly && name !== 'request_human_step' &&
                (!task.handoffRecord.identity || !HANDOFF_RECORD_ACTIONS.has(name) || args.frame != null)) {
              resultText = '须在原业务记录上继续。当前无法核验此操作的目标，请用户核对原记录并处理这一步。'
              isErr = true
            } else if (task.revision?.readOnly && !readOnly) {
              resultText = '这项任务已设为只读。该操作已拦截。'
              isErr = true
            } else if (resumedWrite && !observation && !RESUME_DISCOVERY_TOOLS.has(name)) {
              resultText = '上一步结果待确认。恢复后请先读取任务页面，再决定是否继续修改或提交。'
              isErr = true
            } else if (name === 'request_human_step') {
              const request = humanStepInput.safeParse(args)
              const taskTab = this.deps?.getTaskTabId?.() ?? tabId
              const targetUrl = taskTab == null ? undefined : this.deps?.getTabUrl?.(taskTab)
              if (!request.success || taskTab == null || (this.deps?.getTabUrl && !targetUrl)) {
                resultText = '需要有效的任务标签页，并说明已完成的工作和要人工完成的一步。'
                isErr = true
              } else {
                const identity = task.handoffRecord ? task.handoffRecord.identity
                  : await this.awaitWithAbort(this.deps?.getTabRecordIdentity?.(taskTab).catch(() => undefined) ?? Promise.resolve(undefined), ctl.signal)
                task.handoff = { ...request.data, tabId: taskTab }
                task.handoffUrl = targetUrl
                task.handoffRecord = { tabId: taskTab, identity, detail: task.handoff }
                if (task.browserWrite?.tabId !== taskTab) task.browserWrite = { tool: name, tabId: taskTab }
                resultText = `已暂停当前任务，等待用户操作标签页 ${taskTab} 并交回。\n已完成：${request.data.completed}\n请用户完成：${request.data.step}${request.data.uncertain ? `\n待核对：${request.data.uncertain}` : ''}`
              }
            } else {
              const verifyClose = name === 'list_tabs' && resumedWrite?.tool === 'close_tab'
              const matchesTab = requestedTab == null || resumedWrite?.tabId == null || requestedTab === resumedWrite.tabId
              if (resumedWrite?.pending && (verifyClose || (observation && (matchesTab || resumedWrite.tool === 'new_tab')))) {
                // A canceled run can finish before the browser returns its receipt.
                // Give that receipt a bounded wait before observing the page again.
                let timer: ReturnType<typeof setTimeout> | undefined
                try {
                  const settled = resumedWrite.pending.then(() => true, () => true)
                  const timeout = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 2000) })
                  if (!await this.awaitWithAbort(Promise.race([settled, timeout]), ctl.signal)) {
                    throw new Error('上一步浏览器操作仍在收尾，请稍后重新读取任务页面。')
                  }
                } finally {
                  clearTimeout(timer)
                }
              }
              const recoveryTab = name === 'list_tabs' ? undefined : task.handoffRecord?.tabId ?? resumedWrite?.tabId ?? task.uncertainWrite?.tabId
              if (recoveryTab != null && requestedTab != null && requestedTab !== recoveryTab) {
                throw new Error(`上一步结果待确认。请先读取执行该操作的标签页 ${recoveryTab}。`)
              }
              const scopedInput = recoveryTab == null ? args : { ...args, tabId: recoveryTab }
              const input = name === 'get_html' ? {
                ...scopedInput, maxChars: Math.min(Number(args.maxChars) || DEFAULT_HTML_CHARS, TOOL_RESULT_LIMIT - 256)
              } : scopedInput
              const toolTab = name === 'new_tab' ? undefined : recoveryTab ?? requestedTab ?? this.deps?.getTaskTabId?.() ?? tabId
              if (toolTab != null) task.tabId = toolTab
              this.notifyQueuedTasks()
              const writeCheck = BROWSER_WRITES.has(name) ? recordCheck(name, toolTab, 'unverified') : undefined
              const modelImage = visionEnabled && name === 'screenshot'
              const verifyRecord = task.handoffRecord && !readOnly ? verifyHandoff : undefined
              const options = modelImage || recoveryTab != null ? { strictTab: true,
                ...(modelImage ? { forwardScreenshotPixels: true } : {}), ...(verifyRecord ? { verifyRecord } : {}) } : undefined
              const potentialSubmission = maySubmit(name, args)
              if (potentialSubmission) {
                if (this.submissionGuards && !ownedSubmissionId) {
                  try {
                    if (!savedForRecovery) throw new Error('会话尚未保存')
                    ownedSubmissionId = pendingSubmissionId = this.submissionGuards.set(task.sessionId)
                  } catch {
                    task.restoredSubmissionGuard = true
                    this.notifyQueuedTasks()
                    throw new Error('无法建立提交恢复保护。已停止此操作，请核实是否有未确认的提交。')
                  }
                }
                possibleSubmissionTab = toolTab
                observedAfterPossibleSubmission = false
              }
              const pending = this.executeTool(name, input, ctl.signal, options)
              if (BROWSER_WRITES.has(name)) {
                const write: BrowserWrite = { tool: name, tabId: toolTab, pending, maySubmit: potentialSubmission }
                dispatchedWrite = write
                task.browserWrite = write
                void pending.then(result => {
                  write.pending = undefined
                  if (name === 'new_tab') {
                    const receipt = parseToolArguments(extractResultText(result))
                    if (receipt.ok && typeof receipt.value.tabId === 'number') write.tabId = receipt.value.tabId
                  }
                }, () => { write.pending = undefined })
              }
              const res = await this.awaitWithAbort(pending, ctl.signal)
              resultText = extractResultText(res)
              isErr = !!res.isError
              if (!isErr && toolTab != null && REPEATABLE_READS.has(name) &&
                  resultText.length >= 400 && resultText.length <= TOOL_RESULT_LIMIT) {
                const scopeArgs = Object.entries(input).filter(([key]) => key !== 'tabId').sort(([a], [b]) => a.localeCompare(b))
                observationScope = JSON.stringify([name, toolTab, scopeArgs])
              }
              const image = modelImage && !isErr ? res.content.find(item => item.type === 'image' && item.mimeType === 'image/png') : undefined
              if (image?.type === 'image' && image.data.length <= 4 * 1024 * 1024) {
                toolImage = { mimeType: 'image/png', data: image.data }
                resultText = extractResultText(res, true)
              }
              if (writeCheck) {
                const receipt = parseToolArguments(resultText)
                if (dispatchedWrite?.maySubmit && ((isErr && OUTCOME_UNKNOWN.test(resultText)) ||
                    (receipt.ok && receipt.value.performed === true && receipt.value.cancelled === true))) {
                  task.uncertainWrite ??= dispatchedWrite
                  writeCheck.result = 'submission-unverified'
                  this.notifyQueuedTasks()
                } else if (isErr) writeCheck.result = 'error'
                else if (receipt.ok) {
                  if (name === 'new_tab' && typeof receipt.value.tabId === 'number') {
                    writeCheck.tabId = receipt.value.tabId
                    evidence.tabs.add(receipt.value.tabId)
                  }
                  if (name === 'type' && receipt.value.filled === true && receipt.value.readBackVerified === true) {
                    writeCheck.result = 'field-verified'
                    if (receipt.value.submitted === true) {
                      task.uncertainWrite ??= dispatchedWrite
                      recordCheck(name, toolTab, 'submission-unverified')
                      this.notifyQueuedTasks()
                    }
                  }
                }
              } else if (!isErr && (observation || (name === 'screenshot' && res.content.some(item => item.type === 'image')))) {
                evidence.observations++
                if (toolTab != null) evidence.tabs.add(toolTab)
                if (name === 'read_value' && typeof args.expected === 'string') {
                  const receipt = parseToolArguments(resultText)
                  if (receipt.ok && typeof receipt.value.matchedExpected === 'boolean') {
                    recordCheck(name, toolTab, receipt.value.matchedExpected ? 'field-verified' : 'value-mismatch')
                  }
                }
              }
              if (!isErr && observation && task.browserWrite) {
                if (ownedSubmissionId && possibleSubmissionTab === toolTab) observedAfterPossibleSubmission = true
                const observedTab = this.deps?.getTaskTabId?.() ?? recoveryTab ?? requestedTab ?? tabId
                if (task.browserWrite.tabId == null || observedTab === task.browserWrite.tabId) {
                  if (resumedWrite) recoveryObserved = true
                  else task.browserWrite = undefined
                }
              }
              if (!isErr && verifyClose && resumedWrite?.tabId != null && confirmsTabClosed(resultText, resumedWrite.tabId)) {
                recoveryObserved = true
              }
            }
          } catch (e) {
            const stopped =
              e instanceof AbortedOperationError ||
              (e as Error)?.name === 'AbortError' ||
              ctl.signal.aborted
            if (stopped) {
              // the run was stopped (user abort / watchdog): do not write an
              // error into the history — patchIncompleteToolCalls fills it
              this.emit({
                kind: 'tool',
                partID: tPart,
                tool: call.function.name,
                callID: call.id,
                status: 'error',
                input: args,
                output: pausedToolResult() ?? '（操作已停止）'
              })
              throw new AbortedOperationError()
            }
            resultText = `工具执行失败: ${(e as Error)?.message ?? String(e)}`
            isErr = true
            if (dispatchedWrite?.maySubmit && OUTCOME_UNKNOWN.test(resultText)) {
              task.uncertainWrite ??= dispatchedWrite
              recordCheck(dispatchedWrite.tool, dispatchedWrite.tabId, 'submission-unverified')
              this.notifyQueuedTasks()
            }
          }
          this.emit({
            kind: 'tool',
            partID: tPart,
            tool: call.function.name,
            callID: call.id,
            status: isErr ? 'error' : 'completed',
            input: args,
            output: truncateWithMarker(resultText, 2000)
          })
          const toolMessage: AgentHistoryMessage = {
            role: 'tool',
            tool_call_id: call.id,
            content: truncateWithMarker(resultText, TOOL_RESULT_LIMIT),
            ...(!isErr && observationScope ? { observationScope } : {})
          }
          this.messages.push(toolMessage)
          // Retrying a stale target verbatim cannot establish that it is safe
          // to write. A different observation or target resets the streak.
          const stale = isErr && /元素已被改动|请重新 snapshot|目标被遮挡|请重新观察页面/.test(resultText)
          const key = stale ? JSON.stringify([call.function.name, args]) : ''
          staleCount = !stale ? 0 : key === staleKey ? staleCount + 1 : 1
          staleKey = key
          if (staleCount >= 3) {
            throw new ToolArgsAbortError('连续三次定位同一目标失败，已停止重复调用。请检查遮挡或页面变化，再让 AI 重新观察。')
          }
          if (toolImage) nextImage = { message: toolMessage, image: toolImage }
          if (!isErr && call.function.name === 'request_human_step' && task.handoff &&
              this.setTaskPaused(task.id, true)) {
            throw new AbortedOperationError()
          }
        }
        // Calls in the same response were chosen before the model saw the read result.
        if (recoveryObserved) {
          task.browserWrite = undefined
          resumedWrite = undefined
        }
        if (step === MAX_STEPS - 1) reachedStepLimit = true
        }
        if (reachedStepLimit && !ctl.signal.aborted && round <= extraRounds) {
          const note = `已达到第 ${round} 轮 60 步上限，自动续接（共 ${extraRounds + 1} 轮）…`
          this.messages.push({ role: 'assistant', content: note })
          this.emit({
            kind: 'text',
            role: 'assistant',
            partID: `a${++this.seq}`,
            text: note,
            done: true
          })
          this.messages.push({ role: 'user', content: '（自动续接）请从当前进度继续完成任务。' })
          armWatchdog()
          continue roundLoop
        }
        break
      }
      if (reachedStepLimit && !ctl.signal.aborted) {
        const msg = `已达到单轮 60 步上限（共 ${round} 轮），任务可能尚未完成；可继续发消息让 AI 接着做`
        this.messages.push({ role: 'assistant', content: msg })
        this.emit({
          kind: 'text',
          role: 'assistant',
          partID: `a${++this.seq}`,
          text: msg,
          done: true
        })
      }
    } catch (e) {
      const err = e as Error
      if (watchdogFired) {
        const msg = '任务超时：运行超过 15 分钟，已自动中断（模型或工具可能卡住），面板状态已复位。'
        this.patchIncompleteToolCalls('（操作超时已中止）')
        this.messages.push({ role: 'assistant', content: `（${msg}）` })
        this.emit({ kind: 'session', status: 'error', error: msg })
        sessionError = true
      } else if (err?.name === 'AbortError' || ctl.signal.aborted) {
        this.patchIncompleteToolCalls(pausedToolResult())
      } else if (e instanceof ToolArgsAbortError) {
        // The turn dies mid-tool-call: without patching, the assistant message
        // keeps `tool_calls` with no matching `tool` messages, which is an
        // invalid history — the next request 400s AND the bad state has already
        // been persisted, bricking the session.
        this.patchIncompleteToolCalls()
        // already a user-facing explanation — emit as-is
        this.emit({ kind: 'session', status: 'error', error: err.message })
        sessionError = true
      } else {
        // never store the raw API error as a chat message; log it and emit a
        // short Chinese attribution instead
        console.error('[agent] run failed:', e)
        const msg = describeLlmError(e, idleTimeoutMs)
        this.emit({ kind: 'session', status: 'error', error: msg })
        sessionError = true
      }
    } finally {
      clearTimeout(watchdog)
      if (ownedSubmissionId && !task.uncertainWrite && !sessionError &&
          ((proposed && !ctl.signal.aborted) || (task.handoff && observedAfterPossibleSubmission))) {
        try {
          if (this.submissionGuards?.clear(task.sessionId, ownedSubmissionId)) pendingSubmissionId = undefined
        } catch {
          // Leave the protection in place if the marker cannot be cleared.
          task.restoredSubmissionGuard = true
        }
      }
      if (evidence.checks.length || evidence.observations || pendingSubmissionId) {
        this.emit({
          kind: 'task-report', partID: `report-${task.id}`,
          state: sessionError ? 'failed' : ctl.signal.aborted ? 'stopped' : proposed ? 'proposed' : 'incomplete',
          checks: evidence.checks.map(check => ({ ...check })), observations: evidence.observations,
          tabs: [...evidence.tabs], omitted: evidence.omitted,
          ...(pendingSubmissionId ? { pendingSubmissionId } : {})
        })
      }
      this.flushAnnotationContext()
      this.running = false
      this.abortCtl = null
      this.activeTask = null
      this.notifyQueuedTasks()
      this.deps?.onRunEnd?.()
      this.finishRun?.()
      this.finishRun = null
      this.activeDone = null
      // a session error event is the terminal event for the panel (it also
      // clears the busy state); an extra idle would mask the error
      if (!sessionError) this.emit({ kind: 'session', status: 'idle' })
      this.persistNow()
      if (this.emergencyHeld) {
        this.notifyQueuedTasks()
      } else if (this.stopRequested) {
        // a stopped run never auto-resends, including messages queued in the
        // small window between abort() and this finally
        this.discardUnpausedQueuedTasks()
        this.notifyQueuedTasks()
      } else {
        this.scheduleQueuedSend()
      }
    }
    return { ok: true }
  }

  /** After an abort/timeout, keep the history valid for the next request. */
  private patchIncompleteToolCalls(reason = '（用户中止了操作）'): void {
    let idx = -1
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]
      if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
        idx = i
        break
      }
      if (m.role === 'tool') continue
      break
    }
    if (idx < 0) return
    const callIds = this.messages[idx].tool_calls!.map((c) => c.id)
    const resolved = new Set(
      this.messages
        .slice(idx + 1)
        .filter((m) => m.role === 'tool')
        .map((m) => m.tool_call_id)
    )
    for (const id of callIds) {
      if (!resolved.has(id)) {
        this.messages.push({ role: 'tool', tool_call_id: id, content: reason })
      }
    }
  }
}
