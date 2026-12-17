/**
 * Interruptible operations.
 *
 * Each tool execution runs inside its own AbortController context
 * (AsyncLocalStorage), so concurrent tool calls never abort each other.
 * The emergency stop (takeover) aborts ALL in-flight operations immediately
 * so long waits (page loads, sleeps) end right away.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export const TASK_PAUSE_REASON = new DOMException('任务已暂停', 'AbortError')

const als = new AsyncLocalStorage<AbortController>()
const active = new Map<AbortController, { owner?: string; tabId?: number; mutates?: boolean; tool?: string; unlink?: () => void }>()

export function beginOperation(meta: { owner?: string; tabId?: number; mutates?: boolean; tool?: string } = {}, parent?: AbortSignal): AbortController {
  const ac = new AbortController()
  let unlink: (() => void) | undefined
  if (parent?.aborted) ac.abort(parent.reason)
  else if (parent) {
    const abort = (): void => ac.abort(parent.reason)
    parent.addEventListener('abort', abort, { once: true })
    unlink = () => parent.removeEventListener('abort', abort)
  }
  active.set(ac, { ...meta, unlink })
  return ac
}

export function endOperation(ac: AbortController): void {
  active.get(ac)?.unlink?.()
  active.delete(ac)
}

export function runInOperation<T>(ac: AbortController, fn: () => Promise<T>): Promise<T> {
  return als.run(ac, fn)
}

/** Returns true when at least one in-flight operation was actually aborted. */
export function abortOperation(filter?: { matchesOwner?: (owner: string) => boolean; owner?: string; tabId?: number; writesOnly?: boolean; tool?: string }): boolean {
  let any = false
  for (const [ac, meta] of active) {
    if (filter?.matchesOwner && (!meta.owner || !filter.matchesOwner(meta.owner))) continue
    if (filter?.owner != null && meta.owner !== filter.owner) continue
    if (filter?.tabId != null && meta.tabId !== filter.tabId) continue
    if (filter?.tool != null && meta.tool !== filter.tool) continue
    if (filter?.writesOnly && meta.mutates !== true) continue
    if (!ac.signal.aborted) {
      ac.abort()
      any = true
    }
  }
  return any
}

/** The current operation's signal (per async context), aborted or not; null outside an operation. */
export function operationSignal(): AbortSignal | null {
  const ac = als.getStore()
  return ac ? ac.signal : null
}

/** Sleep that ends early when the current operation is aborted. */
export function interruptibleSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const signal = operationSignal()
    if (!signal) {
      setTimeout(resolve, ms)
      return
    }
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Await a promise but give up (resolving `fallback`) the moment the current
 * operation is aborted — used for user-confirmation dialogs and other waits
 * that must not keep the emergency stop hanging.
 */
export function interruptibleAwait<T>(p: Promise<T>, fallback: T): Promise<T> {
  const signal = operationSignal()
  if (!signal) return p
  if (signal.aborted) return Promise.resolve(fallback)
  return new Promise<T>((resolve) => {
    let settled = false
    const finish = (v: T): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(v)
    }
    const onAbort = (): void => finish(fallback)
    signal.addEventListener('abort', onAbort, { once: true })
    p.then((v) => finish(v)).catch(() => finish(fallback))
  })
}
