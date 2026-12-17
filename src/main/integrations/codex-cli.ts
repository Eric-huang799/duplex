import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const windows = process.platform === 'win32'
const options = { windowsHide: true, timeout: 5000, maxBuffer: 65536, cwd: os.homedir() }
export interface CodexBinary { file: string; version: string }

export function codexCommand(file: string, args: string[]): { file: string; args: string[] } {
  if (!windows || /\.exe$/i.test(file)) return { file, args }
  // Batch wrappers require cmd. Refuse shell syntax in variable arguments.
  if ([file, ...args].some(s => /[&|<>^%!"\r\n]/.test(s))) throw new Error('请选择 Codex .exe 文件')
  return { file: 'cmd.exe', args: ['/d', '/c', 'call', file, ...args] }
}

async function query(file: string, args: string[]): Promise<string> {
  const cmd = codexCommand(file, args)
  const result = await run(cmd.file, cmd.args, options)
  return result.stdout + '\n' + result.stderr
}

export async function probeCodex(file: string): Promise<CodexBinary | undefined> {
  try {
    if (!path.isAbsolute(file) || (windows && !/\.(exe|cmd|bat)$/i.test(file))) return
    if (!(await fs.promises.stat(file)).isFile()) return
    const version = (await query(file, ['--version'])).match(/^codex(?:-cli)?\s+(\d+\.\d+\.\d+)/im)?.[1]
    if (version) return { file, version }
  } catch { /* missing, inaccessible or broken installation */ }
}

export async function codexLogin(file: string): Promise<boolean | null> {
  try {
    const status = await query(file, ['login', 'status'])
    return /not logged in/i.test(status) ? false : /logged in/i.test(status) ? true : null
  }
  catch (e) {
    const err = e as { stderr?: string; stdout?: string }
    return /not logged in/i.test(String(err.stderr) + err.stdout) ? false : null
  }
}

export function preferredCodex(binaries: CodexBinary[]): CodexBinary | undefined {
  return [...binaries].sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))[0]
}

async function discover(): Promise<CodexBinary | undefined> {
  // Do not search the session working directory, which may be an arbitrary project.
  const paths = new Set<string>()
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    for (const name of windows ? ['codex.exe', 'codex.cmd', 'codex.bat'] : ['codex']) {
      paths.add(path.join(dir, name))
    }
  }
  if (windows && ![...paths].some(file => /\\WindowsApps\\OpenAI\.Codex_.*\\codex\.exe$/i.test(file) && fs.existsSync(file))) {
    try {
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
      const { stdout } = await run(ps, ['-NoProfile', '-NonInteractive', '-Command',
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-AppxPackage -Name OpenAI.Codex).InstallLocation'], options)
      const root = stdout.trim()
      if (path.isAbsolute(root)) paths.add(path.join(root, 'app/resources/codex.exe'))
    } catch { /* Store not available */ }
  }
  const results = await Promise.all([...paths].map(probeCodex))
  return preferredCodex(results.filter((r): r is CodexBinary => !!r))
}

let cache: { key: string; until: number; value: Promise<CodexBinary | undefined> } | undefined
export function resolveCodex(key = '', refresh = false): Promise<CodexBinary | undefined> {
  if (!refresh && cache?.key === key && cache.until > Date.now()) return cache.value
  const value = key ? probeCodex(key) : discover()
  cache = { key, until: Date.now() + 60000, value }
  return value
}

export function configuredModel(): string {
  try {
    const config = fs.readFileSync(path.join(os.homedir(), '.codex', 'config.toml'), 'utf8')
    return config.split(/^\s*\[/m)[0].match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1] ?? ''
  } catch { return '' }
}
