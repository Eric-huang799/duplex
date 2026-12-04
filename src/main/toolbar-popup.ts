import { app, BrowserWindow, screen } from 'electron'
import path from 'node:path'

export function createToolbarPopup(
  owner: BrowserWindow,
  anchor: { right: number; bottom: number },
  panel: 'favorites' | 'browser-menu' | 'browser-tools',
  size: { width: number; height: number },
  options: { bounds?: Electron.Rectangle; manageFocus?: boolean; showInactive?: boolean } = {}
): BrowserWindow {
  const root = app.getAppPath()
  const content = owner.getContentBounds()
  const right = content.x + anchor.right
  const top = content.y + anchor.bottom + 4
  const work = screen.getDisplayNearestPoint({ x: Math.round(right), y: Math.round(top) }).workArea
  const width = Math.min(size.width, work.width)
  const height = Math.min(size.height, work.height)
  const popup = new BrowserWindow({
    parent: owner,
    ...(options.bounds ?? {
      x: Math.round(Math.max(work.x, Math.min(right - width, work.x + work.width - width))),
      y: Math.round(Math.max(work.y, Math.min(top, work.y + work.height - height))),
      width,
      height
    }),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(root, 'out', 'preload', 'index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  popup.webContents.on('will-navigate', (event) => event.preventDefault())
  const close = (): void => { if (!popup.isDestroyed()) popup.close() }
  if (!options.manageFocus) popup.on('blur', close)
  owner.on('move', close)
  owner.on('resize', close)
  owner.on('minimize', close)
  popup.once('closed', () => {
    owner.removeListener('move', close)
    owner.removeListener('resize', close)
    owner.removeListener('minimize', close)
  })
  popup.once('ready-to-show', () => {
    if (popup.isDestroyed()) return
    if (options.showInactive) popup.showInactive()
    else popup.show()
  })
  const dev = process.env['ELECTRON_RENDERER_URL']
  const loaded = dev
    ? (() => {
        const route = new URL(dev)
        route.searchParams.set('panel', panel)
        return popup.loadURL(route.href)
      })()
    : popup.loadFile(path.join(root, 'out', 'renderer', 'index.html'), { query: { panel } })
  void loaded.catch(close)
  return popup
}
