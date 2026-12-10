import { describe, expect, it } from 'vitest'
import { APPROVAL_MODES, isApprovalMode, isCriticalBrowserTool } from '../src/shared/approval'

describe('approval modes', () => {
  it('accepts exactly the three documented modes', () => {
    expect(APPROVAL_MODES).toEqual(['strict', 'critical', 'auto'])
    for (const mode of APPROVAL_MODES) expect(isApprovalMode(mode)).toBe(true)
    expect(isApprovalMode('allow-all')).toBe(false)
    expect(isApprovalMode(undefined)).toBe(false)
  })

  it('treats reads, navigation and scrolling as non-critical', () => {
    for (const tool of ['list_tabs', 'snapshot', 'navigate', 'scroll', 'hover', 'read_value']) {
      expect(isCriticalBrowserTool(tool)).toBe(false)
    }
  })

  it('asks for interactions, scripts, uploads and unknown tools', () => {
    for (const tool of ['click', 'type', 'press', 'drag', 'evaluate', 'execute_script', 'upload_file', 'some_new_tool']) {
      expect(isCriticalBrowserTool(tool)).toBe(true)
    }
  })
})
