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

  it('runs limited inspections in full mode, not arbitrary code or file transfers', () => {
    for (const script of ['return document.title;', 'document.body.innerText', 'document.querySelectorAll("a").length',
      'document.querySelector("#order")?.innerText', 'window.scrollY']) {
      expect(automaticallyAllowsCodexTool('full', 'evaluate', { script })).toBe(true)
    }
    for (const script of ['document.cookie', 'document.body.innerText = "x"', 'fetch("/")',
      'document.querySelectorAll("a").length; alert(1)', 'document.querySelector("a")?.click()']) {
      expect(automaticallyAllowsCodexTool('full', 'evaluate', { script })).toBe(false)
    }
    for (const name of ['upload', 'download', 'run_command', 'write_file', 'run_skill_script']) {
      expect(automaticallyAllowsCodexTool('full', name)).toBe(false)
    }
  })

  it('adds page scripts only to high risk mode and keeps machine operations gated', () => {
    expect(automaticallyAllowsCodexTool('dangerous', 'type')).toBe(true)
    expect(automaticallyAllowsCodexTool('dangerous', 'evaluate', { script: 'return document.title;' })).toBe(true)
    expect(automaticallyAllowsCodexTool('dangerous', 'evaluate', { script: 'document.querySelector("#order")?.textContent' })).toBe(true)
    for (const script of ['document.body.dataset.mode = "changed"', 'document.querySelector("#order")?.click()']) {
      expect(automaticallyAllowsCodexTool('full', 'evaluate', { script })).toBe(false)
      expect(automaticallyAllowsCodexTool('dangerous', 'evaluate', { script })).toBe(true)
    }
    for (const tool of ['upload', 'download', 'run_command', 'write_file', 'set_site_permission', 'resume_tab', 'unknown']) {
      expect(automaticallyAllowsCodexTool('dangerous', tool)).toBe(false)
    }
  })
})
