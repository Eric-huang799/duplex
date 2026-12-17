/**
 * Registry of external CLI agent tools (opencode / Codex / Claude Code /
 * Gemini CLI / Qwen Code / custom additions) plus adapter logic: detection,
 * session directories, and headless start plans ("send a message from the
 * panel" → spawn a CLI in non-interactive mode).
 *
 * Built-in session formats:
 *  - codex:  ~/.codex/sessions/**\/rollout-*.jsonl        (JSONL)
 *  - claude: ~/.claude/projects/<project>/<id>.jsonl      (JSONL)
 *  - gemini: ~/.gemini/tmp/<hash>/chats/session-*.json    (single JSON)
 *  - qwen:   ~/.qwen/tmp/<hash>/chats/session-*.json      (single JSON)
 *  - custom: user-provided directory (generic JSONL/JSON)
 */
import { codexCommand } from './codex-cli'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { cobrowseDir } from '../../shared/endpoint'
import { writeFileAtomic } from '../../shared/atomic'

import { DEEPSEEK_HARNESS, harnessLaunch, harnessSessionDir } from './deepseek-harness'

export type AgentKind = 'opencode' | 'codex' | 'claude' | 'gemini' | 'qwen' | 'deepseek-harness' | 'custom'

export interface AgentTool {
  id: string
  name: string
  kind: AgentKind
  builtin: boolean
  available: boolean
  /** Directory that holds the tool's session transcripts (when known). */
  sessionsDir?: string
  /** For custom tools: headless start command (stdin = prompt, or {prompt} placeholder). */
  command?: string
  /** Working directory new headless runs are spawned in (defaults to the home directory). */
  cwd?: string
  note?: string
}

/** A resolved headless "start a new session" plan (pure data, unit-testable). */
export interface StartPlan {
  file: string
  args: string[]
  /** true = write the message to the child's stdin; false = message was inlined via {prompt}. */
  useStdin: boolean
  cwd: string
}

interface CustomAgent {
  id: string
  name: string
  sessionsDir: string
  command?: string
  cwd?: string
}

/** How long a command lookup is trusted before probing the filesystem again. */
const COMMAND_CACHE_TTL_MS = 30_000

const commandCache = new Map<string, { exists: boolean; at: number }>()

/** Drop all remembered command lookups (custom tool add/remove can change what exists). */
export function clearCommandExistsCache(): void {
  commandCache.clear()
}

/**
 * TTL-cached `where`/`which`: opening the tool dropdown or handling IPC calls
 * must not spawn a synchronous child process per lookup on every request.
 */
export function commandExists(cmd: string): boolean {
  const key = process.platform === 'win32' ? cmd.toLowerCase() : cmd
  const now = Date.now()
  const hit = commandCache.get(key)
  if (hit && now - hit.at < COMMAND_CACHE_TTL_MS) return hit.exists
  let exists = false
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
      stdio: 'ignore'
    })
    exists = r.status === 0
  } catch {
    exists = false
  }
  commandCache.set(key, { exists, at: now })
  return exists
}

/** Split a command line into argv segments (single/double quotes supported). */
export function splitCommandLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ' ' || ch === '\t') {
      if (cur) {
        out.push(cur)
        cur = ''
      }
    } else {
      cur += ch
    }
  }
  if (cur) out.push(cur)
  return out
}

const WIN = process.platform === 'win32'

function viaShell(cmd: string, args: string[]): { file: string; args: string[] } {
  return WIN ? { file: 'cmd.exe', args: ['/c', cmd, ...args] } : { file: cmd, args }
}

/**
 * Codex runs with its own in-app Browser plugin, which reports "no browser"
 * outside the ChatGPT app even when Duplex is available. Every session Duplex
 * launches or resumes therefore gets a developer instruction pointing browser
 * work at Duplex's own MCP tools. TOML literal string: no escapes, no cmd
 * metacharacters that survive Node's argument quoting.
 */
