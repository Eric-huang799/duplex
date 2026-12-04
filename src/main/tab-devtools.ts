import { WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import type { ContentBounds, DevToolsDock, DevToolsToolbar } from '../shared/protocol'

const TOOLBAR_HEIGHT = 32
const SPLITTER_SIZE = 7

function sameBounds(a: ContentBounds, b: ContentBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

export class TabDevTools {
  private entry: { page: WebContents; view: WebContentsView; dispose: () => void } | null = null
  private dock: DevToolsDock = 'right'
  private panelSizes: Partial<Record<DevToolsDock, number>> = {}
  private toolbarState: DevToolsToolbar | null = null
  private layoutBounds: ContentBounds | null = null

  constructor(
    private window: BrowserWindow,
    private relayout: () => void,
    private reportFailure: () => void
  ) {}

  get toolbar(): DevToolsToolbar | null {
    return this.toolbarState
  }

  private publishToolbar(state: DevToolsToolbar | null): void {
    const current = this.toolbarState
    if (current === state || (current && state && current.id === state.id &&
        current.dock === state.dock && current.panelSize === state.panelSize &&
        sameBounds(current.bounds, state.bounds) && sameBounds(current.splitterBounds, state.splitterBounds))) return
    this.toolbarState = state
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send('devtools:toolbar-changed', state)
    }
  }

  setDock(side: DevToolsDock): void {
    if (side === this.dock) return
    this.dock = side
    this.relayout()
  }

  resize(id: number, dock: DevToolsDock, position: number): void {
    const state = this.toolbarState
    const bounds = this.layoutBounds
    if (!state || !bounds || state.id !== id || state.dock !== dock || !Number.isFinite(position)) return
    const origin = dock === 'right' ? bounds.x : bounds.y
    const span = dock === 'right' ? bounds.width : bounds.height
    // Clamp the divider position before saving the size, so overshooting an edge
    // never leaves a size that swallows the page after a later window resize.
    const panel = this.clampPanelSize(span - SPLITTER_SIZE,
      origin + span - SPLITTER_SIZE - Math.round(position))
    if (panel === state.panelSize) return
    this.panelSizes[dock] = panel
    this.relayout()
  }

  private clampPanelSize(available: number, size: number): number {
    const minPanel = Math.min(144, Math.max(1, Math.floor(available / 3)))
    const minPage = Math.min(160, Math.max(1, Math.floor(available / 3)))
    return Math.min(available - minPage, Math.max(minPanel, size))
  }

  open(page: WebContents): void {
    if (page.isDestroyed() || this.window.isDestroyed()) return
    if (this.entry?.page === page) {
      this.entry.view.webContents.focus()
      return
    }
    this.close()
    if (page.isDevToolsOpened()) page.closeDevTools()
    const view = new WebContentsView({
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false }
    })
    const frontend = view.webContents
    const dispose = (): void => {
      if (this.entry?.view !== view) return
      this.entry = null
      page.removeListener('destroyed', dispose)
      page.removeListener('devtools-closed', dispose)
      if (!this.window.isDestroyed()) this.window.contentView.removeChildView(view)
      if (!frontend.isDestroyed()) frontend.close()
      this.relayout()
    }
    this.entry = { page, view, dispose }
    page.once('destroyed', dispose)
    page.once('devtools-closed', dispose)
    frontend.once('destroyed', dispose)
    const fail = (): void => {
      if (this.entry?.view !== view) return
      this.close(page)
      this.reportFailure()
    }
    frontend.once('render-process-gone', fail)
    frontend.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
      if (mainFrame && code !== -3) fail()
    })
    frontend.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || (input.key !== 'F12' &&
          !((input.control || input.meta) && input.shift && !input.alt && input.key.toLowerCase() === 'i'))) return
      event.preventDefault()
      if (!input.isAutoRepeat) this.close()
    })
    try {
      view.setVisible(false)
      this.window.contentView.addChildView(view)
      page.setDevToolsWebContents(frontend)
      page.openDevTools({ mode: 'detach' })
      this.relayout()
      frontend.focus()
    } catch (error) {
      this.close()
      throw error
    }
  }

  close(page?: WebContents): void {
    const entry = this.entry
    if (!entry || (page && entry.page !== page)) return
    if (!entry.page.isDestroyed()) entry.page.closeDevTools()
    entry.dispose()
  }

  toggle(page: WebContents): void {
    if (this.entry?.page === page) this.close(page)
    else this.open(page)
  }

  hide(): void {
    this.layoutBounds = null
    this.entry?.view.setVisible(false)
    this.publishToolbar(null)
  }

  isFor(page: WebContents): boolean {
    return this.entry?.page === page
  }

  layout(page: WebContents, bounds: ContentBounds): ContentBounds {
    const entry = this.entry
    if (entry?.page !== page) return bounds
    const right = this.dock === 'right' && bounds.width >= 360
    const dock = right ? 'right' : 'bottom'
    const span = right ? bounds.width : bounds.height
    if (span < SPLITTER_SIZE + 2) {
      this.hide()
      return bounds
    }
    this.layoutBounds = bounds
    const available = span - SPLITTER_SIZE
    const panel = this.clampPanelSize(available, this.panelSizes[dock] ?? Math.floor(span * (right ? 0.45 : 0.42)))
    const pageSpan = available - panel
    const remaining = right ? { ...bounds, width: pageSpan } : { ...bounds, height: pageSpan }
    const splitterBounds = right
      ? { ...bounds, x: bounds.x + pageSpan, width: SPLITTER_SIZE }
      : { ...bounds, y: bounds.y + pageSpan, height: SPLITTER_SIZE }
    const docked = right
      ? { ...bounds, x: splitterBounds.x + SPLITTER_SIZE, width: panel }
      : { ...bounds, y: splitterBounds.y + SPLITTER_SIZE, height: panel }
    const toolbarHeight = docked.height > TOOLBAR_HEIGHT ? TOOLBAR_HEIGHT : 0
    entry.view.setBounds({ ...docked, y: docked.y + toolbarHeight, height: docked.height - toolbarHeight })
    entry.view.setVisible(true)
    this.publishToolbar(toolbarHeight ? {
      id: entry.view.webContents.id,
      dock,
      splitterBounds,
      panelSize: panel,
      bounds: { ...docked, height: toolbarHeight }
    } : null)
    return remaining
  }
}
