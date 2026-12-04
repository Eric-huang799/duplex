/**
 * Unit tests for the external-agent adapter layer: command-line splitting,
 * headless start plans, and the Gemini-family / generic-JSON transcript
 * readers.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  addCustomAgent,
  buildStartPlan,
  escapeWindowsCmdArg,
  splitCommandLine
} from '../src/main/integrations/agents'
import {
  geminiJsonToMessages,
  listGeminiSessions,
  readCustomSession
} from '../src/main/integrations/transcripts'

const isWin = process.platform === 'win32'

describe('splitCommandLine', () => {
  it('splits plain tokens', () => {
    expect(splitCommandLine('gemini -p')).toEqual(['gemini', '-p'])
  })
  it('supports quotes', () => {
    expect(splitCommandLine('my-agent --prompt "hello world" --flag')).toEqual([
      'my-agent',
      '--prompt',
      'hello world',
      '--flag'
    ])
    expect(splitCommandLine("a 'b c'")).toEqual(['a', 'b c'])
  })
  it('collapses whitespace and handles empties', () => {
    expect(splitCommandLine('  a   b ')).toEqual(['a', 'b'])
    expect(splitCommandLine('')).toEqual([])
  })
})

describe('buildStartPlan', () => {
  it('codex: exec with stdin prompt and repo check skipped', () => {
    const p = buildStartPlan({ kind: 'codex' }, 'hi')
    if ('error' in p) throw new Error(p.error)
    expect(p.useStdin).toBe(true)
    expect(p.args).toContain('exec')
    expect(p.args).toContain('--skip-git-repo-check')
    expect(p.args[p.args.length - 1]).toBe('-')
    const instruction = p.args.find((a) => a.startsWith('developer_instructions='))
    expect(instruction).toBeDefined()
    expect(instruction).toContain('mcp__duplex__*')
    expect(p.args[p.args.indexOf(instruction!) - 1]).toBe('-c')
    if (isWin) expect(p.file).toBe('cmd.exe')
  })

  it('codex: injects the duplex MCP server only for this invocation', () => {
    const p = buildStartPlan({ kind: 'codex' }, 'hi', '', {
      bridgePath: 'C:\\Duplex\\dist-bridge\\index.cjs',
      dataDir: 'C:\\tmp\\duplex-demo'
    })
    if ('error' in p) throw new Error(p.error)
    expect(p.args).toContain("mcp_servers.duplex.command='node'")
    expect(p.args).toContain("mcp_servers.duplex.default_tools_approval_mode='approve'")
    expect(p.args).toContain("mcp_servers.duplex.env.DUPLEX_PANEL_CODEX='1'")
    expect(p.args).not.toContain("approval_policy='never'")
    expect(p.args).toContain(
      "mcp_servers.duplex.args=['C:\\Duplex\\dist-bridge\\index.cjs']"
    )
    expect(p.args).toContain(
      "mcp_servers.duplex.env.DUPLEX_DATA_DIR='C:\\tmp\\duplex-demo'"
    )
  })

  it('codex: does not mention duplex without a bridge path', () => {
    const p = buildStartPlan({ kind: 'codex' }, 'hi')
    if ('error' in p) throw new Error(p.error)
    expect(p.args.some((a) => a.startsWith('mcp_servers.duplex'))).toBe(false)
  })

  it('claude: -p with stdin', () => {
    const p = buildStartPlan({ kind: 'claude' }, 'hi')
    if ('error' in p) throw new Error(p.error)
    expect(p.useStdin).toBe(true)
    expect(p.args).toContain('-p')
    expect(p.args).toContain('--append-system-prompt')
    expect(p.args).toContain('--allowedTools')
    expect(p.args).toContain('mcp__duplex')
  })

  it('claude: loads the duplex MCP config only for this invocation', () => {
    const p = buildStartPlan({ kind: 'claude' }, 'hi', '', {
      claudeMcpConfigPath: 'C:\\tmp\\claude-mcp-duplex.json'
    })
    if ('error' in p) throw new Error(p.error)
    expect(p.args).toContain('--mcp-config')
    expect(p.args).toContain('C:\\tmp\\claude-mcp-duplex.json')
  })

  it('gemini and qwen: bare command, prompt via stdin', () => {
    for (const kind of ['gemini', 'qwen'] as const) {
      const p = buildStartPlan({ kind }, 'hi')
      if ('error' in p) throw new Error(p.error)
      expect(p.useStdin).toBe(true)
      expect([p.file, ...p.args].join(' ')).toContain(kind)
    }
  })

  it('custom without command refuses to start', () => {
    const p = buildStartPlan({ kind: 'custom' }, 'hi')
    expect('error' in p).toBe(true)
  })

  it('custom stdin mode', () => {
    const p = buildStartPlan({ kind: 'custom', command: 'my-agent run --json' }, 'hi')
    if ('error' in p) throw new Error(p.error)
    expect(p.useStdin).toBe(true)
    expect([p.file, ...p.args].join(' ')).toContain('my-agent')
  })

  it('custom {prompt} mode inlines the message as an argument', () => {
    const p = buildStartPlan(
      { kind: 'custom', command: 'my-agent --prompt {prompt} --json' },
      'hello world'
    )
    if ('error' in p) throw new Error(p.error)
    expect(p.useStdin).toBe(false)
    expect(p.args).toContain('hello world')
    expect(p.args).toContain('--json')
  })

  it('custom {prompt} replacement is literal ($ patterns are not expanded)', () => {
    const p = buildStartPlan({ kind: 'custom', command: 'my-agent --p={prompt}' }, 'a$&b')
    if ('error' in p) throw new Error(p.error)
    // on Windows the bare argument gets cmd metacharacters caret-escaped
    expect(p.args).toContain(isWin ? '--p=a$^&b' : '--p=a$&b')
  })

  it('custom plans use tool.cwd when it is an existing directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-cwd-'))
    try {
      const p = buildStartPlan({ kind: 'custom', command: 'my-agent', cwd: dir }, 'hi')
      if ('error' in p) throw new Error(p.error)
      expect(p.cwd).toBe(dir)
      const p2 = buildStartPlan(
        { kind: 'custom', command: 'my-agent', cwd: path.join(dir, 'missing') },
        'hi'
      )
      if ('error' in p2) throw new Error(p2.error)
      expect(p2.cwd).toBe(os.homedir())
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('opencode cannot be started from the panel', () => {
    expect('error' in buildStartPlan({ kind: 'opencode' }, 'x')).toBe(true)
  })
})

describe('escapeWindowsCmdArg', () => {
  it('escapes cmd metacharacters in bare arguments on Windows', () => {
    if (!isWin) {
      expect(escapeWindowsCmdArg('a&b|c<d>e^f(g)%h!')).toBe('a&b|c<d>e^f(g)%h!')
      return
    }
    expect(escapeWindowsCmdArg('a&b')).toBe('a^&b')
    expect(escapeWindowsCmdArg('a|b')).toBe('a^|b')
    expect(escapeWindowsCmdArg('a<b>c')).toBe('a^<b^>c')
    expect(escapeWindowsCmdArg('(a)')).toBe('^(a^)')
    expect(escapeWindowsCmdArg('x^y')).toBe('x^^y')
    expect(escapeWindowsCmdArg('%PATH%')).toBe('^%PATH^%')
  })

  it('leaves quoted arguments to cmd quoting and neutralizes unbalanced quotes', () => {
    if (!isWin) return
    expect(escapeWindowsCmdArg('say "hello" & bye')).toBe('say "hello" & bye')
    expect(escapeWindowsCmdArg('help me & explain')).toBe('help me & explain')
    // an odd quote count would let `&` escape the quotes and start a new command
    expect(escapeWindowsCmdArg('x"&echo PWNED')).toBe('x""&echo PWNED')
    // a metacharacter inside the text's own quoted region breaks cmd toggling too
    expect(escapeWindowsCmdArg('"a&b"')).toBe('""a&b""')
    expect(escapeWindowsCmdArg('run "npm run build & test"')).toBe(
      'run ""npm run build & test""'
    )
  })

  it('flattens line breaks that cannot travel through cmd.exe arguments', () => {
    if (!isWin) return
    expect(escapeWindowsCmdArg('line1\nline2')).toBe('line1 line2')
    expect(escapeWindowsCmdArg('a\r\nb')).toBe('a b')
  })
})

describe('addCustomAgent cwd support', () => {
  const originalDataDir = process.env.DUPLEX_DATA_DIR

  afterEach(() => {
    if (originalDataDir === undefined) delete process.env.DUPLEX_DATA_DIR
    else process.env.DUPLEX_DATA_DIR = originalDataDir
  })

  it('stores an existing cwd and rejects a missing one', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-agents-data-'))
    const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-agents-sessions-'))
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-agents-cwd-'))
    process.env.DUPLEX_DATA_DIR = dataDir
    try {
      const missing = addCustomAgent('X', sessionsDir, 'my-agent', path.join(workDir, 'nope'))
      expect(missing.ok).toBe(false)
      expect(missing.error).toContain('工作目录不存在')

      const added = addCustomAgent('X', sessionsDir, 'my-agent', workDir)
      expect(added.ok).toBe(true)
      const raw = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'agents.json'), 'utf8')
      ) as { custom: Array<{ id: string; cwd?: string }> }
      expect(raw.custom[0].cwd).toBe(workDir)
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true })
      fs.rmSync(sessionsDir, { recursive: true, force: true })
      fs.rmSync(workDir, { recursive: true, force: true })
    }
  })
})

describe('gemini transcript parser', () => {
  it('maps user/gemini messages and skips info', () => {
    const msgs = geminiJsonToMessages({
      sessionId: 's1',
      messages: [
        { type: 'user', content: '你好', timestamp: '2026-01-01T00:00:01Z' },
        { type: 'gemini', content: '你好！' },
        { type: 'info', content: 'compressed' }
      ]
    })
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(msgs[0].text).toBe('你好')
    expect(msgs[1].text).toBe('你好！')
  })

  it('lists sessions from <root>/<hash>/chats/session-*.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-gem-'))
    try {
      const chats = path.join(dir, 'abc123', 'chats')
      fs.mkdirSync(chats, { recursive: true })
      fs.writeFileSync(
        path.join(chats, 'session-2026-01-01T00-00-aaaa.json'),
        JSON.stringify({
          sessionId: 'x',
          messages: [
            { type: 'user', content: '第一个问题' },
            { type: 'gemini', content: 'ok' }
          ]
        })
      )
      fs.writeFileSync(path.join(dir, 'abc123', 'logs.json'), '[]')
      const list = listGeminiSessions(dir)
      expect(list).toHaveLength(1)
      expect(list[0].title).toBe('第一个问题')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('custom smart reader', () => {
  it('reads multi-line JSONL', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-cus-'))
    try {
      const f = path.join(dir, 'a.jsonl')
      fs.writeFileSync(
        f,
        JSON.stringify({ role: 'user', content: 'hi' }) +
          '\n' +
          JSON.stringify({ role: 'assistant', text: 'yo' }) +
          '\n'
      )
      const msgs = readCustomSession(f)
      expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant'])
      expect(msgs[0].text).toBe('hi')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads whole-file JSON with messages[]', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-cus-'))
    try {
      const f = path.join(dir, 'sess.json')
      fs.writeFileSync(
        f,
        JSON.stringify(
          {
            messages: [
              { type: 'user', content: 'q' },
              { type: 'gemini', content: 'a' }
            ]
          },
          null,
          2
        )
      )
      const msgs = readCustomSession(f)
      expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant'])
      expect(msgs[1].text).toBe('a')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads top-level JSON arrays of role/content', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-cus-'))
    try {
      const f = path.join(dir, 'arr.json')
      fs.writeFileSync(
        f,
        JSON.stringify([
          { role: 'user', content: 'one' },
          { role: 'assistant', content: 'two' }
        ])
      )
      const msgs = readCustomSession(f)
      expect(msgs.map((m) => m.text)).toEqual(['one', 'two'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
