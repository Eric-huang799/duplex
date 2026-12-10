/**
 * 审批模式：用户对 AI 浏览器操作的信任档位。
 *
 * strict   每次操作都确认（默认）
 * critical 读取/导航/滚动自动放行；点击、输入、脚本、上传、站点授权仍需确认
 * auto     不再逐次确认；站点黑名单、急停与系统级 deny 仍然生效
 */
export const APPROVAL_MODES = ['strict', 'critical', 'auto'] as const

export type ApprovalMode = (typeof APPROVAL_MODES)[number]

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return typeof value === 'string' && (APPROVAL_MODES as readonly string[]).includes(value)
}

/**
 * 第二档下仍然需要人工点头的操作。
 * 未知工具按关键操作处理——宁可多问一次，也不要悄悄放行新能力。
 */
const NON_CRITICAL_TOOLS = new Set([
  'list_tabs',
  'snapshot',
  'query',
  'get_html',
  'read_value',
  'screenshot',
  'wait',
  'navigate',
  'new_tab',
  'close_tab',
  'switch_tab',
  'history',
  'search',
  'scroll',
  'hover',
  'annotation_mode'
])

export function isCriticalBrowserTool(tool: string): boolean {
  return !NON_CRITICAL_TOOLS.has(tool)
}
