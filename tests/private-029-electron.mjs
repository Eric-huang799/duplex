/** Isolated Electron fixture entry. Never used by the installed application. */
import { app, BrowserWindow, dialog, Menu, nativeImage, webContents } from 'electron'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import readline from 'node:readline'
import fs from 'node:fs'
import http from 'node:http'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (!process.env.DUPLEX_DATA_DIR) throw new Error('The fixture requires DUPLEX_DATA_DIR')
app.setPath('downloads', process.env.DUPLEX_DATA_DIR)
app.getAppPath = () => root
app.setAppPath?.(root)
const offscreen = process.env.DUPLEX_FIXTURE_OFFSCREEN === '1'
if (offscreen) {
  for (const method of ['show', 'showInactive', 'focus']) BrowserWindow.prototype[method] = function () {}
}
for (const flag of ['disable-background-timer-throttling', 'disable-renderer-backgrounding',
  'disable-backgrounding-occluded-windows', 'disable-background-networking']) app.commandLine.appendSwitch(flag)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP frame-auth.duplex.test 127.0.0.1')
app.commandLine.appendSwitch('no-proxy-server')
app.on('web-contents-created', (_event, contents) => contents.setBackgroundThrottling(false))
app.on('session-created', (session) => {
  session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
    const host = new URL(details.url).hostname
    done({ cancel: !['localhost', '127.0.0.1', '[::1]', 'frame-auth.duplex.test'].includes(host) })
  })
})

const wheels = new Map()
Menu.prototype.popup = function () {}
let nextSavePath
let nextOpenPath
let nextMessageBoxResponse
const showMessageBox = dialog.showMessageBox.bind(dialog)
dialog.showMessageBox = (...args) => {
  if (nextMessageBoxResponse === undefined) return showMessageBox(...args)
  const response = nextMessageBoxResponse
  nextMessageBoxResponse = undefined
  return Promise.resolve({ response, checkboxChecked: false })
}
const showSaveDialog = dialog.showSaveDialog.bind(dialog)
const showOpenDialog = dialog.showOpenDialog.bind(dialog)
dialog.showOpenDialog = (...args) => {
  if (!nextOpenPath) return showOpenDialog(...args)
  const filePath = nextOpenPath
  nextOpenPath = undefined
  return Promise.resolve({ canceled: false, filePaths: [filePath] })
}
dialog.showSaveDialog = (...args) => {
  if (!nextSavePath) return showSaveDialog(...args)
  const filePath = nextSavePath
  nextSavePath = undefined
  return Promise.resolve({ canceled: false, filePath })
}
const toolbarPopup = panel => BrowserWindow.getAllWindows().find(window =>
  new URL(window.webContents.getURL() || 'about:blank').searchParams.get('panel') === panel)
const reply = (id, result, error) => process.stdout.write(`PRIVATE029:${JSON.stringify({ id, result, error })}\n`)
function findPage(url) {
  const contents = webContents.getAllWebContents().find((wc) => !wc.isDestroyed() && wc.getURL() === url)
  if (!contents) throw new Error(`Fixture page not found: ${url}`)
  return contents
}
const wheel = (contents) => contents.sendInputEvent({
  type: 'mouseWheel', x: 300, y: 250, deltaX: 0, deltaY: 7, wheelTicksX: 0, wheelTicksY: 1, canScroll: true
})

