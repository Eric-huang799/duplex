export const CODEX_BROWSER_PERMISSION_LEVELS = ['minimal', 'read', 'full', 'dangerous'] as const
export type CodexBrowserPermissionLevel = typeof CODEX_BROWSER_PERMISSION_LEVELS[number]
export const BROWSER_PERMISSION_PROFILES = ['builtin', 'codex', 'claude', 'gemini', 'qwen', 'deepseek-harness', 'external'] as const
export type BrowserPermissionProfile = typeof BROWSER_PERMISSION_PROFILES[number]

export function isBrowserPermissionProfile(value: unknown): value is BrowserPermissionProfile {
  return BROWSER_PERMISSION_PROFILES.some(profile => profile === value)
}

export function externalBrowserPermissionProfile(value: unknown): BrowserPermissionProfile {
  return isBrowserPermissionProfile(value) && value !== 'builtin' ? value : 'external'
}

const roundReadTools = new Set(['list_tabs', 'snapshot', 'query'])
const readTools = new Set(['get_html', 'read_value', 'screenshot', 'wait'])
const standardActions = new Set([
  'new_tab', 'close_tab', 'switch_tab', 'navigate', 'history', 'search',
  'click', 'click_at', 'type', 'press', 'scroll', 'hover', 'dblclick', 'drag',
  'select_option', 'annotation_mode'
])

export const CODEX_PERMISSION_TOOL_NAMES: readonly string[] = [
  ...roundReadTools, ...readTools, ...standardActions
]

export function isCodexBrowserPermissionLevel(value: unknown): value is CodexBrowserPermissionLevel {
  return CODEX_BROWSER_PERMISSION_LEVELS.some(level => level === value)
}

export function allowsCodexRoundRead(tool: string): boolean {
  return roundReadTools.has(tool)
}

export function browserInspectionExpression(script: unknown): string | undefined {
  if (typeof script !== 'string' || script.length > 1024) return
  const expression = script.trim().replace(/^return\s+/, '').replace(/;$/, '').trim()
  if (['document.title', 'document.URL', 'location.href', 'window.location.href', 'document.readyState'].includes(expression)) {
    return expression
  }
  // Only reconstruct known reads. Never interpolate executable input.
  if (/^(?:document\.(?:body|documentElement)\.(?:innerText|textContent)|document\.documentElement\.lang)$/.test(expression)) {
    return expression + '?.slice(0, 20000) ?? null'
  }
  if (/^(?:window\.(?:innerWidth|innerHeight|scrollX|scrollY)|document\.(?:body|documentElement)\.(?:scrollWidth|scrollHeight))$/.test(expression)) return expression
  const count = /^document\.querySelectorAll\(\s*("(?:[^"\\]|\\.)*")\s*\)\.length$/.exec(expression)
  if (count) {
    try { return 'document.querySelectorAll(' + JSON.stringify(JSON.parse(count[1])) + ').length' }
    catch { return }
  }
  const field = /^document\.querySelector\(\s*("(?:[^"\\]|\\.)*")\s*\)\?\.(textContent|innerText)$/.exec(expression)
  if (!field) return
  try {
    const selector = JSON.parse(field[1]) as string
    return `document.querySelector(${JSON.stringify(selector)})?.${field[2]}?.slice(0, 20000) ?? null`
  } catch {
    return undefined
  }
}

export function automaticallyAllowsCodexTool(
  level: CodexBrowserPermissionLevel,
  tool: string,
  args: Record<string, unknown> = {}
): boolean {
  if (level === 'minimal') return false
  if (tool === 'get_console') return args.clear !== true || level === 'full' || level === 'dangerous'
  if (allowsCodexRoundRead(tool) || readTools.has(tool)) return true
  if (level === 'dangerous' && tool === 'evaluate') return typeof args.script === 'string' && !!args.script.trim()
  if (level === 'full' && tool === 'evaluate') return Boolean(browserInspectionExpression(args.script))
  return (level === 'full' || level === 'dangerous') && standardActions.has(tool)
}