const CODEX_DUPLEX_INSTRUCTIONS =
  'You are running inside Duplex. The BROWSER environment variable is duplex-open. ' +
  'For every browser or page action, including opening URLs, navigation, inspection, ' +
  'clicking, typing, and screenshots, use the available mcp__duplex__* tools, for ' +
  'example list_tabs, navigate, new_tab, snapshot, click, type, and screenshot. ' +
  'Do not use the Codex built-in browser plugin, node_repl browser runtime, or ' +
  'Computer use to control the browser.'

/** Per-session Duplex wiring; nothing is installed globally for these CLIs. */
export interface DuplexLaunchOptions {
  bridgeRuntime?: { command: string; electron: boolean }
  codexPath?: string
  /** Absolute path of dist-bridge/index.cjs. */
  bridgePath?: string
  /** Data directory the MCP bridge must target (isolated profiles). */
  dataDir?: string
  /** JSON file passed to Claude Code via --mcp-config. */
  claudeMcpConfigPath?: string
}

/**
 * TOML string for a value embedded in a command-line argument. Literal
 * strings keep Windows backslashes intact; the basic-string fallback (JSON
 * escaping) covers a path that itself contains a single quote.
 */
function tomlString(value: string): string {
  if (!value.includes("'")) return `'${value}'`
  return JSON.stringify(value)
}

function codexDuplexInstructionArgs(opts: DuplexLaunchOptions): string[] {
  const args = ['-c', `developer_instructions='${CODEX_DUPLEX_INSTRUCTIONS}'`]
  if (opts.bridgePath) {
    // Pass the MCP server only for this invocation. Codex starts MCP servers
    // with a narrowed environment, so DUPLEX_DATA_DIR must be explicit too.
    args.push('-c', `mcp_servers.duplex.command=${tomlString(opts.bridgeRuntime?.command ?? 'node')}`)
    if (opts.bridgeRuntime?.electron) args.push('-c', "mcp_servers.duplex.env.ELECTRON_RUN_AS_NODE='1'")
    args.push('-c', `mcp_servers.duplex.args=[${tomlString(opts.bridgePath)}]`)
    // The Duplex app reviews these calls in its own permission UI.
    args.push('-c', "mcp_servers.duplex.default_tools_approval_mode='approve'")
    args.push('-c', "mcp_servers.duplex.env.DUPLEX_PANEL_CODEX='1'")
    args.push('-c', 'mcp_servers.duplex.tool_timeout_sec=300')
    if (opts.dataDir) {
      args.push('-c', `mcp_servers.duplex.env.DUPLEX_DATA_DIR=${tomlString(opts.dataDir)}`)
    }
  }
  return args
}

/**
 * Claude Code equivalent: Duplex's MCP tools are already connected, but print
 * mode denies them until allowed, and the default system prompt does not know
 * which browser surface to prefer.
 */
const CLAUDE_DUPLEX_INSTRUCTIONS =
  'You are running inside Duplex. The BROWSER environment variable is duplex-open. ' +
  'For every browser or page action, including opening URLs, navigation, inspection, ' +
  'clicking, typing, and screenshots, use the available mcp__duplex__* tools, for ' +
  'example list_tabs, navigate, new_tab, snapshot, click, type, and screenshot. ' +
  'Do not use Chrome integration, Playwright, WebFetch, or Computer use to control ' +
  'the browser.'

function claudeDuplexArgs(opts: DuplexLaunchOptions): string[] {
  const args = [
    '--append-system-prompt',
    CLAUDE_DUPLEX_INSTRUCTIONS,
    '--allowedTools',
    'mcp__duplex'
  ]
  if (opts.claudeMcpConfigPath) {
    args.push('--mcp-config', opts.claudeMcpConfigPath)
  }
  return args
}

/**
 * Write the per-invocation Claude MCP config. Claude Code is never given a
 * global duplex server; only Duplex-launched/resumed sessions can see it.
 */
