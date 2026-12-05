import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { zstdDecompressSync } from 'node:zlib'
import type { TranscriptMessage, TranscriptSession } from './transcripts'

export const DEEPSEEK_HARNESS = 'deepseek-harness'
const LOG_FILE = 'session.v4.jsonl.zstd'
const MAX_LOG_CHUNK = 24 * 1024 * 1024

export function harnessSessionDir(): string {
  return path.resolve(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'sessions')
}

function desktopDirectory(): string | undefined {
  if (process.platform !== 'win32') return undefined
  return [process.env.LOCALAPPDATA, path.join(os.homedir(), 'AppData', 'Local')]
    .filter(Boolean).map(dir => path.join(dir!, 'Programs', 'DeepSeek Harness'))
    .find(dir => fs.existsSync(path.join(dir, 'DeepSeek Harness.exe')) &&
      fs.existsSync(path.join(dir, 'resources', 'app.asar')))
}

function desktopCli(dir: string): string {
  return path.join(dir, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
}

export function harnessLaunch(): { file: string; args: string[]; desktop: boolean } {
  // 显式覆盖：测试、非标准安装目录、便携版都可以用 DUPLEX_DSH_BIN。
  const override = process.env.DUPLEX_DSH_BIN
  if (override && fs.existsSync(override)) {
    return { file: override, args: ['--profile', 'acp'], desktop: false }
  }
  const desktop = desktopDirectory()
  if (desktop) {
    const cli = desktopCli(desktop)
    // 只有应用包内 CLI 真的存在时才把它当 desktop candidate，
    // 否则 availability 会误报 true，启动时只得到 spawn ENOENT。
    if (fs.existsSync(cli)) return {
      file: path.join(desktop, 'DeepSeek Harness.exe'), desktop: true,
      args: ['--expose-internals', cli, '--profile', 'acp']
    }
  }
  return process.platform === 'win32'
    ? { file: 'cmd.exe', args: ['/d', '/c', 'dsh', '--profile', 'acp'], desktop: false }
    : { file: 'dsh', args: ['--profile', 'acp'], desktop: false }
}

export function harnessBridge(bridgePath: string): HarnessMcpServer {
  const desktop = desktopDirectory()
  const bundledNode = desktop && path.join(desktop, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node'
  const fromPath = (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)
    .map(dir => path.join(dir, nodeName)).find(file => fs.existsSync(file))
  const node = bundledNode && fs.existsSync(bundledNode) ? bundledNode : fromPath
  return {
    name: 'duplex', command: node || process.execPath, args: [bridgePath],
    env: [
      { name: 'DUPLEX_PANEL_AGENT', value: DEEPSEEK_HARNESS },
      ...(!node ? [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] : []),
      ...(process.env.DUPLEX_DATA_DIR ? [{ name: 'DUPLEX_DATA_DIR', value: process.env.DUPLEX_DATA_DIR }] : [])
    ]
  }
}

interface HarnessHeader { id: string; cwd: string; createdAt: number }

// RFC 8878 §3.1. Find a complete frame before calling Node, which can report
// consumed bytes even when the final compressed frame is incomplete.
function compressedFrameEnd(input: Buffer, offset: number): number | undefined {
  if (input.length - offset < 5 || input.readUInt32LE(offset) !== 0xfd2fb528) return undefined
  const descriptor = input[offset + 4]
  const singleSegment = Boolean(descriptor & 0x20)
  const sizeBytes = [singleSegment ? 1 : 0, 2, 4, 8][descriptor >> 6]
  const dictionaryBytes = [0, 1, 2, 4][descriptor & 3]
  let end = offset + 5 + (singleSegment ? 0 : 1) + dictionaryBytes + sizeBytes
  while (end + 3 <= input.length) {
    const block = input.readUIntLE(end, 3)
    const kind = (block >> 1) & 3
    if (kind === 3) return undefined
    end += 3 + (kind === 1 ? 1 : block >> 3)
    if (block & 1) {
      if (descriptor & 4) end += 4
      return end <= input.length ? end : undefined
    }
  }
  return undefined
}

/** An incomplete tail is retried on the next poll. */
export function decodeHarnessLog(input: Buffer, frameLimit = Infinity): {
  header?: HarnessHeader; title?: string; bytesRead: number; messages: TranscriptMessage[]
} {
  let header: HarnessHeader | undefined
  let title: string | undefined
  let bytesRead = 0
  const messages: TranscriptMessage[] = []
  for (let frame = 0; bytesRead < input.length && frame < frameLimit; frame++) {
    const end = compressedFrameEnd(input, bytesRead)
    if (end == null) break
    let decoded: Buffer
    try {
      decoded = zstdDecompressSync(input.subarray(bytesRead, end), { maxOutputLength: 8 * 1024 * 1024 })
    } catch { break }
    bytesRead = end
    for (const line of decoded.toString('utf8').split('\n')) {
      if (!line) continue
      try {
        const event = JSON.parse(line)
        if (event.type === 'session' && event.version === 4 && event.origin !== 'subagent' &&
            typeof event.id === 'string' && typeof event.cwd === 'string' && path.isAbsolute(event.cwd) && Number.isFinite(event.createdAt)) {
          header = { id: event.id, cwd: event.cwd, createdAt: event.createdAt }
        }
        if (event.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title
        const role = event.type === 'user/message' ? 'user' : event.type === 'assistant/message' ? 'assistant' : undefined
        if (!role || !Number.isFinite(event.time)) continue
        const message = role === 'user' ? event.data : event.data?.message
        // Harness also encodes runtime context, skill catalogs and other
        // injected input as user/message. Display only actual conversation.
        if (message?.source?.kind !== (role === 'user' ? 'user' : 'model')) continue
        const blocks: unknown = message.content
        if (!Array.isArray(blocks)) continue
        const text = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string')
          .map(block => block.text as string).join('').trim()
        if (text) messages.push({ role, ts: event.time, text })
      } catch { /* malformed event */ }
    }
  }
  return { header, title, bytesRead, messages }
}

export function readHarnessLog(file: string, offset = 0, length = MAX_LOG_CHUNK, frameLimit?: number): ReturnType<typeof decodeHarnessLog> {
  const fd = fs.openSync(file, 'r')
  try {
    const bytes = Buffer.alloc(Math.max(0, Math.min(length, fs.fstatSync(fd).size - offset)))
    return decodeHarnessLog(bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, offset)), frameLimit)
  } finally { fs.closeSync(fd) }
}

export function listHarnessSessions(root: string, exactId?: string): TranscriptSession[] {
  try {
    const candidates = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())
      .flatMap(workspace => {
        const dir = path.join(root, workspace.name)
        try {
          return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())
            .filter(entry => !exactId || entry.name === exactId || entry.name === `session-${exactId}`)
            .flatMap(entry => {
              const file = path.join(dir, entry.name, LOG_FILE)
              const stat = fs.lstatSync(file, { throwIfNoEntry: false })
              return stat?.isFile() ? [{ file, updatedAt: stat.mtimeMs }] : []
            })
        } catch { return [] }
      })
    return candidates.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 80).flatMap(candidate => {
      try {
        const { header, title, messages } = readHarnessLog(candidate.file, 0, 192 * 1024, 30)
        if (!header || (exactId && header.id !== exactId)) return []
        return [{ ...candidate, id: header.id, title: (title || messages.find(m => m.role === 'user')?.text || header.id).slice(0, 90) }]
      } catch { return [] }
    })
  } catch { return [] }
}

