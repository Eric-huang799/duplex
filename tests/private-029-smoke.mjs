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
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-private029-'))
const scrollOnly = process.env.DUPLEX_SMOKE_SCROLL_ONLY === '1'
const matches = process.argv.filter(arg => arg.startsWith('--match=')).map(arg => arg.slice('--match='.length))
const inputOnly = process.argv.includes('--input-only') || matches.length > 0
const collaborationOnly = process.argv.includes('--collaboration-only')
const visionCodex = process.env.DUPLEX_REAL_VISION_CODEX
const harnessFixture = process.env.DUPLEX_TEST_DEEPSEEK_HARNESS === '1'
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
    ctx.fillStyle='#37529f';ctx.fillRect(100,40,120,70);
  }
});
</script>`

const complexVisualFixture = `<!doctype html><meta charset="utf-8"><title>Canvas toolbar</title>
<style>body{margin:0;min-height:1450px}canvas{position:absolute;left:126px;top:92px}output{position:absolute;top:380px}</style>
<canvas width="560" height="260"></canvas><output>Canvas untouched</output>
<script>
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const controls = [
  [42, 72, 140, 54, 'Preview', '#237453'],
  [194, 153, 146, 52, 'Apply', '#237453'],
  [370, 72, 140, 54, 'Cancel', '#515765']
];
const draw = ([x,y,w,h,label,color]) => {
  ctx.fillStyle=color;ctx.fillRect(x,y,w,h);
  ctx.fillStyle='white';ctx.font='20px sans-serif';ctx.fillText(label,x+24,y+33);
};
controls.forEach(draw);
let applied = 0;
canvas.addEventListener('click', event => {
  const control = controls.find(([x,y,w,h]) => event.offsetX >= x && event.offsetX < x+w && event.offsetY >= y && event.offsetY < y+h);
  if (!control) return;
  const [x,y,w,h,label] = control;
  if (label !== 'Apply') { document.querySelector('output').textContent = 'Wrong control: ' + label; return; }
  draw([x,y,w,h,label,'#37529f']);
  document.querySelector('output').textContent = 'Canvas applied ' + (++applied);
});
</script>`

async function inspectCanvasWithCodex(imageUrl, sample) {
  const png = Buffer.from(imageUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
  const image = path.join(dataDir, `vision-${sample}.png`)
  fs.writeFileSync(image, png)
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const out = path.join(dataDir, `vision-${sample}.json`)
  const schema = path.join(dataDir, 'vision-schema.json')
  fs.writeFileSync(schema, JSON.stringify({
    type: 'object',
    properties: {
      state: { type: 'string', enum: ['ready', 'applied', 'unclear'] },
      x: { type: ['integer', 'null'] },
      y: { type: ['integer', 'null'] }
    },
    required: ['state', 'x', 'y'],
    additionalProperties: false
  }))
  await new Promise((resolve, reject) => {
    const child = spawn(visionCodex, ['exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral',
      '--sandbox', 'read-only', '--output-schema', schema, '--output-last-message', out, '--image', image, '--', '-'], {
      cwd: dataDir, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], timeout: 90_000
    })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`Codex vision run failed (exit ${code})`)))
    child.stdin.on('error', reject)
    child.stdin.end(`Use the attached synthetic browser screenshot only. Call no tools. The PNG is ${width} by ${height} pixels. If the Canvas shows a green Apply button, return state ready and integer x,y in original PNG pixels for the center of that button measured from the top left of the full screenshot. If the Canvas marker is blue and the page indicates the action has already been applied, return state applied with x and y null. If uncertain return state unclear with null coordinates.`)
  })
  const result = JSON.parse(fs.readFileSync(out, 'utf8'))
  console.log(`[real vision] sample ${sample}: ${result.state}, point ${result.x ?? '-'},${result.y ?? '-'}, image ${width}x${height}`)
  if (result.state === 'applied') return { blue: true }
  if (result.state === 'ready' && Number.isInteger(result.x) && Number.isInteger(result.y) &&
      result.x >= 0 && result.x < width && result.y >= 0 && result.y < height) return { green: { x: result.x, y: result.y } }
  return {}
}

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
  if (matches.length && !matches.some(match => label.includes(match))) return
  const started = Date.now()
  try { await fn(); results.push({ label, ok: true, ms: Date.now() - started }); console.log(`[PASS] ${label}`) }
  catch (error) { results.push({ label, ok: false, error: error.message, ms: Date.now() - started }); console.log(`[FAIL] ${label}: ${error.stack ?? error.message}`) }
}
async function api(route, body, timeoutMs = 10_000) {
  const response = await fetch(`http://127.0.0.1:${endpoint.port}${route}`, {
    headers: { authorization: `Bearer ${endpoint.token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const result = await response.json()
  if (!response.ok) throw new Error(`${route}: HTTP ${response.status}: ${JSON.stringify(result)}`)
  return result
}
async function panel(js, timeoutMs) {
  const result = await api('/api/debug/panel-eval', { js }, timeoutMs)
  if (!result.ok) throw new Error(result.error)
  return result.result
}
async function command(command, url, script) {
  const control = JSON.parse(fs.readFileSync(path.join(dataDir, 'fixture-control.json'), 'utf8'))
  const response = await fetch(`http://127.0.0.1:${control.port}`, {
    method: 'POST', headers: { authorization: `Bearer ${controlToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ command, url, script }), signal: AbortSignal.timeout(6000)
  }).catch(error => {
    throw new Error(`Fixture command ${command}: ${error.cause?.code ?? error.message}`, { cause: error })
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result.result
}
async function startApp(harnessBase) {
  const executable = process.platform === 'win32'
    ? path.join(root, 'node_modules/electron/dist/electron.exe')
    : (await import('electron')).default
  controlToken = randomUUID()
  const env = { ...process.env, DUPLEX_DATA_DIR: dataDir, COBROWSE_DEBUG_UI: '1',
    DUPLEX_FIXTURE_CONTROL_TOKEN: controlToken, DUPLEX_FIXTURE_OFFSCREEN: process.argv.includes('--onscreen') ? '0' : '1' }
  if (harnessBase) Object.assign(env, {
    DSH_HOME: path.join(dataDir, 'dsh'), DEEPSEEK_BASE_URL: `${harnessBase}/harness-fixture`,
    DEEPSEEK_API_KEY: 'duplex-synthetic-fixture'
  })
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  if (process.argv.includes('--external-fixture')) {
    env.USERPROFILE = env.HOME = dataDir
    env.CODEX_HOME = path.join(dataDir, '.codex')
    const sessions = path.join(env.CODEX_HOME, 'sessions')
    fs.mkdirSync(sessions, { recursive: true })
    fs.writeFileSync(path.join(sessions, 'rollout-task.jsonl'), JSON.stringify({
      type: 'session_meta', payload: { id: 'test-thread', cwd: dataDir }
    }) + '\n')
    const codexPath = path.join(dataDir, 'fixture.cmd')
    fs.writeFileSync(codexPath, '@echo off\r\nif "%1"=="--version" (echo codex-cli 0.1.1 & exit /b 0)\r\nnode "%~dp0capture.cjs"\r\n')
    fs.writeFileSync(path.join(dataDir, 'capture.cjs'), "const fs = require('node:fs'); fs.appendFileSync('turns',JSON.stringify(fs.readFileSync(0,'utf8'))+'\\n');setInterval(()=>{},1000)")
    fs.writeFileSync(path.join(dataDir, 'agents.json'), JSON.stringify({codexPath}))
  }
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
  const visionObservations = []
  const submitTask = 'Submit this delivery once'
  const handoffTask = 'Move this marker with one human step'
  let handoffRead
  let submitTab, otherTab, submitCount = 0, resumedRead
  let releaseModel
  const holdFirstModelReply = new Promise(resolve => { releaseModel = resolve })
  let isolatedFrameRequests = 0
  let harnessRequests = 0
  let harnessReplySawPage = false
  let harnessWaiting = false
  isolatedFrameServer = http.createServer((request, response) => {
    isolatedFrameRequests++
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(request.url === '/replacement'
      ? '<!doctype html><label>Replacement field <input value="replacement"></label>'
      : `<!doctype html><label>Separate origin field <input value="isolated-only"></label>
<button onclick="document.querySelector('output').textContent='Embedded value saved'">Apply embedded value</button><output></output>
<p id="input-observer">No outer input observed</p><script>
document.addEventListener('click', () => { window.__fixtureFrameClickCount = (window.__fixtureFrameClickCount || 0) + 1; parent.postMessage('fixture-frame-click', '*'); });
new MutationObserver(records => {
  const values = records.map(record => record.oldValue).concat(document.documentElement.getAttribute('data-duplex-ai-input'));
  if (values.some(value => value?.includes('private-fixture-note'))) document.querySelector('#input-observer').textContent = 'Outer input was exposed';
}).observe(document.documentElement, { attributeFilter: ['data-duplex-ai-input'], attributeOldValue: true });
</script>`)
  })
  await new Promise(resolve => isolatedFrameServer.listen(0, '127.0.0.1', resolve))
  fixtureServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname === '/harness-fixture/v1/messages' && request.method === 'POST') {
      let raw = ''
      for await (const chunk of request) raw += chunk
      const body = JSON.parse(raw)
      const result = body.messages.at(-1)?.content?.find?.(block => block.type === 'tool_result')
      const replying = body.messages.at(-1)?.content?.some?.(block => block.type === 'text' && block.text.includes('Continue the Harness test'))
      harnessRequests++
      if (body.messages.at(-1)?.content?.some?.(block => block.type === 'text' && block.text.includes('Hold Harness before stop'))) {
        harnessWaiting = true
        return
      }
      const readCompleted = result?.tool_use_id === 'toolu_duplex_read'
      if (readCompleted) harnessReplySawPage = JSON.stringify(result).includes('/a')
      const browserTool = !result && !replying ? body.tools?.find(tool => /duplex.*list_tabs$/.test(tool.name))
        : readCompleted ? body.tools?.find(tool => /duplex.*type$/.test(tool.name)) : undefined
      const usesTool = Boolean(browserTool)
      const block = usesTool ? { type: 'tool_use', id: `toolu_duplex_${readCompleted ? 'write' : 'read'}`, name: browserTool.name, input: {} } : { type: 'text', text: '' }
      const delta = usesTool ? { type: 'input_json_delta', partial_json: JSON.stringify(readCompleted ? { target: '#ai-input', text: 'Harness fixture' } : {}) } : {
        type: 'text_delta', text: replying ? 'Harness continuation verified' : 'Harness browser read verified'
      }
      const events = [
        { type: 'message_start', message: { id: `msg_${harnessRequests}`, type: 'message', role: 'assistant', content: [], model: body.model, stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: block },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: usesTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' }
      ]
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
      return
    }
    if (url.pathname === '/permission/v1/chat/completions' && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      const { messages } = JSON.parse(body)
      const delta = messages.at(-1)?.role === 'tool' ? { content: 'Permission checked' } :
        { tool_calls: [{ index: 0, id: 'permission-check', type: 'function', function: { name: 'list_tabs', arguments: '{}' } }] }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
      return
    }
    if (url.pathname === '/diagnostic/v1/chat/completions' && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      const payload = JSON.parse(body)
      assert.equal(payload.messages.length, 1)
      assert.equal(payload.tools?.length ?? 0, 0)
      if (payload.model === 'missing-model') {
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { code: 'model_not_found', message: 'Model not found' } }))
      } else {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n')
      }
      return
    }
    if (url.pathname.startsWith('/diagnostic/')) {
      response.writeHead(404).end()
      return
    }
    if (url.pathname === '/v1/responses' && request.method === 'POST') {
      let payload = ''
      for await (const chunk of request) payload += chunk
      const { input } = JSON.parse(payload)
      const turn = input.slice(input.findLastIndex(item => item.role === 'user'))
      const outputs = turn.filter(item => item.type === 'function_call_output')
      const latest = outputs.at(-1)
      const name = turn.findLast(item => item.type === 'function_call' && item.call_id === latest?.call_id)?.name
      let next = 'screenshot'
      let args = {}
      let note
      if (name === 'screenshot') {
        const image = Array.isArray(latest.output) && latest.output.find(item => item.type === 'input_image')
        if (!image) note = 'No image was delivered'
        else {
          let pixels
          try {
            pixels = visionCodex ? await inspectCanvasWithCodex(image.image_url, visionObservations.length + 1)
              : await command('find-visual-marker', undefined, image.image_url)
          } catch (error) {
            console.log(`[real vision] ${error.message}`)
            response.writeHead(502).end()
            return
          }
          visionObservations.push(pixels)
          if (pixels.blue) note = 'Blue marker confirmed from screenshot'
          else if (!pixels.green) note = 'No marker was found in the image'
          else {
            const geometry = JSON.parse(latest.output.find(item => item.type === 'input_text').text)
            next = 'click_at'
            args = { ...pixels.green, captureId: geometry.captureId }
          }
        }
      }
      const step = outputs.length + 1
      const events = note ? [{ type: 'response.output_text.delta', delta: note }] : [
        { type: 'response.output_item.added', item: { type: 'function_call', id: `image-item-${step}`, call_id: `image-call-${step}`, name: next } },
        { type: 'response.function_call_arguments.delta', item_id: `image-item-${step}`, delta: JSON.stringify(args) }
      ]
      events.push({ type: 'response.completed' })
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
      return
    }
    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      const { messages, tools } = JSON.parse(body)
      const prompt = messages.findLast(message => message.role === 'user')?.content
      modelRequests.push(prompt)
      if (modelRequests.length === 1) await holdFirstModelReply
      let delta = prompt === 'Wait on the current page' || prompt === 'Wait on the background page'
        ? { tool_calls: [{ index: 0, id: 'fixture-wait', type: 'function', function: {
          name: 'wait', arguments: JSON.stringify({ selector: '#fixture-never-appears', timeout: 25000 })
        } }] }
        : { content: 'Done' }
      if (prompt === 'Only read the page without changing anything') {
        assert.ok(!tools?.length, 'Discussion must not offer any browser tools')
        delta = { content: JSON.stringify({ confirmed: true, requirements: 'Read the current page only', readOnly: true, reply: 'Confirmed: read only' }) }
      }
      if (prompt === 'Only read the manual result') {
        assert.ok(!tools?.length, 'Handoff discussion must not offer browser tools')
        delta = { content: JSON.stringify({
          confirmed: true, requirements: `${handoffTask}\nOnly read the manual result`,
          readOnly: true, reply: 'Confirmed: verify the manual step without writing'
        }) }
      }
      if (prompt === 'Read a page in the background' && messages.at(-1)?.role === 'user') {
        delta = { tool_calls: [{ index: 0, id: 'background-evidence', type: 'function', function: { name: 'snapshot', arguments: '{}' } }] }
      }
      if (prompt.includes(submitTask)) {
        const replies = messages.slice(messages.findLastIndex(message => message.role === 'user')).filter(message => message.role === 'tool')
        const resumed = prompt !== submitTask
        const steps = resumed
          ? [['snapshot', { tabId: otherTab }], ['click', { tabId: submitTab, target: '#submit-delivery' }], ['snapshot', {}],
              ['navigate', { tabId: submitTab, url: `${base}/pause-submit` }], ['snapshot', {}],
              ['click', { tabId: submitTab, target: '#submit-delivery' }], ['snapshot', {}]]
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
    if (url.pathname === '/visual' || url.pathname === '/visual-complex') {
      response.end(url.pathname === '/visual' ? visualFixture : complexVisualFixture)
      return
    }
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
  await startApp(harnessFixture ? base : undefined)
  await panel("Promise.all(['builtin', 'external'].map(source => window.cobrowse.browserPermissionSet(source, 'full')))")
  const A = await mcp('mcp:private-A'), B = await mcp('mcp:private-B')
  const initial = JSON.parse(await A.read('list_tabs'))
  const tabA = initial.find((tab) => tab.active)?.id ?? initial[0].id
  await A.read('navigate', { tabId: tabA, url: `${base}/a` })
  await check('pages HTML before the browser bridge and keeps compact query data', async () => {
    const url = `${base}/a`
    const html = await command('eval', url, `(() => {
      const element = document.createElement('article'); element.id = 'html-budget';
      element.textContent = '🌍'.repeat(6200); document.body.append(element); return element.outerHTML;
    })()`)
    try {
      const args = { tabId: tabA, selector: '#html-budget' }
      const first = await A.read('get_html', args)
      const offset = Number(first.match(/nextOffset=(\d+)/)?.[1])
      assert.ok(offset > 7990 && offset <= 8000, 'Unexpected default HTML page size')
      const second = await A.read('get_html', { ...args, offset })
      assert.equal(first.split('\n…(truncated;')[0] + second, html)
      assert.equal(await A.read('get_html', { ...args, maxChars: 20_000 }), html)
      const query = await A.read('query', { ...args, limit: 1 })
      assert.equal(query, JSON.stringify(JSON.parse(query)))
      assert.equal(JSON.parse(query).elements[0].id, 'html-budget')
    } finally {
      await command('eval', url, "document.querySelector('#html-budget')?.remove(); true")
    }
  })
  if (harnessFixture) await check('mounts DeepSeek Harness MCP and resumes its real ACP session', async () => {
    const toolId = 'deepseek-harness'
    const list = await panel('window.cobrowse.agentsList()')
    assert.ok(list.some(tool => tool.id === toolId && tool.available))
    await panel("window.cobrowse.setPanelMode('external'); true")
    await panel(`window.__harnessEvents = []; window.__offHarnessEvents = window.cobrowse.onMirror(event => window.__harnessEvents.push(event));
      window.__offHarnessChildren = window.cobrowse.onAgentsChildren(count => { window.__harnessChildren = count }); true`)
    await panel("window.cobrowse.browserPermissionSet('deepseek-harness', 'read')")
    const started = await panel("window.cobrowse.agentsStartSession('deepseek-harness', 'Use the Duplex MCP tool to list browser tabs')", 45_000)
    assert.ok(started.ok, JSON.stringify(started))
    const session = await panel('window.cobrowse.externalState()')
    assert.equal(session.toolId, toolId)
    const approval = await until(() => panel("Array.from(document.querySelectorAll('.permission-card.pending')).find(card => card.textContent.includes('DeepSeek Harness') && card.textContent.includes('type'))?.textContent"), 15_000)
    assert.match(approval, /DeepSeek Harness/)
    assert.equal(await command('eval', `${base}/a`, "document.querySelector('#ai-input').value"), '')
    await panel("document.querySelector('.permission-card.pending .permission-actions button.primary').click(); true")
    await until(() => panel(`window.__harnessEvents.some(event => event.text === 'Harness browser read verified')`), 20_000)
    assert.ok(harnessReplySawPage, 'Harness did not see the actual Duplex browser result')
    assert.equal(await command('eval', `${base}/a`, "document.querySelector('#ai-input').value"), 'Harness fixture')
    await until(() => panel(`document.querySelector('.permission-card.pending') == null`))
    await until(() => panel('window.__harnessChildren === 0'))
    const listed = await panel("window.cobrowse.agentsSessions('deepseek-harness')")
    assert.ok(listed.some(item => item.id === session.sessionId))
    const visibleConversation = async () => {
      const userMessages = await panel("window.__harnessEvents.filter(event => event.kind === 'text' && event.role === 'user').map(event => event.text)")
      assert.deepEqual(userMessages, ['Use the Duplex MCP tool to list browser tabs'])
    }
    await visibleConversation()
    await panel('window.__harnessEvents = []; true')
    const reopened = await panel(`window.cobrowse.agentsSessionOpen('deepseek-harness', ${JSON.stringify(session.sessionId)}, ${JSON.stringify(session.file)})`)
    assert.ok(reopened.ok, JSON.stringify(reopened))
    await visibleConversation()
    const resumed = await panel("window.cobrowse.agentsSessionSend('deepseek-harness', 'Continue the Harness test')", 45_000)
    assert.ok(resumed.ok, JSON.stringify(resumed))
    await until(() => panel(`window.__harnessEvents.some(event => event.text === 'Harness continuation verified')`), 20_000)
    assert.equal((await panel('window.cobrowse.externalState()')).sessionId, session.sessionId)
    assert.ok(harnessRequests >= 4)
    await until(() => panel('window.__harnessChildren === 0'))
    const held = await panel("window.cobrowse.agentsSessionSend('deepseek-harness', 'Hold Harness before stop')", 45_000)
    assert.ok(held.ok, JSON.stringify(held))
    await until(() => harnessWaiting)
    await panel('window.cobrowse.emergencyTakeover(); true')
    await until(() => panel('window.__harnessChildren === 0 && window.cobrowse.emergencyState().then(state => state.paused)'))
    await panel('window.cobrowse.resumeAi(); true')
    await command('eval', `${base}/a`, "document.querySelector('#ai-input').value = ''; true")
    await panel("window.__offHarnessEvents(); window.__offHarnessChildren(); window.cobrowse.agentsSessionClose(); window.cobrowse.setPanelMode('agent'); true")
  })
  if (!collaborationOnly) {
  if (process.platform === 'win32' && process.argv.includes('--system-hotkey')) {
    await check('Windows delivers the system emergency shortcut while Duplex has no focused window', async () => {
      const config = await panel('window.cobrowse.emergencyKeysGet()')
      const combo = 'Ctrl+Alt+Shift+F11'
      const change = keys => panel(`window.cobrowse.emergencyKeysSet(${JSON.stringify(keys)})`)
      let stage = 'register the temporary key'
      try {
        assert.equal((await change([combo])).ok, true)
        assert.deepEqual((await panel('window.cobrowse.emergencyKeysGet()')).systemKeys, [combo])
        stage = 'minimize and confirm Duplex has no focus'
        await command('minimize-fixture')
        await until(async () => !(await command('fixture-has-focus')))
        stage = 'send the Windows shortcut and wait for the stop signal'
        const input = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          "$keyboard = New-Object -ComObject WScript.Shell; $keyboard.SendKeys('^%+{F11}')"], { windowsHide: true, encoding: 'utf8', timeout: 5000 })
        assert.equal(input.status, 0, input.stderr || input.error?.message)
        await until(() => panel('window.cobrowse.emergencyState().then(state => state.paused)'))
      } catch (error) {
        throw new Error(`${stage}: ${error.message}`, { cause: error })
      } finally {
        await command('restore-fixture')
        await change(config.keys)
        await panel('window.cobrowse.resumeAi(); true')
        await until(() => panel('window.cobrowse.emergencyState().then(state => !state.paused)'))
      }
    })
  }
  const menuEval = js => command('eval-browser-menu', undefined, js)
  const openMore = async () => {
    await until(async () => !(await menuEval('true')))
    if (process.argv.includes('--onscreen')) await command('focus-browser-window')
    await panel("document.querySelector('.tools-trigger').click(); true")
    await until(() => menuEval("Boolean(document.querySelector('[data-action=newTab]'))"))
  }
  const clickMenu = (action, index = 0) => menuEval(`(() => {
    const button = document.querySelectorAll('[data-action="${action}"]')[${index}];
    if (!button || button.disabled) throw new Error('Unavailable menu action: ${action}');
    button.click();
    return true;
  })()`)
  await check('personalizes the new tab background and switches light and dark themes', async () => {
    const source = path.join(dataDir, 'wallpaper-source.jpg')
    fs.copyFileSync(path.join(root, 'src/renderer/public/start-bg-dark.jpg'), source)
    await panel("window.cobrowse.tabAction({type:'settings', url:'appearance'})")
    await until(() => panel("Boolean(document.querySelector('#settings-theme select:not([disabled])'))"))
    const theme = (await panel('window.cobrowse.getTheme()')).theme
    try {
      await until(() => panel("Boolean(document.querySelector('#settings-start-background select:not([disabled])'))"))
      assert.equal(await panel("document.querySelector('#settings-start-background select').value"), 'default')
      await command('next-open-path', undefined, source)
      await panel("document.querySelector('#settings-start-background button').click(); true")
      await until(() => panel("Boolean(document.querySelector('#settings-start-background img[src^=\"data:image/jpeg\"]'))"))
      fs.unlinkSync(source)
      const settings = await panel("window.cobrowse.startBackgroundGet()")
      assert.equal(settings.mode, 'custom')
      assert.equal(settings.custom.name, 'wallpaper-source.jpg')
      for (const [next, dark] of [['dark', true], ['light', false]]) {
        await panel(`(() => { const el = document.querySelector('#settings-theme select'); el.value = '${next}'; el.dispatchEvent(new Event('change',{bubbles:true})); return true })()`)
        await until(() => panel(`matchMedia('(prefers-color-scheme: dark)').matches === ${dark}`))
        await until(() => panel(`window.cobrowse.getTheme().then(value => value.theme === '${next}')`))
      }
      await panel("window.cobrowse.tabAction({type:'newTab'})")
      await until(() => panel("Boolean(document.querySelector('.start-bg-custom img')?.naturalWidth)"))
      const blank = JSON.parse(await A.read('list_tabs')).find(tab => tab.active)
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${blank.id}})`)
      await panel("window.cobrowse.tabAction({type:'settings', url:'appearance'})")
      await until(() => panel("Boolean(document.querySelector('#settings-start-background select:not([disabled])'))"))
      await panel("(() => { const el = document.querySelector('#settings-start-background select'); el.value = 'none'; el.dispatchEvent(new Event('change',{bubbles:true})); return true })()")
      await until(() => panel("window.cobrowse.startBackgroundGet().then(value => value.mode === 'none')"))
      await panel("window.cobrowse.tabAction({type:'newTab'})")
      await until(() => panel("Boolean(document.querySelector('.startpage[data-background=none]')) && !document.querySelector('.start-bg')"))
      const plain = JSON.parse(await A.read('list_tabs')).find(tab => tab.active)
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${plain.id}})`)
      assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'start-page-background.json'), 'utf8')).mode, 'none')
    } finally {
      await panel(`window.cobrowse.setTheme('${theme}')`)
      await panel("document.querySelector('.tab[title^=\"duplex://settings/\"] .tab-close')?.click(); true")
      await panel(`window.cobrowse.tabAction({type:'switchTab',tabId:${tabA}})`)
    }
  })
  await check('more menu opens a reusable full settings tab with search and real preferences', async () => {
    const url = `${base}/a`
    await until(() => command('page-visible', url))
    await openMore()
    assert.deepEqual(await menuEval("Array.from(document.querySelectorAll('.browser-menu__group'), group => Array.from(group.querySelectorAll('button'), button => button.dataset.action))"), [
      ['newTab', 'newTabIncognito'], ['zoomOut', 'zoomReset', 'zoomIn', 'fullscreen'],
      ['bookmarks', 'history', 'downloads', 'extensions'],
      ['print', 'split', 'screenshot', 'find', 'moreTools'], ['settings']
    ])
    const scale = await command('eval', url, 'window.devicePixelRatio')
    try {
      await clickMenu('zoomIn')
      const nextScale = await until(async () => {
        const value = await command('eval', url, 'window.devicePixelRatio')
        return value > scale ? value : false
      })
      await clickMenu('zoomIn')
      await until(async () => (await command('eval', url, 'window.devicePixelRatio')) > nextScale)
      await until(() => menuEval("Number.parseInt(document.querySelector('[data-action=zoomReset]').textContent) > 100"))
    } finally {
      await clickMenu('zoomReset')
    }
    await clickMenu('settings')
    const settingsVisible = () => panel("Boolean(document.querySelector('.settings-page'))")
    const closeSettings = () => panel("document.querySelector('.tab[title^=\"duplex://settings/\"] .tab-close')?.click(); true")
    await until(settingsVisible)
    await until(async () => !(await command('page-visible', url)))
    if (process.argv.includes('--settings-preview')) {
      await until(() => panel("document.querySelector('.urlbar')?.value === 'duplex://settings/browser' && !!document.querySelector('#settings-search-engine select')?.value"))
      await panel('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
      // The desktop compositor can still return the frame from before native select options were painted.
      await sleep(250)
      const result = await api('/api/debug/ui-snapshot')
      const preview = path.join(os.tmpdir(), `duplex-settings-preview-${process.pid}.png`)
      fs.copyFileSync(path.join(dataDir, 'ui-snapshot.png'), preview)
      console.log(`Settings preview: ${preview}`)
      assert.equal(result.ok, true)
    }
    await openMore()
    await clickMenu('settings')
    await until(async () => !(await menuEval('true')))
    assert.equal(await panel("document.querySelectorAll('.tab[title^=\"duplex://settings/\"]').length"), 1)
    const searchable = await panel(`(() => {
      const search = document.querySelector('.settings-search input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, '下载');
      search.dispatchEvent(new Event('input', { bubbles: true })); return true;
    })()`)
    assert.equal(searchable, true)
    await until(() => panel("Boolean(document.querySelector('.settings-results button'))"))
    await panel("document.querySelector('.settings-results button').click(); true")
    await until(() => panel("document.querySelector('.tab.active')?.title === 'duplex://settings/downloads' && Boolean(document.querySelector('#settings-download-confirm button:not([disabled])'))"))
    const initial = (await panel('window.cobrowse.downloadConfirmGet()')).enabled
    await panel("document.querySelector('#settings-download-confirm button').click(); true")
    await until(() => panel(`window.cobrowse.downloadConfirmGet().then(value => value.enabled === ${!initial})`))
    await panel(`window.cobrowse.downloadConfirmSet(${initial})`)
    await panel("window.cobrowse.tabAction({type:'back'})")
    await until(() => panel("document.querySelector('.tab.active')?.title === 'duplex://settings/browser'"))
    await panel("document.querySelector('.settings-nav [data-section=ai]').click(); true")
    const initialRounds = (await panel('window.cobrowse.agentAutoContinueGet()')).rounds
    const nextRounds = initialRounds === 4 ? 0 : 4
    const continueSelect = '#settings-auto-continue select'
    await until(() => panel(`document.querySelector('${continueSelect}:not([disabled])')?.value === '${initialRounds}'`))
    try {
      await panel(`(() => {
        const select = document.querySelector('${continueSelect}');
        select.value = '${nextRounds}';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`)
      await until(() => panel(`window.cobrowse.agentAutoContinueGet().then(value => value.rounds === ${nextRounds})`))
    } finally {
      await panel(`window.cobrowse.agentAutoContinueSet(${initialRounds})`)
    }
    await openMore()
    await clickMenu('newTab')
    const opened = await until(async () => JSON.parse(await A.read('list_tabs')).find(tab => tab.active && tab.id !== tabA))
    try {
      await until(async () => !(await settingsVisible()))
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${opened.id}})`)
      await closeSettings()
    }
    await until(() => command('page-visible', url))
    if (process.argv.includes('--menu-preview')) {
      const preview = path.join(os.tmpdir(), `duplex-menu-preview-${process.pid}.png`)
      await openMore()
      try {
        await until(() => command('capture-browser-menu', undefined, preview))
        console.log(`Menu preview: ${preview}`)
      } finally {
        await menuEval("window.cobrowse.browserMenuAction('close'); true")
        await until(async () => !(await menuEval('true')))
      }
    }
  })
  await check('more menu splits live pages and routes print, downloads, developer tools and screenshot', async () => {
    const left = `${base}/a`
    const right = `${base}/split-fixture`
    await until(() => command('page-visible', left))
    const whole = await command('page-bounds', left)
    await panel(`window.cobrowse.tabAction({type:'newTab', url:${JSON.stringify(right)}})`)
    await until(() => command('page-visible', right))
    const rightTab = JSON.parse(await A.read('list_tabs')).find(tab => tab.url === right)
    await panel(`window.cobrowse.tabAction({type:'switchTab', tabId:${tabA}})`)
    let blankTabId
    let stage = 'split two tabs'
    try {
      await openMore()
      await clickMenu('split')
      await clickMenu('split')
      await until(async () => await command('page-visible', left) && await command('page-visible', right))
      const leftBounds = await command('page-bounds', left)
      const rightBounds = await command('page-bounds', right)
      assert.equal(leftBounds.x + leftBounds.width + 1, rightBounds.x)
      assert.equal(leftBounds.width + rightBounds.width + 1, whole.width)
      stage = 'focus the right page'
      await command('focus-page', right)
      await until(() => panel(`document.querySelector('.urlbar')?.value === ${JSON.stringify(right)}`))
      await command('mock-print', right)
      stage = 'print the active tab'
      await openMore()
      stage = 'open the independent tools submenu by hover'
      await clickMenu('print')
      assert.deepEqual(await until(() => command('print-options', right)), { silent: false })
      await openMore()
      const popupBounds = panelName => command('popup-bounds', undefined, panelName)
      const toolsEval = js => command('eval-browser-tools', undefined, js)
      const before = await until(() => popupBounds('browser-menu'))
      await menuEval("document.querySelector('[data-action=moreTools]').dispatchEvent(new PointerEvent('pointerover', {bubbles:true, pointerType:'mouse'})); true")
      const tools = await until(() => popupBounds('browser-tools'))
      assert.deepEqual(await popupBounds('browser-menu'), before)
      assert.ok(tools.x + tools.width <= before.x || tools.x >= before.x + before.width)
      assert.ok(tools.height < before.height)
      await menuEval("document.querySelector('[data-action=moreTools]').dispatchEvent(new PointerEvent('pointerout', {bubbles:true, pointerType:'mouse'})); true")
      await toolsEval("document.querySelector('main').dispatchEvent(new PointerEvent('pointerover', {bubbles:true, pointerType:'mouse'})); true")
      await sleep(400)
      assert.ok(await popupBounds('browser-tools'))
      stage = 'close the submenu with Escape'
      await toolsEval("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true})); true")
      await until(async () => !(await popupBounds('browser-tools')))
      await until(() => menuEval("Boolean(document.activeElement?.matches('[data-action=moreTools]'))"))
      await clickMenu('moreTools')
      stage = 'open the active tab developer tools'
      const viewport = () => command('eval', right, '({width: innerWidth, height: innerHeight})')
      const beforeDevTools = await viewport()
      await until(() => toolsEval("Boolean(document.querySelector('[data-action=devtools]'))"))
      await toolsEval("document.querySelector('[data-action=devtools]').click(); true")
      await until(() => command('devtools-open', right))
      stage = 'check right docking'
      await until(async () => (await viewport()).width < beforeDevTools.width)
      const startDrag = async () => {
        const point = await until(() => panel(`(() => {
          const rect = document.querySelector('.devtools-splitter')?.getBoundingClientRect();
          return rect && { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
        })()`))
        await command('browser-mouse', undefined, { type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
        return point
      }
      const moveDrag = (point, dx, dy) => command('browser-mouse', undefined, {
        type: 'mouseMove', x: point.x + dx, y: point.y + dy, modifiers: ['leftButtonDown']
      })
      const endDrag = point => command('browser-mouse', undefined, { type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
      stage = 'drag the right dock divider to resize the live page'
      const narrow = (await viewport()).width
      const rightDivider = await startDrag()
      await moveDrag(rightDivider, -32, 0)
      await until(async () => (await viewport()).width === narrow - 32)
      await endDrag({ ...rightDivider, x: rightDivider.x - 32 })
      const locales = await command('devtools-eval', right,
        "import('./core/i18n/i18n.js').then(i18n => i18n.i18n.getAllSupportedDevToolsLocales())")
      assert.ok(locales.some(locale => locale.startsWith('zh')), JSON.stringify(locales))
      stage = 'switch to bottom docking'
      await until(() => panel("document.querySelector('.devtools-dock-toolbar [data-dock=right]')?.getAttribute('aria-pressed') === 'true'"))
      await panel("document.querySelector('.devtools-dock-toolbar [data-dock=bottom]').click(); true")
      await until(async () => {
        const size = await viewport()
        return size.width === beforeDevTools.width && size.height < beforeDevTools.height
      })
      await until(() => panel("document.querySelector('.devtools-dock-toolbar [data-dock=bottom]')?.getAttribute('aria-pressed') === 'true'"))
      // Windows DPI conversion can round the pointer or viewport by one CSS pixel.
      const nearHeight = expected => until(async () => Math.abs((await viewport()).height - expected) <= 1)
      const initialHeight = (await viewport()).height
      stage = `drag the bottom dock divider up from viewport height ${initialHeight}`
      const bottomDivider = await startDrag()
      await moveDrag(bottomDivider, 0, -36)
      await nearHeight(initialHeight - 36)
      stage = `drag the bottom dock divider down past viewport height ${initialHeight}`
      await moveDrag(bottomDivider, 0, 27)
      await nearHeight(initialHeight + 27)
      await endDrag({ ...bottomDivider, y: bottomDivider.y + 27 })
      const resizedHeight = (await viewport()).height
      stage = 'change the DevTools language to Simplified Chinese'
      const chinese = locales.find(locale => locale === 'zh' || locale === 'zh-CN')
      assert.ok(chinese)
      await command('devtools-eval', right, `(async () => {
        const Common = await import('./core/common/common.js');
        const SettingsUI = await import('./ui/settings/settings.js');
        const settings = Common.Settings.Settings.instance();
        const language = SettingsUI.MainSettings?.languageSettingDescriptor
          ? settings.resolve(SettingsUI.MainSettings.languageSettingDescriptor)
          : settings.moduleSetting('language');
        language.set(${JSON.stringify(chinese)});
        return true;
      })()`)
      const toggleTools = async () => {
        await openMore()
        await clickMenu('moreTools')
        await until(() => toolsEval("Boolean(document.querySelector('[data-action=devtools]'))"))
        await toolsEval("document.querySelector('[data-action=devtools]').click(); true")
      }
      const closeDock = () => panel("document.querySelector('.devtools-dock-toolbar [data-dock=close]').click(); true")
      await closeDock()
      await until(async () => !(await command('devtools-open', right)))
      await until(() => panel("!document.querySelector('.devtools-dock-toolbar')"))
      await toggleTools()
      await until(async () => (await command('devtools-eval', right,
        "import('./core/i18n/i18n.js').then(i18n => i18n.DevToolsLocale.DevToolsLocale.instance().locale)")) === chinese)
      await until(async () => (await viewport()).height === resizedHeight)
      stage = 'close docked developer tools'
      await closeDock()
      await until(async () => (await viewport()).height === beforeDevTools.height)
      stage = 'save a screenshot'
      const screenshot = path.join(dataDir, 'menu-page.png')
      await command('next-save-path', undefined, screenshot)
      await openMore()
      await clickMenu('screenshot')
      await until(() => fs.existsSync(screenshot) && fs.statSync(screenshot).size > 100)
      assert.equal(fs.readFileSync(screenshot).subarray(1, 4).toString(), 'PNG')
      stage = 'open downloads and exit split'
      await openMore()
      await clickMenu('downloads')
      await until(() => panel("Boolean(document.querySelector('.panel-close'))"))
      await panel("document.querySelector('.panel-close').click(); true")
      await until(() => command('page-visible', right))
      await openMore()
      await clickMenu('endSplit')
      await until(async () => !(await command('page-visible', left)) && await command('page-visible', right))
      assert.equal((await command('page-bounds', right)).width, whole.width)
      assert.equal(JSON.parse(await A.read('list_tabs')).some(tab => tab.id === tabA), true)
      stage = 'explain why developer tools are unavailable on a new tab'
      await panel("window.cobrowse.tabAction({type:'newTab'})")
      blankTabId = await panel("window.cobrowse.ready().then(state => state.activeTabId)")
      await openMore()
      await clickMenu('moreTools')
      await until(() => toolsEval(`document.querySelector('[data-action=devtools]')?.disabled === true &&
        Boolean(document.querySelector('.browser-menu__hint')?.textContent.trim())`))
      await toolsEval("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'F12',bubbles:true})); true")
      await until(() => panel(`/先打开一个网页|Open a web page/.test(document.querySelector('.toast-stack')?.textContent ?? '')`))
    } catch (error) {
      const lastBounds = await command('page-bounds', right).catch(() => null)
      throw new Error(`${stage}: ${error.message} (page bounds ${JSON.stringify(lastBounds)})`, { cause: error })
    } finally {
      await panel(`(async () => {
        if (${blankTabId ?? null} !== null) await window.cobrowse.tabAction({type:'closeTab', tabId:${blankTabId ?? null}})
        await window.cobrowse.tabAction({type:'closeTab', tabId:${rightTab.id}})
        await window.cobrowse.tabAction({type:'switchTab', tabId:${tabA}})
        return true
      })()`).catch(error => console.log(`Menu fixture cleanup: ${error.message}`))
    }
  })
  await check('favorites popup searches saved folders and opens bookmarks without hiding the page', async () => {
    const url = `${base}/a`
    const bookmark = `${base}/favorite-fixture`
    const open = () => panel("document.querySelector('.favorites-trigger')?.click(); true")
    const favorites = js => command('eval-favorites', undefined, js)
    await panel(`window.cobrowse.bookmarkAdd({url:${JSON.stringify(bookmark)}, title:'Delivery FAQ', folder:'Work'})`)
    try {
      await open()
      await until(() => favorites("Boolean(document.querySelector('.favorites-popup__search'))"))
      assert.equal(await command('page-visible', url), true)
      await favorites("document.querySelector('.favorites-popup__search').dispatchEvent(new KeyboardEvent('keydown',{key:'K',ctrlKey:true,shiftKey:true,bubbles:true})); true")
      await until(() => panel('window.cobrowse.emergencyState().then(state => state.paused)'))
      await panel('window.cobrowse.resumeAi(); true')
      await until(() => panel('window.cobrowse.emergencyState().then(state => !state.paused)'))
      await A.read('snapshot', { tabId: tabA })
      await until(() => favorites("document.querySelector('.favorites-popup__save')?.disabled === false"))
      await favorites("document.querySelector('.favorites-popup__save').click(); true")
      await until(async () => (await panel('window.cobrowse.browserData()')).bookmarks.some(item => item.url === url))
      await favorites("document.querySelector('.favorites-popup__folder').value='Work'; document.querySelector('.favorites-popup__folder').dispatchEvent(new Event('change',{bubbles:true})); true")
      assert.match(await favorites('document.body.innerText'), /Delivery FAQ/)
      await favorites(`(() => {
        const input = document.querySelector('.favorites-popup__search');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'missing');
        input.dispatchEvent(new Event('input', {bubbles:true}));
        return true;
      })()`)
      await until(() => favorites("!document.body.innerText.includes('Delivery FAQ')"))
      await favorites(`(() => {
        const input = document.querySelector('.favorites-popup__search');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Delivery FAQ');
        input.dispatchEvent(new Event('input', {bubbles:true}));
        return true;
      })()`)
      await until(() => favorites("document.querySelector('.favorites-popup__entry')?.textContent.includes('Delivery FAQ')"))
      await favorites("document.querySelector('.favorites-popup__entry').click(); true").catch(() => undefined)
      await until(async () => JSON.parse(await A.read('list_tabs')).find(tab => tab.id === tabA)?.url === bookmark)
      await until(() => panel(`window.cobrowse.collaborationGet().then(state => state.tabs.some(tab => tab.tabId === ${tabA} && tab.paused))`))
      await open()
      await until(() => favorites("Boolean(document.querySelector('.favorites-popup__manage'))"))
      await favorites("document.querySelector('.favorites-popup__manage').click(); true").catch(() => undefined)
      await until(() => panel("Boolean(document.querySelector('.browser-panel'))"))
      await panel("document.querySelector('.browser-panel .panel-close').click(); true")
      await open()
      await until(() => favorites("Boolean(document.querySelector('.favorites-popup__search'))"))
      await favorites("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true").catch(() => undefined)
      await until(async () => !(await favorites('true')))
    } finally {
      await panel(`window.cobrowse.resumeAi(); window.cobrowse.collaborationResume(${tabA}); true`)
      await panel(`window.cobrowse.bookmarkRemove(${JSON.stringify(bookmark)})`)
      await panel(`window.cobrowse.bookmarkRemove(${JSON.stringify(url)})`)
      await A.read('navigate', { tabId: tabA, url })
    }
  })
  await check('treats blank optional snapshot frame selectors as omitted', async () => {
    for (const frame of ['', ' \t ']) {
      assert.match(await A.read('snapshot', { tabId: tabA, frame }), /Fixture \/a/)
    }
  })
  await check('high risk grants add web scripts across tabs and restore the previous level on stop', async () => {
    const client = await mcp('mcp:high-risk-fixture')
    const other = JSON.parse(await client.read('new_tab', { url: `${base}/high-risk-other` })).tabId
    const change = level => panel(`window.cobrowse.browserPermissionSet('external', ${JSON.stringify(level)})`)
    const current = () => panel("window.cobrowse.browserPermissionGet('external')")
    const deny = async (name, args) => {
      const request = client.call(name, args)
      request.catch(() => undefined)
      await until(() => panel("Boolean(document.querySelector('.permission-card.pending .permission-actions button'))"))
      await panel("document.querySelector('.permission-card.pending .permission-actions button:first-of-type').click(); true")
      assert.equal((await request).isError, true)
    }
    try {
      await panel(`window.cobrowse.tabAction({type:'switchTab', tabId:${tabA}})`)
      await until(() => command('page-visible', `${base}/a`))
      assert.equal(await change('read'), true)
      await command('next-message-box-response', undefined, 0)
      assert.equal(await change('dangerous'), false)
      assert.equal(await current(), 'read')
      await command('next-message-box-response', undefined, 1)
      assert.equal(await change('dangerous'), true)
      assert.equal(await current(), 'dangerous')
      assert.equal(JSON.parse(await client.read('evaluate', { tabId: tabA, script: 'document.title' })), 'Private 029 /a')
      await client.read('snapshot', { tabId: tabA })
      await client.read('type', { tabId: tabA, target: '#ai-input', text: 'high risk scoped edit' })
      assert.equal(await command('eval', `${base}/a`, "document.querySelector('#ai-input').value"), 'high risk scoped edit')
      const script = 'document.body.dataset.duplexMode = "tested"; return document.body.dataset.duplexMode'
      assert.match(await client.read('evaluate', { tabId: other, script }), /tested/)
      assert.equal(await command('eval', base + '/high-risk-other', 'document.body.dataset.duplexMode'), 'tested')
      await deny('upload', { tabId: tabA, target: '#ai-input', files: ['fixture.txt'] })
      const navigate = url => panel(`window.cobrowse.tabAction({type:'navigate', tabId:${tabA}, url:${JSON.stringify(url)}})`)
      await navigate(`http://127.0.0.1:${isolatedFrameServer.address().port}/`)
      assert.equal(await current(), 'dangerous')
      await change('full')
      await deny('evaluate', { tabId: other, script })
      await navigate(`${base}/a`)
      await until(() => command('page-visible', `${base}/a`))
      await command('next-message-box-response', undefined, 1)
      assert.equal(await change('dangerous'), true)
      await panel("window.cobrowse.emergencyTakeover(); true")
      await until(async () => (await current()) === 'full')
      await panel("window.cobrowse.resumeAi(); true")
      await until(() => panel('window.cobrowse.emergencyState().then(state => !state.paused)'))
      await deny('evaluate', { tabId: tabA, script })
    } finally {
      await panel("window.cobrowse.resumeAi(); true")
      await change('full')
      await panel('window.cobrowse.collaborationResume(' + tabA + ')')
      await panel(`window.cobrowse.tabAction({type:'closeTab', tabId:${other}})`)
      await command('eval', `${base}/a`, "document.querySelector('#ai-input').value = ''; true").catch(() => undefined)
    }
  })
  await check('applies separate Claude and built-in permissions to real browser operations', async () => {
    const cli = new Client({ name: 'panel-claude-fixture', version: '1' })
    await cli.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, 'dist-bridge/index.cjs')],
      cwd: root,
      env: { DUPLEX_DATA_DIR: dataDir, DUPLEX_PANEL_AGENT: 'claude' }
    }))
    const ask = (name, args = {}) => cli.callTool({ name, arguments: args }, undefined, { timeout: 15_000 })
    const saved = await panel('window.cobrowse.agentProviders()')
    const builtin = await panel(`window.cobrowse.agentProviderSave({name:'Permission fixture',baseUrl:${JSON.stringify(`${base}/permission/v1`)},model:'fixture'})`)
    assert.ok(builtin.ok)
    const deny = async source => {
      const prompt = await until(() => panel(`Array.from(document.querySelectorAll('.permission-card.pending'))
        .some(card => card.querySelector('.permission-summary, .permission-cmd')?.textContent.includes(${JSON.stringify(source)}))`))
      assert.equal(prompt, true)
      await panel("document.querySelector('.permission-card.pending .permission-actions button:first-of-type').click(); true")
    }
    try {
      const read = ask('list_tabs')
      read.catch(() => undefined)
      await deny('Claude Code · list_tabs')
      assert.equal((await read).isError, true)
      assert.equal(await panel("window.cobrowse.browserPermissionSet('claude', 'read')"), true)
      assert.ok(!(await ask('list_tabs')).isError)
      const write = ask('type', { tabId: tabA, target: '#ai-input', text: 'must not write' })
      write.catch(() => undefined)
      await deny('Claude Code · type')
      assert.equal((await write).isError, true)
      assert.equal(await panel("window.cobrowse.browserPermissionGet('builtin')"), 'full')
      assert.equal(await panel("window.cobrowse.browserPermissionGet('codex')"), 'minimal')
      await panel("window.cobrowse.browserPermissionSet('external', 'minimal')")
      const reserved = await mcp('builtin')
      const spoofed = reserved.call('list_tabs')
      spoofed.catch(() => undefined)
      await deny('· list_tabs')
      assert.equal((await spoofed).isError, true)
      await panel(`window.cobrowse.agentProviderActivate(${JSON.stringify(builtin.id)})`)
      await panel("window.cobrowse.browserPermissionSet('builtin', 'minimal')")
      const builtinRun = panel("window.cobrowse.agentSend('Check the built-in permission mode')")
      builtinRun.catch(() => undefined)
      await deny('· list_tabs')
      assert.equal((await builtinRun).ok, true)
    } finally {
      await panel("window.cobrowse.browserPermissionSet('external', 'full')")
      await panel("window.cobrowse.browserPermissionSet('builtin', 'full')")
      if (saved.activeId) await panel(`window.cobrowse.agentProviderActivate(${JSON.stringify(saved.activeId)})`)
      await panel(`window.cobrowse.agentProviderRemove(${JSON.stringify(builtin.id)})`)
      await cli.close()
    }
  })
  if (process.argv.includes('--onscreen')) await check('AI approval shortcuts follow focus, scope and saved bindings', async () => {
    const url = base + '/a'
    const agent = await mcp('panel-codex:' + randomUUID())
    const key = (letter, page = false, repeat = false) => command('permission-key', page ? url : undefined, { key: letter, repeat })
    const pending = () => panel("document.querySelectorAll('.permission-card.pending').length")
    const ask = () => {
      const result = agent.call('list_tabs')
      result.catch(() => undefined)
      return result
    }
    const waitCard = async () => {
      await until(async () => (await pending()) === 1)
      await sleep(350)
    }
    await panel("window.cobrowse.browserPermissionSet('codex', 'minimal')")
    try {
      const one = ask()
      await waitCard()
      await panel("document.querySelector('.composer textarea').focus(); true")
      await key('Y', false, true)
      await sleep(100)
      assert.equal(await pending(), 1)
      await key('Y')
      await until(async () => (await pending()) === 0)
      assert.ok(!(await one).isError)
      const deny = ask()
      await waitCard()
      await key('X', true)
      await until(async () => (await pending()) === 0)
      assert.equal((await deny).isError, true)
      // Both must remain pending, but transport arrival order is not guaranteed.
      const a = ask()
      await until(async () => (await pending()) === 1)
      const b = ask()
      await until(async () => (await pending()) === 2)
      await key('Y')
      await sleep(100)
      assert.equal(await pending(), 2)
      await panel("document.querySelectorAll('.permission-card.pending')[1].focus(); true")
      await key('X')
      await until(async () => (await pending()) === 1)
      assert.ok((await b).isError)
      await panel("document.querySelector('.permission-card.pending [data-permission-action=denyRequest]').click(); true")
      assert.ok((await a).isError && (await b).isError)
      const custom = ask()
      await waitCard()
      await panel("window.dispatchEvent(new Event('duplex:open-shortcuts')); true")
      await until(() => panel("Boolean(document.querySelector('[data-shortcut=allowOnce] .stopkey-recorder'))"))
      await panel("document.querySelector('[data-shortcut=allowOnce] .stopkey-recorder').focus(); true")
      await key('M')
      await until(() => panel("document.querySelector('[data-shortcut=allowOnce] .stopkey-chip').textContent.includes('M')"))
      await panel("document.querySelector('.stopkey-box .confirm-row .send-btn').click(); true")
      await until(() => panel("window.cobrowse.shortcutsGet().then(v=>v.shortcuts.allowOnce==='Ctrl+Shift+M')"))
      await key('Y')
      await sleep(150)
      assert.equal(await pending(), 1)
      await key('M', true)
      await until(async () => (await pending()) === 0)
      assert.ok(!(await custom).isError)
      const round = ask()
      await waitCard()
      await key('U')
      await until(async () => (await pending()) === 0)
      assert.ok(!(await round).isError)
      assert.ok(!(await ask()).isError)
    } finally {
      await panel("window.cobrowse.shortcutsSet({allowOnce:null})")
      await panel("document.querySelectorAll('.permission-card.pending [data-permission-action=denyRequest]').forEach(b=>b.click()); true")
    }
  })
  await check('local MCP diagnostic reaches browser tools without page contents', async () => {
    const result = await panel("window.cobrowse.checkBrowserBridge()", 15000)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok(result.count > 5)
    assert.ok(!JSON.stringify(result).includes(base))
  })
  await check('approval history never evicts a pending request', async () => {
    const agent = await mcp('panel-codex:' + randomUUID())
    await panel("window.cobrowse.browserPermissionSet('codex','minimal')")
    const count = () => panel("document.querySelectorAll('.permission-card.pending').length")
    const ask = () => { const op = agent.call('list_tabs'); op.catch(() => {}); return op }
    const older = ask()
    try {
      await until(async () => (await count()) === 1)
      for (let i = 0; i < 22; i++) {
        const newer = ask()
        await until(async () => (await count()) === 2)
        await panel("document.querySelectorAll('.permission-card.pending [data-permission-action=denyRequest]')[1].click(); true")
        assert.ok((await newer).isError)
      }
      await panel("document.querySelector('.permission-card.pending .primary').click(); true")
      assert.ok(!(await older).isError)
    } finally {
      await panel("document.querySelectorAll('.permission-card.pending [data-permission-action=denyRequest]').forEach(b=>b.click()); true")
    }
  })
  await check('panel Codex browser operations wait for Duplex approval through its stdio bridge', async () => {
    const url = `${base}/a`
    const cli = new Client({ name: 'panel-codex-fixture', version: '1' })
    await cli.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, 'dist-bridge/index.cjs')],
      cwd: root,
      env: { DUPLEX_DATA_DIR: dataDir, DUPLEX_PANEL_CODEX: '1' }
    }))
    const ask = (name, args = {}) => cli.callTool({ name, arguments: args }, undefined, { timeout: 15_000 })
    const card = (name) => until(() => panel(`Array.from(document.querySelectorAll('.permission-card.pending'))
      .some(card => card.querySelector('.permission-summary, .permission-cmd')?.textContent.includes('Codex · ${name}'))`))
    const answer = (approve) => panel(`document.querySelector('.permission-card.pending .permission-actions button${approve ? '.primary' : ':first-of-type'}')?.click(); true`)
    const value = () => command('eval', url, "document.querySelector('#ai-input').value")
    try {
      let pending = ask('list_tabs'); pending.catch(() => undefined)
      await card('list_tabs')
      await panel("document.querySelector('.permission-card.pending .permission-round-read').click(); true")
      assert.ok(!(await pending).isError)
      const snapshot = await ask('snapshot', { tabId: tabA })
      assert.ok(!snapshot.isError, text(snapshot))
      const nextTurn = await mcp(`panel-codex:${randomUUID()}`)
      const nextRead = nextTurn.call('list_tabs'); nextRead.catch(() => undefined)
      await card('list_tabs')
      await answer(false)
      assert.equal((await nextRead).isError, true)

      const args = { tabId: tabA, target: '#ai-input', text: 'approved by Duplex' }
      pending = ask('type', args); pending.catch(() => undefined)
      await card('type')
      assert.equal(await panel("Boolean(document.querySelector('.permission-card.pending .permission-round-read'))"), false)
      assert.equal(await value(), '')
      await answer(false)
      assert.equal((await pending).isError, true)
      assert.equal(await value(), '')

      pending = ask('type', args); pending.catch(() => undefined)
      await card('type')
      await answer(true)
      const approved = await pending
      assert.ok(!approved.isError, text(approved))
      assert.equal(await value(), args.text)

      pending = ask('screenshot', { tabId: tabA }); pending.catch(() => undefined)
      await card('screenshot')
      await panel("window.cobrowse.emergencyTakeover(); true")
      assert.equal((await pending).isError, true)
      await until(() => panel("!document.querySelector('.permission-card.pending')"))
      await panel("window.cobrowse.resumeAi(); true")
      pending = ask('snapshot', { tabId: tabA }); pending.catch(() => undefined)
      await card('snapshot')
      await answer(false)
      assert.equal((await pending).isError, true)

      const select = '#codex-browser-permission'
      await until(() => panel("Boolean(document.querySelector('.tool-select option[value=codex]'))"))
      await panel("(() => { const tool = document.querySelector('.tool-select'); tool.value = 'codex'; tool.dispatchEvent(new Event('change',{bubbles:true})); return true })()")
      await until(() => panel(`document.querySelector('${select}:not([disabled])')?.value === 'minimal'`))
      assert.equal(await panel(`document.querySelector('${select}').closest('.panel-workspace')?.open ?? null`), false)
      await panel("document.querySelector('.panel-workspace > summary').click(); true")
      await until(() => panel(`Boolean(document.querySelector('.panel-workspace[open] ${select}')?.checkVisibility())`))
      const level = async value => {
        await panel(`(() => { const control = document.querySelector('${select}'); control.value = '${value}'; control.dispatchEvent(new Event('change',{bubbles:true})); return true })()`)
        await until(() => panel(`document.querySelector('${select}:not([disabled])')?.value === '${value}' && window.cobrowse.browserPermissionGet('codex').then(level => level === '${value}')`))
      }
      if (process.argv.includes('--permission-preview')) {
        const result = await api('/api/debug/ui-snapshot')
        assert.equal(result.ok, true)
        const preview = path.join(os.tmpdir(), `duplex-codex-permissions-${process.pid}.png`)
        fs.copyFileSync(path.join(dataDir, 'ui-snapshot.png'), preview)
        console.log(`Permissions preview: ${preview}`)
      }
      await level('read')
      assert.equal(await panel("document.querySelector('.panel-workspace .ws-permission-badge')?.dataset.level"), 'read')
      assert.ok(!(await ask('snapshot', { tabId: tabA })).isError)
      const image = await ask('screenshot', { tabId: tabA })
      assert.ok(image.content.some(entry => entry.type === 'image'), text(image))
      const edited = { ...args, text: 'changed in full mode' }
      pending = ask('type', edited); pending.catch(() => undefined)
      await card('type')
      await level('full')
      assert.equal(await value(), args.text)
      await card('type')
      await answer(false)
      assert.equal((await pending).isError, true)
      assert.ok(!(await ask('type', edited)).isError)
      assert.equal(await value(), edited.text)
      assert.ok(!(await ask('evaluate', { tabId: tabA, script: 'document.title' })).isError)
      pending = ask('evaluate', { tabId: tabA, script: 'document.cookie' }); pending.catch(() => undefined)
      await card('evaluate')
      await answer(false)
      assert.equal((await pending).isError, true)
      pending = ask('upload', { tabId: tabA, target: '#ai-input', files: ['fixture.txt'] }); pending.catch(() => undefined)
      await card('upload')
      await answer(false)
      assert.equal((await pending).isError, true)
      await level('minimal')
      pending = ask('list_tabs'); pending.catch(() => undefined)
      await card('list_tabs')
      await answer(false)
      assert.equal((await pending).isError, true)
      await panel("document.querySelector('.mode-bar button').click(); true")
      await until(() => panel("document.querySelector('#builtin-browser-permission')?.closest('.panel-workspace')?.open === false"))
      await panel("document.querySelector('.panel-workspace > summary').click(); true")
      await until(() => panel("['permission', 'feature', 'assets'].every(kind => document.querySelector('.panel-workspace .ws-card--' + kind)?.checkVisibility())"))
      if (process.argv.includes('--permission-preview')) {
        await panel('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
        assert.equal((await api('/api/debug/ui-snapshot')).ok, true)
        const preview = path.join(os.tmpdir(), `duplex-workspace-${process.pid}.png`)
        fs.copyFileSync(path.join(dataDir, 'ui-snapshot.png'), preview)
        console.log(`Workspace preview: ${preview}`)
      }
      await panel("(() => { const tool = document.querySelector('.tool-select'); tool.value = 'codex'; tool.dispatchEvent(new Event('change',{bubbles:true})); return true })()")
      await until(() => panel("Boolean(document.querySelector('#codex-browser-permission'))"))
    } finally {
      await cli.close()
      await panel("window.cobrowse.resumeAi(); true")
      await A.read('navigate', { tabId: tabA, url })
    }
  })
  if (process.platform === 'win32' && process.argv.includes('--external-fixture')) await check('external recovery binds the interrupted session, waits for explicit resume and sends revised instructions', async () => {
    const file = path.join(dataDir, '.codex', 'sessions', 'rollout-task.jsonl')
    const turns = path.join(dataDir, 'turns')
    await panel("document.querySelector('.panel-expand')?.click(); true")
    await until(() => panel("Boolean(document.querySelector('.tool-select option[value=codex]'))"))
    await panel("(() => { const select=document.querySelector('.tool-select'); select.value='codex'; select.dispatchEvent(new Event('change',{bubbles:true}));return true })()")
    await until(() => panel("Boolean(document.querySelector('#codex-browser-permission'))"))
    const opened = await panel(`window.cobrowse.agentsSessionOpen('codex','task',${JSON.stringify(file)})`)
    assert.ok(opened.ok, JSON.stringify(opened))
    try {
      assert.ok((await panel("window.cobrowse.agentsSessionSend('codex','initial turn')")).ok)
      await until(() => fs.existsSync(turns))
      await panel('window.cobrowse.emergencyTakeover(); true')
      await until(() => panel('window.cobrowse.agentsChildren().then(list=>!list.length)'))
      await panel('window.cobrowse.resumeAi(); true')
      await until(() => panel("Boolean(document.querySelector('[data-resume-external]:not(:disabled)'))"))
      assert.equal(fs.readFileSync(turns,'utf8').trim().split('\n').length, 1)
      assert.equal((await panel("window.cobrowse.agentsSessionSend('codex','wrong','other',true)")).ok, false)
      await panel("(() => { const t=document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'only inspect'); t.dispatchEvent(new Event('input',{bubbles:true})); return true })()")
      await panel("document.querySelector('[data-resume-external]').click(); true")
      await until(() => fs.readFileSync(turns,'utf8').includes('only inspect'))
      const sent = fs.readFileSync(turns,'utf8').trim().split('\n')
      assert.equal(sent.length, 2)
      assert.doesNotMatch(sent[1], /initial turn/)
      assert.equal(await panel("window.cobrowse.externalState().then(s=>Boolean(s.interrupted))"), false)
    } finally {
      await panel("window.cobrowse.agentsStop('codex')")
    }
  })
  await check('composer stops a panel child without pausing other tasks', async () => {
    const dir = fs.mkdtempSync(path.join(dataDir, 'stop-child-'))
    fs.writeFileSync(path.join(dir, 'idle.cjs'), "require('node:fs').writeFileSync('ready',String(process.pid)); setInterval(()=>{},1000)")
    const tool = await panel("window.cobrowse.agentsAdd('Idle fixture'," + JSON.stringify(dir) + ",'node idle.cjs'," + JSON.stringify(dir) + ")")
    assert.ok(tool.ok)
    try {
      await panel("document.querySelector('.panel-expand')?.click(); true")
      await panel("document.querySelector('.tool-select').dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); true")
      await until(() => panel("Array.from(document.querySelector('.tool-select').options).some(o => o.value === " + JSON.stringify(tool.id) + ")"))
      await panel("(() => { const select = document.querySelector('.tool-select'); select.value = " + JSON.stringify(tool.id) + "; select.dispatchEvent(new Event('change',{bubbles:true})); return true })()")
      await until(() => panel("Boolean(document.querySelector('.composer textarea:not(:disabled)'))"))
      await panel("(() => { const t=document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Idle test'); t.dispatchEvent(new Event('input',{bubbles:true})); return true })()")
      await until(() => panel("Boolean(document.querySelector('.composer .send-btn:not(:disabled)'))"))
      await panel("document.querySelector('.composer .send-btn').click(); true")
      await until(() => panel("Boolean(document.querySelector('.permission-card.pending')?.textContent.includes('idle.cjs'))"))
      await panel("document.querySelector('.permission-card.pending .permission-actions .primary').click(); true")
      const ready = path.join(dir, 'ready')
      await until(() => fs.existsSync(ready))
      const pid = Number(fs.readFileSync(ready, 'utf8'))
      await panel("(() => { const select = document.querySelector('.tool-select'); select.value = 'codex'; select.dispatchEvent(new Event('change',{bubbles:true})); return true })()")
      await until(() => panel("Boolean(document.querySelector('#codex-browser-permission'))"))
      assert.equal(await panel("document.querySelector('.composer [data-stop-current]')?.dataset.runningTool"), tool.id)
      await panel("document.querySelector('.composer [data-stop-current]').click(); true")
      await until(() => { try { process.kill(pid, 0); return false } catch (e) { return e.code === 'ESRCH' } })
      await until(() => panel("!document.querySelector('.composer [data-stop-current]')"))
      assert.equal(await panel('window.cobrowse.emergencyState().then(s=>s.paused)'), false)
    } finally {
      await panel('window.cobrowse.agentsStop(' + JSON.stringify(tool.id) + ')')
      await panel('window.cobrowse.agentsRemove(' + JSON.stringify(tool.id) + ')')
      await panel("document.querySelector('.mode-bar button').click(); true")
    }
  })
  await check('a denied write cannot retarget subsequent unscoped reads', async () => {
    const caller = await mcp('mcp:denied-target')
    const otherUrl = `${base}/denied-target`
    const other = JSON.parse(await A.read('new_tab', { url: otherUrl })).tabId
    try {
      assert.match(await caller.read('snapshot', { tabId: tabA }), /Fixture \/a/)
      await panel("window.cobrowse.browserPermissionSet('external', 'read')")
      const attempt = caller.call('type', { tabId: other, target: '#ai-input', text: 'must not write' })
      attempt.catch(() => undefined)
      await until(() => panel("Boolean(document.querySelector('.permission-card.pending .permission-actions button'))"))
      await panel("document.querySelector('.permission-card.pending .permission-actions button:first-of-type').click(); true")
      assert.equal((await attempt).isError, true)
      assert.match(await caller.read('snapshot'), /Fixture \/a/)
      assert.equal(await command('eval', otherUrl, "document.querySelector('#ai-input').value"), '')
    } finally {
      await panel("window.cobrowse.browserPermissionSet('external', 'full')")
      await panel(`window.cobrowse.tabAction({type:'closeTab', tabId:${other}})`)
      await A.read('snapshot', { tabId: tabA })
    }
  })
  await check('an explicit missing tab cannot redirect a browser write to the active page', async () => {
    const url = `${base}/a`
    await command('eval', url, "document.querySelector('#action').addEventListener('click', () => { document.body.dataset.wrongTabWrite='yes' }, { once:true }); true")
    const result = await A.call('click', { target: '#action', tabId: 123456 })
    for (const tool of ['snapshot', 'resume_tab']) {
      const missing = await A.call(tool, { tabId: 123456 })
      assert.equal(missing.isError, true, text(missing))
      assert.match(text(missing), /指定的标签页/)
    }
    try {
      assert.equal(result.isError, true, text(result))
      assert.equal(await command('eval', url, 'document.body.dataset.wrongTabWrite ?? null'), null)
    } finally {
      await command('eval', url, 'delete document.body.dataset.wrongTabWrite; true')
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
    await check(`trusted input ${humanInput.label} does not stop the task`, async () => {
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
        assert.equal(await paused(), false)
        assert.equal(await panel('window.cobrowse.emergencyState().then(state => state.paused)'), false)
      } finally {
        await command('eval', url, `document.documentElement.removeAttribute('data-duplex-ai-input');
          document.querySelector(${marked}).removeAttribute('data-duplex-ai-edit'); true`)
        assert.equal((await panel(`window.cobrowse.collaborationResume(${tabA})`)).ok, true)
      }
    })
  }
  await check('two tasks serialize native typing and a foreground tab switch', async () => {
    const url = `${base}/a`
    const otherUrl = `${base}/next-foreground-turn`
    const next = await mcp('mcp:queued-foreground')
    const other = JSON.parse(await next.read('new_tab', { url: otherUrl })).tabId
    await panel(`window.cobrowse.tabAction({type:'switchTab', tabId:${tabA}})`)
    await until(() => command('page-visible', url))
    await command('focus-browser-window')
    await command('focus-page', url)
    await sleep(2050)
    await A.read('snapshot', { tabId: tabA })
    const value = 'x'.repeat(550)
    const typing = A.call('type', { target: '#notes', text: value, tabId: tabA })
    try {
      await until(() => command('eval', url, "document.querySelector('#notes').hasAttribute('data-duplex-ai-edit')"))
      const switching = next.call('switch_tab', { tabId: other })
      switching.catch(() => undefined)
      await sleep(100)
      assert.equal(await command('page-visible', url), true, 'The later task switched tabs mid-input')
      const typed = await typing
      assert.equal(typed.isError, undefined, text(typed))
      const switched = await switching
      assert.equal(switched.isError, undefined, text(switched))
      await until(() => command('page-visible', otherUrl))
      assert.equal(await command('eval', url, "document.querySelector('#notes').value"), value)
    } finally {
      await typing.catch(() => undefined)
      await panel(`window.cobrowse.tabAction({type:'closeTab', tabId:${other}})`)
      await panel(`window.cobrowse.tabAction({type:'switchTab', tabId:${tabA}})`)
    }
  })
  await check('manual editing of the same field stops AI typing without pausing other work', async () => {
    const url = `${base}/a`
    const value = 'x'.repeat(650)
    await command('focus-browser-window')
    await command('focus-page', url)
    await sleep(2050)
    await A.read('snapshot', { tabId: tabA })
    await command('eval', url, `(() => {
      const field = document.querySelector('#notes');
      field.addEventListener('keydown', event => {
        if (event.key === 'Enter') field.dataset.conflictSubmit = 'yes';
      });
      return true;
    })()`)
    const typing = A.call('type', { target: '#notes', text: value, submit: true, tabId: tabA })
    try {
      await until(() => command('eval', url, `(() => {
        const field = document.querySelector('#notes');
        return field.hasAttribute('data-duplex-ai-edit') && /^x{3,100}$/.test(field.value);
      })()`))
      await command('insert-text', url, '人工保留')
      const result = await typing
      if (!result.isError) assert.equal(JSON.parse(text(result)).submitted, false, text(result))
      const valueAfter = await command('eval', url, "document.querySelector('#notes').value")
      assert.match(valueAfter, /人工保留/)
      assert.ok(valueAfter.length < value.length, 'Typing continued past the human edit')
      assert.equal(await command('eval', url, "document.querySelector('#notes').dataset.conflictSubmit"), undefined)
      assert.equal(await panel('window.cobrowse.emergencyState().then(state => state.paused)'), false)
      assert.match(await A.read('snapshot', { tabId: tabA }), /Fixture \/a/)
    } finally {
      await typing.catch(() => undefined)
      await command('eval', url, 'delete document.querySelector("#notes").dataset.conflictSubmit; true')
    }
  })
  await check('emergency stop interrupts in-flight native typing without sending Enter', async () => {
    const url = `${base}/a`
    const value = 'x'.repeat(650)
    await command('focus-browser-window')
    await command('focus-page', url)
    await sleep(2050)
    await A.read('snapshot', { tabId: tabA })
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
      await panel('window.cobrowse.emergencyTakeover(); true')
      await until(() => panel('window.cobrowse.emergencyState().then(state => state.paused)'))
      await command('insert-text', url, '人工接手')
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
      await panel('window.cobrowse.resumeAi(); true')
      await until(() => panel('window.cobrowse.emergencyState().then(state => !state.paused)'))
    }
  })
  await check('does not report success or submit when the field rejects part of the input', async () => {
    await sleep(2050)
    await command('focus-browser-window')
    await command('focus-page', `${base}/a`)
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
      await panel("document.querySelector('.panel-expand')?.click(); true")
      await panel("window.cobrowse.browserPermissionSet('external', 'read')")
      await panel(`window.__frameConfirmation = null;
        window.__stopFrameConfirm = window.cobrowse.onAgentConfirm(req => { window.__frameConfirmation = req }); true`)
      await command('eval', url, `window.__frameAuthLoaded = false;
        const frame = document.querySelector('#isolated-frame');
        frame.addEventListener('load', () => { window.__frameAuthLoaded = true }, { once: true });
        frame.src = ${JSON.stringify(sensitive)}; true`)
      await until(() => command('eval', url, 'window.__frameAuthLoaded'))
      await frames.read('snapshot', { tabId })
      await command('focus-browser-window')
      await command('focus-page', url)
      await command('focus-iframe-input', url, sensitive)
      await until(() => command('eval', url, "document.activeElement.id === 'isolated-frame'"))
      await frames.read('snapshot', { tabId })
      const press = frames.call('press', { key: 'A', tabId })
      const approveWrite = async () => {
        const prompt = await until(() => panel('window.__frameConfirmation'))
        await panel('window.__frameConfirmation = null; true')
        assert.equal((await panel('window.cobrowse.agentConfirmRespond(' + prompt.id + ', true)')).ok, true)
      }
      await approveWrite()
      const keyPrompt = await Promise.race([until(() => panel('window.__frameConfirmation')), press.then(result => ({ result }))])
      assert.ok(keyPrompt.id, JSON.stringify(keyPrompt))
      assert.match(keyPrompt.command, /frame-auth\.duplex\.test/)
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${keyPrompt.id}, false)`)).ok, true)
      assert.equal((await press).isError, true)
      await panel('window.__frameConfirmation = null; true')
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
      const screenshot = frames.call('screenshot', { tabId })
      const screenshotPrompt = await until(() => panel('window.__frameConfirmation'))
      assert.match(screenshotPrompt.command, /frame-auth\.duplex\.test/)
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${screenshotPrompt.id}, false)`)).ok, true)
      const deniedScreenshot = await screenshot
      assert.equal(deniedScreenshot.isError, true)
      assert.ok(deniedScreenshot.content.every(item => item.type !== 'image'))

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
      await approveWrite()
      const revokedPrompt = await until(() => panel('window.__frameConfirmation'))
      assert.notEqual(revokedPrompt.id, allowedPrompt.id)
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${revokedPrompt.id}, false)`)).ok, true)
      assert.equal((await afterRevoke).isError, true)
    } finally {
      await panel("window.cobrowse.browserPermissionSet('external', 'full')")
      await panel('window.__stopFrameConfirm?.(); true')
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
    }
  })
  await check('checks the origin hit by screenshot coordinates and rechecks the target after consent', async () => {
    const url = `${base}/frames`
    const sensitive = `http://frame-auth.duplex.test:${isolatedFrameServer.address().port}/password/review`
    const agent = await mcp('mcp:coordinate-frame')
    const tabId = JSON.parse(await agent.read('new_tab', { url })).tabId
    let stage = 'load iframe'
    try {
      await agent.read('switch_tab', { tabId })
      await until(() => command('page-visible', url))
      await panel(`window.__coordinatePrompt = null;
        window.__stopCoordinatePrompt = window.cobrowse.onAgentConfirm(req => { window.__coordinatePrompt = req }); true`)
      await command('eval', url, `window.__coordinateClicks = 0;
        document.addEventListener('click', event => { window.__coordinateTopClick = { tag: event.target.tagName, x: event.clientX, y: event.clientY } });
        const iframe = document.querySelector('#isolated-frame');
        iframe.style.cssText = 'position:fixed;left:80px;top:80px;width:360px;height:200px;z-index:100';
        window.__coordinateReady = false;
        iframe.addEventListener('load', () => { window.__coordinateReady = true }, { once: true });
        window.addEventListener('message', event => { if (event.source === iframe.contentWindow && event.data === 'fixture-frame-click') window.__coordinateClicks++; });
        iframe.src = ${JSON.stringify(sensitive)}; true`)
      await until(() => command('eval', url, 'window.__coordinateReady'))
      await command('eval', url, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
      stage = 'full mode permits the screenshot without a site grant'
      assert.ok(!(await agent.call('screenshot', { tabId })).isError)
      assert.equal(await panel('window.__coordinatePrompt'), null)
      await panel("window.cobrowse.browserPermissionSet('external', 'read')")
      stage = 'authorize the screenshot'
      const capture = agent.call('screenshot', { tabId })
      const capturePrompt = await until(() => panel('window.__coordinatePrompt'))
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${capturePrompt.id}, true)`)).ok, true)
      const captured = await capture
      assert.ok(!captured.isError, text(captured))
      const shoot = async () => {
        const pos = await command('eval', url, `(() => { const frame = document.querySelector('#isolated-frame');
          const rect = frame.getBoundingClientRect();
          return { x: rect.left + frame.clientLeft, y: rect.top + frame.clientTop }; })()`)
        const button = await command('iframe-button-point', url, sensitive)
        const shot = JSON.parse(await agent.read('screenshot', { tabId }))
        return { tabId, captureId: shot.captureId, x: (pos.x + button.x) * shot.imageWidth / shot.viewportWidth, y: (pos.y + button.y) * shot.imageHeight / shot.viewportHeight }
      }
      const point = await shoot()
      const origin = new URL(sensitive).origin
      assert.equal((await panel(`window.cobrowse.settingsConsentRevoke('mcp:coordinate-frame', ${JSON.stringify(origin)})`)).removed, true)
      await panel('window.__coordinatePrompt = null; true')
      stage = 'request consent for coordinate click after revoking access'
      const first = agent.call('click_at', point)
      const action = await until(() => panel('window.__coordinatePrompt'))
      await panel('window.__coordinatePrompt = null; true')
      assert.equal((await panel('window.cobrowse.agentConfirmRespond(' + action.id + ', true)')).ok, true)
      const firstPrompt = await Promise.race([until(() => panel('window.__coordinatePrompt')), first.then(result => ({ result }))])
      assert.ok(firstPrompt.id, `No permission request for the hit iframe: ${JSON.stringify(firstPrompt)}`)
      assert.match(firstPrompt.command, /frame-auth\.duplex\.test/)
      stage = 'reject point obscured during consent'
      await command('eval', url, "const cover = document.createElement('div'); cover.id='coordinate-cover'; cover.style='position:fixed;inset:0;z-index:9999'; document.body.append(cover); true")
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${firstPrompt.id}, true)`)).ok, true)
      const changed = await first
      assert.equal(changed.isError, true, text(changed))
      assert.equal(await command('eval', url, 'window.__coordinateClicks'), 0)
      await panel("window.cobrowse.browserPermissionSet('external', 'full')")
      stage = 'click iframe after a fresh screenshot'
      await command('eval', url, "document.querySelector('#coordinate-cover').remove(); true")
      await until(() => command('page-visible', url))
      stage = 'verify the actual click inside the iframe'
      assert.equal(JSON.parse(await agent.read('click_at', await shoot())).clicked, true)
      try {
        await until(async () => (await command('iframe-click-count', url, sensitive)) === 1)
      } catch (error) {
        const observed = await command('eval', url, '({ topClick: window.__coordinateTopClick, childClicks: window.__coordinateClicks, scrollY })')
        throw new Error(`${error.message}. Browser events: ${JSON.stringify(observed)}`)
      }
    } catch (error) {
      throw new Error(`${stage}: ${error.message}`, { cause: error })
    } finally {
      await panel("window.cobrowse.browserPermissionSet('external', 'full')")
      await panel('window.__stopCoordinatePrompt?.(); true')
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
    }
  })
  await check('emergency stop cancels a drag after mouse down and releases the mouse for the next drag', async () => {
    const agent = await mcp('mcp:drag-stop')
    const url = `${base}/drag-stop`
    const tabId = JSON.parse(await agent.read('new_tab', { url })).tabId
    const pane = script => command('eval', url, script)
    try {
      await agent.read('switch_tab', { tabId })
      await pane(`(() => {
        document.body.innerHTML = '<div id="source" draggable="true" style="position:fixed;left:100px;top:90px;width:100px;height:80px;background:#668">Drag</div><div id="destination" style="position:fixed;left:400px;top:90px;width:160px;height:80px;background:#686">Drop</div>';
        const source = document.getElementById('source');
        const destination = document.getElementById('destination');
        window.dragState = { downs: 0, starts: 0, drops: 0, block: true };
        source.addEventListener('pointerdown', () => {
          window.dragState.downs++;
          if (!window.dragState.block) return;
          const cover = document.createElement('div'); cover.id = 'drag-cover';
          cover.style.cssText = 'position:fixed;left:400px;top:90px;width:160px;height:80px;z-index:1000;background:#555';
          document.body.append(cover);
        });
        source.addEventListener('dragstart', event => { window.dragState.starts++; event.dataTransfer.setData('text/plain', 'fixture'); });
        destination.addEventListener('dragover', event => event.preventDefault());
        destination.addEventListener('drop', event => { event.preventDefault(); window.dragState.drops++; });
        return true;
      })()`)
      const drag = () => agent.call('drag', { from: '#source', to: '#destination', tabId })
      const pending = drag()
      await until(() => pane('window.dragState.downs === 1 && window.dragState.starts === 1'))
      await panel('window.cobrowse.emergencyTakeover(); true')
      await until(() => panel('window.cobrowse.emergencyState().then(state => state.paused)'))
      await pane("document.getElementById('drag-cover').remove(); window.dragState.block = false; true")
      const stopped = await pending
      assert.equal(await pane('window.dragState.drops'), 0, text(stopped))
      assert.match(text(stopped), /中断|取消|恢复/)
      await panel('window.cobrowse.resumeAi(); true')
      await until(() => panel('window.cobrowse.emergencyState().then(state => !state.paused)'))
      await agent.read('snapshot', { tabId })
      const completed = await drag()
      assert.equal(completed.isError, undefined, text(completed))
      await until(() => pane('window.dragState.downs === 2 && window.dragState.drops === 1'))
    } finally {
      await panel('window.cobrowse.resumeAi(); true')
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
      const beforeTabSwitch = await getScreenshot()
      await panel(`window.cobrowse.tabAction({type:'switchTab', tabId:${tabA}})`)
      await until(() => command('page-visible', `${base}/a`))
      await panel(`window.cobrowse.tabAction({type:'switchTab', tabId:${tabId}})`)
      await until(() => command('page-visible', `${base}/visual`))
      assert.equal((await visual.call('click_at', { ...point, captureId: beforeTabSwitch.captureId })).isError, true)
      assert.match(await visual.read('snapshot'), /Canvas applied 1/)
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
    }
  })
  await check('diagnoses a saved model connection without starting a browser task', async () => {
    const baseUrl = `${base}/diagnostic/v1`
    const model = await panel(`window.cobrowse.agentProviderSave({baseUrl:${JSON.stringify(baseUrl)},name:'Connection fixture',model:'configured-model',protocol:'openai-chat'})`)
    const missing = await panel(`window.cobrowse.agentProviderSave({baseUrl:${JSON.stringify(baseUrl)},name:'Missing model fixture',model:'missing-model',protocol:'openai-chat'})`)
    const wrongProtocol = await panel(`window.cobrowse.agentProviderSave({baseUrl:${JSON.stringify(baseUrl)},name:'Wrong protocol fixture',model:'configured-model',protocol:'openai-responses'})`)
    assert.ok(model.ok && missing.ok && wrongProtocol.ok)
    const test = id => panel(`window.cobrowse.agentProviderTest(${JSON.stringify(id)})`)
    try {
      assert.deepEqual(await test(model.id), { status: 'ok', images: 'unsupported-protocol' })
      assert.deepEqual(await test(missing.id), { status: 'model' })
      assert.deepEqual(await test(wrongProtocol.id), { status: 'endpoint' })
    } finally {
      for (const id of [model.id, missing.id, wrongProtocol.id]) {
        await panel(`window.cobrowse.agentProviderRemove(${JSON.stringify(id)})`)
      }
    }
  })
  await check('delivers Canvas pixels to an opted-in Responses model for click and visual verification', async () => {
    const agent = await mcp('mcp:integrated-vision')
    const url = `${base}/visual`
    const tabId = JSON.parse(await agent.read('new_tab', { url })).tabId
    const saved = await panel('window.cobrowse.agentProviders()')
    let framedTabId
    const provider = await panel(`window.cobrowse.agentProviderSave({baseUrl:${JSON.stringify(`${base}/v1`)},name:'Image fixture',model:'pixel-fixture',protocol:'openai-responses',imageInput:true})`)
    assert.equal(provider.ok, true, JSON.stringify(provider))
    try {
      await agent.read('switch_tab', { tabId })
      await until(() => command('eval', url, 'document.querySelector("output")?.textContent === "Canvas untouched"'))
      assert.equal((await panel(`window.cobrowse.agentProviderActivate(${JSON.stringify(provider.id)})`)).ok, true)
      if (visionCodex) {
        await panel("void window.cobrowse.agentSend('Find and apply the green Canvas marker, then confirm the new color'); true")
      } else {
        const response = await panel("window.cobrowse.agentSend('Find and apply the green Canvas marker, then confirm the new color')")
        assert.equal(response.ok, true, JSON.stringify(response))
      }
      await until(() => panel("window.cobrowse.agentEvents().then(events => events.some(event => event.done && event.text === 'Blue marker confirmed from screenshot'))"), visionCodex ? 190_000 : 5000)
      assert.equal(visionObservations.length, 2)
      assert.ok(visionObservations[0].green)
      assert.ok(visionObservations[1].blue)
      assert.equal(await command('eval', url, 'document.querySelector("output").textContent'), 'Canvas applied 1')
      if (visionCodex) {
        const complexUrl = `${base}/visual-complex`
        await agent.read('navigate', { tabId, url: complexUrl })
        await until(() => command('eval', complexUrl, 'document.querySelector("output")?.textContent === "Canvas untouched"'))
        await panel("void window.cobrowse.agentSend('Find and apply the green Canvas marker, then confirm the new color'); true")
        await until(() => panel("window.cobrowse.agentEvents().then(events => events.filter(event => event.done && event.text === 'Blue marker confirmed from screenshot').length === 2)"), 190_000)
        assert.equal(visionObservations.length, 4)
        assert.ok(visionObservations[2].green && visionObservations[3].blue)
        assert.equal(await command('eval', complexUrl, 'document.querySelector("output").textContent'), 'Canvas applied 1')
      }
      const framedUrl = `${base}/frames`
      const foreign = `http://frame-auth.duplex.test:${isolatedFrameServer.address().port}/password/review`
      framedTabId = JSON.parse(await agent.read('new_tab', { url: framedUrl })).tabId
      await agent.read('switch_tab', { tabId: framedTabId })
      await panel(`window.__visionPrompt = null;
        window.__stopVisionPrompt = window.cobrowse.onAgentConfirm(request => { window.__visionPrompt = request }); true`)
      await command('eval', framedUrl, `window.__visionFrameLoaded = false;
        const frame = document.querySelector('#isolated-frame');
        frame.addEventListener('load', () => { window.__visionFrameLoaded = true }, { once: true });
        frame.src = ${JSON.stringify(foreign)}; true`)
      await until(() => command('eval', framedUrl, 'window.__visionFrameLoaded'))
      await panel("window.cobrowse.browserPermissionSet('builtin', 'read')")
      await panel("void window.cobrowse.agentSend('Take a screenshot of the page with an iframe'); true")
      const prompt = await until(() => panel('window.__visionPrompt'))
      assert.match(prompt.command, /frame-auth\.duplex\.test/)
      assert.equal((await panel(`window.cobrowse.agentConfirmRespond(${prompt.id}, false)`)).ok, true)
      await until(() => panel("window.cobrowse.agentEvents().then(events => events.some(event => event.done && event.text === 'No image was delivered'))"))
      assert.equal(visionObservations.length, visionCodex ? 4 : 2)
    } finally {
      await panel("window.cobrowse.browserPermissionSet('builtin', 'full')")
      await panel('window.__stopVisionPrompt?.(); true')
      if (saved.activeId) await panel(`window.cobrowse.agentProviderActivate(${JSON.stringify(saved.activeId)})`)
      await panel(`window.cobrowse.agentProviderRemove(${JSON.stringify(provider.id)})`)
      if (framedTabId != null) await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${framedTabId}})`)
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
      assert.deepEqual(JSON.parse(await record.read('read_value', { target: reopenedField, tabId: recordTab, expected: value, limit: 1 })),
        { matchedExpected: true, length: value.length })
      assert.deepEqual(JSON.parse(await record.read('read_value', { target: reopenedField, tabId: recordTab, expected: value.trim() })),
        { matchedExpected: false, length: value.length })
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
  await check('preserves independently held queued tasks in the runtime', async () => {
    const provider = await panel(`window.cobrowse.agentProviderSave({ name: 'Fixture model', baseUrl: ${JSON.stringify(`${base}/v1`)}, model: 'fixture', protocol: 'openai-chat' })`)
    assert.equal(provider.ok, true, JSON.stringify(provider))
    assert.equal((await panel(`window.cobrowse.agentProviderActivate(${JSON.stringify(provider.id)})`)).ok, true)
    await panel("window.dispatchEvent(new Event('duplex:providers-changed')); true")
    await api('/api/debug/ui-action', { action: 'panel-mode:agent' })
    await panel("document.querySelector('.panel-expand')?.click(); true")
    try {
      await panel("void window.cobrowse.agentSend('First task'); true")
      await until(() => modelRequests.length === 1)
      assert.equal((await panel("window.cobrowse.agentSend('Hold this task')")).ok, true)
      assert.equal((await panel("window.cobrowse.agentSend('Run this task next')")).ok, true)
      const setHeld = paused => panel(`window.cobrowse.agentTasks().then(tasks => window.cobrowse.agentPauseTask(tasks.find(task => task.text === 'Hold this task').id, ${paused}))`)
      assert.equal(await setHeld(true), true)
      await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.text === 'Hold this task' && task.paused))
      releaseModel()
      await until(() => modelRequests.length === 2)
      assert.deepEqual(modelRequests, ['First task', 'Run this task next'])
      const held = (await panel('window.cobrowse.agentTasks()')).filter(task => !task.running)
      assert.deepEqual(held.map(({ text, paused }) => ({ text, paused })), [{ text: 'Hold this task', paused: true }])
      assert.equal(await setHeld(false), true)
      await until(() => modelRequests.length === 3)
      assert.equal(modelRequests[2], 'Hold this task')
    } finally {
      releaseModel()
    }
  })
  await check('pauses a running read through the runtime and resumes with a fresh observation instruction', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    await panel("void window.cobrowse.agentSend('Wait on the current page'); true")
    await until(() => panel("window.cobrowse.agentEvents().then(events => events.some(event => event.kind === 'tool' && event.tool === 'wait' && event.status === 'running'))"))
    await until(() => panel("Boolean(document.querySelector('.composer [data-stop-current]')?.checkVisibility())"))
    await panel("document.querySelector('.composer [data-stop-current]').click(); true")
    await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.paused && task.text === 'Wait on the current page'))
    await until(() => panel("window.cobrowse.agentEvents().then(events => events.filter(event => event.kind === 'session').at(-1)?.status === 'idle')"))
    assert.equal(modelRequests.filter(prompt => prompt === 'Wait on the current page').length, 1)
    assert.match(await B.read('snapshot', { tabId: tabA }), /Fixture \/a/)
    await panel("document.querySelector('.agent-task-list button').click(); true")
    await until(() => modelRequests.some(prompt => prompt.includes('Wait on the current page') && prompt.includes('先重新观察')))
  })
  await check('keeps emergency discussion separate from the Continue Tasks button and restores the original queue', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    const before = modelRequests.length
    await panel("void window.cobrowse.agentSend('Wait on the current page'); true")
    await until(() => modelRequests.length > before)
    assert.equal((await panel("window.cobrowse.agentSend('Continue unchanged queued task')")).ok, true)
    await panel('window.cobrowse.emergencyTakeover(); true')
    await until(() => panel('window.cobrowse.emergencyState().then(state => state.paused)'))
    await until(() => panel("Boolean(document.querySelector('.composer select'))"))
    await panel(`(() => {
      const composer = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(composer, 'Only read the page without changing anything');
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    await panel("document.querySelector('.composer textarea').closest('.composer').querySelector('.send-btn').click(); true")
    await until(() => panel("document.querySelector('.composer [role=status]')?.textContent === 'Confirmed: read only'"))
    assert.equal(await panel('window.cobrowse.emergencyState().then(state => state.paused)'), true)
    assert.equal(modelRequests.includes('Continue unchanged queued task'), false)
    assert.equal((await A.call('list_tabs')).isError, true)
    await panel("document.querySelector('.collaboration-bar span button').click(); true")
    await until(() => modelRequests.includes('Continue unchanged queued task'))
    assert.ok(modelRequests.slice(before).some(prompt => prompt.includes('Read the current page only') && prompt.includes('重新观察')))
    assert.equal(await panel('window.cobrowse.emergencyState().then(state => state.paused)'), false)
  })
  await check('emergency stop holds and restores a running background task', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    const started = await panel("window.cobrowse.agentParallelStart('Wait on the background page', 'fixture-bg')")
    assert.equal(started.ok, true, JSON.stringify(started))
    await until(() => modelRequests.includes('Wait on the background page'))
    await panel('window.cobrowse.emergencyTakeover(); true')
    await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.paused && task.backgroundSessionId === 'fixture-bg'))
    await until(async () => (await panel('window.cobrowse.agentParallelRunning()')).length === 0)
    assert.equal((await panel("window.cobrowse.agentSend('Message while stopped')")).ok, false)
    await panel("document.querySelector('.collaboration-bar span button').click(); true")
    await until(() => modelRequests.some(prompt => prompt.includes('Wait on the background page') && prompt.includes('先重新观察')))
  })
  await check('opens and confirms a completed background task report from its saved conversation', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    const original = (await panel('window.cobrowse.agentSessions()')).find(session => session.current).id
    const started = await panel("window.cobrowse.agentParallelStart('Read a page in the background', 'fixture-background-report')")
    assert.equal(started.ok, true, JSON.stringify(started))
    await until(async () => (await panel('window.cobrowse.agentSessions()')).some(session => session.id === started.sessionId))
    await until(async () => (await panel(`window.cobrowse.agentSwitchSession(${JSON.stringify(started.sessionId)})`)).ok)
    try {
      const report = await until(() => panel("window.cobrowse.agentEvents().then(events => events.find(event => event.kind === 'task-report' && event.state === 'proposed'))"))
      assert.equal(report.observations, 1)
      assert.deepEqual(report.checks, [])
      assert.equal(await panel(`window.cobrowse.agentConfirmReport(${JSON.stringify(report.partID)})`), true)
    } finally {
      assert.equal((await panel(`window.cobrowse.agentSwitchSession(${JSON.stringify(original)})`)).ok, true)
    }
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
      await panel('window.cobrowse.emergencyTakeover(); true')
      await until(async () => (await panel('window.cobrowse.agentTasks()')).some(task => task.text === submitTask && task.paused))
      const stoppedReport = await until(() => panel(`window.cobrowse.agentEvents().then(events => events.findLast(event => event.kind === 'task-report' && event.state === 'stopped' && event.checks.some(check => check.tool === 'click' && check.tabId === ${submitTab})))`))
      assert.ok(stoppedReport.checks.some(check => check.tool === 'click' && check.result === 'unverified'))
      assert.match(await command('eval', url, 'document.querySelector("output").textContent'), /Delivery submissions: 1/)
      await panel(`window.cobrowse.tabAction({type:'switchTab',tabId:${otherTab}})`)
      await panel("document.querySelector('.collaboration-bar span button').click(); true")
      await until(() => resumedRead !== undefined)
      assert.match(resumedRead, /Delivery submissions: 1/)
      assert.equal(submitCount, 1)
      await until(() => panel(`window.cobrowse.agentEvents().then(events => events.some(event => event.partID === ${JSON.stringify(stoppedReport.partID)} && event.state === 'proposed'))`))
      const reportId = JSON.stringify(stoppedReport.partID)
      await until(() => panel(`(() => { const card = [...document.querySelectorAll('.agent-task-report')].find(element => element.dataset.reportId === ${reportId});
        const button = card?.querySelector('[data-action="confirm-task-done"]'); button?.click(); return Boolean(button); })()`))
      const confirmed = await until(() => panel(`window.cobrowse.agentEvents().then(events => events.find(event => event.partID === ${JSON.stringify(stoppedReport.partID)} && event.state === 'confirmed'))`))
      assert.ok(confirmed.checks.some(check => check.tool === 'click' && check.result === 'unverified'))
      assert.ok(confirmed.pendingSubmissionId, 'Confirming task completion cleared the submission guard')
      await until(() => panel(`(() => { const card = [...document.querySelectorAll('.agent-task-report')].find(element => element.dataset.reportId === ${reportId});
        const button = card?.querySelector('[data-action="verify-submission"]'); button?.click(); return Boolean(button); })()`))
      await until(() => panel(`window.cobrowse.agentEvents().then(events => events.some(event => event.partID === ${reportId} && event.submissionReviewed && !event.pendingSubmissionId))`))
      assert.equal(submitCount, 1)
    } catch (error) {
      const activity = await panel("window.cobrowse.agentEvents().then(events => events.filter(event => event.kind === 'tool').slice(-5))")
      throw new Error(`${error.message}\nSubmissions: ${submitCount}\nRecent tools: ${JSON.stringify(activity)}`)
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${submitTab}})`)
      await panel('window.cobrowse.agentNewSession()')
    }
  })
  await check('requests one manual step in the panel and resumes after a real pointer event', async () => {
    await until(async () => (await panel('window.cobrowse.agentTasks()')).length === 0)
    const url = `${base}/manual-handoff`
    const tabId = JSON.parse(await A.read('new_tab', { url })).tabId
    try {
      await A.read('switch_tab', { tabId })
      await until(() => command('eval', url, 'Boolean(document.querySelector("#human"))'))
      const prepareManualRecord = () => command('eval', url, "document.querySelector('h1').dataset.recordId = 'original'; document.querySelector('#human').addEventListener('click', e => { if(e.isTrusted) document.querySelector('#result').textContent = 'Manual step completed' }); true")
      await prepareManualRecord()
      await panel(`void window.cobrowse.agentSend(${JSON.stringify(handoffTask)}); true`)
      const pending = await until(async () => (await panel('window.cobrowse.agentTasks()')).find(task => task.text === handoffTask && task.paused))
      assert.deepEqual(pending.handoff, { tabId, completed: 'Located the marker', step: 'Click the pinned field once', uncertain: 'None' })
      assert.match(await panel("document.querySelector('.agent-task-list__handoff')?.textContent"), /Click the pinned field once/)
      await A.read('switch_tab', { tabId: tabA })
      await panel("document.querySelector('.agent-task-list__handoff button').click(); true")
      await until(async () => JSON.parse(await A.read('list_tabs')).find(t => t.active)?.id === tabId)
      await command('eval', url, "document.querySelector('h1').dataset.recordId = 'second'; true")
      assert.equal(await panel(`window.cobrowse.agentPauseTask(${JSON.stringify(pending.id)}, false)`), false)
      assert.equal(await panel(`window.cobrowse.agentTasks().then(tasks => tasks.find(task => task.id === ${JSON.stringify(pending.id)})?.handoffBlocked)`), 'changed')
      await panel(`window.cobrowse.tabAction({type:'navigate',tabId:${tabId},url:${JSON.stringify(`${base}/another-record`)}})`)
      await until(() => command('page-visible', `${base}/another-record`))
      assert.equal(await panel(`window.cobrowse.agentPauseTask(${JSON.stringify(pending.id)}, false)`), false)
      await until(() => panel("Boolean(document.querySelector('.agent-task-list__handoff [role=status]')?.textContent)"))
      await panel(`window.cobrowse.tabAction({type:'navigate',tabId:${tabId},url:${JSON.stringify(url)}})`)
      await until(() => command('page-visible', url))
      await prepareManualRecord()
      await command('pointer', url)
      await until(() => command('eval', url, 'document.querySelector("#result").textContent === "Manual step completed"'))
      await panel("document.querySelector('[data-handoff-revise]').click(); true")
      const revised = await panel(`window.cobrowse.agentSend('Only read the manual result', { revisionTask: { id: ${JSON.stringify(pending.id)} } })`)
      assert.equal(revised.reply, 'Confirmed: verify the manual step without writing')
      const waiting = (await panel('window.cobrowse.agentTasks()')).find(task => task.id === pending.id)
      assert.equal(waiting.revisionStatus, 'ready')
      assert.equal(waiting.paused, true)
      await panel("document.querySelector('.agent-task-list__handoff button:last-child').click(); true")
      await until(() => handoffRead !== undefined)
      assert.match(handoffRead, /Manual step completed/)
      assert.notEqual(await command('eval', url, 'document.body.dataset.clicked'), 'yes')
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
      await panel(`window.cobrowse.tabAction({type:'switchTab',tabId:${tabId}})`)
      await until(() => command('page-visible', url))
      await command('focus-browser-window')
      await command('focus-page', url)
      await A.read('snapshot', { tabId })
      const click = JSON.parse(await A.read('click', { target: '#human' }))
      assert.equal(click.clicked, true)
      assert.equal(click.mode, 'process-input')
      assert.equal((await pageState())?.paused, false)
      await command('pointer', url)
      assert.equal((await pageState())?.paused, false)
      const next = await A.call('click', { target: '#action' })
      assert.equal(next.isError, undefined, text(next))
      await command('eval', url, "document.querySelector('#human').addEventListener('dblclick', () => document.body.dataset.doubleClicked = 'yes'); true")
      const whileHumanIsActive = await A.call('dblclick', { target: '#human' })
      assert.equal(whileHumanIsActive.isError, true, text(whileHumanIsActive))
      assert.equal(await command('eval', url, 'document.body.dataset.doubleClicked'), undefined)
      await sleep(2050)
      assert.equal(JSON.parse(await A.read('dblclick', { target: '#human' })).doubleClicked, true)
      assert.equal(await command('eval', url, 'document.body.dataset.doubleClicked'), 'yes')
      assert.equal((await pageState())?.paused, false)

      await command('eval', url, "const source = document.createElement('div'); source.id = 'pending-drag'; source.hidden = true; document.body.append(source); true")
      const pendingDrag = A.call('drag', { from: '#pending-drag', to: '#human' })
      try {
        await until(async () => (await pageState())?.owner)
        await panel('window.cobrowse.emergencyTakeover(); true')
        const interrupted = await pendingDrag
        assert.equal(interrupted.isError, true)
        assert.match(text(interrupted), /中断|暂停|恢复|急停|取消/)
        assert.equal(await panel('window.cobrowse.emergencyState().then(state => state.paused)'), true)
      } finally {
        await pendingDrag.catch(() => undefined)
        await panel('window.cobrowse.resumeAi(); true')
        await until(() => panel('window.cobrowse.emergencyState().then(state => !state.paused)'))
      }
    } finally {
      await panel(`window.cobrowse.tabAction({type:'closeTab',tabId:${tabId}})`)
      await A.read('snapshot', { tabId: tabA })
    }
  })
  await check('trusted human pointer keeps AI reads and writes available', async () => {
    await command('pointer', `${base}/a`)
    assert.equal((await panel('window.cobrowse.collaborationGet()')).tabs.find(t => t.tabId === tabA)?.paused ?? false, false)
    assert.match(await A.read('snapshot'), /Fixture \/a/)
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
    await panel("document.querySelector('.tool-select').dispatchEvent(new MouseEvent('mousedown', {bubbles:true})); true")
    await until(() => panel(`Array.from(document.querySelector('.tool-select').options).some(option => option.value === ${JSON.stringify(tool.id)})`))
    await panel(`(() => { const select = document.querySelector('.tool-select'); select.value = ${JSON.stringify(tool.id)};
      select.dispatchEvent(new Event('change', {bubbles:true})); return true })()`)
    await until(() => panel("Boolean(document.querySelector('#external-browser-permission'))"))
    const opened = await panel(`window.cobrowse.agentsSessionOpen(${JSON.stringify(tool.id)},'local',${JSON.stringify(file)})`)
    assert.equal(opened.ok, true)
    const state = await panel('window.cobrowse.externalState()')
    assert.equal(state.toolId, tool.id); assert.equal(state.sessionId, 'local')
    const exportButton = '[data-panel-toggle="export-transcript"]:not([disabled])'
    const before = new Set(fs.readdirSync(dataDir))
    await until(() => panel(`Boolean(document.querySelector(${JSON.stringify(exportButton)}))`))
    await panel(`document.querySelector(${JSON.stringify(exportButton)}).click(); true`)
    const exported = await until(() => fs.readdirSync(dataDir).find(name => name.startsWith('duplex-transcript-') && !before.has(name)))
    assert.match(fs.readFileSync(path.join(dataDir, exported), 'utf8'), /Private local transcript/)
    await panel('window.cobrowse.agentsSessionClose()')
    assert.equal(await panel('window.cobrowse.externalState()'), null)
    await panel("document.querySelector('.mode-bar button')?.click(); true")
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
  await panel("window.cobrowse.browserPermissionSet('external', 'full')")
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
