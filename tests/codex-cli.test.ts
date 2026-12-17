import { describe, expect, it } from 'vitest'
import { preferredCodex, codexCommand } from '../src/main/integrations/codex-cli'
import { buildStartPlan, buildResumePlan } from '../src/main/integrations/agents'
import { StartedSessionTracker } from '../src/main/integrations/session-events'
import { codexLineMessages } from '../src/main/integrations/transcripts'

describe('Codex CLI selection', () => {
  it('prefers newer versions numerically regardless of PATH order', () => {
    const first = { file: 'a', version: '0.99.8' }
    const next = { file: 'b', version: '0.177.4' }
    expect(preferredCodex([first, next])).toEqual(next)
    expect(preferredCodex([next, first])).toEqual(next)
    expect(preferredCodex([])).toBeUndefined()
  })

  it('uses the selected executable directly for both turns, retaining MCP and model arguments', () => {
    const opts = { codexPath: 'C:\\Program Files\\Codex\\codex.exe', bridgePath: 'C:\\Duplex\\bridge.cjs' }
    for (const plan of [buildStartPlan({ kind: 'codex' }, 'hello', 'demo', opts),
      buildResumePlan({ kind: 'codex' }, 'abc', '', 'demo', opts)]) {
      if ('error' in plan) throw Error(plan.error)
      expect(plan.file).toBe(opts.codexPath)
      expect(plan.args).toContain('--json')
      expect(plan.args).toContain('demo')
      expect(plan.args).toContain("mcp_servers.duplex.command='node'")
    }
  })

  it.runIf(process.platform === 'win32')('rejects shell metacharacters in batch arguments', () => {
    expect(() => codexCommand('codex.cmd', ['-m', 'demo&other'])).toThrow()
  })
})

describe('Codex terminal events', () => {
  it('retains a failure even after thread.started without surfacing intermediate warnings', () => {
    const tracker = new StartedSessionTracker('codex')
    tracker.feed('{"type":"thread.started","thread_id":"abc"}\n{"type":"error","message":"retry"}\n')
    expect(tracker.failure).toBeUndefined()
    tracker.feed('{"type":"turn.failed","error":{"mess')
    tracker.feed('age":"model not supported"}}\n')
    expect(tracker.failure).toBe('model not supported')
    expect(tracker.sessionId).toBe('abc')
  })
  it('distinguishes responses from unsuccessful turns', () => {
    const tracker = new StartedSessionTracker('codex')
    tracker.feed('{"type":"item.completed","item":{"type":"agent_message","text":"OK"}}\n')
    expect(tracker.replied).toBe(true)
    const payload = { type: 'task_complete', error: { message: 'unsupported model' } }
    expect(codexLineMessages({ type: 'event_msg', payload })[0]).toMatchObject({ error: true, text: 'unsupported model' })
    expect(codexLineMessages({ type: 'event_msg', payload: { ...payload, error: null } })).toEqual([])
  })
})