async function handleMessage(message) {
    const { command, url, script } = message
      if (command === 'find-visual-marker') {
        const image = nativeImage.createFromDataURL(script)
        const { width, height } = image.getSize()
        const pixels = image.getBitmap()
        const bounds = colour => {
          let left = width, right = -1, top = height, bottom = -1
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const index = (y * width + x) * 4
              if (pixels[index] !== colour[2] || pixels[index + 1] !== colour[1] || pixels[index + 2] !== colour[0]) continue
              left = Math.min(left, x); right = Math.max(right, x)
              top = Math.min(top, y); bottom = Math.max(bottom, y)
            }
          }
          return right >= left ? { x: (left + right) / 2, y: (top + bottom) / 2 } : null
        }
        return { green: bounds([0x23, 0x74, 0x53]), blue: bounds([0x37, 0x52, 0x9f]) }
      }
      if (command === 'quit') { setImmediate(() => app.quit()); return true }
      if (command === 'minimize-fixture') { BrowserWindow.getAllWindows()[0]?.minimize(); return true }
      if (command === 'restore-fixture') { BrowserWindow.getAllWindows()[0]?.restore(); return true }
      if (command === 'focus-browser-window') {
        const main = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())
        main?.focus()
        return true
      }
      if (command === 'fixture-has-focus') return Boolean(BrowserWindow.getFocusedWindow())
      if (command === 'permission-key') {
        const main = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())
        main.focus()
        const target = url ? findPage(url) : main.webContents
        target.focus()
        const modifiers = ['control', 'shift']
        if (script.repeat) modifiers.push('isAutoRepeat')
        target.sendInputEvent({ type: 'keyDown', keyCode: script.key, modifiers })
        target.sendInputEvent({ type: 'keyUp', keyCode: script.key, modifiers })
        return true
      }
      if (command === 'browser-mouse') {
        const main = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())
        if (script.type === 'mouseDown') main.webContents.focus()
        main.webContents.sendInputEvent(script)
        return true
      }
      if (command === 'next-save-path') {
        nextSavePath = script
        return true
      }
      if (command === 'next-open-path') {
        nextOpenPath = script
        return true
      }
      if (command === 'next-message-box-response') {
        nextMessageBoxResponse = script
        return true
      }
      if (command === 'eval-favorites' || command === 'eval-browser-menu' || command === 'eval-browser-tools') {
        return toolbarPopup(command.slice('eval-'.length))?.webContents.executeJavaScript(script)
      }
      if (command === 'popup-bounds') {
        const popup = toolbarPopup(script)
        return popup && (popup.isVisible() || (offscreen && !popup.webContents.isLoading())) ? popup.getBounds() : null
      }
      if (command === 'capture-browser-menu') {
        const popup = toolbarPopup('browser-menu')
        if (!popup?.isVisible()) return false
        const image = await popup.webContents.capturePage()
        if (image.isEmpty()) return false
        fs.writeFileSync(script, image.toPNG())
        return true
      }
      const contents = findPage(url)
      if (command === 'mock-print') {
        contents.print = (options, done) => {
          contents.fixturePrint = options
          done(true)
        }
        return true
      }
      if (command === 'print-options') return contents.fixturePrint
      if (command === 'devtools-open' || command === 'devtools-eval') {
        const docked = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children)
          .find(view => view.webContents?.getURL().startsWith('devtools://') && view.getVisible())?.webContents
        return command === 'devtools-open' ? !!docked : docked?.executeJavaScript(script)
      }
      if (command === 'focus-page') {
        // Hidden fixture windows cannot receive native keyboard focus.
        if (offscreen) contents.emit('focus')
        else contents.focus()
        return true
      }
      if (command === 'focus-iframe-input') {
        const frame = contents.mainFrame.framesInSubtree.find(candidate => candidate.url === script)
        if (!frame) throw new Error(`Frame not found: ${script}`)
        return frame.executeJavaScript('document.querySelector("input").focus(); true')
      }
      if (command === 'iframe-click-count' || command === 'iframe-button-point') {
        const frame = contents.mainFrame.framesInSubtree.find(candidate => candidate.url === script)
        return frame?.executeJavaScript(command === 'iframe-click-count' ? 'window.__fixtureFrameClickCount || 0'
          : '(() => { const box = document.querySelector("button").getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()')
      }
      if (command === 'page-visible') {
        return BrowserWindow.getAllWindows().some(window => window.contentView.children.some(view => view.webContents === contents && view.getVisible()))
      }
      if (command === 'page-bounds') {
        return BrowserWindow.getAllWindows().flatMap(window => window.contentView.children)
          .find(view => view.webContents === contents)?.getBounds()
      }
      if (command === 'eval') return contents.executeJavaScript(script)
      else if (command === 'focus-page') { contents.focus(); return contents.isFocused() }
      else if (command === 'insert-text') { await contents.insertText(script); return true }
      else if (command === 'start-wheel') {
        await wheel(contents)
        const timer = setInterval(() => { try { wheel(contents) } catch {} }, 80)
        wheels.set(url, timer)
        return true
      } else if (command === 'stop-wheel') {
        clearInterval(wheels.get(url)); wheels.delete(url); return true
      } else if (command === 'pointer') {
        contents.sendInputEvent({ type: 'mouseDown', x: 40, y: 25, button: 'left', clickCount: 1 })
        contents.sendInputEvent({ type: 'mouseUp', x: 40, y: 25, button: 'left', clickCount: 1 })
        return true
      } else throw new Error(`Unknown fixture command: ${command}`)
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  void (async () => {
    const message = JSON.parse(line)
    try { reply(message.id, await handleMessage(message)) }
    catch (error) { reply(message.id, undefined, error.message) }
  })().catch((error) => process.stderr.write(`${error.stack}\n`))
})
// Windows GUI Electron can present EOF immediately on fd 0. Only an explicit
// quit command may terminate the app; a loopback fixture channel also works there.
const controlServer = http.createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${process.env.DUPLEX_FIXTURE_CONTROL_TOKEN}`) {
    response.writeHead(401).end(); return
  }
  try {
    let body = ''
    for await (const chunk of request) { body += chunk; if (body.length > 65536) throw new Error('Fixture command too large') }
    const result = await handleMessage(JSON.parse(body))
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result }))
  } catch (error) {
    response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: error.message }))
  }
})
await new Promise((resolve) => controlServer.listen(0, '127.0.0.1', resolve))
fs.writeFileSync(path.join(process.env.DUPLEX_DATA_DIR, 'fixture-control.json'), JSON.stringify({ port: controlServer.address().port, pid: process.pid }))
app.on('browser-window-created', (_event, window) => window.on('closed', () => process.stderr.write('[private fixture] window closed\n')))
app.on('quit', (_event, code) => process.stderr.write(`[private fixture] quit ${code}\n`))
app.on('before-quit', () => { for (const timer of wheels.values()) clearInterval(timer); wheels.clear(); controlServer.closeAllConnections(); controlServer.close() })
setTimeout(() => app.quit(), 150_000).unref()
const compiledEntry = path.join(root, 'out', 'main', 'index.js')
if (offscreen) {
  // Test-only render preference: keep the compiled application and its source untouched.
  const temporaryEntry = path.join(root, 'out', 'main', `.private-smoke-${process.pid}.mjs`)
  const compiled = fs.readFileSync(compiledEntry, 'utf8')
  fs.writeFileSync(temporaryEntry, compiled.replaceAll('sandbox: true', 'sandbox: true, offscreen: true'))
  try { await import(pathToFileURL(temporaryEntry).href) }
  finally { fs.unlinkSync(temporaryEntry) }
} else await import(pathToFileURL(compiledEntry).href)
