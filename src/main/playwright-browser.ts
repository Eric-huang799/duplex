/// <reference lib="dom" />
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { chromium, type Browser, type ElementHandle, type Frame, type FrameLocator, type Page, type Locator } from 'playwright-core'
import type { Tab } from './tabs'
import * as cdp from './cdp'
import * as scripts from './page-scripts'
import { currentCaller } from './collaboration'
import { interruptibleSleep, operationSignal, TASK_PAUSE_REASON } from './interrupt'
import { overlaySend } from './overlay'
import {
  isRefTarget,
  parseRefTarget,
  refRegistry,
  type RefFingerprint,
  type RefRegistry
} from './ref-registry'

let userDataDir = ''
let connection: Promise<Browser> | null = null
const pages = new Map<number, Page>()

export function configurePlaywright(directory: string): void { userDataDir = directory }

export async function closePlaywright(): Promise<void> {
  const current = connection
  connection = null
  pages.clear()
  if (current) await (await current).close().catch(() => undefined)
}

/**
 * 让 `evaluate` 同时接受"裸表达式"和"带 return 的语句块"。
 *
 * 脚本会被拼进一个 async 箭头函数体里执行，所以裸表达式（`document.title`）
 * 的求值结果会被丢掉、返回 undefined。小模型尤其常犯这个错，然后拿到
 * "returned undefined" 却不知道原因。这里先用 `new Function` 做**静态语法
 * 检查**（不执行）：能作为表达式解析就补上 `return (...)`，否则原样执行。
 */
export function wrapEvaluateScript(script: string): string {
  if (/\breturn\b/.test(script)) return script
  try {
    // 只做解析、不执行。包在 async 箭头里，这样 `await x` 这类表达式也能通过语法检查
    // （脚本实际运行在 async 函数体内）。
    new Function(`return (async () => (${script}))`)
    return `return (${script})`
  } catch {
    return script
  }
}

function checkCancelled(): void {
  if (operationSignal()?.aborted) throw new Error('操作已被用户中断，请等待下一步指示')
}

function isCancelled(): boolean {
  return operationSignal()?.aborted === true
}

/**
 * 动作**已经发出去之后**才发现被取消：绝不能说"没执行"。
 *
 * 原来的实现统一在动作后调 `checkCancelled()` 抛"操作已被用户中断"，
 * 调用方（AI / MCP 客户端）据此认为什么都没发生并重试——于是提交/购买/删除
 * 按钮被点两次。取消只应阻止**尚未发出**的动作；已经落地的动作必须如实报告。
 */
function performedButCancelled(
  what: string,
  payload: Record<string, unknown>
): Record<string, unknown> {
  return {
    ...payload,
    performed: true,
    cancelled: true,
    retryable: false,
    note: `${what}已经执行（页面状态可能已改变）。取消发生在动作之后，请先重新 observe 页面，不要重试这个动作。`
  }
}

async function browser(): Promise<Browser> {
  checkCancelled()
  if (!connection) {
    connection = (async () => {
      if (!userDataDir) throw new Error('Playwright 页面连接尚未配置')
      const deadline = Date.now() + 5000
      let port = ''
      while (Date.now() < deadline) {
        try { port = (await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0] } catch {}
        if (/^\d+$/.test(port)) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (!port) throw new Error('未找到 Chromium 调试端口，请重新启动 Duplex')
      const connected = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 })
      connected.on('disconnected', () => { connection = null; pages.clear() })
      return connected
    })().catch(error => { connection = null; throw error })
  }
  const connected = await connection
  checkCancelled()
  return connected
}

export async function pageForTab(tab: Tab): Promise<Page> {
  checkCancelled()
  const cached = pages.get(tab.id)
  if (cached && !cached.isClosed()) return cached
  const connected = await browser()
  const expected = await cdp.cdp(tab, 'Target.getTargetInfo')
  // Electron can open and navigate a tab before the connected Playwright
  // client has processed the event announcing the new CDP target.
  const deadline = Date.now() + 1500
  do {
    for (const context of connected.contexts()) {
      for (const page of context.pages()) {
        checkCancelled()
        if (page.isClosed()) continue
        const session = await context.newCDPSession(page)
        try {
          const actual = await session.send('Target.getTargetInfo')
          if (actual.targetInfo.targetId === expected.targetInfo.targetId) {
            pages.set(tab.id, page)
            return page
          }
        } finally { await session.detach().catch(() => undefined) }
      }
    }
    await interruptibleSleep(50)
    checkCancelled()
  } while (Date.now() < deadline)
  throw new Error(`无法连接标签页 ${tab.id} 的 Chromium 页面`)
}

/** Ref parsing needs to know which tab and which agent (namespace) is acting. */
export interface RefScope {
  tabId: number
  actorId: string
  /** Test seam; production uses the process-wide registry. */
  registry?: RefRegistry
  authorizeFrame?: FrameAuthorizer
}

export type FrameAuthorizer = (url: string) => Promise<void>

function frameExpression(expression: string, url: string): string {
  return `location.href === ${JSON.stringify(url)} ? (${expression}) : null`
}

async function authorizeFrame(frame: Frame, url: string, authorize?: FrameAuthorizer): Promise<void> {
  if (!authorize || !/^(https?:\/\/|about:(?:blank|srcdoc)$)/i.test(url)) {
    throw new Error('无法按站点权限访问这个 iframe 地址')
  }
  if (frame.isDetached() || frame.url() !== url) throw new Error('iframe 已换页，请重新 snapshot')
  await authorize(url)
  checkCancelled()
  if (frame.isDetached() || frame.url() !== url) throw new Error('iframe 已换页，请重新 snapshot')
}

