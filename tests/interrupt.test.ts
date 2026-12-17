import { describe, expect, it } from 'vitest'
import {
  abortOperation,
  beginOperation,
  endOperation,
  interruptibleAwait,
  interruptibleSleep,
  runInOperation
} from '../src/main/interrupt'

describe('interruptibleAwait / interruptibleSleep (emergency stop)', () => {
  it('can stop one panel provider across bridge calls without stopping other work', () => {
    const calls = ['panel-codex:a', 'panel-codex:b', 'panel-agent:claude:c', 'builtin', undefined]
      .map(owner => beginOperation({ owner }))
    try {
      abortOperation({ matchesOwner: owner => owner.startsWith('panel-codex:') })
      expect(calls.map(call => call.signal.aborted)).toEqual([true, true, false, false, false])
    } finally { calls.forEach(endOperation) }
  })
  it('ordinary stop cancels only its owner and tab intervention only its writes', () => {
    const a = beginOperation({ owner: 'builtin', tabId: 1, mutates: true })
    const b = beginOperation({ owner: 'mcp', tabId: 1, mutates: true })
    const read = beginOperation({ owner: 'mcp', tabId: 1, mutates: false })
    const other = beginOperation({ owner: 'mcp', tabId: 2, mutates: true })
    abortOperation({ owner: 'builtin' })
    expect([a,b,read,other].map(c => c.signal.aborted)).toEqual([true,false,false,false])
    abortOperation({ tabId: 1, writesOnly: true })
    expect([a,b,read,other].map(c => c.signal.aborted)).toEqual([true,true,false,false])
    for (const c of [a,b,read,other]) endOperation(c)
  })
  it('resolves the fallback as soon as the operation aborts', async () => {
    const ac = beginOperation()
    const t0 = Date.now()
    const p = runInOperation(ac, async () => {
      const v = await interruptibleAwait(
        new Promise<boolean>((r) => setTimeout(() => r(true), 30_000)),
        false
      )
      return { v, ms: Date.now() - t0 }
    })
    setTimeout(() => abortOperation(), 80)
    const { v, ms } = await p
    endOperation(ac)
    expect(v).toBe(false)
    expect(ms).toBeLessThan(3000)
  })

  it('passes the value through when nothing aborts', async () => {
    const ac = beginOperation()
    const v = await runInOperation(ac, () => interruptibleAwait(Promise.resolve(42), -1))
    endOperation(ac)
    expect(v).toBe(42)
  })

  it('resolves immediately when the operation is already aborted', async () => {
    const ac = beginOperation()
    ac.abort()
    const v = await runInOperation(ac, () =>
      interruptibleAwait(new Promise<boolean>((r) => setTimeout(() => r(true), 5000)), false)
    )
    endOperation(ac)
    expect(v).toBe(false)
  })

  it('sleep ends early on abort', async () => {
    const ac = beginOperation()
    const t0 = Date.now()
    const p = runInOperation(ac, () => interruptibleSleep(30_000))
    setTimeout(() => abortOperation(), 60)
    await p
    endOperation(ac)
    expect(Date.now() - t0).toBeLessThan(3000)
  })
  it('can interrupt typing on one tab without cancelling reads or other actions', () => {
    const typing = beginOperation({ tabId: 1, mutates: true, tool: 'type' })
    const sibling = beginOperation({ tabId: 1, mutates: true, tool: 'click' })
    const otherTab = beginOperation({ tabId: 2, mutates: true, tool: 'type' })
    try {
      abortOperation({ tabId: 1, tool: 'type' })
      expect(typing.signal.aborted).toBe(true)
      expect(sibling.signal.aborted).toBe(false)
      expect(otherTab.signal.aborted).toBe(false)
    } finally {
      for (const operation of [typing, sibling, otherTab]) endOperation(operation)
    }
  })
})