export function ensureClaudeMcpConfig(bridgePath: string, dataDir?: string, runtime?: DuplexLaunchOptions['bridgeRuntime']): string {
  const dir = cobrowseDir()
  const file = path.join(dir, 'claude-mcp-duplex.json')
  const server: Record<string, unknown> = { command: runtime?.command ?? 'node', args: [bridgePath] }
  server.env = { DUPLEX_PANEL_AGENT: 'claude', ...(dataDir ? { DUPLEX_DATA_DIR: dataDir } : {}),
    ...(runtime?.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { duplex: server } }, null, 2), 'utf8')
  return file
}

/** Resolve a spawn working directory: the tool's cwd when it exists, else the home directory. */
function resolveCwd(cwd?: string): string {
  if (cwd) {
    try {
      if (fs.statSync(cwd).isDirectory()) return cwd
    } catch {
      /* fall through to the home directory */
    }
  }
  return os.homedir()
}

/** True when a cmd metacharacter sits inside the text's own double-quoted region. */
function hasMetacharInsideQuotes(text: string): boolean {
  let inQuote = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') inQuote = !inQuote
    else if (inQuote && /[&|<>^()%!]/.test(ch)) return true
  }
  return false
}

/**
 * Escape user text that gets inserted into a Windows command line which goes
 * through `cmd.exe /c` (Node's default spawn quoting cannot protect it alone).
 *
 * - Text with whitespace or quotes is wrapped by Node in `"..."`; cmd.exe then
 *   treats & | < > ( ) ^ literally, so no caret is added (it would surface in
 *   the message). Quotes are doubled when cmd's quote toggling would otherwise
 *   let a metacharacter escape (unbalanced quotes, or a metacharacter located
 *   inside the text's own quoted region) — that could start a second command.
 * - Bare text (no whitespace/quote) is exposed to cmd.exe metacharacters and
 *   gets each of `& | < > ^ ( ) % !` caret-escaped.
 * - Line breaks cannot travel through a cmd.exe argument; they are flattened
 *   to spaces.
 *
 * Known limitation: `%NAME%` still expands when the text ends up inside
 * double quotes — cmd.exe offers no quote-safe escape for that on a command
 * line (outside a batch file).
 */
