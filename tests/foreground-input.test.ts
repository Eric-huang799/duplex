import { describe, expect, it } from 'vitest'
import { ForegroundInputQueue, ForegroundObservation } from '../src/main/foreground-input'
import { abortOperation, beginOperation, endOperation } from '../src/main/interrupt'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

describe('foreground input', () => {
  it('lets AI tasks use the foreground in arrival order while other work continues', async () => {
    const foreground = new ForegroundInputQueue()
    const gate = deferred()
    const events: string[] = []
    const signal = new AbortController().signal
    const first = foreground.run(signal, async () => {
      events.push('first start')
      await gate.promise
      events.push('first end')
    })
    const second = foreground.run(signal, async () => { events.push('second') })
    const third = foreground.run(signal, async () => { events.push('third') })
    await Promise.resolve()
    events.push('background read')
    expect(events).toEqual(['first start', 'background read'])
    gate.resolve()
    await Promise.all([first, second, third])
    expect(events).toEqual(['first start', 'background read', 'first end', 'second', 'third'])
  })

  it('removes emergency-stopped waiters without releasing still-active input', async () => {
    const foreground = new ForegroundInputQueue()
    const gate = deferred()
    const first = beginOperation({ owner: 'builtin' })
    const second = beginOperation({ owner: 'builtin:other' })
    try {
      const active = foreground.run(first.signal, () => gate.promise)
      await Promise.resolve()
      const executed: string[] = []
      const pending = foreground.run(second.signal, async () => { executed.push('cancelled') })
      const rejected = expect(pending).rejects.toHaveProperty('name', 'AbortError')
      abortOperation()
      await rejected
      const replacement = foreground.run(new AbortController().signal, async () => { executed.push('replacement') })
      expect(executed).toEqual([])
      gate.resolve()
      await Promise.all([active, replacement])
      expect(executed).toEqual(['replacement'])
    } finally {
      endOperation(first)
      endOperation(second)
      gate.resolve()
    }
  })

  it('releases the foreground when dispatch fails', async () => {
    const foreground = new ForegroundInputQueue()
    const signal = new AbortController().signal
    const failed = foreground.run(signal, async () => { throw new Error('dispatch failed') })
    const next = foreground.run(signal, async () => 'finished')
    await expect(failed).rejects.toThrow('dispatch failed')
    await expect(next).resolves.toBe('finished')
  })

  it('requires each caller to observe again after the visible state changes', () => {
    const observation = new ForegroundObservation()
    const prior = observation.revision
    observation.observe('builtin', prior)
    observation.observe('builtin:other', prior)
    expect(observation.isStale('builtin', prior)).toBe(false)

    observation.advance()
    observation.observe('builtin', prior)
    expect(observation.isStale('builtin', observation.revision)).toBe(true)
    expect(observation.isStale('builtin', prior)).toBe(true)
    expect(observation.isStale('builtin:new', observation.revision)).toBe(true)

    observation.observe('builtin', observation.revision)
    expect(observation.isStale('builtin', observation.revision)).toBe(false)
    expect(observation.isStale('builtin:other', observation.revision)).toBe(true)
  })

  it('rejects a queued turn whose viewport changed while it was waiting', async () => {
    const foreground = new ForegroundInputQueue()
    const observation = new ForegroundObservation()
    const before = observation.revision
    observation.observe('builtin:other', before)
    const gate = deferred()
    const signal = new AbortController().signal
    const first = foreground.run(signal, () => gate.promise)
    const queued = foreground.run(signal, async () => observation.isStale('builtin:other', before))
    observation.advance()
    observation.observe('builtin:other', observation.revision)
    gate.resolve()
    await first
    await expect(queued).resolves.toBe(true)
  })
})
