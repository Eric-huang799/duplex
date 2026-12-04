import type { ProviderTestResult } from '../../shared/llm'
import { resolveImportedKey } from './auth-import'
import { chatStream } from './llm'
import type { AgentProvider } from './providers'

export async function testProvider(provider: AgentProvider): Promise<ProviderTestResult> {
  const url = URL.parse(provider.baseUrl)
  if (!url || !['https:', 'http:'].includes(url.protocol)) return { status: 'endpoint' }
  if (!provider.model.trim()) return { status: 'model' }

  let apiKey = provider.apiKey
  if (provider.authType === 'import') {
    if (!provider.authSource) return { status: 'auth' }
    const imported = resolveImportedKey(provider.authSource, provider.name)
    if (!imported.ok || !imported.apiKey) return { status: 'auth' }
    apiKey = imported.apiKey
  }

  const signal = AbortSignal.timeout(15_000)
  try {
    const result = await chatStream({
      ...provider,
      apiKey,
      signal,
      idleTimeoutMs: 15_000,
      maxTokens: 32,
      messages: [{ role: 'user', content: 'Reply with OK.' }]
    })
    if (!result.text.trim()) return { status: 'response' }
    return {
      status: 'ok',
      images: provider.protocol !== 'openai-responses' ? 'unsupported-protocol' : provider.imageInput ? 'configured' : 'off'
    }
  } catch (error) {
    if (signal.aborted) return { status: 'timeout' }
    const message = error instanceof Error ? error.message : ''
    if (/超时|timed? out/i.test(message)) return { status: 'timeout' }
    if (/HTTP (401|403)\b|未填写 API Key/i.test(message)) return { status: 'auth' }
    if (/model_not_found|\bmodel\b[^\r\n]*\bnot (?:found|exist)/i.test(message)) return { status: 'model' }
    if (/(?:HTTP|Ollama 返回) (404|405|415)\b/i.test(message)) return { status: 'endpoint' }
    if (/(?:HTTP|Ollama 返回) 429\b/i.test(message)) return { status: 'rate-limit' }
    if (/连接失败|fetch failed/i.test(message)) return { status: 'network' }
    return { status: 'response' }
  }
}