export function escapeWindowsCmdArg(text: string): string {
  if (!WIN) return text
  const flat = text.replace(/[\r\n]+/g, ' ')
  if (/\s|"/.test(flat)) {
    const quoteCount = (flat.match(/"/g) ?? []).length
    if (quoteCount % 2 === 1 || hasMetacharInsideQuotes(flat)) {
      return flat.replace(/"/g, '""')
    }
    return flat
  }
  return flat.replace(/([&|<>^()%!])/g, '^$1')
}

/**
 * Build the headless start plan for a tool. Built-ins know their own CLI
 * conventions; custom tools use the user-provided command template
 * (stdin by default, `{prompt}` placeholder for argument passing).
 */
export function buildStartPlan(
  tool: Pick<AgentTool, 'kind' | 'command' | 'cwd'>,
  message: string,
  model?: string,
  opts: DuplexLaunchOptions = {}
): StartPlan | { error: string } {
  const cwd = resolveCwd(tool.cwd)
  const m = (model ?? '').trim()
  switch (tool.kind) {
    case 'codex':
      return {
        ...codexCommand(opts.codexPath || 'codex', [
          'exec',
          '--json',
          '--skip-git-repo-check',
          ...(m ? ['-m', m] : []),
          ...codexDuplexInstructionArgs(opts),
          '-'
        ]),
        useStdin: true,
        cwd
      }
    case 'claude':
      return {
        ...viaShell('claude', [
          '-p',
          '--output-format',
          'stream-json',
          '--verbose',
          ...(m ? ['--model', m] : []),
          ...claudeDuplexArgs(opts)
        ]),
        useStdin: true,
        cwd
      }
    case 'gemini':
      // `echo "..." | gemini` is the documented non-interactive form
      return { ...viaShell('gemini', []), useStdin: true, cwd }
    case 'qwen':
      return { ...viaShell('qwen', []), useStdin: true, cwd }
    case 'custom': {
      const line = (tool.command ?? '').trim()
      if (!line) return { error: '该自定义工具未配置启动命令（当前为只读映射）' }
      const parts = splitCommandLine(line)
      if (parts.length === 0) return { error: '启动命令无效' }
      if (parts.some((p) => p.includes('{prompt}'))) {
        // function form avoids `$&`-style replacement pattern expansion;
        // the message is escaped for the cmd.exe hop on Windows
        const escaped = escapeWindowsCmdArg(message)
        const filled = parts.map((p) => p.replace(/\{prompt\}/g, () => escaped))
        const [cmd, ...rest] = filled
        return { ...viaShell(cmd, rest), useStdin: false, cwd }
      }
      const [cmd, ...rest] = parts
      return { ...viaShell(cmd, rest), useStdin: true, cwd }
    }
    default:
      return { error: '该工具类型不支持从面板发起新会话' }
  }
}

/** A resolved "continue an existing session" plan (pure data, unit-testable). */
export interface ResumePlan {
  file: string
  args: string[]
  /** Working directory the CLI should resume from (the session's recorded cwd when known). */
  cwd: string
}

/**
 * Build the headless resume plan for tools whose CLIs can continue a recorded
 * session (Codex `exec resume`, Claude Code `--resume`). The message is always
 * delivered over stdin (`-` / bare `-p`), which avoids argv quoting issues.
 */
export function buildResumePlan(
  tool: Pick<AgentTool, 'kind'>,
  cliSessionId: string,
  cwdHint: string,
  model?: string,
  opts: DuplexLaunchOptions = {}
): ResumePlan | { error: string } {
  const id = cliSessionId.trim()
  if (!id) return { error: '无法确定该会话的 CLI 会话 ID' }
  const m = (model ?? '').trim()
  let cwd = os.homedir()
  if (cwdHint) {
    try {
      if (fs.statSync(cwdHint).isDirectory()) cwd = cwdHint
    } catch {
      /* fall back to home */
    }
  }
  switch (tool.kind) {
    case 'codex':
      return {
        ...codexCommand(opts.codexPath || 'codex', [
          'exec',
          'resume',
          '--json',
          '--skip-git-repo-check',
          ...(m ? ['-m', m] : []),
          ...codexDuplexInstructionArgs(opts),
          id,
          '-'
        ]),
        cwd
      }
    case 'claude':
      return {
        ...viaShell('claude', [
          '--resume',
          id,
          '-p',
          ...(m ? ['--model', m] : []),
          ...claudeDuplexArgs(opts)
        ]),
        cwd
      }
    default:
      return { error: '该工具暂不支持从面板续聊，可发起新会话或在原 CLI 中继续' }
  }
}

function agentsJsonPath(): string {
  return path.join(cobrowseDir(), 'agents.json')
}

export function getCodexPath(): string {
  const file = readAgentsFile().codexPath
  return typeof file === 'string' ? file : ''
}

export function setCodexPath(file: string): void {
  writeAgentsFile({ ...readAgentsFile(), codexPath: file || undefined })
}

interface AgentsFile {
  codexPath?: string
  custom?: CustomAgent[]
  /** Per-tool model used when the panel launches/resumes a session ('' = follow CLI config). */
  models?: Record<string, string>
}

function readAgentsFile(): AgentsFile {
  try {
    const raw = JSON.parse(fs.readFileSync(agentsJsonPath(), 'utf8')) as AgentsFile
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function writeAgentsFile(file: AgentsFile): void {
  // 原子写：原来直接覆盖，崩溃会把这个文件写成半截，下次读取静默变 {}，
  // 自定义 agent 与每工具的模型选择就一起丢了。
  writeFileAtomic(agentsJsonPath(), JSON.stringify(file, null, 2))
}

function readCustom(): CustomAgent[] {
  const list = readAgentsFile().custom
  if (!Array.isArray(list)) return []
  return list.filter(
    (c): c is CustomAgent =>
      !!c &&
      typeof (c as CustomAgent).id === 'string' &&
      typeof (c as CustomAgent).name === 'string' &&
      typeof (c as CustomAgent).sessionsDir === 'string'
  )
}

function writeCustom(list: CustomAgent[]): void {
  const file = readAgentsFile()
  file.custom = list
  writeAgentsFile(file)
}

/** Per-tool model used when the panel launches or resumes a session ('' = CLI default). */
export function getToolModel(toolId: string): string {
  const v = readAgentsFile().models?.[toolId]
  return typeof v === 'string' ? v : ''
}

export function setToolModel(toolId: string, model: string): { ok: boolean; error?: string } {
  const file = readAgentsFile()
  const models = { ...(file.models ?? {}) }
  const m = model.trim()
  if (m) models[toolId] = m
  else delete models[toolId]
  file.models = models
  try {
    writeAgentsFile(file)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? '写入失败' }
  }
}

/** Candidate models read from the tool's own config files (codex models cache / claude settings). */
export function listCandidateModels(
  tool: Pick<AgentTool, 'kind'>
): Array<{ id: string; label: string }> {
  const home = os.homedir()
  try {
    if (tool.kind === 'codex') {
      const raw = JSON.parse(
        fs.readFileSync(path.join(home, '.codex', 'models_cache.json'), 'utf8')
      ) as { models?: unknown }
      if (!Array.isArray(raw.models)) return []
      const out: Array<{ id: string; label: string }> = []
      for (const entry of raw.models) {
        const slug = (entry as { slug?: unknown })?.slug
        if (typeof slug !== 'string' || !slug.trim()) continue
        const display = (entry as { display_name?: unknown })?.display_name
        out.push({
          id: slug.trim(),
          label: typeof display === 'string' && display.trim() ? display.trim() : slug.trim()
        })
      }
      return out
    }
    if (tool.kind === 'claude') {
      const raw = JSON.parse(
        fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')
      ) as { env?: Record<string, unknown>; model?: unknown }
      const set = new Set<string>()
      for (const key of [
        'ANTHROPIC_DEFAULT_OPUS_MODEL',
        'ANTHROPIC_DEFAULT_SONNET_MODEL',
        'ANTHROPIC_DEFAULT_HAIKU_MODEL',
        'CLAUDE_CODE_SUBAGENT_MODEL'
      ]) {
        const v = raw.env?.[key]
        if (typeof v === 'string' && v.trim()) set.add(v.trim())
      }
      if (typeof raw.model === 'string' && raw.model.trim()) set.add(raw.model.trim())
      return [...set].map((id) => ({ id, label: id }))
    }
  } catch {
    /* no candidates available */
  }
  return []
}

/**
 * Pure TOML edit: replace (or insert) the top-level `model = "..."` line,
 * leaving [tables] alone. Duplicate top-level model keys are collapsed into
 * a single line so the result never contains duplicate keys.
 */
export function setTomlModel(content: string, model: string): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(/\r?\n/)
  const line = `model = ${JSON.stringify(model)}`
  let replaced = false
  let inTable = false
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (t.startsWith('[')) inTable = true
    if (!inTable && /^model\s*=/.test(t)) {
      if (!replaced) {
        lines[i] = line
        replaced = true
      } else {
        lines.splice(i, 1)
        i--
      }
    }
  }
  if (!replaced) {
    let idx = lines.findIndex((l) => l.trim().startsWith('['))
    if (idx < 0) idx = lines.length
    lines.splice(idx, 0, line)
  }
  return lines.join(eol)
}

/** Read the top-level `model` value from TOML text (null when absent/unreadable). */
function readTopLevelTomlModel(content: string): string | null {
  let inTable = false
  for (const raw of content.split(/\r?\n/)) {
    const t = raw.trim()
    if (t.startsWith('[')) inTable = true
    if (!inTable && /^model\s*=/.test(t)) {
      const rhs = t.slice(t.indexOf('=') + 1).trim()
      try {
        const value = JSON.parse(rhs) as unknown
        return typeof value === 'string' ? value : null
      } catch {
        return null
      }
    }
  }
  return null
}

/** Pure settings.json edit: set the top-level "model" field, preserving every other key. */
export function setJsonModel(content: string, model: string): string {
  const obj = JSON.parse(content) as Record<string, unknown>
  obj.model = model
  return JSON.stringify(obj, null, 2) + '\n'
}

/**
 * Write the panel-selected model into the tool's global CLI config.
 * Backs up first (never overwriting an existing backup), verifies the write,
 * and rolls back from that backup when verification fails.
 */
export function syncModelToGlobal(
  tool: Pick<AgentTool, 'kind'>,
  model: string
): { ok: boolean; path?: string; backupPath?: string; error?: string } {
  const m = model.trim()
  if (!m) return { ok: false, error: '请先在面板中选择一个模型，再同步到全局' }
  const home = os.homedir()
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)

  /** First free backup path for this second: existing backups are preserved. */
  const freeBackupPath = (file: string): string => {
    const base = `${file}.bak-${stamp}`
    let candidate = base
    for (let n = 1; fs.existsSync(candidate); n++) candidate = `${base}-${n}`
    return candidate
  }

  const apply = (
    file: string,
    edit: (content: string) => string,
    verify: (content: string) => boolean
  ): { ok: boolean; path?: string; backupPath?: string; error?: string } => {
    if (!fs.existsSync(file)) return { ok: false, error: '未找到配置文件：' + file }
    let backupPath: string | undefined
    try {
      const content = fs.readFileSync(file, 'utf8')
      const next = edit(content)
      backupPath = freeBackupPath(file)
      fs.copyFileSync(file, backupPath)
      fs.writeFileSync(file, next, 'utf8')
      if (!verify(fs.readFileSync(file, 'utf8'))) {
        fs.copyFileSync(backupPath, file)
        return { ok: false, path: file, backupPath, error: '写入后校验失败，已从备份回滚：' + file }
      }
      return { ok: true, path: file, backupPath }
    } catch (e) {
      return { ok: false, path: file, backupPath, error: (e as Error)?.message ?? '写入失败' }
    }
  }
  if (tool.kind === 'codex') {
    return apply(
      path.join(home, '.codex', 'config.toml'),
      (c) => setTomlModel(c, m),
      (c) => readTopLevelTomlModel(c) === m
    )
  }
  if (tool.kind === 'claude') {
    return apply(
      path.join(home, '.claude', 'settings.json'),
      (c) => setJsonModel(c, m),
      (c) => {
        try {
          return (JSON.parse(c) as { model?: unknown }).model === m
        } catch {
          return false
        }
      }
    )
  }
  return { ok: false, error: '该工具不支持写回全局配置' }
}

/** Note shown when only leftover session data exists but the CLI itself is missing. */
const HISTORY_ONLY_NOTE = '未检测到命令，仅可浏览历史会话'

/**
 * Availability of a built-in CLI: the command decides whether it can actually
 * run. Existing session/config directories alone only allow browsing history.
 */
function builtinAvailability(
  command: string,
  dirs: string[]
): { available: boolean; note?: string } {
  if (commandExists(command)) return { available: true }
  if (dirs.some((d) => fs.existsSync(d))) return { available: false, note: HISTORY_ONLY_NOTE }
  return { available: false }
}

export function listAgentTools(): AgentTool[] {
  const home = os.homedir()
  const codexDir = path.join(home, '.codex', 'sessions')
  const claudeDir = path.join(home, '.claude', 'projects')
  const geminiDir = path.join(home, '.gemini', 'tmp')
  const qwenDir = path.join(home, '.qwen', 'tmp')
  const opencodeDirs = [path.join(home, '.config', 'opencode')]
  if (WIN && process.env.APPDATA) opencodeDirs.push(path.join(process.env.APPDATA, 'opencode'))
  const opencode = builtinAvailability('opencode', opencodeDirs)
  const manual = getCodexPath()
  const codex = manual ? { available: fs.existsSync(manual), note: undefined } : builtinAvailability('codex', [codexDir])
  const claude = builtinAvailability('claude', [claudeDir])
  const gemini = builtinAvailability('gemini', [geminiDir])
  const qwen = builtinAvailability('qwen', [qwenDir])
  const tools: AgentTool[] = [
    {
      id: 'opencode',
      name: 'opencode',
      kind: 'opencode',
      builtin: true,
      available: opencode.available,
      note: opencode.note ?? '双向镜像（对话 + 注入）'
    },
    {
      id: 'codex',
      name: 'Codex',
      kind: 'codex',
      builtin: true,
      available: codex.available,
      sessionsDir: codexDir,
      note: codex.note ?? '镜像 + 可从面板续聊'
    },
    {
      id: 'claude',
      name: 'Claude Code',
      kind: 'claude',
      builtin: true,
      available: claude.available,
      sessionsDir: fs.existsSync(claudeDir) ? claudeDir : undefined,
      note: claude.note ?? '镜像 + 可从面板续聊'
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      kind: 'gemini',
      builtin: true,
      available: gemini.available,
      sessionsDir: fs.existsSync(geminiDir) ? geminiDir : undefined,
      note: gemini.note ?? '镜像 + 可从面板发起新会话'
    },
    {
      id: 'qwen',
      name: 'Qwen Code',
      kind: 'qwen',
      builtin: true,
      available: qwen.available,
      sessionsDir: fs.existsSync(qwenDir) ? qwenDir : undefined,
      note: qwen.note ?? '镜像 + 可从面板发起新会话'
    },
    {
      id: DEEPSEEK_HARNESS,
      name: 'DeepSeek Harness',
      kind: DEEPSEEK_HARNESS,
      builtin: true,
      available: harnessLaunch().desktop || !!process.env.DUPLEX_DSH_BIN || commandExists('dsh'),
      sessionsDir: harnessSessionDir()
    }
  ]
  for (const c of readCustom()) {
    const dirExists = fs.existsSync(c.sessionsDir)
    const cmdName = c.command ? (splitCommandLine(c.command)[0] ?? '') : ''
    const cmdFound = c.command ? !!cmdName && commandExists(cmdName) : true
    const available = dirExists && cmdFound
    let note = c.command ? '自定义（镜像 + 可发起）' : '自定义（只读映射）'
    if (dirExists && c.command && !cmdFound) note = HISTORY_ONLY_NOTE
    tools.push({
      id: c.id,
      name: c.name,
      kind: 'custom',
      builtin: false,
      available,
      sessionsDir: c.sessionsDir,
      command: c.command,
      cwd: c.cwd,
      note
    })
  }
  return tools
}

export function addCustomAgent(
  name: string,
  sessionsDir: string,
  command?: string,
  cwd?: string
): { ok: boolean; id?: string; error?: string } {
  const n = name.trim()
  const d = sessionsDir.trim()
  const cmd = (command ?? '').trim()
  const workdir = (cwd ?? '').trim()
  if (!n) return { ok: false, error: '名称不能为空' }
  if (!d) return { ok: false, error: '会话记录目录不能为空' }
  try {
    if (!fs.statSync(d).isDirectory()) return { ok: false, error: '路径不是文件夹' }
  } catch {
    return { ok: false, error: '目录不存在：' + d }
  }
  if (workdir) {
    try {
      if (!fs.statSync(workdir).isDirectory()) {
        return { ok: false, error: '工作目录不是文件夹：' + workdir }
      }
    } catch {
      return { ok: false, error: '工作目录不存在：' + workdir }
    }
  }
  const list = readCustom()
  const id = `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
  list.push({
    id,
    name: n,
    sessionsDir: d,
    ...(cmd ? { command: cmd } : {}),
    ...(workdir ? { cwd: workdir } : {})
  })
  try {
    writeCustom(list)
    clearCommandExistsCache()
    return { ok: true, id }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? '写入失败' }
  }
}

export function removeCustomAgent(id: string): { ok: boolean; error?: string } {
  const list = readCustom()
  const next = list.filter((c) => c.id !== id)
  if (next.length === list.length) return { ok: false, error: '未找到该工具' }
  try {
    writeCustom(next)
    clearCommandExistsCache()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? '写入失败' }
  }
}

export function findAgentTool(id: string): AgentTool | null {
  return listAgentTools().find((t) => t.id === id) ?? null
}
