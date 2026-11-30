/** Real main-process integration smoke. Usage: node tests/private-029-smoke.mjs */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-private029-'))
const scrollOnly = process.env.DUPLEX_SMOKE_SCROLL_ONLY === '1'
const inputOnly = process.argv.includes('--input-only')
const collaborationOnly = process.argv.includes('--collaboration-only')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const results = []
let child, endpoint, processExit, fixtureServer, isolatedFrameServer
let controlToken
let output = '', nextCommand = 1
const clients = []
const text = (result) => (result.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')
const fixture = (pathname) => `<!doctype html><meta charset="utf-8"><title>Private 029 ${pathname}</title>
<style>body{margin:0;padding:65px 20px;font:16px sans-serif;height:3200px}#human{position:fixed;left:12px;top:12px;width:180px}#action{margin-top:1800px}#ai-input{display:block;margin:20px 0}</style>
<input id="human" value="human focus"><h1>Fixture ${pathname}</h1><p>Read marker ${pathname}</p>
<button id="action" onclick="document.body.dataset.clicked='yes'">Offscreen action</button><input id="ai-input"><p id="result"></p>
<label for="notes">Notes</label><textarea id="notes"></textarea>
<fieldset><legend>Shipping</legend><label>Delivery code <input></label></fieldset>
<fieldset><legend>Billing</legend><label>Delivery code <input></label></fieldset>
<div role="textbox" aria-label="Rich notes" contenteditable="true" style="min-height:30px"></div>
<div role="textbox" aria-label="Rich append" contenteditable="true" style="min-height:30px"><strong>原文</strong></div>
<div id="notes-editor" contenteditable="true"><div contenteditable="false"><textarea id="nested-manual"></textarea></div></div>
<input id="limited" oninput="this.value=this.value.slice(0,3)" onkeydown="if(event.key==='Enter') this.dataset.submitted='yes'"><input id="secret" type="password" value="fixture-only">
<script>window.trustedWheels=0;window.addEventListener('wheel',e=>{if(e.isTrusted)window.trustedWheels++},{passive:true});</script>`

const recordFixture = (saved, value, title = 'Delivery record', action = '/record') => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<h1>${title}</h1>${saved ? '<p role="status">Delivery record saved</p>' : ''}
<form method="post" action="${action}"><label for="delivery-note">Delivery note</label>
<textarea id="delivery-note" name="notes">${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</textarea>
<button>Save delivery record</button></form>`

const batchRecords = new Map(['/batch/record-a', '/batch/record-b'].map(path => [path, { value: '', writes: 0 }]))

const frameFixtures = {
  '/frames': '<title>Embedded delivery editor</title><label>Outer code <input id="code" value="outer"></label><iframe id="editor" title="Delivery editor" src="/frame-shell"></iframe>',
  '/frame-shell': '<title>Editor shell</title><iframe title="Details" src="/frame-editor"></iframe>',
  '/frame-editor': '<title>Code editor</title><label>Frame code <input id="code"></label><button onclick="document.querySelector(\'p\').textContent=\'Frame code saved\'">Apply frame code</button><p role="status"></p>',
  '/frame-replaced': '<title>Replaced editor</title><label>Frame code <input id="code" value="new"></label>'
}

const visualFixture = `<!doctype html><meta charset="utf-8"><title>Canvas controls</title>
<style>body{margin:0;min-height:1800px}canvas{position:absolute;left:80px;top:100px}output{position:absolute;top:320px}</style>
<canvas width="320" height="180"></canvas><output>Canvas untouched</output>
<script>
const canvas=document.querySelector('canvas');
const ctx=canvas.getContext('2d');
ctx.fillStyle='#237453';ctx.fillRect(100,40,120,70);
ctx.fillStyle='white';ctx.font='20px sans-serif';ctx.fillText('Apply',140,80);
let applied=0;
canvas.addEventListener('click',event=>{
  if(event.offsetX>=100&&event.offsetX<=220&&event.offsetY>=40&&event.offsetY<=110){
    document.querySelector('output').textContent='Canvas applied '+(++applied);
  }
});
</script>`

async function until(fn, timeout = 5000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value } catch (error) { last = error }
    await sleep(80)
  }
  throw last ?? new Error(`Condition timed out after ${timeout} ms`)
}
async function check(label, fn) {
  const started = Date.now()
  try { await fn(); results.push({ label, ok: true, ms: Date.now() - started }); console.log(`[PASS] ${label}`) }
  catch (error) { results.push({ label, ok: false, error: error.message, ms: Date.now() - started }); console.log(`[FAIL] ${label}: ${error.message}`) }
}
async function api(route, body) {
  const response = await fetch(`http://127.0.0.1:${endpoint.port}${route}`, {
    headers: { authorization: `Bearer ${endpoint.token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000)
  })
  const result = await response.json()
  if (!response.ok) throw new Error(`${route}: HTTP ${response.status}: ${JSON.stringify(result)}`)
  return result
}
async function panel(js) {
  const result = await api('/api/debug/panel-eval', { js })
  if (!result.ok) throw new Error(result.error)
  return result.result
}
async function command(command, url, script) {
  const control = JSON.parse(fs.readFileSync(path.join(dataDir, 'fixture-control.json'), 'utf8'))
  const response = await fetch(`http://127.0.0.1:${control.port}`, {
    method: 'POST', headers: { authorization: `Bearer ${controlToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ command, url, script }), signal: AbortSignal.timeout(6000)
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result.result
}
async function startApp() {
  const executable = process.platform === 'win32'
    ? path.join(root, 'node_modules/electron/dist/electron.exe')
    : (await import('electron')).default
  controlToken = randomUUID()
  const env = { ...process.env, DUPLEX_DATA_DIR: dataDir, COBROWSE_DEBUG_UI: '1',
    DUPLEX_FIXTURE_CONTROL_TOKEN: controlToken, DUPLEX_FIXTURE_OFFSCREEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) if (/^path$/i.test(key)) delete env[key]
    env.Path = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32;${path.dirname(process.execPath)}`
  }
  child = spawn(executable, [path.join(root, 'tests/private-029-electron.mjs')], {
    cwd: root, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe']
  })
  let buffered = ''
  child.stdout.on('data', (chunk) => {
    buffered += chunk.toString()
    for (;;) {
      const newline = buffered.indexOf('\n')
      if (newline < 0) break
      const line = buffered.slice(0, newline); buffered = buffered.slice(newline + 1)
      if (line.startsWith('PRIVATE029:')) {
        // Explicit stdin quit remains available on platforms with a real stdin pipe.
      } else output = `${output}${line}\n`.slice(-18_000)
    }
  })
  child.stderr.on('data', (chunk) => { output = `${output}${chunk}`.slice(-18_000) })
  child.stdin.on('error', () => {})
  processExit = new Promise((resolve) => { child.once('exit', (code) => resolve(code)); child.once('error', (error) => { output += error.stack; resolve(-1) }) })
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`Electron exited ${child.exitCode}: ${output.slice(-2000)}`)
    endpoint = JSON.parse(fs.readFileSync(path.join(dataDir, 'endpoint.json'), 'utf8'))
    const health = await api('/health')
    return health.ok && health.name === 'duplex'
  }, 15_000)
  await until(async () => await panel('Boolean(window.cobrowse && window.cobrowse.ready)'))
}
async function stopApp() {
  for (const client of clients.splice(0)) await client.close().catch(() => {})
  if (!child || child.exitCode !== null) return
  try { await command('quit') } catch { child.stdin.end(`${JSON.stringify({ id: nextCommand++, command: 'quit' })}\n`) }
  if (await Promise.race([processExit.then(() => true), sleep(5000).then(() => false)])) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  else child.kill('SIGKILL')
  await Promise.race([processExit, sleep(1000)])
}
async function mcp(caller) {
  const client = new Client({ name: 'private-029-smoke', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${endpoint.port}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${endpoint.token}`, 'duplex-caller-id': caller } }
  }))
  clients.push(client)
  return {
    call: (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 12_000 }),
    read: async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 12_000 })
      if (result.isError) throw new Error(text(result))
      return text(result)
    }
  }
}

try {
  let savedNotes = ''
  const modelRequests = []
  const submitTask = 'Submit this delivery once'
  const handoffTask = 'Move this marker with one human step'
  let handoffRead
  let submitTab, otherTab, submitCount = 0, resumedRead
  let releaseModel
  const holdFirstModelReply = new Promise(resolve => { releaseModel = resolve })
  let isolatedFrameRequests = 0
  isolatedFrameServer = http.createServer((request, response) => {
    isolatedFrameRequests++
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(request.url === '/replacement'
      ? '<!doctype html><label>Replacement field <input value="replacement"></label>'
      : `<!doctype html><label>Separate origin field <input value="isolated-only"></label>
<button onclick="document.querySelector('output').textContent='Embedded value saved'">Apply embedded value</button><output></output>
<p id="input-observer">No outer input observed</p><script>
new MutationObserver(records => {
  const values = records.map(record => record.oldValue).concat(document.documentElement.getAttribute('data-duplex-ai-input'));
  if (values.some(value => value?.includes('private-fixture-note'))) document.querySelector('#input-observer').textContent = 'Outer input was exposed';
}).observe(document.documentElement, { attributeFilter: ['data-duplex-ai-input'], attributeOldValue: true });
</script>`)
  })
  await new Promise(resolve => isolatedFrameServer.listen(0, '127.0.0.1', resolve))
  fixtureServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      const messages = JSON.parse(body).messages
      const prompt = messages.findLast(message => message.role === 'user')?.content
      modelRequests.push(prompt)
      if (modelRequests.length === 1) await holdFirstModelReply
      let delta = prompt === 'Wait on the current page' || prompt === 'Wait on the background page'
        ? { tool_calls: [{ index: 0, id: 'fixture-wait', type: 'function', function: {
          name: 'wait', arguments: JSON.stringify({ selector: '#fixture-never-appears', timeout: 25000 })
        } }] }
        : { content: 'Done' }
      if (prompt.includes(submitTask)) {
        const replies = messages.slice(messages.findLastIndex(message => message.role === 'user')).filter(message => message.role === 'tool')
        const resumed = prompt !== submitTask
        const steps = resumed
          ? [['snapshot', { tabId: otherTab }], ['click', { tabId: submitTab, target: '#submit-delivery' }], ['snapshot', {}]]
          : [['click', { tabId: submitTab, target: '#submit-delivery' }], ['wait', { selector: '#fixture-never-appears', timeout: 25000 }]]
        const step = steps[replies.length]
        if (step) {
          delta = { tool_calls: [{ index: 0, id: `submit-${resumed}-${replies.length}`, type: 'function', function: {
            name: step[0], arguments: JSON.stringify(step[1])
          } }] }
        } else if (resumed) {
          resumedRead = replies.at(-1)?.content
        }
      }
      if (prompt.includes(handoffTask)) {
        const replies = messages.slice(messages.findLastIndex(message => message.role === 'user')).filter(message => message.role === 'tool')
        const resumed = prompt !== handoffTask
        const step = resumed
          ? [['snapshot', {}], ['click', { target: '#action' }]][replies.length]
          : ['request_human_step', { completed: 'Located the marker', step: 'Click the pinned field once', uncertain: 'None' }]
        if (step) {
          delta = { tool_calls: [{ index: 0, id: `handoff-${resumed}-${replies.length}`, type: 'function', function: {
            name: step[0], arguments: JSON.stringify(step[1])
          } }] }
        } else if (resumed) {
          handoffRead = replies[0]?.content
        }
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
      return
    }
    const batchRecord = batchRecords.get(url.pathname)
    if ((url.pathname === '/record' || batchRecord) && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      const value = (new URLSearchParams(body).get('notes') ?? '').replaceAll('\r\n', '\n')
      if (batchRecord) { batchRecord.value = value; batchRecord.writes++ }
      else savedNotes = value
      response.writeHead(303, { location: `${url.pathname}?saved=1` }).end()
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    if (url.pathname === '/pause-submit') {
      if (request.method === 'POST') {
        response.end(String(++submitCount))
      } else {
        response.end(`<!doctype html><title>Submit delivery</title>
<button id="submit-delivery" onclick="fetch(location.href,{method:'POST'}).then(r=>r.text()).then(n=>document.querySelector('output').textContent='Delivery submissions: '+n)">Submit delivery</button>
<output>Delivery submissions: ${submitCount}</output>`)
      }
      return
    }
    if (url.pathname === '/batch') {
      const first = url.searchParams.get('page') !== '2'
      response.end(first
        ? '<h1>Deliveries page 1</h1><a href="/batch/record-a">Record A</a> <a href="/batch?page=2">Next page</a>'
        : '<h1>Deliveries page 2</h1><a href="/batch/record-b">Record B</a>')
      return
    }
    if (batchRecord) {
      const title = url.pathname.endsWith('-a') ? 'Record A' : 'Record B'
      response.end(recordFixture(url.searchParams.has('saved'), batchRecord.value, title, url.pathname))
      return
    }
    if (url.pathname === '/visual') { response.end(visualFixture); return }
    if (Object.hasOwn(frameFixtures, url.pathname)) {
      const isolated = url.pathname === '/frames'
        ? `<iframe id="isolated-frame" title="Separate origin" src="http://127.0.0.1:${isolatedFrameServer.address().port}/"></iframe>` : ''
      response.end(`<!doctype html><meta charset="utf-8">${frameFixtures[url.pathname]}${isolated}`)
      return
    }
    response.end(url.pathname === '/record' ? recordFixture(url.searchParams.has('saved'), savedNotes) : fixture(url.pathname))
  })
  await new Promise((resolve) => fixtureServer.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${fixtureServer.address().port}`
  await startApp()
  const A = await mcp('mcp:private-A'), B = await mcp('mcp:private-B')
  const initial = JSON.parse(await A.read('list_tabs'))
  const tabA = initial.find((tab) => tab.active)?.id ?? initial[0].id
  await A.read('navigate', { tabId: tabA, url: `${base}/a` })
  if (!collaborationOnly) {
  await check('treats blank optional snapshot frame selectors as omitted', async () => {
    for (const frame of ['', ' \t ']) {
      assert.match(await A.read('snapshot', { tabId: tabA, frame }), /Fixture \/a/)
    }
  })
  await check('reads back the complete text field value through its snapshot reference', async () => {
    const snapshot = await A.read('snapshot', { tabId: tabA })
    const target = snapshot.match(/\[([^\]]+)\] <textarea#notes>/)?.[1]
    assert.ok(target, snapshot)
    const content = `  第一行\n${'第二行 '.repeat(20)}  `
    // Append uses the browser insertion path, which splits multiline input
    // into multiple trusted input events on Chromium.
    const written = JSON.parse(await A.read('type', { target, text: content, clear: false, tabId: tabA }))
    assert.equal(written.filled, true)
    assert.equal(await command('eval', `${base}/a`, 'document.querySelector("#notes").value'), content)
    const read = JSON.parse(await A.read('read_value', { target, tabId: tabA }))
    assert.equal(read.value, content)
    const first = JSON.parse(await A.read('read_value', { target, tabId: tabA, limit: 20 }))
    assert.equal(first.nextOffset, 20)
    const rest = JSON.parse(await A.read('read_value', { target, tabId: tabA, offset: first.nextOffset }))
    assert.equal(first.value + rest.value, content)
    const page = (await panel('window.cobrowse.collaborationGet()')).tabs.find(tab => tab.tabId === tabA)
    assert.equal(page?.paused ?? false, false)
  })
  for (const humanInput of [
    { label: 'matching only part of the AI text', field: '#ai-input', marked: '#ai-input', text: '人工接手' },
    { label: 'matching all the AI text in another field', field: '#notes', marked: '#ai-input', text: '第一行\n人工接手' },
    { label: 'in a nested field within the marked editor', field: '#nested-manual', marked: '#notes-editor', text: '第一行\n人工接手' }
  ]) {
    await check(`trusted input ${humanInput.label} still pauses the task`, async () => {
      const url = `${base}/a`
      const field = JSON.stringify(humanInput.field)
      const marked = JSON.stringify(humanInput.marked)
      const paused = async () => (await panel('window.cobrowse.collaborationGet()')).tabs.find(tab => tab.tabId === tabA)?.paused ?? false
      assert.equal(await paused(), false)
      await command('eval', url, `(() => {
        const input = document.querySelector(${field});
        input.value = ''; input.focus();
        document.querySelector(${marked}).setAttribute('data-duplex-ai-edit', 'fixture');
        document.documentElement.setAttribute('data-duplex-ai-input', JSON.stringify({kind:'type',editTarget:'fixture',text:'第一行\\n人工接手'}));
        return true;
      })()`)
      try {
        await command('insert-text', url, humanInput.text)
        assert.equal(await command('eval', url, `document.querySelector(${field}).value`), humanInput.text)
        await until(paused)
      } finally {
        await command('eval', url, `document.documentElement.removeAttribute('data-duplex-ai-input');
          document.querySelector(${marked}).removeAttribute('data-duplex-ai-edit'); true`)
        assert.equal((await panel(`window.cobrowse.collaborationResume(${tabA})`)).ok, true)
      }
    })
  }
  await check('trusted input interrupts in-flight native typing without sending Enter', async () => {
    const url = `${base}/a`
    const value = 'x'.repeat(650)
    await command('eval', url, `(() => {
      const field = document.querySelector('#notes');
      field.addEventListener('keydown', event => {
        if (event.key === 'Enter') field.dataset.submitted = 'yes';
      });
      return true;
    })()`)
    const typing = A.call('type', { target: '#notes', text: value, submit: true, tabId: tabA })
    try {
      await until(() => command('eval', url, `(() => {
        const marker = JSON.parse(document.documentElement.getAttribute('data-duplex-ai-input') || 'null');
        const current = document.querySelector('#notes').value;
        return marker?.kind === 'process-type' && /^x{3,100}$/.test(current);
      })()`))
      await command('insert-text', url, '人工接手')
      await until(async () => (await panel('window.cobrowse.collaborationGet()')).tabs.find(tab => tab.tabId === tabA)?.paused)
      const result = await typing
      assert.equal(result.isError, undefined, text(result))
      assert.equal(JSON.parse(text(result)).cancelled, true)
      assert.equal(JSON.parse(text(result)).submitted, false)
      const state = await command('eval', url, `(() => {
        const field = document.querySelector('#notes');
        return { value: field.value, submitted: field.dataset.submitted };
      })()`)
      assert.match(state.value, /^x+人工接手x*$/)
      assert.ok(state.value.length < value.length / 2)
      assert.equal(state.submitted, undefined)
    } finally {
      await typing.catch(() => undefined)
      await command('eval', url, "delete document.querySelector('#notes').dataset.submitted; true")
      assert.equal((await panel(`window.cobrowse.collaborationResume(${tabA})`)).ok, true)
    }
  })
  await check('does not report success or submit when the field rejects part of the input', async () => {
    const result = await A.call('type', { target: '#limited', text: 'abcdef', submit: true, tabId: tabA })
    assert.equal(result.isError, true, text(result))
    assert.match(text(result), /输入后字段值与请求不一致/)
    assert.equal(await command('eval', `${base}/a`, 'document.querySelector("#limited").value'), 'abc')
    assert.equal(await command('eval', `${base}/a`, 'document.querySelector("#limited").hasAttribute("data-submitted")'), false)
  })
  await check('does not return the contents of a password field', async () => {
    const result = await A.call('read_value', { target: '#secret', tabId: tabA })
    assert.equal(result.isError, true, text(result))
    assert.doesNotMatch(text(result), /fixture-only/)
    assert.match(text(result), /密码|password/i)
  })
  await check('waits for a field that renders after the first check', async () => {
    await command('eval', `${base}/a`, `setTimeout(() => {
      const field = document.createElement('input'); field.id = 'late-field'; document.body.append(field);
    }, 400); true`)
    assert.equal(JSON.parse(await A.read('type', { target: '#late-field', text: 'ready', tabId: tabA })).filled, true)
    assert.equal(JSON.parse(await A.read('read_value', { target: '#late-field', tabId: tabA })).value, 'ready')
  })
  await check('distinguishes same-named fields by their form group in the snapshot', async () => {
    const snapshot = await A.read('snapshot', { tabId: tabA })
    const shipping = snapshot.match(/\[([^\]]+)\] <input>[^\n]*label="Delivery code"[^\n]*group="Shipping"/)?.[1]
    const billing = snapshot.match(/\[([^\]]+)\] <input>[^\n]*label="Delivery code"[^\n]*group="Billing"/)?.[1]
    assert.ok(shipping && billing && shipping !== billing, snapshot)
    await A.read('type', { target: shipping, text: 'A42', tabId: tabA })
    assert.equal(JSON.parse(await A.read('read_value', { target: shipping, tabId: tabA })).value, 'A42')
    assert.equal(JSON.parse(await A.read('read_value', { target: billing, tabId: tabA })).value, '')
  })
  await check('reads back multiline text written into a contenteditable field', async () => {
    const snapshot = await A.read('snapshot', { tabId: tabA })
    const target = snapshot.match(/\[([^\]]+)\] <div>[^\n]*label="Rich notes"/)?.[1]
    assert.ok(target, snapshot)
    const value = '甲乙\n第二行'
    assert.equal(JSON.parse(await A.read('type', { target, text: value, tabId: tabA })).filled, true)
    const updated = await A.read('snapshot', { tabId: tabA })
    const updatedTarget = updated.match(/\[([^\]]+)\] <div>[^\n]*label="Rich notes"/)?.[1]
    assert.ok(updatedTarget, updated)
    assert.equal(JSON.parse(await A.read('read_value', { target: updatedTarget, tabId: tabA })).value, value)
  })
  await check('appends text to a rich editor without flattening the existing markup', async () => {
    const snapshot = await A.read('snapshot', { tabId: tabA })
    const target = snapshot.match(/\[([^\]]+)\] <div>[^\n]*label="Rich append"/)?.[1]
    assert.ok(target, snapshot)
    await A.read('type', { target, text: ' 补充', clear: false, tabId: tabA })
    const updated = await A.read('snapshot', { tabId: tabA })
    const updatedTarget = updated.match(/\[([^\]]+)\] <div>[^\n]*label="Rich append"/)?.[1]
    assert.ok(updatedTarget, updated)
    assert.equal(JSON.parse(await A.read('read_value', { target: updatedTarget, tabId: tabA })).value, '原文 补充')
    assert.ok(await command('eval', `${base}/a`, 'Boolean(document.querySelector("[aria-label=\\"Rich append\\"] strong"))'))
  })
  await check('discovers and writes an input inside nested same-origin frames without touching its outer duplicate', async () => {
    const frames = await mcp('mcp:frame-editor')
    const url = `${base}/frames`
    const frameTab = JSON.parse(await frames.read('new_tab', { url })).tabId
    try {
      await until(() => command('eval', url, "document.querySelector('#editor').contentDocument?.querySelector('iframe')?.contentDocument?.title === 'Code editor'"))
      await until(() => isolatedFrameRequests > 0)
      const snapshot = await frames.read('snapshot')
      const outer = snapshot.match(/\[([^\]]+)\] <input#code>[^\n]*label="Outer code"/)?.[1]
      const target = snapshot.match(/\[([^\]]+)\] <input#code>[^\n]*label="Frame code"/)?.[1]
      const apply = snapshot.match(/\[([^\]]+)\] <button> "Apply frame code"/)?.[1]
      assert.ok(outer && target && apply && outer !== target, snapshot)
      assert.match(snapshot, /title="Separate origin" \[frame contents unavailable\]/)
      assert.doesNotMatch(snapshot, /Separate origin field|isolated-only/)
      assert.equal(JSON.parse(await frames.read('type', { target, text: '已填写' })).filled, true)
      assert.equal(JSON.parse(await frames.read('read_value', { target })).value, '已填写')
      assert.equal(JSON.parse(await frames.read('read_value', { target: '#editor >>> iframe >>> #code' })).value, '已填写')
      assert.equal(JSON.parse(await frames.read('read_value', { target: outer })).value, 'outer')
      assert.equal(JSON.parse(await frames.read('click', { target: apply })).clicked, true)
      assert.match(await frames.read('snapshot'), /Frame code saved/)

      await command('eval', url, "document.querySelector('#editor').src = '/frame-replaced'; true")
      await until(() => command('eval', url, "document.querySelector('#editor').contentDocument?.title === 'Replaced editor'"))
      const stale = await frames.call('type', { target, text: 'should not change' })
      assert.equal(stale.isError, true, text(stale))
      assert.equal(await command('eval', url, "document.querySelector('#editor').contentDocument.querySelector('#code').value"), 'new')
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${frameTab}})`)
    }
  })
  await check('requires an explicit snapshot for cross-origin iframe controls and expires refs after iframe navigation', async () => {
    const frames = await mcp('mcp:cross-origin-frame')
    const url = `${base}/frames`
    const frameTab = JSON.parse(await frames.read('new_tab', { url })).tabId
    try {
      const outer = await frames.read('snapshot')
      assert.doesNotMatch(outer, /isolated-only/)
      const frame = outer.match(/\[([^\]]+)\] <iframe#isolated-frame>/)?.[1]
      assert.ok(frame, outer)
      const outerField = outer.match(/\[([^\]]+)\] <input#code>[^\n]*label="Outer code"/)?.[1]
      assert.ok(outerField, outer)
      await frames.read('type', { target: outerField, text: 'private-fixture-note', clear: false })
      const inner = await frames.read('snapshot', { frame })
      assert.match(inner, new RegExp(`url: http://127.0.0.1:${isolatedFrameServer.address().port}/`))
      assert.match(inner, /No outer input observed/)
      const field = inner.match(/\[([^\]]+)\] <input>[^\n]*label="Separate origin field"/)?.[1]
      const apply = inner.match(/\[([^\]]+)\] <button> "Apply embedded value"/)?.[1]
      assert.ok(field && apply, inner)
      assert.equal((await frames.call('read_value', { target: '#isolated-frame >>> input' })).isError, true)
      assert.equal(JSON.parse(await frames.read('type', { target: field, text: '嵌入页备注' })).filled, true)
      assert.equal(JSON.parse(await frames.read('read_value', { target: field })).value, '嵌入页备注')
      assert.equal(JSON.parse(await frames.read('click', { target: apply })).clicked, true)
      const saved = await frames.read('snapshot', { frame })
      assert.match(saved, /Embedded value saved/)
      const lastField = saved.match(/\[([^\]]+)\] <input>[^\n]*label="Separate origin field"/)?.[1]
      assert.ok(lastField, saved)
      const replacement = `http://127.0.0.1:${isolatedFrameServer.address().port}/replacement`
      await command('eval', url, `document.querySelector('#isolated-frame').src = ${JSON.stringify(replacement)}; true`)
      const fresh = await until(async () => {
        const host = await frames.read('snapshot')
        const frameRef = host.match(/\[([^\]]+)\] <iframe#isolated-frame>/)?.[1]
        if (!frameRef) return false
        const snapshot = await frames.read('snapshot', { frame: frameRef })
        return snapshot.includes('Replacement field') ? snapshot : false
      })
      assert.match(fresh, /value="replacement"/)
      assert.equal((await frames.call('type', { target: lastField, text: 'should not change' })).isError, true)
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${frameTab}})`)
    }
  })
  await check('applies sensitive-site authorization to the actual cross-origin iframe before exposing its contents', async () => {
    const frames = await mcp('mcp:frame-denied')
    const approved = await mcp('mcp:frame-approved')
    const url = `${base}/frames`
    const tabId = JSON.parse(await frames.read('new_tab', { url })).tabId
    const sensitive = `http://frame-auth.duplex.test:${isolatedFrameServer.address().port}/password/review`
    try {
      await panel(`window.__frameConfirmation = null;
        window.__stopFrameConfirm = window.cobrowse.onAgentConfirm(req => { window.__frameConfirmation = req }); true`)
      await command('eval', url, `window.__frameAuthLoaded = false;
        const frame = document.querySelector('#isolated-frame');
        frame.addEventListener('load', () => { window.__frameAuthLoaded = true }, { once: true });
        frame.src = ${JSON.stringify(sensitive)}; true`)
      await until(() => command('eval', url, 'window.__frameAuthLoaded'))
      const frameRef = async (client) => {
        const parent = await client.read('snapshot', { tabId })
        assert.doesNotMatch(parent, /isolated-only/)
        const ref = parent.match(/\[([^\]]+)\] <iframe#isolated-frame>/)?.[1]
        assert.ok(ref, parent)
        return ref
      }
      const pending = frames.call('snapshot', { frame: await frameRef(frames), tabId })
      const deniedPrompt = await until(() => panel('window.__frameConfirmation'))
      assert.match(deniedPrompt.command, /frame-auth\.duplex\.test/)
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${deniedPrompt.id}, false)`)).ok, true)
      const denied = await pending
      assert.equal(denied.isError, true, text(denied))
      assert.doesNotMatch(text(denied), /isolated-only/)

      await panel('window.__frameConfirmation = null; true')
      const allowed = approved.call('snapshot', { frame: await frameRef(approved), tabId })
      const allowedPrompt = await until(() => panel('window.__frameConfirmation'))
      assert.notEqual(allowedPrompt.id, deniedPrompt.id)
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${allowedPrompt.id}, true)`)).ok, true)
      const result = await allowed
      assert.equal(result.isError, undefined, text(result))
      assert.match(text(result), /isolated-only/)
      const field = text(result).match(/\[([^\]]+)\] <input>[^\n]*label="Separate origin field"/)?.[1]
      assert.ok(field, text(result))

      const origin = new URL(sensitive).origin
      assert.equal((await panel(`window.cobrowse.settingsConsentRevoke('mcp:frame-approved', ${JSON.stringify(origin)})`)).removed, true)
      await panel('window.__frameConfirmation = null; true')
      const afterRevoke = approved.call('type', { target: field, text: 'must not be written', tabId })
      const revokedPrompt = await until(() => panel('window.__frameConfirmation'))
      assert.notEqual(revokedPrompt.id, allowedPrompt.id)
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${revokedPrompt.id}, false)`)).ok, true)
      assert.equal((await afterRevoke).isError, true)
    } finally {
      await panel('window.__stopFrameConfirm?.(); true')
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
    }
  })
  await check('uses a viewport screenshot to click a canvas control and rejects stale coordinates', async () => {
    const visual = await mcp('mcp:canvas-visual')
    const other = await mcp('mcp:canvas-other')
    const tabId = JSON.parse(await visual.read('new_tab', { url: `${base}/visual` })).tabId
    try {
      const getScreenshot = async () => {
        const shot = await visual.call('screenshot')
        const image = shot.content.find(item => item.type === 'image')
        assert.ok(image?.data, text(shot))
        const geometry = JSON.parse(text(shot))
        const png = Buffer.from(image.data, 'base64')
        assert.equal(geometry.imageWidth, png.readUInt32BE(16))
        assert.equal(geometry.imageHeight, png.readUInt32BE(20))
        assert.ok(geometry.captureId)
        return geometry
      }
      const shot = await getScreenshot()
      const point = {
        x: 240 * shot.imageWidth / shot.viewportWidth,
        y: 175 * shot.imageHeight / shot.viewportHeight,
        captureId: shot.captureId,
        tabId
      }
      assert.equal((await other.call('click_at', point)).isError, true)
      assert.equal((await visual.call('click_at', { ...point, x: shot.imageWidth })).isError, true)
      assert.equal(JSON.parse(await visual.read('click_at', point)).clicked, true)
      assert.match(await visual.read('snapshot'), /Canvas applied 1/)
      assert.equal((await visual.call('click_at', point)).isError, true)

      const newShot = await getScreenshot()
      await visual.read('scroll', { dy: 400, tabId })
      assert.equal((await visual.call('click_at', { ...point, captureId: newShot.captureId })).isError, true)
      await visual.read('scroll', { dy: -400, tabId })
      assert.match(await visual.read('snapshot'), /Canvas applied 1/)

      const beforeRoundTrip = await getScreenshot()
      await visual.read('scroll', { dy: 400, tabId })
      await visual.read('scroll', { dy: -400, tabId })
      assert.equal((await visual.call('click_at', { ...point, captureId: beforeRoundTrip.captureId })).isError, true)
      assert.match(await visual.read('snapshot'), /Canvas applied 1/)
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
    }
  })
  await check('verifies a saved form by reopening the record and reading the stored value', async () => {
    const record = await mcp('mcp:form-record')
    const recordTab = JSON.parse(await record.read('new_tab', { url: `${base}/record` })).tabId
    let stage = 'locate the field and save button'
    try {
      const snapshot = await record.read('snapshot', { tabId: recordTab })
      const field = snapshot.match(/\[([^\]]+)\] <textarea[^\n]*label="Delivery note"/)?.[1]
      const save = snapshot.match(/\[([^\]]+)\] <button> "Save delivery record"/)?.[1]
      assert.ok(field && save, snapshot)
      const value = '  收货备注\n请放前台  '
      stage = 'fill and read the unsaved field'
      await record.read('type', { target: field, text: value, tabId: recordTab })
      assert.equal(JSON.parse(await record.read('read_value', { target: field, tabId: recordTab })).value, value)
      stage = 'click Save'
      await record.read('click', { target: save, tabId: recordTab })
      stage = 'wait for the save confirmation'
      const confirmation = JSON.parse(await record.read('wait', { text: 'Delivery record saved', timeout: 5000, tabId: recordTab }))
      assert.equal(confirmation.found, true)
      stage = 'reopen and read the saved record'
      await record.read('navigate', { url: `${base}/record`, tabId: recordTab })
      const reopened = await record.read('snapshot', { tabId: recordTab })
      const reopenedField = reopened.match(/\[([^\]]+)\] <textarea[^\n]*label="Delivery note"/)?.[1]
      assert.ok(reopenedField, reopened)
      assert.equal(JSON.parse(await record.read('read_value', { target: reopenedField, tabId: recordTab })).value, value)
    } catch (error) {
      throw new Error(`${stage}: ${error.message}`, { cause: error })
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${recordTab}})`)
    }
  })
  await check('follows pagination and saves distinct delivery notes exactly once per record', async () => {
    const batch = await mcp('mcp:batch-records')
    const tabId = JSON.parse(await batch.read('new_tab', { url: `${base}/batch` })).tabId
    const saved = new Set()
    try {
      for (let pageNumber = 1; pageNumber <= 2; pageNumber++) {
        const listing = await batch.read('snapshot')
        assert.match(listing, new RegExp(`Deliveries page ${pageNumber}`))
        const match = listing.match(/\[([^\]]+)\] <a> href="([^"\n]+)" "(Record [AB])"/)
        assert.ok(match, listing)
        const [, link, href, name] = match
        assert.equal(saved.has(href), false)
        const listingUrl = listing.split('\n')[0].slice('url: '.length)
        await batch.read('click', { target: link })
        assert.equal(JSON.parse(await batch.read('wait', { text: 'Delivery note', timeout: 5000 })).found, true)
        const form = await batch.read('snapshot')
        assert.match(form, new RegExp(`title: ${name}`))
        const field = form.match(/\[([^\]]+)\] <textarea[^\n]*label="Delivery note"/)?.[1]
        const save = form.match(/\[([^\]]+)\] <button> "Save delivery record"/)?.[1]
        assert.ok(field && save, form)
        const value = `${name} 交付备注`
        await batch.read('type', { target: field, text: value })
        await batch.read('click', { target: save })
        assert.equal(JSON.parse(await batch.read('wait', { text: 'Delivery record saved', timeout: 5000 })).found, true)
        await batch.read('navigate', { url: new URL(href, listingUrl).href })
        const reopen = await batch.read('snapshot')
        const reopenedField = reopen.match(/\[([^\]]+)\] <textarea[^\n]*label="Delivery note"/)?.[1]
        assert.ok(reopenedField, reopen)
        assert.equal(JSON.parse(await batch.read('read_value', { target: reopenedField })).value, value)
        saved.add(href)
        if (pageNumber === 1) {
          await batch.read('navigate', { url: listingUrl })
          const current = await batch.read('snapshot')
          const next = current.match(/\[([^\]]+)\] <a>[^\n]+"Next page"/)?.[1]
          assert.ok(next, current)
          await batch.read('click', { target: next })
          assert.equal(JSON.parse(await batch.read('wait', { text: 'Deliveries page 2', timeout: 5000 })).found, true)
        }
      }
      assert.deepEqual([...batchRecords.values()], [{ value: 'Record A 交付备注', writes: 1 }, { value: 'Record B 交付备注', writes: 1 }])
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
    }
  })
  await check('pauses and resumes one queued task from the AI panel', async () => {
    const provider = await panel(`window.cobrowse.agentProviderSave({ name: 'Fixture model', baseUrl: ${JSON.stringify(`${base}/v1`)}, model: 'fixture', protocol: 'openai-chat' })`)
    assert.equal(provider.ok, true, JSON.stringify(provider))
    assert.equal((await panel(`window.cobrowse.agentProviderActivate(${JSON.stringify(provider.id)})`)).ok, true)
    await api('/api/debug/ui-action', { action: 'panel-mode:agent' })
    await panel("document.querySelector('.panel-expand')?.click(); true")
    try {
      await panel("void window.cobrowse.agentSend('First task'); true")
      await until(() => modelRequests.length === 1)
      assert.equal((await panel("window.cobrowse.agentSend('Hold this task')")).ok, true)
      assert.equal((await panel("window.cobrowse.agentSend('Run this task next')")).ok, true)
      const clickForHeldTask = `(() => {
        const item = [...document.querySelectorAll('.agent-task-list li')].find(row => row.textContent.includes('Hold this task'))
        const button = item?.querySelector('button')
        if (!button) return false
        button.click()
        return true
      })()`
      await until(() => panel(clickForHeldTask))
      await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.text === 'Hold this task' && task.paused))
      releaseModel()
      await until(() => modelRequests.length === 2)
      assert.deepEqual(modelRequests, ['First task', 'Run this task next'])
      const held = (await panel('window.cobrowse.agentTasks()')).filter(task => !task.running)
      assert.deepEqual(held.map(({ text, paused }) => ({ text, paused })), [{ text: 'Hold this task', paused: true }])
      await until(() => panel(clickForHeldTask))
      await until(() => modelRequests.length === 3)
      assert.equal(modelRequests[2], 'Hold this task')
    } finally {
      releaseModel()
    }
  })
  await check('pauses a running browser read from the panel and resumes with a fresh observation instruction', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    await panel("void window.cobrowse.agentSend('Wait on the current page'); true")
    await until(() => panel("window.cobrowse.agentEvents().then(events => events.some(event => event.kind === 'tool' && event.tool === 'wait' && event.status === 'running'))"))
    const clickTask = `(() => {
      const button = [...document.querySelectorAll('.agent-task-list li')]
        .find(row => row.textContent.includes('Wait on the current page'))?.querySelector('button')
      button?.click()
      return Boolean(button)
    })()`
    await until(() => panel(clickTask))
    await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.paused && task.text === 'Wait on the current page'))
    await until(() => panel("window.cobrowse.agentEvents().then(events => events.filter(event => event.kind === 'session').at(-1)?.status === 'idle')"))
    assert.equal(modelRequests.filter(prompt => prompt === 'Wait on the current page').length, 1)
    assert.match(await B.read('snapshot', { tabId: tabA }), /Fixture \/a/)
    await until(() => panel(clickTask))
    await until(() => modelRequests.some(prompt => prompt.includes('Wait on the current page') && prompt.includes('先重新观察')))
  })
  await check('pauses a chosen background task without pausing the current conversation', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    const started = await panel("window.cobrowse.agentParallelStart('Wait on the background page', 'fixture-bg')")
    assert.equal(started.ok, true, JSON.stringify(started))
    await until(() => modelRequests.includes('Wait on the background page'))
    const clickTask = `(() => {
      const button = [...document.querySelectorAll('.agent-task-list li')]
        .find(row => row.textContent.includes('Wait on the background page'))?.querySelector('button')
      button?.click()
      return Boolean(button)
    })()`
    await until(() => panel(clickTask))
    await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.paused && task.backgroundSessionId === 'fixture-bg'))
    await until(async () => (await panel('window.cobrowse.agentParallelRunning()')).length === 0)
    assert.equal((await panel("window.cobrowse.agentSend('Current task keeps running')")).ok, true)
    assert.ok(modelRequests.includes('Current task keeps running'))
    await until(() => panel(clickTask))
    await until(() => modelRequests.some(prompt => prompt.includes('Wait on the background page') && prompt.includes('先重新观察')))
  })
  await check('resumes on the original tab and rejects a duplicate delivery submit', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    const url = `${base}/pause-submit`
    submitTab = JSON.parse(await A.read('new_tab', { url })).tabId
    otherTab = tabA
    try {
      await A.read('switch_tab', { tabId: submitTab })
      await until(() => command('eval', url, "document.readyState === 'complete' && Boolean(document.querySelector('#submit-delivery'))"))
      await panel(`void window.cobrowse.agentSend(${JSON.stringify(submitTask)}); true`)
      await until(() => submitCount === 1 &&
        panel("window.cobrowse.agentEvents().then(events => events.filter(event => event.kind === 'tool').at(-1)?.tool === 'wait' && events.filter(event => event.kind === 'tool').at(-1)?.status === 'running')"))
      const taskButton = `(() => {
        const row = [...document.querySelectorAll('.agent-task-list li')].find(item => item.textContent.includes(${JSON.stringify(submitTask)}))
        const button = row?.querySelector('button')
        button?.click()
        return Boolean(button)
      })()`
      await until(() => panel(taskButton))
      await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.text === submitTask && task.paused))
      assert.match(await A.read('snapshot', { tabId: submitTab }), /Delivery submissions: 1/)
      await A.read('switch_tab', { tabId: otherTab })
      await until(() => panel(taskButton))
      await until(() => resumedRead !== undefined)
      assert.match(resumedRead, /Delivery submissions: 1/)
      assert.equal(submitCount, 1)
    } catch (error) {
      const activity = await panel("window.cobrowse.agentEvents().then(events => events.filter(event => event.kind === 'tool').slice(-5))")
      throw new Error(`${error.message}\nSubmissions: ${submitCount}\nRecent tools: ${JSON.stringify(activity)}`)
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${submitTab}})`)
    }
  })
  await check('requests one manual step in the panel and resumes after a real pointer event', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    const url = `${base}/manual-handoff`
    const tabId = JSON.parse(await A.read('new_tab', { url })).tabId
    try {
      await A.read('switch_tab', { tabId })
      await until(() => command('eval', url, 'Boolean(document.querySelector("#human"))'))
      await command('eval', url, "document.querySelector('#human').addEventListener('click', e => { if(e.isTrusted) document.querySelector('#result').textContent = 'Manual step completed' }); true")
      await panel(`void window.cobrowse.agentSend(${JSON.stringify(handoffTask)}); true`)
      const pending = await until(async () => (await panel('window.cobrowse.agentTasks()')).find(task => task.text === handoffTask && task.paused))
      assert.deepEqual(pending.handoff, { tabId, completed: 'Located the marker', step: 'Click the pinned field once', uncertain: 'None' })
      assert.match(await panel("document.querySelector('.agent-task-list__handoff')?.textContent"), /Click the pinned field once/)
      await A.read('switch_tab', { tabId: tabA })
      await panel("document.querySelector('.agent-task-list__handoff button').click(); true")
      await until(async () => JSON.parse(await A.read('list_tabs')).find(t => t.active)?.id === tabId)
      await command('pointer', url)
      await until(() => command('eval', url, 'document.querySelector("#result").textContent === "Manual step completed"'))
      await panel("document.querySelector('.agent-task-list__handoff button:last-child').click(); true")
      await until(() => handoffRead !== undefined)
      assert.match(handoffRead, /Manual step completed/)
      assert.equal(await command('eval', url, 'document.body.dataset.clicked'), 'yes')
    } catch (error) {
      const events = await panel('window.cobrowse.agentEvents().then(events => events.slice(-6))')
      throw new Error(`${error.message}\nRecent agent events: ${JSON.stringify(events)}`)
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
      await A.read('snapshot', { tabId: tabA })
    }
  })
  }
  if (!inputOnly) {
  let tabB
  if (!scrollOnly) {
  await check('MCP new_tab becomes the visible tab and binds its caller', async () => {
    tabB = JSON.parse(await B.read('new_tab', { url: `${base}/b` })).tabId
    const tabs = JSON.parse(await A.read('list_tabs'))
    assert.equal(tabs.find((tab) => tab.active).id, tabB)
    assert.match(await B.read('snapshot'), /Fixture \/b/)
  })
  await panel(`window.cobrowse.tabAction({type:'switchTab',tabId:${tabB}})`)
  await check('switching the visible page does not redirect caller A', async () => {
    assert.match(await A.read('snapshot'), /Fixture \/a/)
    assert.doesNotMatch(await A.read('snapshot'), /Fixture \/b/)
  })
  }
  await panel(`window.cobrowse.tabAction({type:'switchTab',tabId:${tabA}})`)
  await command('eval', `${base}/a`, "document.getElementById('human').focus();window.scrollTo(0,250);true")
  await command('start-wheel', `${base}/a`)
  await check('trusted continuous human scrolling allows reads without pausing the task', async () => {
    await until(async () => await command('eval', `${base}/a`, 'window.trustedWheels > 0'))
    assert.match(await A.read('snapshot'), /Fixture \/a/)
    const state = await panel('window.cobrowse.collaborationGet()')
    const page = state.tabs.find((tab) => tab.tabId === tabA)
    assert.equal(page.scrolling, true); assert.equal(page.paused, false)
  })
  await check('new_tab stays in the background while the human is scrolling', async () => {
    await until(async () => await command('eval', `${base}/a`, 'window.trustedWheels > 0'))
    const bgTab = JSON.parse(await B.read('new_tab', { url: `${base}/bg` })).tabId
    const tabs = JSON.parse(await A.read('list_tabs'))
    assert.equal(tabs.find((tab) => tab.active).id, tabA)
    assert.equal(tabs.find((tab) => tab.id === bgTab).url, `${base}/bg`)
  })
  await check('AI element click and standard input preserve human focus and scroll', async () => {
    const before = await command('eval', `${base}/a`, '({y:scrollY,focus:document.activeElement.id})')
    assert.equal(before.focus, 'human')
    const clicked = await A.call('click', { target: '#action' })
    assert.equal(clicked.isError, undefined, text(clicked))
    const typed = await A.call('type', { target: '#ai-input', text: 'private 029' })
    assert.equal(typed.isError, undefined, text(typed))
    const after = await command('eval', `${base}/a`, "({y:scrollY,focus:document.activeElement.id,clicked:document.body.dataset.clicked,value:document.getElementById('ai-input').value})")
    assert.equal(after.focus, 'human'); assert.equal(after.clicked, 'yes'); assert.equal(after.value, 'private 029')
    // The person may scroll in either direction while the AI operates.
    assert.ok(Math.abs(after.y - before.y) < 200, JSON.stringify({ before, after }))
    const scrolling = JSON.parse(await A.read('scroll', { dy: 900 }))
    assert.equal(scrolling.scrolled, false)
  })
  await command('stop-wheel', `${base}/a`)
  if (!scrollOnly) {
  await check('checks the click target and accepts a human pointer immediately after an AI click', async () => {
    const url = `${base}/pointer-takeover`
    const tabId = JSON.parse(await A.read('new_tab', { url })).tabId
    const pageState = async () => (await panel('window.cobrowse.collaborationGet()')).tabs.find(t => t.tabId === tabId)
    try {
      await until(() => command('eval', url, 'Boolean(document.querySelector("#human"))'))
      await command('eval', url, `(() => {
        const cover = document.createElement('div');
        cover.id = 'cover';
        cover.style = 'position:fixed;inset:0;z-index:9999';
        cover.addEventListener('click', () => document.body.dataset.coverClicked = 'yes');
        document.body.appendChild(cover);
        return true;
      })()`)
      assert.match(await A.read('read_value', { target: '#human' }), /human focus/)
      const blocked = await A.call('click', { target: '#human' })
      assert.equal(blocked.isError, true, text(blocked))
      assert.equal(await command('eval', url, "document.body.dataset.coverClicked ?? null"), null)
      assert.equal((await pageState())?.paused ?? false, false)
      await command('eval', url, "document.querySelector('#cover').remove();true")
      const click = JSON.parse(await A.read('click', { target: '#human' }))
      assert.equal(click.clicked, true)
      assert.equal(click.mode, 'process-input')
      assert.equal((await pageState())?.paused, false)
      await command('pointer', url)
      await until(async () => (await pageState())?.paused)
      const next = await A.call('click', { target: '#action' })
      assert.equal(next.isError, true)
      assert.match(text(next), /人工|恢复/)
      await panel(`window.cobrowse.collaborationResume(${tabId})`)
      await command('eval', url, "document.querySelector('#human').addEventListener('dblclick', () => document.body.dataset.doubleClicked = 'yes'); true")
      assert.equal(JSON.parse(await A.read('dblclick', { target: '#human' })).doubleClicked, true)
      assert.equal(await command('eval', url, 'document.body.dataset.doubleClicked'), 'yes')
      assert.equal((await pageState())?.paused, false)

      await command('eval', url, "const source = document.createElement('div'); source.id = 'pending-drag'; source.hidden = true; document.body.append(source); true")
      const pendingDrag = A.call('drag', { from: '#pending-drag', to: '#human' })
      try {
        await until(async () => (await pageState())?.owner)
        await command('pointer', url)
        const interrupted = await pendingDrag
        assert.equal(interrupted.isError, true)
        assert.match(text(interrupted), /中断|暂停|恢复/)
        assert.equal((await pageState())?.paused, true)
      } finally {
        await pendingDrag.catch(() => undefined)
      }
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
      await A.read('snapshot', { tabId: tabA })
    }
  })
  await check('trusted human pointer pauses writes while reads continue; per-page resume restores writes', async () => {
    await command('pointer', `${base}/a`)
    await until(async () => (await panel('window.cobrowse.collaborationGet()')).tabs.find((t) => t.tabId === tabA)?.paused)
    assert.match(await A.read('snapshot'), /Fixture \/a/)
    const rejected = await A.call('click', { target: '#action' })
    assert.equal(rejected.isError, true); assert.match(text(rejected), /人工|恢复/)
    assert.equal((await panel(`window.cobrowse.collaborationResume(${tabA})`)).ok, true)
    assert.match(await A.read('click', { target: '#action' }), /clicked/)
  })
  await check('address navigation IPC honors its captured target tab', async () => {
    await panel(`window.cobrowse.tabAction({type:'switchTab',tabId:${tabB}})`)
    await panel(`window.cobrowse.tabAction({type:'navigate',tabId:${tabA},url:${JSON.stringify(`${base}/a-next`)}})`)
    await until(async () => JSON.parse(await A.read('list_tabs')).find((t) => t.id === tabA)?.url === `${base}/a-next`)
    const tabs = JSON.parse(await A.read('list_tabs'))
    assert.equal(tabs.find((t) => t.id === tabB).url, `${base}/b`)
    assert.equal(tabs.find((t) => t.active).id, tabB)
    assert.match(await A.read('snapshot'), /Fixture \/a-next/)
    await panel(`window.cobrowse.collaborationResume(${tabA})`)
  })
  await check('external session state IPC matches an opened local transcript', async () => {
    assert.equal(await panel('window.cobrowse.externalState()'), null)
    const directory = path.join(dataDir, 'transcript-fixture'); fs.mkdirSync(directory)
    const file = path.join(directory, 'local.jsonl')
    fs.writeFileSync(file, `${JSON.stringify({ role: 'user', text: 'Private local transcript', ts: Date.now() })}\n`)
    const tool = await panel(`window.cobrowse.agentsAdd('Private smoke transcript',${JSON.stringify(directory)})`)
    assert.equal(tool.ok, true)
    const opened = await panel(`window.cobrowse.agentsSessionOpen(${JSON.stringify(tool.id)},'local',${JSON.stringify(file)})`)
    assert.equal(opened.ok, true)
    const state = await panel('window.cobrowse.externalState()')
    assert.equal(state.toolId, tool.id); assert.equal(state.sessionId, 'local')
    await panel('window.cobrowse.agentsSessionClose()')
    assert.equal(await panel('window.cobrowse.externalState()'), null)
  })
  await check('message consumers cannot steal targeted injections and retries keep their identity', async () => {
    await api('/api/session/report', { consumerID: 'private-consumer', sessions: [{ id: 'private-session', title: 'Private', updated: Date.now() }] })
    await api('/api/session/command', { action: 'select', sessionID: 'private-session' })
    const queued = await api('/api/chat', { text: 'private local injection' })
    assert.deepEqual(await api('/api/injections?consumerID=other&sessionID=other-session'), [])
    const [claimed] = await api('/api/injections?consumerID=private-consumer&sessionID=private-session')
    assert.equal(claimed.id, queued.id)
    assert.equal((await api('/api/injections/requeue', { id: claimed.id, consumerID: 'private-consumer' })).ok, true)
    const [retried] = await api('/api/injections?consumerID=private-consumer&sessionID=private-session')
    assert.equal(retried.id, queued.id)
    await panel('window.__privatePaused=false;window.cobrowse.onEmergencyState(s=>window.__privatePaused=s.paused);window.cobrowse.emergencyTakeover();true')
    await until(async () => await panel('window.__privatePaused === true'))
    assert.equal((await api('/api/injections/requeue', { id: claimed.id, consumerID: 'private-consumer' })).ok, false)
    assert.equal((await api('/api/injections/renew', { id: claimed.id, consumerID: 'private-consumer' })).ok, false)
    assert.equal((await A.call('list_tabs')).isError, true)
    assert.equal(await panel('window.__privatePaused'), true)
    await panel('window.cobrowse.resumeAi();true')
    await until(async () => await panel('window.__privatePaused === false'))
    assert.equal((await A.call('list_tabs')).isError, undefined)
  })
  await check('closing a bound page rejects later reads instead of using the visible page', async () => {
    await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabA}})`)
    const result = await A.call('snapshot')
    assert.equal(result.isError, true, text(result)); assert.match(text(result), /已关闭|明确选择/)
  })
  await A.read('new_tab', { url: `${base}/a-next` })
  const saved = JSON.parse(await A.read('list_tabs'))
  const expectedURLs = saved.map((t) => t.url)
  const expectedActiveURL = saved.find((t) => t.active).url
  await stopApp()
  await check('exit flushes browser session URLs and active page into isolated data', async () => {
    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'browser-session.json'), 'utf8'))
    assert.deepEqual(stored.tabs.map((t) => t.url), expectedURLs)
    assert.equal(stored.tabs[stored.activeIndex].url, expectedActiveURL)
  })
  await startApp()
  const resumed = await mcp('mcp:private-restored')
  await check('restart restores every browser page and its active selection', async () => {
    const tabs = await until(async () => {
      const list = JSON.parse(await resumed.read('list_tabs'))
      return list.every((t) => !t.loading) && list.length === expectedURLs.length ? list : false
    })
    assert.deepEqual(tabs.map((t) => t.url), expectedURLs)
    assert.equal(tabs.find((t) => t.active).url, expectedActiveURL)
    assert.equal(await panel('window.cobrowse.externalState()'), null)
  })
  }
  }
} catch (error) {
  results.push({ label: 'smoke setup or scenario progression', ok: false, error: error.stack })
  console.error(`[FAIL] smoke setup: ${error.stack}`)
} finally {
  await stopApp()
  if (fixtureServer) { fixtureServer.closeAllConnections(); await new Promise((resolve) => fixtureServer.close(resolve)) }
  if (isolatedFrameServer) { isolatedFrameServer.closeAllConnections(); await new Promise(resolve => isolatedFrameServer.close(resolve)) }
  const failures = results.filter((result) => !result.ok)
  const report = { passed: results.length - failures.length, failed: failures.length, results,
    ...(failures.length ? { dataDir, electronOutput: output.slice(-7000) } : {}) }
  if (process.env.DUPLEX_SMOKE_REPORT) fs.writeFileSync(process.env.DUPLEX_SMOKE_REPORT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  if (failures.length) {
    console.error(`Retained isolated failure data: ${dataDir}\nElectron output tail:\n${output.slice(-7000)}`)
    process.exitCode = 1
  } else {
    const resolved = path.resolve(dataDir)
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()))
    assert.ok(path.basename(resolved).startsWith('duplex-private029-'))
    fs.rmSync(resolved, { recursive: true, force: true })
  }
}
