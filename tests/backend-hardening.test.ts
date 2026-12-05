import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ForegroundInputQueue } from '../src/main/foreground-input'
import { harnessLaunch } from '../src/main/integrations/deepseek-harness'
import { CODEX_PERMISSION_TOOL_NAMES } from '../src/shared/codex-browser-permissions'
import { toolDefs } from '../src/shared/tools'

describe('release and backend invariants', () => {
  it('keeps the MCP bridge version in sync with package.json', () => {
    const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version: string }
    const bridge = readFileSync(path.resolve('src/mcp-bridge/index.ts'), 'utf8')
    expect(bridge).toContain(`const VERSION = '${pkg.version}'`)
  })

  it('only grants Codex permission names that exist in the tool registry', () => {
    const known = new Set(toolDefs.map((tool) => tool.name))
    for (const name of CODEX_PERMISSION_TOOL_NAMES) {
      expect(known.has(name), `unknown permission tool: ${name}`).toBe(true)
    }
  })

  it('turns a non-Error abort reason into a normal rejection', async () => {
    const queue = new ForegroundInputQueue()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const first = queue.run(new AbortController().signal, async () => { await gate })
    const controller = new AbortController()
    const second = queue.run(controller.signal, async () => 'never')
    controller.abort('cancelled')
    await expect(second).rejects.toThrow('foreground input aborted')
    release()
    await first
  })

  it('honours an explicit DUPLEX_DSH_BIN override', () => {
    const previous = process.env.DUPLEX_DSH_BIN
    process.env.DUPLEX_DSH_BIN = process.execPath
    try {
      expect(harnessLaunch()).toEqual({
        file: process.execPath,
        args: ['--profile', 'acp'],
        desktop: false
      })
    } finally {
      if (previous === undefined) delete process.env.DUPLEX_DSH_BIN
      else process.env.DUPLEX_DSH_BIN = previous
    }
  })
})
