/**
 * MCP tool definitions shared by the main process (executor) and the stdio
 * bridge (forwarder). The bridge uses these to answer tools/list without
 * needing the browser to be running.
 */
import { z } from 'zod'

export interface ToolDef {
  name: string
  description: string
  input: z.ZodRawShape
  /** Only exposed to the built-in agent; hidden from external MCP clients. */
  internal?: boolean
}

/** Ref targets: legacy plain form, multi-agent namespaced form, or a CSS selector. */
const REF_TARGET_DESC =
  'ref from snapshot: "e12" (single-agent) or "a<actor>:e12" (multi-agent session, copy exactly as shown), or a CSS selector'

export const humanStepInput = z.object({
  completed: z.string().trim().min(1).max(400).describe('Briefly state what is already done'),
  step: z.string().trim().min(1).max(400).describe('One simple action for the human on the task tab'),
  uncertain: z.string().trim().max(400).optional().describe('Any action already sent whose result is uncertain')
})

export const toolDefs: ToolDef[] = [
  {
    name: 'request_human_step',
    internal: true,
    description: 'Pause this whole built-in task and ask for one simple page action when available browser tools cannot reliably do it. The user explicitly returns control. Verify the same page after resuming.',
    input: humanStepInput.shape
  },
  {
    name: 'list_tabs',
    description:
      'List all open browser tabs (id, url, title, loading, active). The human sees the same tabs.',
    input: {}
  },
  {
    name: 'new_tab',
    description:
      'Open a new tab in the browser, optionally navigating to a URL. The new tab becomes the visible tab unless the user is actively using the current page.',
    input: { url: z.string().optional().describe('URL to open; omit for a blank page') }
  },
  {
    name: 'close_tab',
    description: 'Close a tab by its id.',
    input: { tabId: z.number().describe('Tab id from list_tabs') }
  },
  {
    name: 'switch_tab',
    description: 'Bring a tab to the foreground so the human sees it.',
    input: { tabId: z.number().describe('Tab id from list_tabs') }
  },
  {
    name: 'resume_tab',
    description:
      'Clear a stale tab lock ([LOCKED]) or a human-takeover pause ([PAUSED]) so AI work can continue on that tab. Use after those errors; it does not touch the page.',
    input: { tabId: z.number().describe('Tab id from list_tabs') }
  },
  {
    name: 'navigate',
    description: 'Navigate a tab (default: active tab) to a URL.',
    input: {
      url: z.string().describe('Absolute URL, e.g. https://example.com'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'history',
    description: 'Go back, go forward, or reload in a tab.',
    input: {
      action: z.enum(['back', 'forward', 'reload']),
      tabId: z.number().optional()
    }
  },
  {
    name: 'snapshot',
    description:
      'Text snapshot: compact DOM outline with [eN] refs for actionable/labeled elements, including controls nested in same-origin iframes. Pass frame to inspect one embedded document under its own site authorization. Use refs with click/type/read_value and refresh after the page or frame changes.',
    input: {
      tabId: z.number().optional(),
      frame: z.string().optional().describe('The iframe ref from a snapshot, or a CSS selector matching one iframe')
    }
  },
  {
    name: 'get_html',
    description:
      'Get HTML source. Without selector: cleaned body HTML. With selector: outerHTML of the first match.',
    input: {
      selector: z.string().optional(),
      maxChars: z.number().optional().describe('Truncate to this many chars (default 40000)'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'query',
    description:
      'Query elements by CSS selector; returns details for each match (tag, id, classes, text, href, rect, visibility).',
    input: {
      selector: z.string(),
      limit: z.number().optional().describe('Max matches (default 20)'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'read_value',
    description:
      'Read the live value of an input or textarea, or the rendered text of a contenteditable field. Password values are unavailable. If nextOffset is returned, repeat with that offset to read the remainder.',
    input: {
      target: z.string().describe(REF_TARGET_DESC),
      offset: z.number().int().min(0).optional().describe('Starting offset from the previous result'),
      limit: z.number().int().min(1).max(4000).optional().describe('Maximum characters to return (default 1000)'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'screenshot',
    description:
      'Take a PNG screenshot of the current tab for a vision-capable model. A stable viewport screenshot also returns its image size and captureId for click_at.',
    input: {
      fullPage: z.boolean().optional().describe('Capture the full scrollable page (default false)'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'click',
    description:
      'Click an element, identified by a [ref] from snapshot (e.g. "e12", or "a<actor>:e12" in multi-agent sessions) or a CSS selector.',
    input: {
      target: z.string().describe(REF_TARGET_DESC),
      tabId: z.number().optional()
    }
  },
  {
    name: 'click_at',
    description: 'Click one point in a viewport screenshot, using that screenshot\'s pixel coordinates from the top-left corner. The captureId can be used only once. Refresh the screenshot after scrolling, resizing, or navigation.',
    input: {
      captureId: z.string().describe('Capture ID from the latest viewport screenshot of this tab'),
      x: z.number().min(0).describe('Horizontal image pixel'),
      y: z.number().min(0).describe('Vertical image pixel'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'type',
    description:
      'Type text into an input/textarea/contenteditable, by ref or CSS selector. Optionally press Enter after.',
    input: {
      target: z.string().describe(REF_TARGET_DESC),
      text: z.string(),
      clear: z.boolean().optional().describe('Clear existing value first (default true)'),
      submit: z.boolean().optional().describe('Press Enter after typing'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'press',
    description: 'Press a key or combo (Enter, Escape, Tab, PageDown, Control+A, Shift+Tab, ...) in the page.',
    input: {
      key: z.string().describe('Single key or combo like "Control+A"'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'scroll',
    description:
      'Scroll the page by dx/dy pixels (positive dy = down, positive dx = right), or scroll an element into view when selector is given.',
    input: {
      dy: z.number().optional().describe('Pixels to scroll vertically (default 600)'),
      dx: z.number().optional().describe('Pixels to scroll horizontally (default 0)'),
      selector: z
        .string()
        .optional()
        .describe('Scroll this element into view instead (CSS selector or snapshot ref)'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'hover',
    description:
      'Move the mouse over an element (ref or CSS selector) to trigger hover menus/tooltips; the pointer stays there.',
    input: {
      target: z.string().describe(REF_TARGET_DESC),
      tabId: z.number().optional()
    }
  },
  {
    name: 'dblclick',
    description: 'Double-click an element by ref or CSS selector.',
    input: {
      target: z.string().describe(REF_TARGET_DESC),
      tabId: z.number().optional()
    }
  },
  {
    name: 'drag',
    description:
      'Drag from one point/element to another (refs or CSS selectors) using real mouse events.',
    input: {
      from: z.string().describe(`Source element ${REF_TARGET_DESC}`),
      to: z.string().describe(`Target element ${REF_TARGET_DESC}`),
      tabId: z.number().optional()
    }
  },
  {
    name: 'select_option',
    description:
      'Select an option in a native <select> element by visible text or value. For custom dropdowns, click the trigger then click the option.',
    input: {
      target: z.string().describe(REF_TARGET_DESC),
      option: z.string().describe('Visible option text or value (exact or substring)'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'upload',
    description: 'Set files on an <input type="file"> element (absolute local file paths).',
    input: {
      target: z.string().describe(REF_TARGET_DESC),
      files: z.array(z.string()).describe('Absolute local file paths'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'wait',
    description:
      'Wait without spending model rounds. Use selector+hasValue to block until another agent fills a field, selector to wait for an element, text to wait for page text, or ms to sleep. Prefer this over repeatedly reading the page while waiting for someone else.',
    input: {
      ms: z.number().optional().describe('Wait this many milliseconds (max 30000)'),
      selector: z.string().optional().describe('Wait until this CSS selector matches'),
      text: z.string().optional().describe('Wait until the page contains this text'),
      hasValue: z.boolean().optional().describe('With selector: wait until that field is non-empty'),
      value: z.string().optional().describe('With selector: wait until that field equals this exact value'),
      timeout: z.number().optional().describe('Max wait for selector/text in ms (default 10000)'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'get_console',
    description: 'Read recent console messages of a tab (errors/warnings/logs) collected since load.',
    input: {
      limit: z.number().optional().describe('Max messages to return (default 50)'),
      clear: z.boolean().optional().describe('Clear the buffer after reading'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'search',
    description:
      'Search the web in a tab (default engine: baidu). Use for looking up information; use navigate for known URLs.',
    input: {
      query: z.string(),
      engine: z.enum(['baidu', 'bing', 'google']).optional(),
      tabId: z.number().optional()
    }
  },
  {
    name: 'annotation_mode',
    description:
      'Turn the human annotation mode on/off on a tab. When on, the human can draw a box/circle/arrow (or pick an element) and attach a question; the annotation is delivered to you as a structured text message.',
    input: {
      active: z.boolean().describe('true = enter annotation mode, false = exit'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'evaluate',
    description:
      'Run JavaScript in the page and return the JSON-serializable result. Both a bare expression ("document.title") and statements using "return x" are accepted. Powerful; prefer snapshot/query when possible.',
    input: {
      script: z.string().describe('JS expression or statements; use "return x" for a value'),
      tabId: z.number().optional()
    }
  },
  {
    name: 'read_skill',
    description:
      'Read the full SKILL.md of an installed skill. The system prompt lists available skills (name + description); call this when a task matches one, then follow its instructions.',
    input: {
      name: z.string().describe('Skill name or id, e.g. "docx" or "claude/docx"')
    },
    internal: true
  },
  {
    name: 'list_skill_files',
    description: 'List files bundled inside a skill directory (relative paths).',
    input: {
      name: z.string().describe('Skill name or id')
    },
    internal: true
  },
  {
    name: 'read_skill_file',
    description:
      'Read a text file bundled inside a skill directory (reference docs, templates, scripts).',
    input: {
      name: z.string().describe('Skill name or id'),
      path: z.string().describe('Relative path inside the skill directory')
    },
    internal: true
  },
  {
    name: 'run_skill_script',
    description:
      'Run a script bundled inside a skill directory (.js/.mjs/.py/.ps1/.cmd/.bat). The user must approve the exact command in a confirmation dialog before it runs.',
    input: {
      name: z.string().describe('Skill name or id'),
      script: z.string().describe('Relative path of the script inside the skill directory'),
      args: z.array(z.string()).optional().describe('Command-line arguments')
    },
    internal: true
  },
  {
    name: 'write_file',
    description:
      'Write a UTF-8 text file to disk (parent directories are created). Every write must be approved by the user in a confirmation dialog. Use it to save a script or document that a skill requires (then run it with run_command), or to save results.',
    input: {
      path: z.string().describe('Absolute file path to write'),
      content: z.string().describe('Full file content (UTF-8)')
    },
    internal: true
  },
  {
    name: 'run_command',
    description:
      'Run a shell command (cmd/PowerShell on Windows) and return its output (exit code + stdout/stderr). Every command must be approved by the user in a confirmation dialog. Use it to run scripts provided by a skill (set cwd to the skill directory) or scripts you created with write_file. Starting something long-lived (a server, a watcher) is fine: commands that print nothing for silent_ms are treated as background processes and return immediately with a PID instead of blocking the turn.',
    input: {
      command: z.string().describe('Full command line'),
      cwd: z.string().optional().describe('Working directory (defaults to the home directory)'),
      timeout_ms: z.number().optional().describe('Timeout in ms (default 120000, max 600000)'),
      silent_ms: z
        .number()
        .optional()
        .describe(
          'Treat the command as a background process if it prints nothing for this long (default 15000). Raise it for slow silent steps such as long builds.'
        )
    },
    internal: true
  },
  {
    name: 'design_open',
    description:
      'Open (or create) a design project in the in-app design canvas and return its outline summary. The canvas is a page you own: every node has a stable id which is also written to data-did, so you can address elements precisely across turns.',
    input: {
      projectId: z.string().optional().describe('Project id (default: the currently open project)'),
      name: z.string().optional().describe('Display name for a new project')
    },
  },
  {
    name: 'design_read',
    description:
      'Read the design document outline: node ids, types, text, locked flags and the design frame. Use ids from here for design_patch; never invent ids.',
    input: {
      projectId: z.string().optional(),
      rootId: z.string().optional().describe('Only this subtree'),
      maxDepth: z.number().optional().describe('Limit depth (default 6)')
    },
  },
  {
    name: 'design_patch',
    description:
      'Apply design patches (insert / replace / remove / update / move / token). This is the only way to modify the canvas. Nodes locked by the user reject your operations; if a patch is rejected, explain the conflict instead of retrying blindly.',
    input: {
      projectId: z.string().optional(),
      ops: z
        .array(z.record(z.string(), z.unknown()))
        .describe(
          'Patch ops, e.g. {"op":"insert","parentId":"root","node":{"id":"hero","type":"box","children":[]}}, {"op":"update","targetId":"t1","patch":{"text":"新标题"}}, {"op":"update","targetId":"t1","patch":{"style":{}},"unset":["x","y"]} (return to flow layout), {"op":"token","name":"color","key":"brand.primary","value":"#2f6fed"}, {"op":"token","name":"color","key":"obsolete","value":"","unset":true} (delete token)'
        )
    },
  },
  {
    name: 'design_variants',
    description:
      'Offer 2–3 alternative options for one block and let the designer pick side by side in the canvas. Each option is a full replacement node for that block; the chosen one is applied, the others stay available in the document.',
    input: {
      blockId: z.string().describe('Node id of the block being re-designed'),
      options: z.array(z.record(z.string(), z.unknown())).describe('2–3 replacement DesignNode objects')
    }
  },
  {
    name: 'design_commit',
    description:
      'Commit the current design round to its git history (one commit per round) and return the commit hash. Summarize what changed in one line so the designer can find it later.',
    input: {
      projectId: z.string().optional(),
      summary: z.string().describe('One-line summary of this round')
    },
  },
  {
    name: 'design_export',
    description:
      'Export the current design as a zip (git archive of the latest committed round) and return the absolute path.',
    input: { projectId: z.string().optional() },
  },
  {
    name: 'list_site_permissions',
    description:
      'List the per-site permission allowlist: global category overrides plus every origin rule with its source (user or agent) and last update time. Read this before changing anything, so you know what the user already decided.',
    input: {},
    internal: true
  },
  {
    name: 'set_site_permission',
    description:
      'Set one permission category for one origin. Tightening (deny/ask) applies immediately. Loosening a high-risk category (media, display-capture, file-system, device, local-network) requires the user to confirm first - never assume approval, and never re-ask after a refusal. Only bare origins are accepted (scheme://host[:port], no path or query).',
    input: {
      origin: z.string().describe('Bare origin, e.g. https://meeting.tencent.com'),
      category: z
        .string()
        .describe('Permission category, e.g. media / notifications / geolocation / fullscreen'),
      decision: z.enum(['allow', 'ask', 'deny']).describe('allow = grant, ask = prompt, deny = block')
    },
    internal: true
  },
  {
    name: 'remove_site_permission',
    description:
      'Remove permission rules for an origin. Omit category to clear every rule for that origin. Removing rules is always safe and needs no confirmation.',
    input: {
      origin: z.string().describe('Bare origin'),
      category: z
        .string()
        .optional()
        .describe('Only this category (omit to clear all rules for the origin)')
    },
    internal: true
  },
  {
    name: 'get_settings_status',
    description:
      'Read the browser settings the agent is allowed to change (currently the ad blocker: whether it is on, and how many rules are loaded). Read this before changing anything.',
    input: {},
    internal: true
  },
  {
    name: 'set_adblock',
    description:
      'Turn the ad blocker on or off for the user. A restore point of the settings is captured before the first agent-driven change, so the user can always ask to undo it. Loopback and non-http(s) traffic is never blocked.',
    input: {
      enabled: z.boolean().describe('true = block ads, false = do not block anything')
    },
    internal: true
  },
  {
    name: 'restore_settings',
    description:
      'Restore the browser settings to the snapshot taken before the agent first changed them. This requires confirm: true because it overwrites the current settings; the pre-restore state is saved alongside as settings.before-restore.json.',
    input: {
      confirm: z
        .boolean()
        .optional()
        .describe('Must be true to actually restore; without it the call is refused')
    },
    internal: true
  }
]

export const toolNames = toolDefs.map((t) => t.name)
