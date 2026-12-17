import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentRuntime, type AgentDeps } from '../src/main/agent/runtime'
import { createSubmissionGuardStore, type AgentSession } from '../src/main/agent/store'
import { toResponsesInput } from '../src/main/agent/llm/openai-responses'
import type { ToolExecutor } from '../src/main/tool-handlers'

const config = () => ({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', protocol: 'openai-chat' as const, authType: 'key' as const, providerName: 'test' })

describe('built-in task context', () => {
  it.each(['select_option', 'upload', 'drag'])('does not retry %s after a lost response', async tool => {
    const calls: string[] = []
    let round = 0
    const rt = new AgentRuntime(async name => {
      calls.push(name)
      return { isError: true, content: [{ type: 'text', text: 'connection reset' }] }
    }, config, () => undefined, async () => ({
      text: '', toolCalls: ++round > 2 ? [] :
        [{ id: String(round), type: 'function', function: { name: tool, arguments: '{}' } }]
    }), { load: () => [], save: () => undefined })
    await rt.send('Change record once', { tabId: 4 })
    expect(calls).toEqual([tool])
    expect(rt.events().find(e => e.kind === 'task-report')?.checks).toContainEqual(
      { tool, tabId: 4, result: 'submission-unverified' })
  })

  it('stops a loop of identical stale references instead of spending the step budget', async () => {
    let calls = 0, rounds = 0
    const rt = new AgentRuntime(async () => {
      calls++
      return { isError: true, content: [{ type: 'text', text: '元素已被改动，请重新 snapshot。' }] }
    }, config, () => undefined, async () => ({
      text: '', toolCalls: ++rounds > 8 ? [] :
        [{ id: String(rounds), type: 'function', function: { name: 'snapshot', arguments: '{"target":"e1"}' } }]
    }), { load: () => [], save: () => undefined })
    await rt.send('Find the item', { tabId: 4 })
    expect(calls).toBe(3)
    expect(rounds).toBe(3)
    expect(rt.events().some(e => e.kind === 'session' && e.status === 'error')).toBe(true)
  })
  it.each([true, false])('sends screenshot pixels once and leaves history text-only when image input is %s', async enabled => {
    const requests: unknown[][] = []
    const execute = vi.fn<ToolExecutor>(async () => ({ content: [
      { type: 'image' as const, mimeType: 'image/png', data: 'cGl4ZWxz' },
      { type: 'text' as const, text: '{"captureId":"frame","imageWidth":800}' }
    ] }))
    let saved: AgentSession[] = []
    const calls = ['screenshot', 'snapshot']
    const rt = new AgentRuntime(execute, () => ({ ...config(), protocol: 'openai-responses', imageInput: enabled }), () => undefined, async ({ messages }) => {
      requests.push(toResponsesInput(messages))
      const name = calls.shift()
      return { text: name ? '' : 'done', toolCalls: name ? [{ id: name, type: 'function', function: { name, arguments: '{}' } }] : [] }
    }, { load: () => [], save: sessions => { saved = structuredClone(sessions) } })
    await rt.send('Look at the canvas')
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests[1]).includes('data:image/png;base64,cGl4ZWxz')).toBe(enabled)
    expect(JSON.stringify(requests[1])).toContain('captureId')
    expect(JSON.stringify(requests[2])).not.toContain('cGl4ZWxz')
    expect(JSON.stringify(saved)).not.toContain('cGl4ZWxz')
    expect(execute.mock.calls[0]?.[3]).toEqual(enabled ? { strictTab: true, forwardScreenshotPixels: true } : undefined)
  })

  it('keeps verified field evidence separate from an unverified submit and requires user confirmation', async () => {
    const call = (name: string, args: Record<string, unknown>) => ({ id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } })
    const rounds = [
      [call('type', { target: '#private', text: 'sensitive test value', submit: true, tabId: 7 })],
      [call('read_value', { target: '#private', expected: 'sensitive test value', tabId: 7 })],
      []
    ]
    let saved: AgentSession[] = []
    const rt = new AgentRuntime(async name => ({ content: [{ type: 'text', text: JSON.stringify(name === 'type'
      ? { filled: true, readBackVerified: true, submitted: true }
      : { matchedExpected: true }) }] }), config, () => undefined,
      async () => { const toolCalls = rounds.shift() ?? []; return { text: toolCalls.length ? '' : 'I think the task is complete', toolCalls } },
      { load: () => [], save: sessions => { saved = structuredClone(sessions) } })
    await rt.send('Update the record', { tabId: 7 })
    const report = () => rt.events().find(event => event.kind === 'task-report')
    expect(report()).toMatchObject({
      state: 'proposed',
      tabs: [7],
      checks: [
        { tool: 'type', tabId: 7, result: 'field-verified' },
        { tool: 'type', tabId: 7, result: 'submission-unverified' },
        { tool: 'read_value', tabId: 7, result: 'field-verified' }
      ]
    })
    expect(JSON.stringify(report())).not.toMatch(/sensitive test value|#private|I think/)
    expect(rt.confirmReport(String(report()?.partID))).toBe(true)
    expect(report()?.state).toBe('confirmed')
    expect(rt.confirmReport(String(report()?.partID))).toBe(false)
    const restored = new AgentRuntime(async () => ({ content: [] }), config, () => undefined,
      undefined, { load: () => saved, save: () => undefined })
    expect(restored.events().find(event => event.kind === 'task-report')).toMatchObject({ state: 'confirmed', tabs: [7] })
  })

  it('keeps an interrupted action in the report across resume without claiming that a later page read verified it', async () => {
    let started!: () => void
    let finish!: (result: { content: [] }) => void
    const dispatched = new Promise<void>(resolve => { started = resolve })
    const call = (name: string) => ({ id: name, type: 'function' as const, function: { name, arguments: '{}' } })
    const rounds = [[call('click')], [call('snapshot')], [call('click')], []]
    let clickCount = 0
    const rt = new AgentRuntime(async name => name === 'click' && ++clickCount === 1 ? new Promise(resolve => { finish = resolve; started() }) : { content: [{ type: 'text', text: 'Page loaded' }] },
      config, () => undefined, async () => { const toolCalls = rounds.shift() ?? []; return { text: toolCalls.length ? '' : 'done', toolCalls } },
      { load: () => [], save: () => undefined })
    const run = rt.send('Submit the record', { tabId: 3 })
    await dispatched
    rt.abortForEmergency()
    await run
    const reports = () => rt.events().filter(event => event.kind === 'task-report')
    expect(reports()).toEqual([expect.objectContaining({ state: 'stopped', checks: [{ tool: 'click', tabId: 3, result: 'unverified' }] })])
    finish({ content: [] })
    rt.continueAfterEmergency()
    await vi.waitFor(() => expect(reports()).toEqual([expect.objectContaining({ state: 'proposed', checks: [{ tool: 'click', tabId: 3, result: 'unverified' }], observations: 1 })]))
    expect(clickCount).toBe(1)
  })

  it('allows reopening the record after a submission timeout but blocks a second submission', async () => {
    const operations: string[] = []
    const call = (name: string, args = {}) => ({
      id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(args) }
    })
    const rounds = [
      [call('type', { target: '#note', text: 'updated', submit: true })],
      [call('navigate', { url: 'https://example.test/record' })],
      [call('read_value', { target: '#note', expected: 'updated' })],
      [call('type', { target: '#note', text: 'updated', submit: true })],
      []
    ]
    const rt = new AgentRuntime(async name => {
      operations.push(name)
      return name === 'type' ? { isError: true, content: [{ type: 'text', text: 'Request timed out' }] }
        : { content: [{ type: 'text', text: name === 'read_value' ? '{"matchedExpected":true}' : '{}' }] }
    }, config, () => undefined, async () => {
      const toolCalls = rounds.shift() ?? []
      return { text: toolCalls.length ? '' : 'Check complete', toolCalls }
    }, { load: () => [], save: () => undefined })
    await rt.send('Save this record', { tabId: 4 })
    expect(operations).toEqual(['type', 'navigate', 'read_value'])
    expect(rt.events().find(event => event.kind === 'task-report')?.checks).toEqual(expect.arrayContaining([
      { tool: 'type', tabId: 4, result: 'submission-unverified' },
      { tool: 'read_value', tabId: 4, result: 'field-verified' }
    ]))
  })

  it.each(['aborted', 'timed out', 'returned a receipt'])('prevents restart from repeating a submission that %s', async outcome => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-submit-'))
    const submissionGuards = createSubmissionGuardStore(() => directory)
    const session: AgentSession = { id: 'restarting', title: 'Orders', createdAt: 0, updatedAt: 1, messages: [], uiEvents: [] }
    const deps = { load: () => [structuredClone(session)], save: () => undefined, submissionGuards }
    const invoke = (name: string, args: object) => ({ id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } })
    const submit = invoke('type', { target: '#note', text: 'private note', submit: true })
    let release!: () => void
    const dispatched = new Promise<void>(resolve => { release = resolve })
    let guardedBeforeDispatch = false
    const firstRounds = [[submit], []]
    const before = new AgentRuntime(async () => {
      guardedBeforeDispatch = Boolean(submissionGuards.get(session.id))
      release()
      if (outcome === 'aborted') return new Promise(() => {})
      if (outcome === 'timed out') return { isError: true, content: [{ type: 'text', text: 'Request timed out' }] }
      return { content: [{ type: 'text', text: '{"filled":true,"readBackVerified":true,"submitted":true}' }] }
    }, config, () => undefined, async () => ({ text: 'Check the order', toolCalls: firstRounds.shift() ?? [] }), deps)
    const running = before.send('Submit the order')
    await dispatched
    if (outcome === 'aborted') before.abort()
    await running

    const operations: string[] = []
    const rounds = [[invoke('snapshot', {})], [submit], []]
    const interrupted: AgentSession = {
      ...session,
      messages: [{ role: 'assistant', content: '', tool_calls: [submit] }],
      uiEvents: [
        { kind: 'task-report', partID: 'report-earlier', state: 'stopped', pendingSubmissionId: submissionGuards.get(session.id) },
        { kind: 'task-report', partID: 'report-unrelated', state: 'incomplete', pendingSubmissionId: 'unrelated' }
      ]
    }
    let historyHasReceipt = false
    try {
      const after = new AgentRuntime(async name => { operations.push(name); return { content: [] } }, config, () => undefined, async ({ messages }) => {
        if (rounds.length === 3) historyHasReceipt = messages.some(message => message.role === 'tool' && message.tool_call_id === submit.id)
        return { text: 'Check the record', toolCalls: rounds.shift() ?? [] }
      }, { ...deps, load: () => [interrupted], submissionGuards: createSubmissionGuardStore(() => directory) })
      await after.send('Continue the order')
      expect(guardedBeforeDispatch).toBe(true)
      expect(historyHasReceipt).toBe(true)
      expect(operations).toEqual(['snapshot'])
      const [marker] = fs.readdirSync(directory)
      expect(marker).toMatch(/^[a-f0-9]{64}$/)
      const contents = fs.readFileSync(path.join(directory, marker), 'utf8').trim()
      expect(contents).toMatch(/^[a-f0-9-]{36}$/)
      const report = after.events().find(event => event.kind === 'task-report' && event.state === 'proposed')
      expect(report).toMatchObject({ pendingSubmissionId: contents })
      expect(after.confirmReport(String(report?.partID))).toBe(true)
      expect(submissionGuards.get(session.id)).toBe(contents)
      expect(after.verifySubmission(String(report?.partID), 'unrelated')).toBe(false)
      expect(after.verifySubmission(String(report?.partID), contents)).toBe(true)
      expect(submissionGuards.get(session.id)).toBeUndefined()
      expect(after.events().find(event => event.partID === 'report-earlier')).toMatchObject({ submissionReviewed: true })
      expect(after.events().find(event => event.partID === 'report-unrelated')?.pendingSubmissionId).toBe('unrelated')
      submissionGuards.set(session.id)
      expect(after.verifySubmission(String(report?.partID), contents)).toBe(false)
      expect(submissionGuards.get(session.id)).toBeDefined()
      expect(operations).toEqual(['snapshot'])
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('continues an unchanged queued task while an edited task waits for clarification', async () => {
    const prompts: string[] = []
    let ready!: () => void
    const started = new Promise<void>(resolve => { ready = resolve })
    const rt = new AgentRuntime(async () => ({ content: [] }), config, () => undefined, async ({ messages, signal }) => {
      const prompt = String(messages.at(-1)?.content)
      prompts.push(prompt)
      if (prompts.length === 1) {
        ready()
        await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }))
      }
      if (prompt === 'Change it') return { text: JSON.stringify({ confirmed: false, reply: 'What should change?' }), toolCalls: [] }
      if (prompt === 'Only inspect the page') return { text: JSON.stringify({ confirmed: true, requirements: 'Inspect only', readOnly: true, reply: 'Confirmed' }), toolCalls: [] }
      return { text: 'done', toolCalls: [] }
    }, { load: () => [], save: () => undefined })
    const running = rt.send('first')
    await started
    await rt.send('unchanged')
    rt.abortForEmergency()
    await running
    const id = rt.listTasks()[0].id
    expect(await rt.discussEmergencyChange(id, 'Change it')).toMatchObject({ ok: true, reply: 'What should change?' })
    rt.continueAfterEmergency()
    await vi.waitFor(() => expect(prompts).toEqual(['first', 'Change it', 'unchanged']))
    expect(rt.listTasks()).toEqual([expect.objectContaining({ id, paused: true, revisionStatus: 'needs-detail' })])
    expect(await rt.discussEmergencyChange(id, 'Only inspect the page')).toMatchObject({ ok: true, reply: 'Confirmed' })
    rt.continueAfterEmergency()
    await vi.waitFor(() => expect(prompts.at(-1)).toContain('Inspect only'))
  })

  it('confirms a stopped task change without tools and enforces the revised read-only scope', async () => {
    const operations: string[] = []
    let ready!: () => void
    const started = new Promise<void>(resolve => { ready = resolve })
    let turns = 0
    const chat: ConstructorParameters<typeof AgentRuntime>[3] = async ({ messages, tools, signal }) => {
      const turn = ++turns
      if (turn === 1) {
        ready()
        await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }))
      }
      if (turn === 2) {
        expect(tools ?? []).toEqual([])
        return { text: JSON.stringify({ confirmed: true, requirements: '只读检查', readOnly: true, reply: '我会只读检查。' }), toolCalls: [] }
      }
      if (turn === 3) {
        expect(messages.at(-1)?.content).toContain('只读检查')
        return { text: '', toolCalls: ['click', 'get_console', 'snapshot'].map(name => ({
          id: name, type: 'function', function: { name, arguments: name === 'get_console' ? '{"clear":true}' : '{}' }
        })) }
      }
      return { text: 'done', toolCalls: [] }
    }
    const rt = new AgentRuntime(async name => { operations.push(name); return { content: [] } }, config,
      () => undefined, chat, { load: () => [], save: () => undefined })
    const running = rt.send('检查和修改表格', { tabId: 1 })
    await started
    rt.abortForEmergency()
    await running

    expect(await rt.discussEmergencyChange(rt.listTasks()[0].id, '只读，不要修改')).toMatchObject({ ok: true, reply: '我会只读检查。' })
    expect(operations).toEqual([])
    expect(turns).toBe(2)
    rt.continueAfterEmergency()
    await vi.waitFor(() => expect(turns).toBe(4))
    expect(operations).toEqual(['snapshot'])
  })

  it('keeps the interrupted task and the original queue until explicitly continued', async () => {
    const prompts: string[] = []
    let started!: () => void
    const firstTurn = new Promise<void>(resolve => { started = resolve })
    const rt = new AgentRuntime(async () => ({ content: [] }), config, () => undefined, async ({ messages, signal }) => {
      prompts.push(String(messages.at(-1)?.content))
      if (prompts.length === 1) {
        started()
        await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }))
      }
      return { text: 'done', toolCalls: [] }
    }, { load: () => [], save: () => undefined })

    const running = rt.send('first task', { tabId: 4 })
    await firstTurn
    await rt.send('queued task', { tabId: 5 })
    rt.abortForEmergency()
    rt.abortForEmergency()
    await running

    expect(rt.listTasks().map(task => task.text)).toEqual(['first task', 'queued task'])
    expect(await rt.send('ordinary chat must not start a task')).toMatchObject({ ok: false })
    expect(prompts).toEqual(['first task'])

    rt.continueAfterEmergency()
    rt.continueAfterEmergency()
    await vi.waitFor(() => expect(prompts).toHaveLength(3))
    expect(prompts[1]).toContain('请先重新观察页面')
    expect(prompts[1]).toContain('first task')
    expect(prompts[2]).toBe('queued task')
  })

  it('hands off one step and requires a fresh read before the resumed task can write', async () => {
    const operations: string[] = []
    let url: string | undefined = 'https://orders.test/one'
    const tool = (id: string, name: string, values: object = {}) => ({
      id, type: 'function', function: { name, arguments: JSON.stringify(values) }
    })
    const rounds = [
      [tool('handoff', 'request_human_step', { step: 'Drag the blue handle into place', completed: 'Found the editor', uncertain: 'No change expected' }), tool('pending', 'click')],
      [tool('early', 'click'), tool('observe', 'snapshot'), tool('later', 'click')],
      [tool('after-reply', 'click')],
      []
    ]
    let round = 0
    const rt = new AgentRuntime(async (name, args) => {
      operations.push(`${name}:${args.tabId ?? ''}`)
      return { content: [{ type: 'text', text: 'Page state' }] }
    }, config, () => undefined,
      (async () => ({ text: '', toolCalls: rounds[round++] ?? [] })) as never, {
        load: () => [], save: () => undefined, getTaskTabId: () => 7, getTabUrl: () => url,
        getTabRecordIdentity: async () => 'order-one'
      })

    await rt.send('Edit this record', { tabId: 1 })
    const [task] = rt.listTasks()
    expect(task).toMatchObject({
      paused: true,
      handoff: { tabId: 7, step: 'Drag the blue handle into place', completed: 'Found the editor', uncertain: 'No change expected' }
    })
    expect(operations).toEqual([])

    url = 'https://orders.test/two'
    expect(rt.setTaskPaused(task.id, false)).toBe(false)
    expect(rt.listTasks()[0]).toMatchObject({ paused: true, handoffBlocked: 'changed' })
    url = undefined
    expect(rt.setTaskPaused(task.id, false)).toBe(false)
    expect(rt.listTasks()[0]).toMatchObject({ paused: true, handoffBlocked: 'closed' })
    url = 'https://orders.test/one'
    expect(rt.setTaskPaused(task.id, false)).toBe(true)
    await vi.waitFor(() => expect(round).toBe(4))
    expect(operations).toEqual(['snapshot:7', 'click:7'])
  })

  it.each([false, true])('blocks a handoff write when the same URL lacks the original record identity (original identity known: %s)', async known => {
    let identity = known ? 'order-one' : undefined
    const operations: string[] = []
    const call = (name: string, args = {}) => ({
      id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(args) }
    })
    const rounds = [
      [call('request_human_step', { step: 'Adjust the order', completed: 'Opened the record', uncertain: '' })],
      [call('snapshot')], [call('click', { target: '#save' })], []
    ]
    const rt = new AgentRuntime(async name => { operations.push(name); return { content: [] } }, config, () => undefined,
      async () => ({ text: 'Check the order', toolCalls: rounds.shift() ?? [] }), {
        load: () => [], save: () => undefined, getTaskTabId: () => 7, getTabUrl: () => 'https://orders.test/detail',
        getTabRecordIdentity: async () => identity
      })
    await rt.send('Edit order one')
    const [task] = rt.listTasks()
    identity = 'order-two'
    if (known) {
      expect(await rt.setTaskPausedFromUi(task.id, false)).toBe(false)
      expect(rt.listTasks()).toEqual([expect.objectContaining({ paused: true, handoffBlocked: 'changed' })])
    }
    expect(rt.setTaskPaused(task.id, false)).toBe(true)
    if (known) {
      await vi.waitFor(() => expect(rt.listTasks()).toEqual([expect.objectContaining({ paused: true, handoffBlocked: 'changed' })]))
      expect(operations).toEqual([])
    } else {
      await vi.waitFor(() => expect(rounds).toHaveLength(0))
      expect(operations).toEqual(['snapshot'])
    }
  })

  it('checks the original business record again after a pending approval', async () => {
    let identity = 'order-one'
    const operations: string[] = []
    const call = (name: string, args = {}) => ({
      id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(args) }
    })
    const rounds = [
      [call('request_human_step', { step: 'Adjust the order', completed: 'Opened the record', uncertain: '' })],
      [call('snapshot')], [call('click', { target: '#save' })], []
    ]
    const rt = new AgentRuntime(async (name, _args, _signal, options) => {
      if (name === 'click') {
        identity = 'order-two'
        await options?.verifyRecord?.()
      }
      operations.push(name)
      return { content: [] }
    }, config, () => undefined, async () => ({ text: 'Check the order', toolCalls: rounds.shift() ?? [] }), {
      load: () => [], save: () => undefined, getTaskTabId: () => 7, getTabUrl: () => 'https://orders.test/detail',
      getTabRecordIdentity: async () => identity
    })
    await rt.send('Edit order one')
    expect(rt.setTaskPaused(rt.listTasks()[0].id, false)).toBe(true)
    await vi.waitFor(() => expect(rt.listTasks()).toEqual([expect.objectContaining({ paused: true, handoffBlocked: 'changed' })]))
    expect(operations).toEqual(['snapshot'])
  })

  it('accepts a new read-only requirement during manual handoff and waits for an explicit return', async () => {
    const execute = vi.fn<ToolExecutor>(async () => ({ content: [{ type: 'text', text: 'Observed' }] }))
    const call = (name: string, args = {}) => ({
      id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(args) }
    })
    const chat = vi.fn()
      .mockResolvedValueOnce({ text: '', toolCalls: [call('request_human_step', { completed: 'Located it', step: 'Click once', uncertain: 'None' })] })
      .mockResolvedValueOnce({ text: '{"confirmed":true,"requirements":"Read only","readOnly":true,"reply":"Confirmed"}', toolCalls: [] })
      .mockResolvedValueOnce({ text: '', toolCalls: [call('snapshot'), call('click')] })
      .mockResolvedValue({ text: 'Done', toolCalls: [] })
    const rt = new AgentRuntime(execute, config, () => undefined, chat,
      { load: () => [], save: () => undefined, getTaskTabId: () => 7 })
    await rt.send('Edit this record', { tabId: 7 })
    const [task] = rt.listTasks()
    expect(await rt.discussEmergencyChange(task.id, 'Read only')).toMatchObject({ ok: true, reply: 'Confirmed' })
    expect(rt.listTasks()[0]).toMatchObject({ paused: true, revisionStatus: 'ready' })
    rt.abortForEmergency()
    rt.continueAfterEmergency()
    expect(execute).not.toHaveBeenCalled()
    expect(rt.listTasks()[0]).toMatchObject({ paused: true, revisionStatus: 'ready' })
    expect(rt.setTaskPaused(task.id, false)).toBe(true)
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(4))
    expect(execute.mock.calls.map(([name]) => name)).toEqual(['snapshot'])
  })

  it('waits for the canceled tool to settle before starting a replacement instruction', async () => {
    let settleTool!: (result: { content: [] }) => void
    let ready!: () => void
    const started = new Promise<void>(r => { ready = r })
    let turns = 0
    const rt = new AgentRuntime(async () => new Promise(resolve => { settleTool = resolve; ready() }), config, () => undefined,
      (async () => ++turns === 1 ? { text: '', toolCalls: [{ id: 'a', type: 'function', function: { name: 'click', arguments: '{}' } }] } : { text: 'new instruction done', toolCalls: [] }) as never,
      { load: () => [], save: () => undefined, cancelTools: () => undefined })
    const first = rt.send('old instruction')
    await started
    const second = rt.send('replacement', { interrupt: true })
    await Promise.resolve(); await Promise.resolve()
    expect(rt.isRunning).toBe(true)
    expect(turns).toBe(1)
    settleTool({ content: [] })
    await Promise.all([first, second])
    expect(turns).toBe(2)
  })
  it('ordinary stop cancels the tools as well as the model', async () => {
    let cancel = 0
    let settleTool!: (result: { content: [] }) => void
    let started!: () => void
    const ready = new Promise<void>(r => { started = r })
    const rt = new AgentRuntime(async () => { started(); return new Promise(resolve => { settleTool = resolve }) }, config, () => undefined,
      (async () => ({ text: '', toolCalls: [{ id: 'a', type: 'function', function: { name: 'wait', arguments: '{}' } }] })) as never,
      { load: () => [], save: () => undefined, cancelTools: () => { cancel++; settleTool({ content: [] }) } } as AgentDeps)
    const running = rt.send('wait')
    await ready
    rt.abort()
    await running
    expect(cancel).toBe(1)
  })

  it('captures the tab when a message is queued rather than at later execution', async () => {
    let active = 1
    const targets: Array<number | undefined> = []
    const origins: Array<boolean | undefined> = []
    let release!: () => void
    const wait = new Promise<void>(r => { release = r })
    let calls = 0
    let secondStarted!: () => void
    const second = new Promise<void>(r => { secondStarted = r })
    const rt = new AgentRuntime(async () => ({ content: [] }), config, () => undefined,
      (async () => { if (++calls === 1) await wait; else secondStarted(); return { text: 'done', toolCalls: [] } }) as never,
      { load: () => [], save: () => undefined, getActiveTabId: () => active, onRunStart: (id?: number, opts?: { fromQueue?: boolean }) => { targets.push(id); origins.push(opts?.fromQueue) } } as AgentDeps)
    const first = rt.send('one')
    active = 2
    await rt.send('two')
    active = 3
    release()
    await first; await second
    expect(targets).toEqual([1, 2])
    expect(origins).toEqual([undefined, true])
  })

  it('drops a pending automatic send when the conversation changes', async () => {
    let release!: () => void
    const wait = new Promise<void>(r => { release = r })
    let calls = 0
    const rt = new AgentRuntime(async () => ({ content: [] }), config, () => undefined,
      (async () => { calls++; await wait; return { text: 'done', toolCalls: [] } }) as never,
      { load: () => [], save: () => undefined })
    const first = rt.send('one')
    await rt.send('queued in old conversation')
    release(); await first
    expect(rt.newSession()).toEqual({ ok: true })
    await new Promise(r => setTimeout(r, 100))
    expect(calls).toBe(1)
  })

  it('holds a paused queued instruction while an unpaused instruction runs, then resumes only on request', async () => {
    let release!: () => void
    const firstRun = new Promise<void>(resolve => { release = resolve })
    const started: string[] = []
    const rt = new AgentRuntime(async () => ({ content: [] }), config, () => undefined,
      (async (request: { messages: Array<{ role: string; content: string }> }) => {
        started.push(request.messages.filter(message => message.role === 'user').at(-1)!.content)
        if (started.length === 1) await firstRun
        return { text: 'done', toolCalls: [] }
      }) as never,
      { load: () => [], save: () => undefined })

    const running = rt.send('running')
    await rt.send('hold me')
    await rt.send('keep going')
    const [paused, unpaused] = rt.listQueuedTasks()
    expect(rt.setQueuedTaskPaused(paused.id, true)).toBe(true)
    expect(rt.listQueuedTasks()).toEqual([{ ...paused, paused: true }, unpaused])
    release()
    await running
    await vi.waitFor(() => expect(started).toEqual(['running', 'keep going']))
    expect(rt.listQueuedTasks()).toEqual([{ ...paused, paused: true }])

    expect(rt.setQueuedTaskPaused(paused.id, false)).toBe(true)
    await vi.waitFor(() => expect(started).toEqual(['running', 'keep going', 'hold me']))
    expect(rt.listQueuedTasks()).toEqual([])
  })

  it('pauses a running task including its browser read and resumes it with a recheck instruction', async () => {
    let startedRead!: () => void
    const ready = new Promise<void>(resolve => { startedRead = resolve })
    let stopRead!: () => void
    const stopped = new Promise<void>(resolve => { stopRead = resolve })
    const requests: string[] = []
    const startTabs: Array<number | undefined> = []
    const events: Array<{ kind?: string; output?: string }> = []
    const rt = new AgentRuntime(async () => { startedRead(); await stopped; return { content: [] } }, config, event => events.push(event),
      (async (request: { messages: Array<{ role: string; content: string }> }) => {
        requests.push(request.messages.filter(message => message.role === 'user').at(-1)!.content)
        return requests.length === 1
          ? { text: '', toolCalls: [{ id: 'read1', type: 'function', function: { name: 'wait', arguments: '{}' } }] }
          : { text: 'done', toolCalls: [] }
      }) as never,
      { load: () => [], save: () => undefined, cancelTools: stopRead, getTaskTabId: () => 9,
        onRunStart: tabId => startTabs.push(tabId) })

    const running = rt.send('Finish the open form', { tabId: 1 })
    await ready
    const [task] = rt.listTasks()
    expect(task.running).toBe(true)
    await rt.send('Independently inspect the second form')
    expect(rt.setTaskPaused(task.id, true)).toBe(true)
    await running
    expect(events.some(event => event.kind === 'tool' && event.output?.includes('结果待确认'))).toBe(true)
    await vi.waitFor(() => expect(requests).toEqual(['Finish the open form', 'Independently inspect the second form']))
    expect(rt.listTasks()).toEqual([{ id: task.id, text: 'Finish the open form', paused: true, tabId: 9, lastTool: 'wait' }])

    expect(rt.setTaskPaused(task.id, false)).toBe(true)
    await vi.waitFor(() => expect(requests).toHaveLength(3))
    expect(requests[2]).toContain('Finish the open form')
    expect(requests[2]).toContain('先重新观察')
    expect(startTabs).toEqual([1, undefined, 9])
    expect(rt.listTasks()).toEqual([])
  })

  it('passes cancellation to a browser action that is still preparing to run', async () => {
    let ready!: () => void
    const preparing = new Promise<void>(resolve => { ready = resolve })
    let browserReady!: () => void
    const preparation = new Promise<void>(resolve => { browserReady = resolve })
    let dispatched = false
    const rt = new AgentRuntime(async (_name, _args, signal) => {
      ready()
      await preparation
      if (!signal?.aborted) dispatched = true
      return { content: [] }
    }, config, () => undefined,
    (async () => ({ text: '', toolCalls: [{ id: 'click', type: 'function', function: { name: 'click', arguments: '{}' } }] })) as never,
    { load: () => [], save: () => undefined })

    const running = rt.send('Save the form')
    await preparing
    expect(rt.setTaskPaused(rt.listTasks()[0].id, true)).toBe(true)
    browserReady()
    await running
    expect(dispatched).toBe(false)
  })

  it.each([false, true])('blocks a repeated click until the resumed task has observed the page (tool returned: %s)', async (toolReturned) => {
    let clicked!: () => void
    const firstClick = new Promise<void>(resolve => { clicked = resolve })
    let waitingForModel!: () => void
    const modelWaiting = new Promise<void>(resolve => { waitingForModel = resolve })
    const operations: string[] = []
    let modelTurn = 0
    const rt = new AgentRuntime(async (name, _args, signal) => {
      operations.push(name)
      if (operations.length === 1) {
        clicked()
        if (!toolReturned) await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }))
      }
      return { content: [] }
    }, config, () => undefined, (async ({ signal }: { signal: AbortSignal }) => {
      if (toolReturned && modelTurn === 1) {
        modelTurn++
        waitingForModel()
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
        return { text: 'interrupted', toolCalls: [] }
      }
      const tools = ['click', 'click', 'snapshot']
      const turn = modelTurn++
      const name = tools[toolReturned && turn > 1 ? turn - 1 : turn]
      return name ? { text: '', toolCalls: [{ id: `tool${modelTurn}`, type: 'function', function: { name, arguments: '{}' } }] }
        : { text: 'done', toolCalls: [] }
    }) as never, { load: () => [], save: () => undefined })

    const running = rt.send('Submit the record')
    await firstClick
    if (toolReturned) await modelWaiting
    const [task] = rt.listTasks()
    expect(rt.setTaskPaused(task.id, true)).toBe(true)
    await running
    expect(rt.setTaskPaused(task.id, false)).toBe(true)
    await vi.waitFor(() => expect(modelTurn).toBe(toolReturned ? 5 : 4))
    expect(operations).toEqual(['click', 'snapshot'])
  })

  it('observes the original tab after the interrupted submit has settled', async () => {
    let notifySubmit!: () => void
    const submitted = new Promise<void>(resolve => { notifySubmit = resolve })
    let releaseReceipt!: () => void
    const receipt = new Promise<void>(resolve => { releaseReceipt = resolve })
    const operations: string[] = []
    let boundTab = 1
    let submits = 0
    let turn = 0
    const calls = [
      ['click', { tabId: 7, target: '#submit' }],
      ['wait', { tabId: 2, text: 'unrelated page' }],
      ['snapshot', { tabId: 2 }],
      ['click', { tabId: 7, target: '#submit' }],
      ['snapshot', {}]
    ] as const
    const rt = new AgentRuntime(async (name, args) => {
      if (typeof args.tabId === 'number') boundTab = args.tabId
      operations.push(`${name}:${boundTab}`)
      if (name === 'click' && ++submits === 1) {
        notifySubmit()
        await receipt
      }
      return { content: [{ type: 'text', text: `Tab ${boundTab}: ${submits} submission` }] }
    }, config, () => undefined, (async () => {
      const call = calls[turn++]
      return call
        ? { text: '', toolCalls: [{ id: `step${turn}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }
        : { text: 'Verified the submission', toolCalls: [] }
    }) as never, { load: () => [], save: () => undefined, getTaskTabId: () => boundTab,
      onRunStart: tabId => { boundTab = tabId ?? 2 } })
    try {
      const running = rt.send('Submit the record once', { tabId: 1 })
      await submitted
      const [task] = rt.listTasks()
      expect(rt.setTaskPaused(task.id, true)).toBe(true)
      await running
      expect(rt.setTaskPaused(task.id, false)).toBe(true)
      await vi.waitFor(() => expect(turn).toBeGreaterThanOrEqual(calls.length))
      expect(operations).toEqual(['click:7'])
      releaseReceipt()
      await vi.waitFor(() => expect(rt.listTasks()).toEqual([]))
      expect(operations).toEqual(['click:7', 'snapshot:7'])
      expect(submits).toBe(1)
    } finally {
      releaseReceipt()
      rt.abort()
    }
  })

  it('adds an annotation at a turn boundary without mutating the in-flight model request', async () => {
    let release!: () => void
    const wait = new Promise<void>(r => { release = r })
    let packet!: { messages: Array<{ content: unknown }> }
    const rt = new AgentRuntime(async () => ({ content: [] }), config, () => undefined,
      (async (request: typeof packet) => { packet = request; await wait; return { text: 'done', toolCalls: [] } }) as never,
      { load: () => [], save: () => undefined })
    const first = rt.send('one')
    const firstPacket = packet
    rt.injectAnnotation('annotation on tab 1', { summary: 'selection', url: 'https://fixture', annotationId: 'a', tool: 'point', elementCount: 1, tabId: 1 })
    expect(packet.messages.some(m => m.content === 'annotation on tab 1')).toBe(false)
    release(); await first
    expect(firstPacket.messages.some(m => m.content === 'annotation on tab 1')).toBe(false)
    await rt.send('two')
    expect(packet.messages.some(m => m.content === 'annotation on tab 1')).toBe(true)
  })

  it.each([
    { action: 'new_tab', closedBeforeReceipt: false },
    { action: 'new_tab', closedBeforeReceipt: true },
    { action: 'close_tab', closedBeforeReceipt: false }
  ])('recovers from $action using its receipt (new tab closed: $closedBeforeReceipt)', async ({ action, closedBeforeReceipt }) => {
    let applied!: () => void
    const started = new Promise<void>(resolve => { applied = resolve })
    let settle!: () => void
    const receipt = new Promise<void>(resolve => { settle = resolve })
    const operations: string[] = []
    const verification = action === 'new_tab' ? 'snapshot' : 'list_tabs'
    let turn = 0
    const rt = new AgentRuntime(async (name, args) => {
      operations.push(`${name}:${args.tabId ?? ''}`)
      if (name === action) {
        applied()
        await receipt
        return {
          isError: closedBeforeReceipt,
          content: [{ type: 'text', text: action === 'new_tab' ? '{"tabId":9}' : 'closed tab 7' }]
        }
      }
      if (closedBeforeReceipt && name === 'snapshot' && args.tabId === 9) {
        return { isError: true, content: [{ type: 'text', text: 'Tab 9 was closed' }] }
      }
      return { content: [{ type: 'text', text: name === 'list_tabs' ? '[{"id":9}]' : 'Page' }] }
    }, config, () => undefined, (async () => {
      const name = [action, verification, 'click'][turn++]
      return name
        ? { text: '', toolCalls: [{ id: `step${turn}`, type: 'function', function: { name, arguments: name === 'click' ? '{"tabId":9}' : '{}' } }] }
        : { text: 'Done', toolCalls: [] }
    }) as never, { load: () => [], save: () => undefined })
    try {
      const running = rt.send('Change tabs and continue', { tabId: 7 })
      await started
      const [task] = rt.listTasks()
      expect(rt.setTaskPaused(task.id, true)).toBe(true)
      await running
      expect(rt.setTaskPaused(task.id, false)).toBe(true)
      await vi.waitFor(() => expect(turn).toBeGreaterThanOrEqual(2))
      settle()
      await vi.waitFor(() => expect(rt.listTasks()).toEqual([]))
      expect(operations).toEqual([
        `${action}:`, `${verification}:${action === 'new_tab' ? 9 : ''}`,
        ...(closedBeforeReceipt ? [] : ['click:9'])
      ])
    } finally {
      settle()
      rt.abort()
    }
  })
})
