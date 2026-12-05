interface InputWaiter {
  enter(): void
}

/** Grants one foreground input turn at a time, in arrival order. */
export class ForegroundInputQueue {
  private waiters: InputWaiter[] = []
  private running = false

  get active(): boolean { return this.running }

  async run<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    await this.acquire(signal)
    try {
      signal.throwIfAborted()
      return await action()
    } finally {
      const next = this.waiters.shift()
      if (next) next.enter()
      else this.running = false
    }
  }

  private acquire(signal: AbortSignal): Promise<void> {
    if (!this.running) {
      this.running = true
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        this.waiters = this.waiters.filter(entry => entry !== waiter)
        reject(signal.reason instanceof Error ? signal.reason : new Error('foreground input aborted'))
      }
      const waiter: InputWaiter = {
        enter: () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        }
      }
      this.waiters.push(waiter)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }
}

/** A viewport-affecting human action invalidates each caller's own observation. */
export class ForegroundObservation {
  private current = 0
  private observed = new Map<string, number>()

  get revision(): number { return this.current }

  advance(): void { this.current++ }

  observe(caller: string, revision: number): void {
    if (revision === this.current) this.observed.set(caller, revision)
  }

  isStale(caller: string, operationRevision: number): boolean {
    return operationRevision !== this.current || (this.current > 0 && this.observed.get(caller) !== this.current)
  }
}

export interface ForegroundPageInput {
  canDispatch(): boolean
  check(): void
  revision(): number
}
