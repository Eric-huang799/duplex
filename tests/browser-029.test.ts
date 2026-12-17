import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  WebContentsView: class {
    visible = false
    bounds: unknown = null
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: () => {}, loadURL: async () => {}, isDestroyed: () => false,
      getURL: () => 'https://example.com', getTitle: () => 'Example', isLoading: () => false,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      isAudioMuted: () => false, close: () => {}, executeJavaScript: async () => 'visible'
    })
    setVisible(value: boolean) { this.visible = value }
    setBounds(value: unknown) { this.bounds = value }
  }
}))

import { isAgentDownloadSource, markAgentDownloadSource, navigateAsHuman } from '../src/main/agent-downloads'
import { TabManager } from '../src/main/tabs'
import { BrowserDataStore } from '../src/main/browser-data'

const managers: TabManager[] = []
const directories: string[] = []
afterEach(() => {
  managers.forEach((manager) => manager.destroy())
  directories.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }))
  managers.length = 0
  directories.length = 0
})

describe('browser collaboration 0.2.9', () => {
  it('returns download control to the human only after a successful navigation with no newer AI action', async () => {
    const contents = { loadURL: vi.fn(async (_url: string) => {}) }
    markAgentDownloadSource(contents)
    contents.loadURL.mockRejectedValueOnce(new Error('aborted'))
    await expect(navigateAsHuman(contents, 'https://example.test/')).rejects.toThrow('aborted')
    expect(isAgentDownloadSource(contents)).toBe(true)
    const loading = navigateAsHuman(contents, 'https://example.test/new')
    markAgentDownloadSource(contents)
    await loading
    expect(isAgentDownloadSource(contents)).toBe(true)
    await navigateAsHuman(contents, 'https://example.test/manual')
    expect(isAgentDownloadSource(contents)).toBe(false)
  })
  it('restores tab order and the human selection from a flushed browser session', async () => {
    const { BrowserSessionStore } = await import('../src/main/browser-session')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-session-029-'))
    directories.push(dir)
    const store = new BrowserSessionStore(dir)
    store.update([
      { id: 10, url: 'https://human.example' },
      { id: 20, url: 'https://research.example' },
      { id: 30, url: 'about:blank' }
    ] as never, 20)
    store.flushNow()
    expect(new BrowserSessionStore(dir).read()).toEqual({
      tabs: [{ url: 'https://human.example' }, { url: 'https://research.example' }, { url: 'about:blank' }],
      activeIndex: 1
    })
  })

  it('protects delayed downloads from new AI tabs without flagging separate human tabs', () => {
    const win = Object.assign(new EventEmitter(), { contentView: { addChildView() {}, removeChildView() {} } })
    const manager = new TabManager(win as never, null, () => {}, () => {}, () => {}, () => {})
    managers.push(manager)
    const ai = manager.createTab('https://ai.example', { agentDownloadSource: true })
    const human = manager.createTab('https://human.example')
    expect(isAgentDownloadSource(ai.view.webContents)).toBe(true)
    expect(isAgentDownloadSource(human.view.webContents)).toBe(false)
  })
  it('keeps the human tab visible while a background tab receives current page bounds', () => {
    const win = Object.assign(new EventEmitter(), { contentView: { addChildView() {}, removeChildView() {} } })
    const manager = new TabManager(win as never, null, () => {}, () => {}, () => {}, () => {})
    managers.push(manager)
    const human = manager.createTab('https://human.example')
    const bounds = { x: 0, y: 90, width: 900, height: 700 }
    manager.updateBounds(bounds)
    const ai = manager.createTab('https://ai.example', { background: true })
    expect(manager.activeId).toBe(human.id)
    expect((ai.view as unknown as { visible: boolean }).visible).toBe(false)
    expect((ai.view as unknown as { bounds: unknown }).bounds).toEqual(bounds)
  })

  it('attaches the originating tab to load errors and find results', () => {
    const loadErrors: unknown[] = [], findResults: unknown[] = []
    const win = Object.assign(new EventEmitter(), { contentView: { addChildView() {}, removeChildView() {} } })
    const manager = new TabManager(win as never, null, () => {}, () => {}, () => {}, () => {},
      (error) => loadErrors.push(error), (result) => findResults.push(result))
    managers.push(manager)
    const tab = manager.createTab('https://failed.example')
    tab.view.webContents.emit('did-fail-load', {}, -105, 'DNS failed', 'https://failed.example', true)
    tab.view.webContents.emit('found-in-page', {}, { matches: 3, activeMatchOrdinal: 2 })
    expect(loadErrors).toEqual([{ tabId: tab.id, url: 'https://failed.example', code: -105, desc: 'DNS failed' }])
    expect(findResults).toEqual([{ tabId: tab.id, matches: 3, activeMatch: 2 }])
  })

  it('keeps split sides stable across focus, overlays, resize and closing a side', () => {
    const win = Object.assign(new EventEmitter(), { contentView: { addChildView() {}, removeChildView() {} } })
    const manager = new TabManager(win as never, null, () => {}, () => {}, () => {}, () => {})
    managers.push(manager)
    const left = manager.createTab('https://left.example')
    const right = manager.createTab('https://right.example', { background: true })
    const unrelated = manager.createTab('https://other.example', { background: true })
    const bounds = { x: 0, y: 90, width: 901, height: 700 }
    const view = (tab: typeof left) => tab.view as unknown as { visible: boolean; bounds: typeof bounds }
    manager.updateBounds(bounds)
    expect(manager.startSplit(right.id)).toBe(true)
    expect(view(left).visible && view(right).visible).toBe(true)
    expect(view(left).bounds.width).toBe(450)
    expect(view(right).bounds.x).toBe(451)
    right.view.webContents.emit('focus')
    expect(manager.activeId).toBe(right.id)
    expect(view(right).bounds.x).toBe(451)
    manager.setChromeOverlay('library', true)
    expect(view(left).visible || view(right).visible).toBe(false)
    manager.setChromeOverlay('library', false)
    manager.setActive(unrelated.id)
    expect(view(unrelated).bounds).toEqual(bounds)
    expect(view(right).visible).toBe(false)
    manager.setActive(right.id)
    expect(view(left).visible).toBe(true)
    manager.updateBounds({ ...bounds, width: 400 })
    expect(view(left).visible).toBe(false)
    manager.updateBounds(bounds)
    expect(view(left).visible).toBe(true)
    manager.closeTab(right.id)
    expect(manager.activeId).toBe(left.id)
    expect(view(left).bounds).toEqual(bounds)
  })

  it('persists a last-second bookmark before the debounce runs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-browser-029-'))
    directories.push(dir)
    const store = new BrowserDataStore(dir)
    store.addBookmark({ url: 'https://research.example', title: 'Research' })
    expect(typeof store.flushNow).toBe('function')
    store.flushNow()
    expect(new BrowserDataStore(dir).snapshot().bookmarks[0]?.url).toBe('https://research.example')
  })
})
