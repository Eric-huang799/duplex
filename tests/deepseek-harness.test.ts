import { PassThrough } from 'node:stream'
import { zstdCompressSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { decodeHarnessLog, runHarnessTurn } from '../src/main/integrations/deepseek-harness'
import { externalBrowserPermissionProfile } from '../src/shared/codex-browser-permissions'

describe('DeepSeek Harness', () => {
  it('mirrors committed text across concatenated frames and retains a partially written frame', () => {
    const frame = (value: object) => zstdCompressSync(Buffer.from(JSON.stringify(value) + '\n'))
    const header = frame({ type: 'session', version: 4, id: 'session-1', cwd: process.cwd(), createdAt: 1 })
    const user = frame({ type: 'user/message', time: 2, data: { content: [{ type: 'text', text: 'Read the form' }] } })
    const assistant = frame({ type: 'assistant/message', time: 3, data: { message: { content: [
      { type: 'reasoning', text: 'Private' }, { type: 'text', text: 'The form is empty' }
    ] } } })
    const result = decodeHarnessLog(Buffer.concat([header, user, assistant.subarray(0, 9)]))
    expect(result.header).toMatchObject({ id: 'session-1', cwd: process.cwd() })
    expect(result.bytesRead).toBe(header.length + user.length)
    expect(result.messages).toEqual([{ role: 'user', text: 'Read the form', ts: 2 }])
    expect(decodeHarnessLog(assistant).messages).toEqual([{ role: 'assistant', text: 'The form is empty', ts: 3 }])
  })

  it('uses its own Duplex browser permission profile', () => {
    expect(externalBrowserPermissionProfile('deepseek-harness')).toBe('deepseek-harness')
  })

  it('resumes the exact ACP session, registers MCP, and never passes the prompt through the shell', async () => {
    const toAgent = new PassThrough()
    const fromAgent = new PassThrough()
    const requests: Array<Record<string, any>> = []
    const onOpen = vi.fn()
    const write = (value: object) => fromAgent.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
    toAgent.on('data', (data: Buffer) => {
      const request = JSON.parse(data.toString())
      requests.push(request)
      const result = request.method === 'initialize' ? { protocolVersion: 1, agentInfo: { name: 'deepseek-harness-acp' } }
        : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {}
      write({ id: request.id, result })
    })
    const server = { name: 'duplex', command: 'node.exe', args: ['bridge.cjs'], env: [] }
    const message = 'Example "quoted" & text'
    await expect(runHarnessTurn({ stdin: toAgent, stdout: fromAgent }, {
      cwd: 'E:/test', sessionId: 'existing', message, server, onOpen
    })).resolves.toBe('existing')
    expect(onOpen).toHaveBeenCalledWith('existing')
    expect(requests.map(row => row.method)).toEqual(['initialize', 'session/resume', 'session/prompt', 'session/close'])
    expect(requests[1].params).toEqual({ cwd: 'E:/test', sessionId: 'existing', mcpServers: [server] })
    expect(requests[2].params.prompt).toEqual([{ type: 'text', text: message }])
  })
})