export async function snapshotFrame(tab: Tab, selector: string, expression: string, scope: RefScope) {
  const page = await pageForTab(tab)
  const locator = isRefTarget(selector)
    ? await locatorForTarget(page, selector, scope)
    : page.locator(selector)
  const element = await locator.elementHandle({ timeout: 1500 })
  try {
    const handle = await element.contentFrame()
    if (!handle) throw new Error('目标不是已加载的 iframe，请重新 snapshot')
    const url = handle.url()
    await authorizeFrame(handle, url, scope.authorizeFrame)
    const raw = await handle.evaluate(frameExpression(expression, url)) as string | null
    checkCancelled()
    if (!raw || handle.isDetached() || handle.url() !== url) throw new Error('iframe 已换页，请重新 snapshot')
    return { raw, frame: { handle, url } }
  } finally { await element.dispose().catch(() => undefined) }
}

interface RefProbeResult {
  error?: string
  documentToken?: string
  fingerprint?: RefFingerprint
}

/**
 * CSS pierces open shadow roots; `iframe-selector >>> inner-selector` enters frames.
 *
 * For snapshot refs the main-process registry owns the namespace and fingerprint:
 * the prefixed form is rejected for the wrong caller before the page is touched,
 * and the page is probed read-only so the stored fingerprint can be re-checked.
 */
export async function locatorForTarget(
  page: Page,
  target: string,
  scope?: RefScope
): Promise<Locator> {
  checkCancelled()
  const parsed = parseRefTarget(target)
  if (parsed.kind === 'ref') {
    if (!scope) throw new Error('内部错误：解析 snapshot ref 需要标签与调用者信息')
    const registry = scope.registry ?? refRegistry
    const claim = registry.claim(scope.tabId, scope.actorId, target)
    const frame = claim.snapshot.frame
    if (frame) await authorizeFrame(frame.handle, frame.url, scope.authorizeFrame)
    const context = frame?.handle ?? page
    const markValidatedRef = async (): Promise<string[] | null> => {
      const expression = scripts.buildRefProbeScript(claim.baseRef)
      const probe = (await context.evaluate(frame ? frameExpression(expression, frame.url) : expression)) as RefProbeResult | null
      if (!probe || probe.error || !probe.fingerprint) {
        if (probe?.error === 'detached') {
          throw new Error(`ref "${claim.baseRef}" 已失效：元素已从页面移除，请重新 snapshot。`)
        }
        throw new Error(
          `ref "${claim.baseRef}" 在当前页面中不存在（页面可能已导航/刷新，或快照已被清理）；请重新 snapshot。`
        )
      }
      registry.validate(claim, probe.documentToken ?? '', probe.fingerprint)
      return context.evaluate(({ ref, expectedUrl }) => {
        if (expectedUrl !== undefined && location.href !== expectedUrl) return null
        const state = (window as unknown as {
          __cobrowse?: { refMap?: Map<string, Element>; frameIds?: WeakMap<Element, string>; nextFrameId?: number }
        }).__cobrowse
        const el = state?.refMap?.get(ref)
        if (!state || !el?.isConnected) return null
        const framePath: string[] = []
        let owner = el.ownerDocument
        while (owner !== document) {
          const view = owner.defaultView
          const host = view?.frameElement as HTMLIFrameElement | null
          if (!host?.isConnected || host.contentDocument !== owner || view?.origin !== window.origin) return null
          const ids = state.frameIds ??= new WeakMap()
          let id = ids.get(host)
          if (!id) {
            state.nextFrameId = (state.nextFrameId ?? 0) + 1
            id = `${ref}-${state.nextFrameId}`
            ids.set(host, id)
          }
          host.setAttribute('data-duplex-frame-ref', id)
          framePath.unshift(id)
          owner = host.ownerDocument
        }
        el.setAttribute('data-duplex-ref', ref)
        return framePath
      }, { ref: claim.baseRef, expectedUrl: frame?.url })
    }
    // Electron's in-process snapshot can observe the new document before CDP's
    // execution context catches up. Revalidate before dispatching any action.
    const marked = await markValidatedRef().catch(async (error: unknown) => {
      if (!(error instanceof Error) || !/Execution context was destroyed/i.test(error.message)) throw error
      await interruptibleSleep(50)
      checkCancelled()
      return markValidatedRef()
    })
    if (!marked) {
      throw new Error(`ref "${claim.baseRef}" 在定位前消失，请重新 snapshot。`)
    }
    let locatorContext: Page | Frame | FrameLocator = context
    for (const id of marked) locatorContext = locatorContext.frameLocator(`iframe[data-duplex-frame-ref="${id}"]`)
    return locatorContext.locator(`[data-duplex-ref="${claim.baseRef}"]`)
  }
  const parts = target.split(/\s+>>>\s+/)
  if (parts.length === 1) return page.locator(target).first()
  let root: Page | Locator = page
  for (const selector of parts.slice(0, -1)) {
    const el = await root.locator(selector).first().elementHandle({ timeout: 1500 })
    try {
      const frame = await el.contentFrame()
      const id = await el.evaluate((element, candidate) => {
        const child = (element as HTMLIFrameElement).contentDocument
        if (!child || child.defaultView?.origin !== window.origin || !child.documentElement) return null
        const attribute = 'data-duplex-frame-document'
        const existing = child.documentElement.getAttribute(attribute)
        if (existing && /^[a-f0-9-]{36}$/.test(existing)) return existing
        child.documentElement.setAttribute(attribute, candidate)
        return candidate
      }, randomUUID())
      if (!frame || !id) throw new Error('跨源 iframe 请先用 snapshot 的 frame 参数取得元素编号，再执行操作')
      root = frame.locator(`html[data-duplex-frame-document="${id}"]`)
    } finally { await el.dispose().catch(() => undefined) }
    checkCancelled()
  }
  return root.locator(parts[parts.length - 1]).first()
}

