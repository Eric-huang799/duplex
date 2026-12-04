import { describe, expect, it } from 'vitest'
import { automaticallyAllowsCodexTool, allowsCodexRoundRead } from '../src/shared/codex-browser-permissions'

describe('Codex browser permission levels', () => {
  it('requires confirmation for ordinary calls in minimum mode', () => {
    expect(automaticallyAllowsCodexTool('minimal', 'list_tabs')).toBe(false)
    expect(automaticallyAllowsCodexTool('minimal', 'type')).toBe(false)
  })

  it('allows observation in read mode but asks for edits and console clearing', () => {
    for (const tool of ['list_tabs', 'snapshot', 'query', 'get_html', 'read_value', 'screenshot', 'wait', 'get_console']) {
      expect(automaticallyAllowsCodexTool('read', tool)).toBe(true)
    }
    expect(automaticallyAllowsCodexTool('read', 'get_console', { clear: true })).toBe(false)
    for (const tool of ['click', 'type', 'press', 'navigate', 'switch_tab']) {
      expect(automaticallyAllowsCodexTool('read', tool)).toBe(false)
    }
  })

  it('allows ordinary browsing in full mode and keeps broader operations gated', () => {
    for (const tool of ['snapshot', 'click', 'press', 'navigate', 'new_tab', 'close_tab', 'switch_tab']) {
      expect(automaticallyAllowsCodexTool('full', tool)).toBe(true)
    }
    for (const tool of ['upload', 'evaluate', 'design_commit', 'set_site_permission', 'resume_tab', 'unknown']) {
      expect(automaticallyAllowsCodexTool('full', tool)).toBe(false)
    }
    expect(allowsCodexRoundRead('screenshot')).toBe(false)
    expect(allowsCodexRoundRead('snapshot')).toBe(true)
  })

  it('allows bounded page inspection in high risk mode without approving arbitrary scripts', () => {
    expect(automaticallyAllowsCodexTool('dangerous', 'type')).toBe(true)
    expect(automaticallyAllowsCodexTool('dangerous', 'evaluate', { script: 'return document.title;' })).toBe(true)
    expect(automaticallyAllowsCodexTool('dangerous', 'evaluate', { script: 'document.querySelector("#order")?.textContent' })).toBe(true)
    for (const script of ['document.cookie', 'fetch("/submit")', 'document.querySelector("#order")?.click()', 'document.title; location.reload()']) {
      expect(automaticallyAllowsCodexTool('dangerous', 'evaluate', { script })).toBe(false)
    }
    for (const tool of ['upload', 'run_command', 'write_file', 'set_site_permission', 'resume_tab', 'unknown']) {
      expect(automaticallyAllowsCodexTool('dangerous', tool)).toBe(false)
    }
  })
})