interface HarnessMcpServer {
  name: string; command: string; args: string[]; env: Array<{ name: string; value: string }>
}

interface HarnessTurnOptions {
  cwd: string
  sessionId?: string
  message: string
  server: HarnessMcpServer
  onOpen: (id: string) => void
  authorize?: (title: string) => Promise<boolean>
}

export async function runHarnessTurn(io: { stdin: Writable; stdout: Readable }, opts: HarnessTurnOptions): Promise<string> {
  const lines = createInterface({ input: io.stdout })
  const pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>()
  const toolTitles = new Map<string, string>()
  let activeId = opts.sessionId
  let nextId = 0
  let closed = false
  const close = (): void => {
    closed = true
    for (const item of pending.values()) item.reject(new Error('DeepSeek Harness 连接已断开。'))
    pending.clear()
  }
  const send = (value: object): void => { if (!closed) io.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n') }
  io.stdin.on('error', close)
  lines.once('close', close)
  lines.on('line', (line) => {
    let frame
    try { frame = JSON.parse(line) } catch { return }
    if (frame?.jsonrpc !== '2.0') return
    if (frame.method === 'session/request_permission' && frame.id != null) {
      const title = toolTitles.get(frame.params?.toolCall?.toolCallId)
      const option = Array.isArray(frame.params?.options) && frame.params.options.find((item: { kind: string }) => item.kind === 'allow_once')
      const approval = frame.params?.sessionId === activeId && title && option && opts.authorize
        ? opts.authorize(title) : Promise.resolve(false)
      const answer = (allowed: boolean): void => send({ id: frame.id, result: { outcome: allowed
        ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } } })
      void approval.then(answer, () => answer(false))
    } else if (frame.method === 'session/update' && frame.params?.sessionId === activeId) {
      const update = frame.params.update
      if (typeof update?.toolCallId === 'string' && typeof update.title === 'string' && toolTitles.size < 500) {
        toolTitles.set(update.toolCallId, update.title.slice(0, 300))
      }
    } else if (typeof frame.method === 'string' && frame.id != null) {
      send({ id: frame.id, error: { code: -32601, message: 'Unsupported ACP request' } })
    } else if (typeof frame.id === 'number') {
      const request = pending.get(frame.id)
      if (!request) return
      pending.delete(frame.id)
      if (frame.error) request.reject(new Error(typeof frame.error.message === 'string' ? frame.error.message.slice(0, 400) : 'ACP 请求失败。'))
      else request.resolve(frame.result)
    }
  })
  const request = async <T>(method: string, params: object, timeout = 20_000): Promise<T> => {
    if (closed) throw new Error('DeepSeek Harness 连接已断开。')
    const id = ++nextId
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`DeepSeek Harness ${method} 超时。`)), timeout)
        pending.set(id, { resolve: result => resolve(result as T), reject })
        send({ id, method, params })
      })
    } finally { clearTimeout(timer); pending.delete(id) }
  }
  try {
    const hello = await request<{ protocolVersion?: number; agentInfo?: { name?: string } }>('initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'duplex', version: '1.0.0' }
    })
    if (hello?.protocolVersion !== 1 || hello.agentInfo?.name !== 'deepseek-harness-acp') {
      const got = typeof hello?.protocolVersion === 'number' ? String(hello.protocolVersion) : 'unknown'
      throw new Error(`未检测到受支持的 DeepSeek Harness ACP（协议 ${got}）。`)
    }
    const workspace = { cwd: opts.cwd, mcpServers: [opts.server] }
    if (opts.sessionId) await request('session/resume', { ...workspace, sessionId: opts.sessionId })
    else activeId = (await request<{ sessionId?: string }>('session/new', workspace))?.sessionId
    if (typeof activeId !== 'string' || !activeId) throw new Error('DeepSeek Harness 未返回会话 ID。')
    opts.onOpen(activeId)
    const result = await request<{ stopReason?: string }>('session/prompt', {
      sessionId: activeId, prompt: [{ type: 'text', text: opts.message }]
    }, 300_000)
    if (result?.stopReason !== 'end_turn') throw new Error(`DeepSeek Harness 回合结束：${result?.stopReason ?? 'unknown'}。`)
    return activeId
  } finally {
    if (activeId && !closed) await request('session/close', { sessionId: activeId }, 5000).catch(() => undefined)
    close()
    lines.close()
    io.stdin.end()
  }
}