async function humanScrolling(page: Page): Promise<boolean> {
  checkCancelled()
  return page.evaluate(() => Number(document.documentElement.getAttribute('data-duplex-human-scroll-until')) > Date.now())
}

type InputMarker = { kind: string; target?: string; x?: number; y?: number; key?: string; keys?: string[]; text?: string; editTarget?: string; gestureId?: string; pointerDowns?: number }

export function chordEventKeys(chord: string): string[] {
  const aliases: Record<string, string> = { Ctrl: 'Control', ControlOrMeta: process.platform === 'darwin' ? 'Meta' : 'Control', Cmd: 'Meta', Command: 'Meta', Space: ' ', Esc: 'Escape' }
  return [...new Set(chord.split('+').flatMap(token => {
    const key = aliases[token] ?? (/^Key[A-Z]$/.test(token) ? token.slice(3) : /^Digit\d$/.test(token) ? token.slice(5) : token)
    return key.length === 1 ? [key, key.toLowerCase(), key.toUpperCase()] : [key]
  }))]
}

/** Only the dispatch phase is marked; automatic waiting stays observable to humans. */
async function withAiInput<T>(page: Page, marker: InputMarker, action: () => Promise<T>, target?: Locator): Promise<T> {
  checkCancelled()
  const marked: Frame[] = []
  let editor: ElementHandle | undefined
  try {
    let frames = page.frames()
    if (target) {
      const element = await target.elementHandle({ timeout: 1000 })
      try {
        const frame = await element.ownerFrame()
        if (!frame) throw new Error('输入目标所在的文档已关闭，请重新 snapshot')
        frames = [frame]
        if (marker.kind === 'type' || marker.kind === 'process-type') {
          const id = randomUUID()
          editor = await element.evaluateHandle((el, id) => {
            let host = el
            if (el instanceof HTMLElement && el.isContentEditable &&
                !(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
              // Input events for an editable descendant are dispatched at its editing host.
              while (host.parentElement?.isContentEditable) host = host.parentElement
            }
            host.setAttribute('data-duplex-ai-edit', id)
            return host
          }, id)
          marker = { ...marker, editTarget: id }
        }
      } finally { await element.dispose().catch(() => undefined) }
    }
    for (const frame of frames) {
      let value = marker
      if (frame.parentFrame() && marker.x != null && marker.y != null) {
        const host = await frame.frameElement()
        try {
          const box = await host.boundingBox()
          const border = await host.evaluate(el => ({ x: (el as Element).clientLeft, y: (el as Element).clientTop }))
          if (box) value = { ...marker, x: marker.x - box.x - border.x, y: marker.y - box.y - border.y }
        } finally { await host.dispose() }
      }
      await frame.evaluate(value => {
        const win = window as any
        win.__duplexAiInputDepth = (win.__duplexAiInputDepth || 0) + 1
        document.documentElement.setAttribute('data-duplex-ai-input', JSON.stringify(value))
      }, value).catch(() => undefined)
      marked.push(frame)
    }
    checkCancelled()
    return await action()
  } finally {
    for (const frame of marked) await frame.evaluate(() => {
      const win = window as any
      win.__duplexAiInputDepth = Math.max(0, (win.__duplexAiInputDepth || 1) - 1)
      if (!win.__duplexAiInputDepth) document.documentElement.removeAttribute('data-duplex-ai-input')
    }).catch(() => undefined)
    if (editor) {
      await editor.evaluate((el, id) => {
        if (el instanceof Element && el.getAttribute('data-duplex-ai-edit') === id) el.removeAttribute('data-duplex-ai-edit')
      }, marker.editTarget).catch(() => undefined)
      await editor.dispose().catch(() => undefined)
    }
  }
}

async function waitReady(locator: Locator, page: Page, kind: 'click' | 'hover'): Promise<boolean> {
  const deadline = Date.now() + 5000
  let lastError: Error | undefined
  while (Date.now() < deadline) {
    checkCancelled()
    if (await humanScrolling(page)) return false
    try {
      // Playwright trial pointer actions still dispatch events before its hit
      // interceptor consumes them. Use visibility waiting here, so preload
      // capture listeners never mistake trial input for a person taking over.
      await locator.waitFor({ state: 'visible', timeout: 200 })
      if (kind === 'click' && !(await locator.isEnabled({ timeout: 200 }))) {
        await interruptibleSleep(100)
        continue
      }
      checkCancelled()
      return !(await humanScrolling(page))
    } catch (error) {
      checkCancelled()
      if (!(error instanceof Error) || !/Timeout/.test(error.name)) throw error
      lastError = error
    }
  }
  throw new Error('目标尚不可操作或被遮挡，请重新观察页面' + (lastError ? ': ' + lastError.message : ''))
}

async function domClick(locator: Locator): Promise<unknown> {
  checkCancelled()
  const target = await locator.elementHandle({ timeout: 1000 })
  try {
    checkCancelled()
    return await target.evaluate(el => {
      if (!el.isConnected || ('disabled' in el && el.disabled)) throw new Error('目标已不可操作，请重新观察')
      if (el instanceof HTMLElement) el.click()
      else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return { clicked: true, mode: 'dom', note: '人工正在滚动，已保留焦点和页面位置' }
    })
  } finally {
    await target.dispose().catch(() => undefined)
  }
}

async function showTarget(tab: Tab, locator: Locator, action: string): Promise<void> {
  if (operationSignal()?.aborted) return
  try {
    const rect = await locator.boundingBox({ timeout: 200 })
    if (!rect || operationSignal()?.aborted) return
    overlaySend(tab, { kind: 'highlight', rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, label: `AI ${action}`, ttl: 800 })
    if (action === 'click' || action === 'dblclick' || action === 'hover') {
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      overlaySend(tab, { kind: 'showCursor', x, y, ttl: 900 })
      if (action !== 'hover') overlaySend(tab, { kind: 'clickFx', x, y })
    }
  } catch { /* a disappeared target does not change the completed action */ }
}

/** Files the AI may attach: only inside the dedicated uploads directory. */
function assertUploadAllowed(files: string[]): void {
  const root = resolve(process.env['DUPLEX_UPLOAD_DIR'] || join(homedir(), '.cobrowse', 'uploads'))
  for (const f of files) {
    const abs = resolve(f)
    if (abs !== root && !abs.startsWith(root + sep)) {
      throw new Error(`upload 只允许 ${root} 下的文件（收到 ${abs}）；请由用户把文件放入该目录后再试`)
    }
  }
}

/**
 * 进程内输入：用 `webContents.sendInputEvent` 模拟鼠标动作，不经过 CDP。
 *
 * 为什么值得做：CDP 的 `Input.dispatchMouseEvent` 与这里的输入都产生 trusted 事件，
 * 但 CDP 需要一条附着会话（Runtime/Page 域），那是站点侧能探测到的最主要痕迹；
 * 进程内输入不建立任何会话。返回 null 表示这次不适合走这条路径（元素在 iframe 内、
 * 不可见、不在视口），调用方应回退到 Playwright。
 */
async function inputAction(
  tab: Tab,
  locator: Locator,
  mode: 'click' | 'hover'
): Promise<{ x: number; y: number } | null> {
  const wc = tab.view.webContents
  const readPoint = (el: Element): { x: number; y: number; ok: boolean } => {
    const rect = el.getBoundingClientRect()
    const style = window.getComputedStyle(el)
    const x = Math.round(rect.left + rect.width / 2)
    const y = Math.round(rect.top + rect.height / 2)
    const visible = rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none'
    const inViewport = x > 0 && y > 0 && x < window.innerWidth && y < window.innerHeight
    if (!visible || !inViewport || window !== window.top) return { x, y, ok: false }
    let hit = el.ownerDocument.elementFromPoint(x, y)
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === hit) break
      hit = inner
    }
    while (hit) {
      if (hit === el) return { x, y, ok: true }
      const root = hit.getRootNode()
      hit = hit.assignedSlot ?? hit.parentElement ?? (root instanceof ShadowRoot ? root.host : null)
    }
    return { x, y, ok: false }
  }
  let point = await locator.evaluate(readPoint).catch(() => null)
  if (!point || !point.ok) {
    // 不可见/在 iframe 内/不在视口：先尝试滚进来再判断一次
    checkCancelled()
    await locator.scrollIntoViewIfNeeded({ timeout: 300 }).catch(() => undefined)
    point = await locator.evaluate(readPoint).catch(() => null)
    if (!point || !point.ok) return null
  }
  checkCancelled()
  try {
    wc.focus()
  } catch {
    /* 窗口可能正在失焦，仍然发送 */
  }
  wc.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
  if (mode === 'hover') return { x: point.x, y: point.y }
  wc.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  wc.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  return { x: point.x, y: point.y }
}

