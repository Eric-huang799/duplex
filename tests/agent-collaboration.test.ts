import { describe, expect, it, vi } from 'vitest'
import { AgentRuntime, type AgentDeps } from '../src/main/agent/runtime'

const config = () => ({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', protocol: 'openai-chat' as const, authType: 'key' as const, providerName: 'test' })

describe('built-in task context', () => {
  it('hands off one step and requires a fresh read before the resumed task can write', async () => {
    const operations: string[] = []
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
        load: () => [], save: () => undefined, getTaskTabId: () => 7
      })

    await rt.send('Edit this record', { tabId: 1 })
    const [task] = rt.listTasks()
    expect(task).toMatchObject({
      paused: true,
      handoff: { tabId: 7, step: 'Drag the blue handle into place', completed: 'Found the editor', uncertain: 'No change expected' }
    })
    expect(operations).toEqual([])

    expect(rt.setTaskPaused(task.id, false)).toBe(true)
    await vi.waitFor(() => expect(round).toBe(4))
    expect(operations).toEqual(['snapshot:7', 'click:'])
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
    expect(rt.listTasks()).toEqual([{ id: task.id, text: 'Finish the open form', paused: true }])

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
    rt.injectAnnotation('annotation on tab 1', { summary: 'selection', url: 'https://fixture', annotationId: 'a', tool: 'point', elementCount: 1, tabId: 1 })
    expect(packet.messages.some(m => m.content === 'annotation on tab 1')).toBe(false)
    release(); await first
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
