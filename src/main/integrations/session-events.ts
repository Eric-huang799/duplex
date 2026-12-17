/** Read CLI startup identity and terminal status; transcript rendering stays separate. */
export class StartedSessionTracker {
  sessionId: string | undefined
  failure?: string
  replied = false
  private line = ''
  private skipping = false
  constructor(private kind: string) {}

  feed(chunk: string): void {
    for (const part of chunk.split(/(?<=\n)/)) {
      if (!this.skipping) this.line += part
      if (this.line.length > 65536) { this.line = ''; this.skipping = true }
      if (!part.endsWith('\n')) continue
      if (!this.skipping && (!this.sessionId || this.kind === 'codex')) {
        try {
          const event = JSON.parse(this.line)
          if (this.kind === 'codex' && event.type === 'turn.failed' && typeof event.error?.message === 'string') {
            this.failure = event.error.message.slice(0, 1000)
          }
          if (this.kind === 'codex' && event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text?.trim()) {
            this.replied = true
          }
          const id = this.kind === 'codex' && event.type === 'thread.started' ? event.thread_id
            : this.kind === 'claude' && event.type === 'system' && event.subtype === 'init' ? event.session_id : undefined
          if (!this.sessionId && typeof id === 'string' && id.length > 0 && id.length <= 256) this.sessionId = id
        } catch { /* output unrelated to startup identity */ }
      }
      this.line = ''; this.skipping = false
    }
  }
}