/**
 * 进程内输入文本：聚焦与清空交给页面（executeJavaScript），逐字符用
 * `sendInputEvent({ type: 'char' })` 发真实按键事件，最后核对元素值。
 *
 * 不用 Playwright 的 `fill`——那是 CDP 的 DOM 操作，正是我们要去掉的路径。
 * 返回 null 表示这条路径不适用（不可编辑、非输入框、值对不上），调用方应回退。
 */
async function inputTypeInProcess(
  tab: Tab,
  locator: Locator,
  text: string,
  clear: boolean
): Promise<{ value: string } | null> {
  checkCancelled()
  const prepared = await locator
    .evaluate((el, opts) => {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.disabled || el.readOnly) {
        return { ok: false as const }
      }
      el.focus()
      if (opts.clear) {
        const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, '')
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return { ok: true as const }
    }, { clear })
    .catch(() => null)
  if (!prepared || !prepared.ok) return null

  const wc = tab.view.webContents
  for (const ch of Array.from(text)) {
    if (isCancelled()) break
    wc.sendInputEvent({ type: 'char', keyCode: ch })
    await interruptibleSleep(2)
  }
  const value = await locator
    .evaluate((el) => {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value
      return (el as HTMLElement).textContent ?? ''
    })
    .catch(() => null)
  return typeof value === 'string' ? { value } : null
}

function getViewport(page: Page) {
  return page.evaluate(() => {
    const host = window as Window & { __duplexViewportChanges?: { count: number } }
    if (!host.__duplexViewportChanges) {
      const changes = host.__duplexViewportChanges = { count: 0 }
      const changed = (): void => { changes.count++ }
      window.addEventListener('scroll', changed, { capture: true, passive: true })
      window.addEventListener('resize', changed, { passive: true })
    }
    return {
      document: performance.timeOrigin,
      url: location.href,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      scrollX,
      scrollY,
      devicePixelRatio,
      revision: host.__duplexViewportChanges.count
    }
  })
}

