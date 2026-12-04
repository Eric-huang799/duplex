import type { ChatMessage } from './llm/types'

export interface AgentHistoryMessage extends ChatMessage {
  /** Private metadata, excluded from the provider request. */
  observationScope?: string
}

/** Preserve the call/result pairing and the newest complete copy of each repeated observation. */
export function modelContext(
  history: AgentHistoryMessage[],
  attachment?: { message: ChatMessage; image: NonNullable<ChatMessage['toolImage']> }
): ChatMessage[] {
  const latest = new Map<string, { content: string; callId: string }>()
  const projected = history.slice()
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]
    if (message.observationScope === undefined && message !== attachment?.message) continue
    const { observationScope, ...wire } = message
    if (attachment && message === attachment.message) {
      projected[i] = { ...wire, toolImage: attachment.image }
      continue
    }
    if (observationScope === undefined) continue
    const { content, tool_call_id: callId } = wire
    if (wire.role === 'tool' && typeof content === 'string' && callId) {
      const previous = latest.get(observationScope)
      if (content.length >= 400 && previous?.content === content) {
        // Keep the ID for protocols showing paired calls, and allow models that
        // omit IDs in their tool presentation to locate the later full result.
        wire.content = `（内容与后续同一读取结果 ${previous.callId} 完全相同，见后面的完整结果。）`
      } else latest.set(observationScope, { content, callId })
    }
    projected[i] = wire
  }
  return projected
}
