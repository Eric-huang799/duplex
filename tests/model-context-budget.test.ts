import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { AgentRuntime } from '../src/main/agent/runtime'
import type { ChatStreamOptions, ToolCall } from '../src/main/agent/llm/types'
import { buildHtmlSliceScript } from '../src/main/page-scripts'
import { buildOpenAiTools } from '../src/main/agent/tools-schema'

describe('model request budget', () => {
  it('keeps the tool catalog below its previous size without removing tools', () => {
    const tools = buildOpenAiTools()
    expect(tools).toHaveLength(46)
    expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThan(20_000)
  })

  it('slices HTML inside the renderer and paginates without splitting a code point', () => {
    const html = '<article>' + 'x'.repeat(990) + '🌍' + 'y'.repeat(40_000) + '</article>'
    const context = { document: { querySelector: () => ({ outerHTML: html }) } }
    const read = (offset: number, limit: number) => runInNewContext(buildHtmlSliceScript('article', offset, limit), context)
    const first = read(0, 1000)
    expect(first).toMatchObject({ html: html.slice(0, 999), total: html.length, nextOffset: 999 })
    const second = read(first.nextOffset, 50_000)
    expect(first.html + second.html).toBe(html)
    expect(second.nextOffset).toBeUndefined()
  })

  it('sends one full copy of identical reads while preserving call IDs, errors, and saved history', async () => {
    const repeated = '<main>' + '页面内容 '.repeat(1800) + '</main>'
    const calls: ChatStreamOptions['messages'][] = []
    let resultIndex = 0
    const tool = (id: string, name: string, args: object): ToolCall => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
    const steps = [
      tool('first', 'snapshot', { tabId: 7 }),
      tool('other-tab', 'snapshot', { tabId: 8 }),
      tool('error', 'snapshot', { tabId: 7 }),
      tool('latest', 'snapshot', { tabId: 7 })
    ]
    let saved: unknown
    const runtime = new AgentRuntime(async () => ({
      content: [{ type: 'text', text: repeated }], isError: ++resultIndex === 3
    }), () => ({ baseUrl: 'http://localhost', apiKey: '', model: 'test', providerName: 'test', authType: 'key', protocol: 'openai-chat' }), () => {},
    async opts => {
      calls.push(opts.messages.map(message => ({ ...message })))
      const next = steps.shift()
      return { text: next ? '' : '完成', toolCalls: next ? [next] : [] }
    }, { load: () => [], save: sessions => { saved = structuredClone(sessions) } })

    await runtime.send('查看两个网页')
    const final = calls.at(-1)!.filter(message => message.role === 'tool')
    expect(final.map(message => message.tool_call_id)).toEqual(['first', 'other-tab', 'error', 'latest'])
    expect(final[0].content).toContain('latest')
    expect(final[0].content!.length).toBeLessThan(160)
    expect(final.slice(1).every(message => message.content === repeated)).toBe(true)
    expect(Object.keys(final[3]).sort()).toEqual(['content', 'role', 'tool_call_id'])
    expect(JSON.stringify(saved)).toContain(repeated)
  })
})