type Viewport = Awaited<ReturnType<typeof getViewport>>
interface ViewportCapture {
  id: string
  viewport: Viewport
  imageWidth: number
  imageHeight: number
}
const viewportCaptures = new WeakMap<Tab, Map<string, ViewportCapture>>()

export async function performPageAction(tab: Tab, name: string, args: Record<string, unknown>, authorizeFrame?: FrameAuthorizer): Promise<unknown> {
  checkCancelled()
  const page = await pageForTab(tab)
  const target = String(args.target ?? '')
  // Snapshot refs are namespaced per caller; the fingerprint is checked in the
  // main-process registry against a read-only page probe.
  const scope: RefScope = { tabId: tab.id, actorId: currentCaller(), registry: refRegistry, authorizeFrame }
  const locator = target ? await locatorForTarget(page, target, scope) : null
  switch (name) {
    case 'click_at': {
      const captures = viewportCaptures.get(tab)
      const capture = captures?.get(scope.actorId)
      if (!capture || capture.id !== args.captureId) throw new Error('截图已失效，请重新获取该标签页的视口截图')
      const imageX = Number(args.x), imageY = Number(args.y)
      if (!Number.isFinite(imageX) || !Number.isFinite(imageY) || imageX < 0 || imageY < 0 ||
          imageX >= capture.imageWidth || imageY >= capture.imageHeight) {
        throw new Error('点击位置超出截图边界')
      }
      if (await humanScrolling(page)) {
        captures?.delete(scope.actorId)
        throw new Error('用户正在滚动，请等待后重新截图')
      }
      const x = imageX * capture.viewport.viewportWidth / capture.imageWidth
      const y = imageY * capture.viewport.viewportHeight / capture.imageHeight
      await withAiInput(page, { kind: 'pointer', gestureId: capture.id, x, y }, async () => {
        const viewport = await getViewport(page)
        checkCancelled()
        if (captures?.get(scope.actorId) !== capture) throw new Error('截图已失效，请重新截图再点击')
        if (JSON.stringify(viewport) !== JSON.stringify(capture.viewport)) {
          captures.delete(scope.actorId)
          throw new Error('页面或视口已变化，请重新截图再点击')
        }
        // Consume before dispatch so an uncertain response cannot repeat a click.
        captures.delete(scope.actorId)
        await page.mouse.click(x, y)
      })
      overlaySend(tab, { kind: 'clickFx', x, y })
      const payload = { clicked: true, x: imageX, y: imageY }
      return isCancelled() ? performedButCancelled('坐标点击', payload) : payload
    }
    case 'click':
    case 'dblclick':
    case 'hover': {
      const ready = await waitReady(locator!, page, name === 'hover' ? 'hover' : 'click')
      if (!ready) {
        if (name === 'click') { const result = await domClick(locator!); await showTarget(tab, locator!, name); return result }
        throw new Error('用户正在滚动；此动作需要鼠标位置协调。请继续读取或等待用户指示，不要反复重试')
      }
      if (isRefTarget(target)) await locatorForTarget(page, target, scope)
      const box = await locator!.boundingBox({ timeout: 200 })
      const inputTarget = randomUUID()
      await locator!.evaluate((el, id) => el.setAttribute('data-duplex-ai-target', id), inputTarget, { timeout: 200 })
      const marker = { kind: 'pointer', target: inputTarget, gestureId: inputTarget,
        pointerDowns: name === 'hover' ? 0 : name === 'dblclick' ? 2 : 1,
        x: box ? box.x + box.width / 2 : undefined, y: box ? box.y + box.height / 2 : undefined }
      // 输入路径：默认优先进程内（无 CDP 会话），失败回退 Playwright。
      // DUPLEX_INPUT_PATH=cdp 可强制旧路径，用于 A/B 实测。
      const inputPath = (process.env['DUPLEX_INPUT_PATH'] ?? 'auto').toLowerCase()
      let inProcess: { x: number; y: number } | null = null
      try {
        await withAiInput(page, marker, async () => {
          if (inputPath !== 'cdp' && name !== 'dblclick') {
            inProcess = await inputAction(tab, locator!, name === 'hover' ? 'hover' : 'click')
          }
          if (inProcess) return
          checkCancelled()
          if (name === 'click') await locator!.click({ timeout: 1000, noWaitAfter: true })
          else if (name === 'dblclick') await locator!.dblclick({ timeout: 1000, noWaitAfter: true })
          else await locator!.hover({ timeout: 200 })
        })
      } finally {
        await locator!.evaluate((el, id) => {
          if (el.getAttribute('data-duplex-ai-target') === id) el.removeAttribute('data-duplex-ai-target')
        }, inputTarget, { timeout: 200 }).catch(() => undefined)
      }
      const cancelledAfterDispatch = isCancelled()
      await showTarget(tab, locator!, name)
      const payload = {
        [name === 'click' ? 'clicked' : name === 'dblclick' ? 'doubleClicked' : 'hovered']: true,
        target,
        mode: inProcess ? 'process-input' : 'playwright'
      }
      return cancelledAfterDispatch ? performedButCancelled('该点击/悬停动作', payload) : payload
    }
    case 'read_value': {
      const offset = Number(args.offset ?? 0)
      const limit = Number(args.limit ?? 1000)
      const result = await locator!.evaluate((el, range) => {
        if (el instanceof HTMLInputElement && el.type === 'password') {
          throw new Error('无法读取密码字段的内容')
        }
        let value: string
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) value = el.value
        else if (el instanceof HTMLElement && el.isContentEditable) value = el.innerText
        else throw new Error('目标不是 input、textarea 或 contenteditable 编辑区')
        const end = Math.min(range.offset + range.limit, value.length)
        return {
          value: value.slice(range.offset, end),
          length: value.length,
          ...(end < value.length ? { nextOffset: end } : {})
        }
      }, { offset, limit }, { timeout: 1000 })
      checkCancelled()
      return result
    }
    case 'type': {
      const value = String(args.text ?? '')
      const clear = args.clear !== false
      if (await humanScrolling(page)) {
        if (args.submit) throw new Error('用户正在滚动；输入后按 Enter 需要焦点协调。请将填写和提交分开')
        checkCancelled()
        return locator!.evaluate((el, opts) => {
          if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) throw new Error('人工滚动期间仅支持标准 input/textarea 的 DOM 输入，请协调后操作此编辑器')
          if (el.disabled || el.readOnly) throw new Error('输入框不可编辑')
          const next = opts.clear ? opts.value : el.value + opts.value
          const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
          Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, next)
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
          return { filled: el.value === next, length: next.length, mode: 'dom', note: '人工正在滚动，已保留焦点和页面位置' }
        }, { value, clear }, { timeout: 200 })
      }
      // Wait without focusing, then fill once; a cancelled fill is never retried.
      const deadline = Date.now() + 5000
      for (;;) {
        checkCancelled()
        try {
          if (await locator!.isEditable({ timeout: 200 })) break
        } catch (error) {
          if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error
        }
        if (Date.now() >= deadline) throw new Error('目标输入框尚不可编辑')
        await interruptibleSleep(100)
        if (isRefTarget(target)) await locatorForTarget(page, target, scope)
      }
      let next = value
      if (isRefTarget(target)) await locatorForTarget(page, target, scope)
      const previous = clear ? null : await locator!.evaluate((el) => {
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return { value: el.value, rich: false }
        if (el instanceof HTMLElement && el.isContentEditable) return { value: el.innerText, rich: true }
        throw new Error('目标不是可追加文本的输入控件')
      }, undefined, { timeout: 1000 })
      if (previous) next = previous.value + value
      // 进程内输入：先让页面聚焦并清空，再逐字符发真实 key 事件（不经过 CDP 的 DOM 操作）
      const typeInputPath = (process.env['DUPLEX_INPUT_PATH'] ?? 'auto').toLowerCase()
      let typeMode = 'playwright'
      if (clear && typeInputPath !== 'cdp') {
        const typed = await withAiInput(page, { kind: 'process-type', text: next },
          () => inputTypeInProcess(tab, locator!, next, clear), locator!)
        if (isCancelled()) {
          return performedButCancelled('输入动作', { filled: typed?.value === next, target, submitted: false })
        }
        if (typed && typed.value === next) {
          typeMode = 'process-input'
        } else if (typed) {
          // 值对不上（maxlength、被页面脚本改写、CJK 字符没进去等）：回退，别假装成功
          cdp.logIo(
            `[io] 输入回退 Playwright：期望 ${next.length} 字符，实际 ${typed.value.length} 字符`
          )
        }
      }
      if (typeMode !== 'process-input') {
        await withAiInput(page, { kind: 'type', text: previous?.rich ? value : next }, async () => {
          if (!previous?.rich) return locator!.fill(next, { timeout: 1000 })
          if (!value) return
          await locator!.evaluate((el) => {
            if (!(el instanceof HTMLElement) || !el.isContentEditable) throw new Error('目标不再可编辑')
            el.focus()
            const selection = el.ownerDocument.getSelection()
            if (!selection) throw new Error('无法聚焦编辑区')
            const range = el.ownerDocument.createRange()
            range.selectNodeContents(el)
            range.collapse(false)
            selection.removeAllRanges()
            selection.addRange(range)
          }, undefined, { timeout: 1000 })
          checkCancelled()
          await page.keyboard.insertText(value)
        }, locator!)
        const actual = await locator!.evaluate((el) => {
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value
          if (el instanceof HTMLElement && el.isContentEditable) return el.innerText
          return null
        }, undefined, { timeout: 1000 })
        if (actual !== null && actual !== next) {
          throw new Error(`输入后字段值与请求不一致（预期长度 ${next.length}，实际长度 ${actual.length}），未执行提交。请先核对字段当前状态。`)
        }
      }
      // 文本已经进了输入框：取消只阻止后续的 Enter，不能说"没填"
      const cancelledAfterFill = isCancelled()
      if (!cancelledAfterFill && args.submit) {
        if (typeMode === 'process-input') {
          const wc = tab.view.webContents
          await withAiInput(page, { kind: 'key', key: 'Enter' }, async () => {
            wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
            wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
          }, locator!)
        } else {
          await withAiInput(page, { kind: 'key', key: 'Enter' }, () => locator!.press('Enter', { timeout: 1000, noWaitAfter: true }), locator!)
        }
      }
      const payload = {
        filled: true,
        target,
        length: next.length,
        submitted: args.submit === true && !cancelledAfterFill,
        mode: typeMode
      }
      return cancelledAfterFill ? performedButCancelled('文本已填入输入框', payload) : payload
    }
    case 'drag': {
      if (await humanScrolling(page)) throw new Error('用户正在滚动；拖拽需要鼠标位置协调。请继续读取，不要反复重试')
      const from = await locatorForTarget(page, String(args.from), scope)
      const to = await locatorForTarget(page, String(args.to), scope)
      if (!(await waitReady(from, page, 'click'))) throw new Error('用户正在滚动；拖拽需要鼠标位置协调')
      checkCancelled()
      const fromBox = await from.boundingBox({ timeout: 200 })
      const inputTarget = randomUUID()
      await from.evaluate((el, id) => el.setAttribute('data-duplex-ai-target', id), inputTarget, { timeout: 200 })
      try {
        await withAiInput(page, { kind: 'drag', target: inputTarget, gestureId: inputTarget,
          x: fromBox ? fromBox.x + fromBox.width / 2 : undefined, y: fromBox ? fromBox.y + fromBox.height / 2 : undefined
        }, () => from.dragTo(to, { timeout: 1000, noWaitAfter: true }))
      } finally {
        await from.evaluate((el, id) => {
          if (el.getAttribute('data-duplex-ai-target') === id) el.removeAttribute('data-duplex-ai-target')
        }, inputTarget, { timeout: 200 }).catch(() => undefined)
      }
      const draggedPayload = { dragged: true, from: args.from, to: args.to }
      return isCancelled() ? performedButCancelled('拖拽动作', draggedPayload) : draggedPayload
    }
    case 'select_option': {
      const wanted = String(args.option)
      const option = await locator!.evaluate((el, text) => {
        if (!(el instanceof HTMLSelectElement)) throw new Error('目标不是原生 select')
        const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
        const w = norm(text)
        const all = Array.from(el.options)
        const tiers = [all.filter(x => norm(x.text) === w), all.filter(x => norm(x.value) === w), all.filter(x => norm(x.text).includes(w)), all.filter(x => norm(x.value).includes(w))]
        const tier = tiers.find(x => x.length)
        if (!tier?.length || tier.length !== 1) throw new Error('选项不存在或匹配多个选项，请使用精确 value')
        return tier[0].value
      }, wanted, { timeout: 200 })
      checkCancelled()
      const selected = await locator!.selectOption({ value: option }, { timeout: 200 })
      return { selected }
    }
    case 'upload': {
      const files = Array.isArray(args.files) ? args.files.map(String) : []
      if (!files.length) throw new Error('files 必须包含文件路径')
      assertUploadAllowed(files)
      checkCancelled()
      await locator!.setInputFiles(files, { timeout: 250, noWaitAfter: true })
      const uploadPayload = { uploaded: files.length, target }
      return isCancelled() ? performedButCancelled('文件已交给上传控件', uploadPayload) : uploadPayload
    }
    case 'press': {
      if (await humanScrolling(page)) throw new Error('用户正在滚动；按键需要焦点协调，请使用元素点击或标准输入')
      await withAiInput(page, { kind: 'key', keys: chordEventKeys(String(args.key)) }, () => page.keyboard.press(String(args.key)))
      const pressPayload = { pressed: args.key }
      return isCancelled() ? performedButCancelled('按键', pressPayload) : pressPayload
    }
    case 'scroll': {
      if (await humanScrolling(page)) return { scrolled: false, note: '用户正在阅读滚动，已保留用户位置；请用 snapshot/query/get_html 继续读取' }
      viewportCaptures.delete(tab)
      if (args.selector) {
        const selected = await locatorForTarget(page, String(args.selector), scope)
        checkCancelled()
        await selected.scrollIntoViewIfNeeded({ timeout: 200 })
      } else {
        checkCancelled()
        await page.evaluate(({ dx, dy }) => window.scrollBy(dx, dy), { dx: Number(args.dx ?? 0), dy: Number(args.dy ?? (args.dx != null ? 0 : 600)) })
      }
      checkCancelled()
      return page.evaluate(() => ({ scrollX: window.scrollX, scrollY: window.scrollY }))
    }
    case 'evaluate': {      const session = await page.context().newCDPSession(page)
      const signal = operationSignal()
      const id = `${Date.now()}-${Math.random()}`
      const cancelEvaluation = () => page.evaluate(
        operationId => (window as any).__duplexEvaluations?.get(operationId)?.(), id
      ).catch(() => undefined)
      const cancel = () => {
        if (signal?.reason === TASK_PAUSE_REASON) void cancelEvaluation()
        else void session.send('Runtime.terminateExecution').catch(() => undefined).then(cancelEvaluation)
      }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        checkCancelled()
        // Scoped timers and fetch are stopped before the cancellation result is
        // returned. A pending script cannot resume through an abandoned timer.
        const result = await page.evaluate(`(async () => {
          const root = window;
          const controller = new AbortController();
          const timers = new Set(), intervals = new Set(), frames = new Set();
          let rejectAbort;
          const aborted = new Promise((_, reject) => { rejectAbort = reject; });
          const stop = () => {
            controller.abort();
            timers.forEach(id => root.clearTimeout(id));
            intervals.forEach(id => root.clearInterval(id));
            frames.forEach(id => root.cancelAnimationFrame(id));
          };
          const cancel = () => { stop(); rejectAbort(new Error('操作已被用户中断')); };
          const state = root.__duplexEvaluations = root.__duplexEvaluations || new Map();
          state.set(${JSON.stringify(id)}, cancel);
          const timeout = (fn, ms, ...args) => {
            if (controller.signal.aborted) throw new Error('操作已被用户中断');
            if (typeof fn !== 'function') throw new Error('evaluate 定时器必须使用函数');
            const id = root.setTimeout(() => { timers.delete(id); if (!controller.signal.aborted) fn(...args); }, ms);
            timers.add(id); return id;
          };
          const interval = (fn, ms, ...args) => {
            if (controller.signal.aborted) throw new Error('操作已被用户中断');
            if (typeof fn !== 'function') throw new Error('evaluate 定时器必须使用函数');
            const id = root.setInterval(() => { if (!controller.signal.aborted) fn(...args); }, ms);
            intervals.add(id); return id;
          };
          const raf = fn => { const id = root.requestAnimationFrame(ts => { frames.delete(id); if (!controller.signal.aborted) fn(ts); }); frames.add(id); return id; };
          const fetchScoped = (url, options = {}) => root.fetch(url, { ...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal });
          const proxy = new Proxy(root, { get(target, key) {
            if (key === 'setTimeout') return timeout;
            if (key === 'setInterval') return interval;
            if (key === 'requestAnimationFrame') return raf;
            if (key === 'fetch') return fetchScoped;
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' && !/^[A-Z]/.test(String(key)) ? value.bind(target) : value;
          }, set(target, key, value) { return Reflect.set(target, key, value, target); } });
          try {
            return await Promise.race([aborted, (async (window, globalThis, setTimeout, setInterval, requestAnimationFrame, fetch, signal) => {
              ${wrapEvaluateScript(String(args.script))}\n
            })(proxy, proxy, timeout, interval, raf, fetchScoped, controller.signal)]);
          } finally { stop(); state.delete(${JSON.stringify(id)}); if (state.size === 0) { try { delete root.__duplexEvaluations } catch (e) {} } }
        })()`)
        checkCancelled()
        return result
      } finally { signal?.removeEventListener('abort', cancel); await session.detach().catch(() => undefined) }
    }
    case 'screenshot': {
      const fullPage = args.fullPage === true
      const viewport = fullPage ? undefined : await getViewport(page).catch(() => undefined)
      const finish = async (png: Buffer) => {
        const result = { png: png.toString('base64') }
        if (!viewport || viewport.viewportWidth <= 0 || viewport.viewportHeight <= 0) return result
        const after = await getViewport(page).catch(() => undefined)
        checkCancelled()
        if (JSON.stringify(after) !== JSON.stringify(viewport)) return result
        const imageWidth = png.readUInt32BE(16), imageHeight = png.readUInt32BE(20)
        const id = randomUUID()
        let captures = viewportCaptures.get(tab)
        if (!captures) viewportCaptures.set(tab, captures = new Map())
        if (captures.size >= 16 && !captures.has(scope.actorId)) {
          const oldest = captures.keys().next().value
          if (oldest !== undefined) captures.delete(oldest)
        }
        captures.set(scope.actorId, { id, viewport, imageWidth, imageHeight })
        return { ...result, captureId: id, imageWidth, imageHeight, viewportWidth: viewport.viewportWidth, viewportHeight: viewport.viewportHeight }
      }
      // 视口截图用进程内 capturePage：不需要 Playwright 会话，也就没有 CDP 附着。
      // 整页截图仍走 Playwright（captureBeyondViewport 在进程内没有等价能力）。
      if (!fullPage) {
        try {
          const shot = (await tab.view.webContents.capturePage()).toPNG()
          if (shot.length > 100) {
            cdp.logIo(`[io] 截图走进程内 capturePage（${shot.length} 字节）`)
            checkCancelled()
            return finish(shot)
          }
          cdp.logIo(`[io] 截图回退 Playwright：capturePage 返回空图（${shot.length} 字节）`)
        } catch (error) {
          cdp.logIo(`[io] 截图回退 Playwright：${(error as Error)?.message ?? error}`)
        }
      }
      if (fullPage && await page.evaluate(() => document.documentElement.scrollHeight) > 20000) throw new Error('页面过长，请使用视口截图')
      const png = await page.screenshot({ type: 'png', fullPage, timeout: 5000 })
      checkCancelled()
      return finish(png)
    }
    case 'wait': {
      const started = Date.now()
      const timeout = Math.min(Math.max(Number(args.timeout) || 10000, 1), 30000)
      if (!args.selector && !args.text) {
        await interruptibleSleep(Math.min(Math.max(Number(args.ms) || 1000, 1), 30000))
        checkCancelled()
        return { waitedMs: Date.now() - started }
      }
      // 等"另一个 agent 把某个输入框填好"是多 agent 协作里最常见的等待，
      // 但它既不是"选择器出现"也不是"页面文本包含"——所以补 hasValue / value 两种条件。
      const wantsValue = typeof args.value === 'string'
      const wantsNonEmpty = args.hasValue === true
      /** 等待命中时一并回传观察到的值：省掉 agent 等待后的那次 read（一次模型轮次）。 */
      let observed: string | undefined
      while (Date.now() - started < timeout) {
        checkCancelled()
        const found = args.selector
          ? await (async (): Promise<boolean> => {
              const locator = await locatorForTarget(page, String(args.selector), scope)
              if ((await locator.count()) === 0) return false
              if (!wantsValue && !wantsNonEmpty) return true
              const current = await locator
                .first()
                .evaluate((node) => {
                  const el = node as unknown as { value?: unknown; textContent?: string | null }
                  return el.value !== undefined ? String(el.value) : (el.textContent ?? '')
                })
                .catch(() => '')
              observed = current
              return wantsValue ? current === String(args.value) : current.trim() !== ''
            })()
          : (await page.getByText(String(args.text), { exact: false }).count()) > 0
        if (found) return { found: true, waitedMs: Date.now() - started, ...(observed !== undefined ? { value: observed } : {}) }
        await interruptibleSleep(100)
      }
      return { found: false, timeoutMs: timeout }
    }
    default: throw new Error(`不支持的页面操作: ${name}`)
  }
}
