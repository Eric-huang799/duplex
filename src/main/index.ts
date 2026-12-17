import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  session,
  shell,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents
} from 'electron'
import path from 'node:path'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { TabManager, type PageContextMenuInfo, type Tab } from './tabs'
import { createToolbarPopup } from './toolbar-popup'
import { BrowserDataStore } from './browser-data'
import { DownloadManager } from './downloads'
import { PartialDownloadStore } from './download-partials'
import { MirrorStore } from './mirror'
import { createToolExecutor, type ToolExecutor } from './tool-handlers'
import { startHttpServer, type RunningHttpServer } from './http-server'
import {
  hideAllVisuals,
  isAiPaused,
  overlaySend,
  pauseAi,
  resumeAi,
  aiPausedAt
} from './overlay'
import { abortOperation, beginOperation, endOperation, runInOperation } from './interrupt'
import {
  createAnnotationSubmitHandler,
  type AnnotationDelivery,
  type AnnotationSubmitHandler,
  type AnnotationSubmitPayload
} from './annotations'
import { cobrowseDir, removeEndpoint, writeEndpoint } from '../shared/endpoint'
import { PANEL_AGENT_CALLER_PREFIX, PANEL_CODEX_CALLER_PREFIX } from '../shared/caller-id'
import { allowsCodexRoundRead, automaticallyAllowsCodexTool, browserInspectionExpression, externalBrowserPermissionProfile,
  isBrowserPermissionProfile, isCodexBrowserPermissionLevel, type BrowserPermissionProfile,
  type CodexBrowserPermissionLevel } from '../shared/codex-browser-permissions'
import { AssetStore } from './assets'
import { isApprovalMode, isCriticalBrowserTool } from '../shared/approval'
import { decodeStartPageBackground, readStartPageBackground, saveStartPageBackground } from './start-page-background'
import { normalizeBinding, parseBinding, validateBinding } from '../shared/hotkeys'
import {
  DEFAULT_SHORTCUTS,
  BROWSER_MENU_KEYS,
  bindingConflicts,
  activeShortcuts,
  effectiveShortcuts,
  isShortcutAction,
  sameShortcut,
  shortcutLabel,
  validateShortcuts
} from '../shared/shortcuts'
import {
  activeAgentConfig,
  loadSettings,
  saveApprovalMode,
  saveAgentAutoContinueRounds,
  saveAiPaused,
  saveConfirmBeforeDownload,
  saveEmergencyStopKeys,
  saveLanguage,
  saveProviders,
  saveSearchEngine,
  saveSession,
  saveShortcuts,
  saveTheme,
  saveDevToolsDock,
  type AgentConfig,
  type ThemeSetting
} from './settings'
import { isValidLangSetting, resolveLang, translate } from '../shared/i18n'
import { currentLang, mt, setMainLanguage } from './i18n'
import {
  deriveName,
  maskProviders,
  mergeProviders,
  newProviderId,
  providersFromOpencode
} from './agent/providers'
import { SessionBus } from './session-bus'
import { AgentRuntime } from './agent/runtime'
import { testProvider } from './agent/provider-test'
import { BackgroundSessionRunner, sessionCallerId } from './agent/session-runner'
import { createSkillToolHandlers } from './agent/skill-tools'
import { FeatureHost } from './features/host'
import { createDesignFeature } from './features/design-canvas'
import { createFsToolHandlers } from './agent/fs-tools'
import { createSitePermissionHandlers } from './agent/permission-tools'
import { createSettingToolHandlers } from './agent/setting-tools'
import { parseFilterList } from './adblock/filter-list'
import { AdblockEngine } from './adblock/matcher'
import { cosmeticCssFor } from './adblock/cosmetic'
import { RuleSource, type RuleFetchResult } from './adblock/rule-source'
import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { saveAdblockEnabled } from './settings'
import { ensureRestorePoint, restoreFromPoint } from './settings-restore'
import { isOllamaEndpoint, probeOllamaModel } from './agent/llm/ollama-native'
import { importSkillFromFolder, listSkills, removeSkill, setSkillEnabled } from './agent/skills'
import { importStatus } from './agent/auth-import'
import { parseNetscapeBookmarks, scanLocalBrowserBookmarks } from './bookmark-import'
import {
  claudeDesktopConfigHint,
  claudeMcpCommand,
  codexConfigStatus,
  installCodexMcp
} from './integrations/setup'
import {
  addCustomAgent,
  buildResumePlan,
  buildStartPlan,
  ensureClaudeMcpConfig,
  findAgentTool,
  getToolModel,
  getCodexPath,
  setCodexPath,
  listAgentTools,
  listCandidateModels,
  removeCustomAgent,
  setToolModel,
  syncModelToGlobal
} from './integrations/agents'
import { DEEPSEEK_HARNESS, harnessBridge, harnessLaunch, harnessSessionDir, listHarnessSessions,
  readHarnessLog, runHarnessTurn } from './integrations/deepseek-harness'
import {
  claudeLineMessages,
  codexLineMessages,
  customLineMessages,
  listClaudeSessions,
  listCodexSessions,
  listCustomSessions,
  listGeminiSessions,
  readClaudeSession,
  readCodexSession,
  readCustomSession,
  readGeminiSession,
  readSessionMeta,
  type TranscriptMessage
} from './integrations/transcripts'
import { resolveAddress } from '../shared/url'
import { SEARCH_ENGINES, searchUrl, type SearchEngine } from '../shared/search'
import { isTrustedImportedHost } from '../shared/trusted-hosts'
import type { AgentTask, BrowserMenuAction, BrowserMenuState, BrowserToolsSide, ChatSendResult, ContentBounds, DevToolsDock, StartPageBackground, StartPageBackgroundResult, ToolbarPopupAnchor } from '../shared/protocol'
import { DEFAULT_START_PAGE_BACKGROUND_MODE, SETTINGS_SECTIONS, type SettingsSection } from '../shared/protocol'
import { isLlmProtocol } from '../shared/llm'
import { duplexShimEnv, ensureOpenShim, extractHttpUrl } from './open-shim'
import { CollaborationCoordinator, currentCaller, PAGE_READ_TOOLS, withCaller } from './collaboration'
import { ForegroundInputQueue, ForegroundObservation, type ForegroundPageInput } from './foreground-input'
import { configurePlaywright, closePlaywright } from './playwright-browser'
import { setIoLogger } from './cdp'
import { printPage, savePageAsPdf, suggestedPdfName, type PrintableContents } from './printing'
import { AppUpdater, type UpdaterLike } from './updater'
import { exportTranscriptMarkdown, type TranscriptEvent } from '../shared/transcript-export'
import { BrowserSessionStore } from './browser-session'
import { TimelineStore } from './timeline'
import { PermissionStore } from './permission-store'
import { PermissionRuntime, type PermissionPrompt, type PromptAnswer } from './permission-runtime'
import { originOfUrl, type Decision, type PermissionCategory } from '../shared/permissions'
import { DENIED_GUIDANCE, accessOrigin, decideAccess } from '../shared/access-policy'
import { assessSiteRisk, shouldWarn } from '../shared/site-risk'
import { classifySite } from '../shared/sensitive-sites'
import { detectChallenge, shouldPauseAgent, type ChallengeSignals } from '../shared/challenge'
import { SiteConsentStore } from './site-consent'
// 多 agent 仲裁实验：仅在 DUPLEX_ARBITER_EXPERIMENT=1 时启用
import { runArbiterExperiment } from './arbiter-experiment'
import { MultiAgentArbiter } from './multi-agent-arbiter'
import { markAgentDownloadSource, isAgentDownloadSource, navigateAsHuman } from './agent-downloads'
import { codexCommand, codexLogin, configuredModel, resolveCodex } from './integrations/codex-cli'
import { StartedSessionTracker } from './integrations/session-events'
import { openDefaultAppsSettings, registerAsCandidateBrowser } from './browser-registration'

const VERSION = (() => {
  try {
    return app.getVersion()
  } catch {
    return '0.0.0'
  }
})()

/** True only for our own renderer (dev server or packaged file URL). */
function isAppRendererUrl(target: string): boolean {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev && target.startsWith(dev)) return true
  return /^file:\/\/.*\/out\/renderer\//i.test(target)
}

/**
 * Pages get no camera/mic/notification/geolocation by default. Clipboard write is
 * allowed only for the app window (copy-link / copy-command buttons).
 */
// ─── 站点权限（见 docs/design-site-permissions.md）─────────────────────────
// 旧实现是"一律拒绝"：全屏、DRM、打印、SSO 存储全被砍掉，且用户无处放行。
// 现在交给策略内核按类别分级，只有 `ask` 的类别才打扰用户。
let permissions: PermissionStore | null = null
/** AI 访问授权表（session / always 两种范围）。 */
let siteConsent: SiteConsentStore | null = null
let permissionRuntime: PermissionRuntime | null = null
/** 渲染层是否已声明支持权限提示条。没有它就不弹窗，直接拒绝（fail-closed）。 */
let permissionUiReady = false
/** 等待用户回答的询问：id → 结算函数。 */
const pendingPermissionPrompts = new Map<number, (answer: PromptAnswer) => void>()

// ─── 广告拦截 ───────────────────────────────────────────────────────────────
// 网络层由 AdblockEngine 决定 cancel；元素隐藏只注入 display:none 的 CSS，
// 绝不移除 DOM（AI 的 snapshot 必须和人看到的页面结构一致）。
let adblock = new AdblockEngine(parseFilterList(''))
let adblockEnabled = true
let adblockStats = { accepted: 0, skipped: 0 }
/** 最近一次规则加载的来源（'network' / 'cache' / 'empty'），供设置界面显示。 */
let adblockRuleSource = 'unknown'
const cosmeticCssKeys = new Map<number, string>()
/** 每个 contents 上一次注入的 CSS 文本，避免同一页面重复注入同一份规则。 */
const cosmeticLastText = new Map<number, string>()

function applyRuleText(listText: string, source: string): void {
  const parsed = parseFilterList(listText)
  adblock = new AdblockEngine(parsed)
  adblockStats = { accepted: parsed.stats.accepted, skipped: parsed.stats.skipped }
  logLine(
    `[adblock] source=${source} accepted=${adblockStats.accepted} skipped=${adblockStats.skipped} ` +
      `domains=${adblock.size.domains} regex=${adblock.size.blockRegex} cosmetic=${adblock.size.cosmetic}`
  )
}

function loadAdblockList(): void {
  try {
    const file = app.isPackaged
      ? path.join(process.resourcesPath, 'adblock', 'easylist.txt')
      : path.join(app.getAppPath(), 'resources', 'adblock', 'easylist.txt')
    applyRuleText(fs.readFileSync(file, 'utf8'), 'bundled')
  } catch {
    logLine('[adblock] 未找到内置规则文件，等待联网拉取')
  }
}

/** 用 Electron 的 net 取规则：它跟随系统代理，本机不走代理拿不到外网。 */
function netFetchText(url: string): Promise<RuleFetchResult> {
  return new Promise<RuleFetchResult>((resolve, reject) => {
    let settled = false
    const done = (fn: () => void): void => {
      if (settled) return
      settled = true
      fn()
    }
    let request: Electron.ClientRequest
    try {
      request = net.request({ method: 'GET', url, redirect: 'follow' })
    } catch (error) {
      reject(error as Error)
      return
    }
    request.on('error', (error) => done(() => reject(error)))
    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        done(() => reject(new Error(`HTTP ${response.statusCode}`)))
        return
      }
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      response.on('end', () => done(() => resolve({ url, body: Buffer.concat(chunks).toString('utf8') })))
      response.on('error', (error: Error) => done(() => reject(error)))
    })
    request.end()
  })
}

/** 启动后异步拉取规则：不阻塞窗口，失败退回缓存，全部失败就继续不拦截。 */
async function refreshAdblockRules(force = false): Promise<void> {
  try {
    const source = new RuleSource({ directory: cobrowseDir() }, netFetchText)
    const outcome = await (force ? source.refresh() : source.load())
    if (!adblockEnabled) return
    adblockRuleSource = outcome.source
    logLine(
      `[adblock] rules source=${outcome.source} bytes=${outcome.text.length} ` +
        `detail=${JSON.stringify(outcome.perUrl.map((entry) => ({ ok: entry.ok, bytes: entry.bytes, error: entry.error })))}`
    )
    if (outcome.text) applyRuleText(outcome.text, outcome.source)
    else logLine('[adblock] 没有可用的规则，当前不拦截任何请求')
  } catch (error) {
    logLine(`[adblock] 规则拉取异常：${(error as Error)?.message ?? error}`)
  }
}

/** 应用并持久化总开关。改动前先建还原点（AI 也能走这条路径）。 */
function applyAdblockEnabled(enabled: boolean): { ok: boolean; error?: string } {
  ensureRestorePoint(cobrowseDir())
  const saved = saveAdblockEnabled(enabled)
  adblockEnabled = enabled
  if (enabled) loadAdblockList()
  else adblock = new AdblockEngine(parseFilterList(''))
  return saved.ok ? { ok: true } : { ok: false, error: saved.error }
}

/** 恢复到 AI 改动设置之前的快照，并把运行时状态重新对齐。 */
function restorePreAiSettings(): { ok: boolean; error?: string } {
  const result = restoreFromPoint(cobrowseDir())
  if (!result.ok) return result
  adblockEnabled = loadSettings().adblockEnabled !== false
  if (adblockEnabled) loadAdblockList()
  else adblock = new AdblockEngine(parseFilterList(''))
  // 刻意**不重建** PermissionStore：还原点只备份 settings.json，permissions.json 没变；
  // 而 permissionRuntime 构造时按值捕获了实例，重建会让运行期判权用旧实例、
  // 并把用户新改的规则用旧快照覆盖掉。
  return { ok: true }
}

function attachAdblock(ses: Session): void {
  // 每个 session 的 onBeforeRequest 只能挂一个监听器；将来别的功能也要用时在此合并
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    try {
      callback({ cancel: adblockEnabled && adblock.match(details.url).blocked })
    } catch {
      callback({ cancel: false }) // 拦截器故障时永远放行
    }
  })
}

function attachCosmeticFiltering(): void {
  app.on('web-contents-created', (_event, wc) => {
    // 同 challenge 监控：按身份排除应用自身 UI（getType() 一律是 'window'）
    if (!win || wc.id === win.webContents.id) return
    const refresh = (): void => {
      void (async () => {
        if (!adblockEnabled) return
        const url = wc.getURL()
        if (!/^https?:/i.test(url)) return
        // 默认只套用带域名限定的精确规则；通用规则需要显式打开（见 cosmetic.ts 注释）
        const css = cosmeticCssFor(adblock, url, {
          includeGeneric: process.env['DUPLEX_COSMETIC_GENERIC'] === '1'
        })
        if (!css) return
        // 同一 contents 的同一份规则不重复注入（多事件会触发多次）
        if (cosmeticLastText.get(wc.id) === css && cosmeticCssKeys.has(wc.id)) return
        const previous = cosmeticCssKeys.get(wc.id)
        if (previous) {
          try {
            await wc.removeInsertedCSS(previous)
          } catch {
            /* frame already gone */
          }
          cosmeticCssKeys.delete(wc.id)
        }
        try {
          cosmeticCssKeys.set(wc.id, await wc.insertCSS(css, { cssOrigin: 'user' }))
          cosmeticLastText.set(wc.id, css)
          logLine(`[adblock] 元素隐藏已注入 bytes=${css.length} url=${url.slice(0, 80)}`)
        } catch {
          /* frame already gone */
        }
      })()
    }
    wc.on('did-finish-load', refresh)
    wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
      if (isMainFrame) refresh()
    })
    wc.on('destroyed', () => {
      cosmeticCssKeys.delete(wc.id)
      cosmeticLastText.delete(wc.id)
    })
  })
}

/**
 * 硬闸门：AI 访问敏感/未授权站点前的授权检查。
 *
 * 提示词只能"要求"模型先问，绕过它的办法太多（换措辞、换标签、改写 URL）。
 * 所以在主进程执行动作**之前**自己判一次：需要授权就弹确认，用户拒绝就
 * 直接把工具调用按失败返回，并明确禁止绕过。
 *
 * 授权按 (actor, origin) 判定：`actor` 是当前工具调用链上的 agent 身份，
 * A 授权过的站点不会顺带放行 B。
 */
async function ensureAgentAccess(
  targetUrl: string,
  actor: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!siteConsent) return { ok: true }
  const verdict = decideAccess({
    actor: 'agent',
    agentId: actor,
    url: targetUrl,
    grants: siteConsent.list(),
    // 未列出的普通站点目前默认放行；「AI 可访问未授权站点」总闸留作设置项（下一步接线）
    agentMayBrowseUnlisted: true
  })
  if (verdict.decision === 'allow') return { ok: true }
  // Full browsing permission covers site entry, never an explicit denial.
  if (verdict.decision === 'need-consent' && ['full', 'dangerous'].includes(browserPermissionLevel(browserProfile(actor)))) return { ok: true }
  if (verdict.decision === 'need-consent' && siteConsent.isTrustedSession()) {
    const trustedOrigin = accessOrigin(targetUrl) ?? targetUrl
    logLine(`[consent] 信任模式放行 ${actor} 访问 ${trustedOrigin}（用户已在本会话选择全部放行）`)
    timeline?.record({ kind: 'takeover', detail: `信任模式放行 ${actor} 访问 ${trustedOrigin}` })
    return { ok: true }
  }
  if (verdict.decision === 'deny') return { ok: false, error: `${verdict.reason ?? '拒绝访问'}。${DENIED_GUIDANCE}` }
  if (loadSettings().approvalMode === 'auto') {
    logLine(`[consent] 全自动模式放行 ${actor} 访问 ${accessOrigin(targetUrl) ?? targetUrl}`)
    return { ok: true }
  }

  const origin = accessOrigin(targetUrl) ?? targetUrl
  const requester = mt('consent.requestedBy', { agent: actor })
  const approved = await confirmScript({
    // 确认卡的 command 默认可见、preview 默认折叠，所以请求方必须写在 command 里。
    command: `${requester}\n访问 ${origin}`,
    cwd: '',
    skill: '站点访问授权',
    tool: 'navigate',
    kind: 'write',
    preview: `AI 想访问 ${origin}\n类型：${verdict.sensitivity?.reason ?? verdict.reason ?? '未授权站点'}\n授权范围：本次运行（仅该 agent）`
  })
  if (!approved) {
    logLine(`[consent] 用户拒绝 ${actor} 访问 ${origin}`)
    return { ok: false, error: `用户没有授权 ${actor} 访问 ${origin}。${DENIED_GUIDANCE}` }
  }
  siteConsent.authorize(actor, origin, 'session')
  logLine(`[consent] 用户授权 ${actor} 访问 ${origin}（本次运行）`)
  timeline?.record({ kind: 'takeover', detail: `授权 ${actor} 访问 ${origin}` })
  return { ok: true }
}

function tabUrlOf(tabId: number | null | undefined): string {
  if (tabId == null) return ''
  try {
    return tabs?.getTab(tabId)?.view.webContents.getURL() ?? ''
  } catch {
    return ''
  }
}

/**
 * 命令/脚本里出现敏感站点时，在确认卡上点明。
 *
 * 堵一个真实的绕过口：AI 拿到命令执行权后可以用 curl 直接抓邮箱页面，
 * 完全绕过浏览器那层站点闸门。这里不阻断（命令本来就要确认），
 * 但把"这条命令会碰到敏感站点"明确写在确认卡上，让用户的同意是有信息的同意。
 */
function withSensitiveHint(text: string): string {
  const hosts = [...text.matchAll(/\b([a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+)\b/gi)].map(
    (match) => match[1] ?? ''
  )
  const hits = new Set<string>()
  for (const host of hosts) {
    if (!host || hits.size >= 3) continue
    const verdict = classifySite(`https://${host}/`)
    if (verdict.sensitive) hits.add(`${host}（${verdict.reason ?? '敏感'}）`)
  }
  return hits.size > 0 ? `${text}\n\n⚠ 目标包含敏感站点：${[...hits].join('、')}` : text
}

/** 处于人机验证状态的 webContents（AI 在这上面必须停手）。 */
const challengeContents = new Set<number>()

/**
 * 人机验证/挑战页看门狗。
 *
 * 产品决定：不对抗、不破解。检测到挑战就把控制权交回用户——AI 停下来，
 * 界面提示"请你手动完成验证后继续"。自动过验证码会把产品从"用户授权的代操作"
 * 变成"对抗平台的爬虫"，账号与法律风险都不划算。
 */
function attachChallengeWatch(): void {
  app.on('web-contents-created', (_event, wc) => {
    // 实测：WebContentsView 的 contents 与 iframe 的 getType() 全都返回 'window'，
    // 用类型名区分页面与应用自身 UI 是错的（会把监控整体静默关掉）。
    // 唯一可靠的判据是身份：应用自己的 UI 就是 win.webContents。
    if (!win || wc.id === win.webContents.id) return
    wc.on('did-finish-load', () => {
      void (async () => {
      try {
        const signals = await challengeSignalsFor(wc)
        const url = signals.url
        const verdict = detectChallenge(signals)
        if (!verdict.challenge) {
          challengeContents.delete(wc.id)
          return
        }
        logLine(
          `[challenge] 检测到 ${verdict.kind ?? 'unknown'}：${url.slice(0, 100)} ` +
            `conf=${verdict.confidence}（${verdict.evidence ?? ''}）`
        )
        if (shouldPauseAgent(verdict)) {
          challengeContents.add(wc.id)
          const tabId = tabIdOfContents(wc)
          try {
            win?.webContents.send('site:risk', {
              url,
              level: 'warn',
              reasons: ['challenge']
            })
          } catch {
            /* window closing */
          }
          if (tabId != null) logLine(`[challenge] AI 已在标签 ${tabId} 上暂停`)
        }
      } catch {
        /* 页面已销毁 */
      }
      })()
    })
    wc.on('did-navigate', (_event, url) => {
      challengeContents.delete(wc.id)
      const tabId = tabIdOfContents(wc)
      if (tabId == null) return
      // 我们（任一 agent）刚请求过导航：这是预期的，不算"意外跳转"
      const pending = pendingNavigation.get(tabId)
      if (pending && Date.now() - pending.at < 5000) {
        pendingNavigation.delete(tabId)
        lastUrlByContents.set(wc.id, url)
        return
      }
      const previous = lastUrlByContents.get(wc.id) ?? ''
      lastUrlByContents.set(wc.id, url)
      // 没有 agent 在操作 → 页面自己跳转与 AI 无关，不干预
      const active = multiAgentArbiter.activeOperations(tabId)
      if (active.length === 0) return
      const result = multiAgentArbiter.handleUnexpectedNavigation(tabId, 'navigation', previous)
      logLine(
        `[arbiter] 标签 ${tabId} 未预期跳转 → ${url.slice(0, 80)}；` +
          `已暂停 ${result.stopped.join(', ')}，可回退到 ${result.rollbackTo || '(未知)'}`
      )
      try {
        win?.webContents.send('site:risk', { url, level: 'warn', reasons: ['agent-conflict'] })
      } catch {
        /* window closing */
      }
    })
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame) documentGeneration.set(wc, (documentGeneration.get(wc) ?? 0) + 1)
    })
    wc.on('destroyed', () => challengeContents.delete(wc.id))
  })
}

/**
 * 收集挑战判定需要的页面信号。
 *
 * 只喂 url/title 是不够的：reCAPTCHA / hCaptcha / Turnstile / 极验 都以 **iframe** 形态
 * 出现，页面正文里的"请完成安全验证"也不在标题里。只按 url/title 判，最常见的情形
 * （登录页内嵌 reCAPTCHA）永远不触发停手——单测里那些用例等于覆盖了生产走不到的路径。
 */
async function challengeSignalsFor(wc: WebContents): Promise<ChallengeSignals> {
  let frames: Array<{ url?: string }> = []
  try {
    frames = wc.mainFrame.framesInSubtree.map((frame) => ({ url: frame.url }))
  } catch {
    /* 帧树不可用（页面销毁中） */
  }
  let text = ''
  try {
    text = (await wc.executeJavaScript(
      'document.body ? String(document.body.innerText || "").slice(0, 4000) : ""',
      false
    )) as string
  } catch {
    /* 导航竞态：拿不到正文就只按 url/title/frames 判 */
  }
  return { url: wc.getURL(), title: wc.getTitle(), frames, text }
}

/** 由 webContents 反查标签号。 */
function tabIdOfContents(wc: Electron.WebContents): number | null {  for (const info of tabs?.list() ?? []) {
    const tab = tabs?.getTab(info.id)
    if (tab?.view.webContents.id === wc.id) return info.id
  }
  return null
}

/** 把站点权限策略挂到一个 Session 上（隐身分区传 ephemeral: true，规则不落盘）。 */
function attachPermissionHandlers(ses: Session, ephemeral = false): void {
  if (!permissionRuntime) {
    // 初始化顺序被打乱时的兜底：Electron 在"没有处理器"时并不会全拒，
    // 因此这里显式全拒，绝不把默认值当成安全默认。
    try {
      ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      ses.setPermissionCheckHandler(() => false)
    } catch {
      /* session may be gone */
    }
    logLine('[permissions] 运行时未就绪，已临时全部拒绝')
    return
  }
  permissionRuntime.attach(ses, { ephemeral })
}

/** 询问用户。没有提示条 / 窗口不可用 → 立即拒绝，绝不让请求悬着。 */
function askPermission(prompt: PermissionPrompt): Promise<PromptAnswer> {
  return new Promise<PromptAnswer>((resolve) => {
    if (!permissionUiReady || !win || win.isDestroyed() || win.webContents.isDestroyed()) {
      resolve('deny')
      return
    }
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (answer: PromptAnswer): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      pendingPermissionPrompts.delete(prompt.id)
      try {
        win?.webContents.send('permission:cancel', { id: prompt.id })
      } catch {
        /* window is going away */
      }
      resolve(answer)
    }
    pendingPermissionPrompts.set(prompt.id, finish)
    timer = setTimeout(() => finish('deny'), 30_000)
    timer.unref?.()
    try {
      win.webContents.send('permission:request', {
        ...prompt,
        ...(permissionRuntime ? permissionRuntime.describe(prompt.category) : {})
      })
    } catch {
      finish('deny')
    }
  })
}

/** 顶层页面的 origin，用于提示条里显示"谁在要"（跨源 iframe 时与请求方不同）。 */
function topOriginOfWebContents(wc: WebContents | null): string | null {
  if (!wc) return null
  const tabId = findTabIdBySender(wc)
  if (tabId == null) return originOfUrl(wc.getURL())
  try {
    const tab = tabs?.getTab(tabId)
    return tab ? originOfUrl(tab.view.webContents.getURL()) : null
  } catch {
    return null
  }
}

app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1')
app.commandLine.appendSwitch('remote-debugging-port', '0')
/**
 * 关掉 Blink 的自动化标记。
 *
 * 实测（tools/detection-harness.html）：只要 Playwright 通过 CDP 接管，
 * `navigator.webdriver` 就是 true —— 这是站点判定"这是机器人"最直接的一条信号，
 * 也是我们会被人机验证拦下的首要原因。`AutomationControlled` 这个 blink feature
 * 控制的正是向 JS 暴露的那个标记，关掉后引擎层面的行为没有任何变化。
 *
 * 这条只抹掉"我们自己造成的痕迹"：AI 是在用户自己的已登录会话里代操作，
 * 不该冒充一个被自动化工具驱动的浏览器。它不是用来破解验证码的。
 */
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
const TOKEN = crypto.randomBytes(24).toString('hex')
const LOG_FILE = path.join(cobrowseDir(), 'app.log')

function logLine(msg: string): void {
  const line = `[${new Date().toISOString()}] ${msg}`
  console.error(line)
  try {
    fs.mkdirSync(cobrowseDir(), { recursive: true })
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1_000_000) {
      fs.rmSync(LOG_FILE, { force: true })
    }
    fs.appendFileSync(LOG_FILE, line + '\n')
  } catch {
    /* logging must never crash the app */
  }
}

let win: BrowserWindow | null = null
let favorites: { window: BrowserWindow; tabId: number | null } | null = null
let tabs: TabManager | null = null
let httpServer: RunningHttpServer | null = null
/** 通用功能插件宿主（start 时装配；macOS 窗口重建后重新激活）。 */
let featureHost: FeatureHost | null = null
let featureChangeTimer: ReturnType<typeof setTimeout> | null = null
let annotationSubmitHandler: AnnotationSubmitHandler | null = null
let browserData: BrowserDataStore
let downloads: DownloadManager
let browserSession: BrowserSessionStore
/** AI 操作时间线（旁路审计，写失败不影响任何功能）。 */
let timeline: TimelineStore | null = null
let restoringBrowserSession = false
const collaboration = new CollaborationCoordinator()
collaboration.onChanged = (state) => { if (win && !win.isDestroyed()) win.webContents.send('collaboration:state', state) }

/** 功能插件列表/状态快照：`features:list|status` 与推送事件共用。 */
function featuresPayload(): {
  features: ReturnType<FeatureHost['list']>
  statuses: ReturnType<FeatureHost['statuses']>
  errors: string[]
} {
  if (!featureHost) return { features: [], statuses: [], errors: [] }
  return {
    features: featureHost.list(),
    statuses: featureHost.statuses(),
    errors: featureHost.errorList()
  }
}

function sendFeaturesChanged(): void {
  try {
    if (!win || win.isDestroyed()) return
    win.webContents.send('features:changed', featuresPayload())
  } catch {
    /* window is going away */
  }
}

/** 宿主可能在拖拽时连续 setStatus（每帧一次）；合并成一次 IPC 推送。 */
function scheduleFeaturesChanged(): void {
  if (featureChangeTimer) return
  featureChangeTimer = setTimeout(() => {
    featureChangeTimer = null
    sendFeaturesChanged()
  }, 80)
}

/** Which panel is on screen — decides where annotations are delivered. */
let currentPanelMode: 'opencode' | 'agent' | 'external' = 'agent'
/** Per-tab annotation-mode state (mirrors each page overlay's own toggle). */
const annotationTabState = new Map<number, boolean>()
/** Last trusted human input per tab. */
const lastHumanActivityAt = new Map<number, number>()
const HUMAN_BUSY_MS = 2000
const foregroundInput = new ForegroundInputQueue()
const foregroundObservations = new WeakMap<Tab, ForegroundObservation>()
const FOREGROUND_TOOLS = new Set(['click_at', 'dblclick', 'hover', 'drag', 'press', 'switch_tab'])
const FOREGROUND_OBSERVATIONS = new Set(['snapshot', 'query', 'get_html', 'screenshot'])

function humanBusyOnTab(tabId: number | null | undefined): boolean {
  return tabId != null && (annotationTabState.get(tabId) === true ||
    Date.now() - (lastHumanActivityAt.get(tabId) ?? 0) < HUMAN_BUSY_MS)
}

function foregroundObservation(tab: Tab): ForegroundObservation {
  let observation = foregroundObservations.get(tab)
  if (!observation) {
    const state = new ForegroundObservation()
    foregroundObservations.set(tab, state)
    tab.view.on('bounds-changed', () => state.advance())
    observation = state
  }
  return observation
}
/** elementCount by annotationId, attached to the submit-result ack. */
const annotationElementCounts = new Map<string, number>()
let lastActiveTabId: number | null = null
let foregroundSelectionRevision = 0

/** Locate the tab whose WebContents sent an overlay event. */
function findTabIdBySender(sender: WebContents): number | null {
  if (!tabs) return null
  for (const info of tabs.list()) {
    const t = tabs.getTab(info.id)
    if (t && !t.view.webContents.isDestroyed() && t.view.webContents.id === sender.id) {
      return t.id
    }
  }
  return null
}

function sendAnnotationState(active: boolean): void {
  try {
    win?.webContents.send('annotation:state', active)
  } catch {
    /* window is going away */
  }
}

/** Debounced push of the browser-data snapshot (rapid history updates coalesce). */
let emitBrowserDataTimer: ReturnType<typeof setTimeout> | null = null
function emitBrowserData(): void {
  if (emitBrowserDataTimer) return
  emitBrowserDataTimer = setTimeout(() => {
    emitBrowserDataTimer = null
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('browser:data-update', browserData.snapshot())
    }
  }, 250)
}

// script-execution confirmation round trip (run_skill_script → renderer dialog);
// module scope so both the agent wiring and the IPC handlers can reach it
const pendingConfirms = new Map<number, { resolve: (ok: boolean) => void; owner: string; allowRoundRead?: boolean }>()
// Each panel-launched Codex turn gets a new bridge caller ID.
const panelCodexReadGrants = new Set<string>()
const browserPermissionLevels = new Map<BrowserPermissionProfile, CodexBrowserPermissionLevel>()
const browserPermissionLabels = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI', qwen: 'Qwen Code',
  [DEEPSEEK_HARNESS]: 'DeepSeek Harness' }
const HIGH_RISK_TTL_MS = 15 * 60_000
interface HighRiskGrant {
  expiresAt: number
  dispose: () => void
}
const highRiskGrants = new Map<BrowserPermissionProfile, HighRiskGrant>()
const pendingHighRisk = new Set<BrowserPermissionProfile>()
let highRiskEpoch = 0

function browserProfile(caller: string): BrowserPermissionProfile {
  if (caller === 'builtin' || caller.startsWith('builtin:')) return 'builtin'
  if (caller.startsWith(PANEL_CODEX_CALLER_PREFIX)) return 'codex'
  if (caller.startsWith(PANEL_AGENT_CALLER_PREFIX)) return externalBrowserPermissionProfile(caller.split(':')[1])
  return 'external'
}

function browserPermissionLevel(profile: BrowserPermissionProfile): CodexBrowserPermissionLevel {
  return highRiskGrantFor(profile) ? 'dangerous' : browserPermissionLevels.get(profile) ?? 'minimal'
}

function publishBrowserPermission(profile: BrowserPermissionProfile): void {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send('agents:browser-permission-changed', profile, browserPermissionLevel(profile))
  }
}

function revokeHighRisk(profile: BrowserPermissionProfile): void {
  const grant = highRiskGrants.get(profile)
  if (!grant) return
  highRiskGrants.delete(profile)
  grant.dispose()
  publishBrowserPermission(profile)
}

function highRiskGrantFor(profile: BrowserPermissionProfile): HighRiskGrant | undefined {
  const grant = highRiskGrants.get(profile)
  return grant && Date.now() < grant.expiresAt ? grant : undefined
}

async function enableHighRisk(profile: BrowserPermissionProfile): Promise<boolean> {
  if (!win || win.isDestroyed() || isAiPaused() || pendingHighRisk.has(profile)) return false
  const source = profile === 'builtin' ? mt('panel.builtin')
    : profile === 'external' ? mt('ext.sharedBrowserPermission') : browserPermissionLabels[profile]
  const epoch = highRiskEpoch
  pendingHighRisk.add(profile)
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: mt('ext.browserPermission.dangerous'),
      message: mt('ext.dangerousConfirmTitle', { source }),
      detail: mt('ext.dangerousConfirmDetail'),
      buttons: [mt('common.cancel'), mt('ext.dangerousConfirmButton')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (response !== 1 || highRiskEpoch !== epoch || isAiPaused()) return false
    revokeHighRisk(profile)
    const timer = setTimeout(() => revokeHighRisk(profile), HIGH_RISK_TTL_MS)
    timer.unref()
    highRiskGrants.set(profile, {
      expiresAt: Date.now() + HIGH_RISK_TTL_MS,
      dispose: () => clearTimeout(timer)
    })
    panelCodexReadGrants.clear()
    publishBrowserPermission(profile)
    return true
  } finally {
    pendingHighRisk.delete(profile)
  }
}
let confirmSeq = 0
const confirmScript = (payload: {
  command: string
  cwd: string
  skill: string
  tool?: string
  kind?: 'write' | 'command' | 'script' | 'browser'
  preview?: string
  allowRoundRead?: boolean
}, signal?: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    if (!win || win.isDestroyed() || signal?.aborted) { resolve(false); return }
    const id = ++confirmSeq
    const dismiss = (state: 'stopped' | 'expired'): void => {
      if (pendingConfirms.delete(id)) {
        finish(false)
        try {
          win?.webContents.send('agent:confirm-cancel', { id, state })
        } catch {
          /* window is going away */
        }
      }
    }
    const cancel = (): void => dismiss('stopped')
    const timer = setTimeout(() => dismiss('expired'), 120_000)
    const finish = (approved: boolean): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      resolve(approved)
    }
    pendingConfirms.set(id, { resolve: finish, owner: currentCaller(), allowRoundRead: payload.allowRoundRead })
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      win.webContents.send('agent:confirm-request', {
        id,
        ...payload,
        command: withSensitiveHint(payload.command),
        expiresAt: Date.now() + 120_000
      })
    } catch {
      cancel()
    }
  })

async function approveBrowserCall(
  name: string, args: Record<string, unknown>, signal: AbortSignal,
  tabId?: number, currentUrl?: string, destination?: string, elevated = false
): Promise<boolean> {
  const caller = currentCaller()
  const panelCodex = caller.startsWith(PANEL_CODEX_CALLER_PREFIX)
  const panelAgent = caller.startsWith(PANEL_AGENT_CALLER_PREFIX)
  const profile = browserProfile(caller)
  const approvalMode = loadSettings().approvalMode
  if (approvalMode === 'auto') {
    logLine(`[approval] auto 放行 ${name}（全自动模式）`)
    return true
  }
  if (approvalMode === 'critical' && !isCriticalBrowserTool(name)) {
    logLine(`[approval] critical 放行只读/导航 ${name}`)
    return true
  }
  // 严格模式跳过外部的浏览器权限档位自动放行；仅保留用户主动授予的“本轮只读”。
  if (approvalMode !== 'strict' &&
    automaticallyAllowsCodexTool(elevated ? 'dangerous' : browserPermissionLevels.get(profile) ?? 'minimal', name, args)) return true
  const allowRoundRead = (panelCodex || panelAgent) && profile !== 'external' && allowsCodexRoundRead(name)
  if (allowRoundRead && panelCodexReadGrants.has(caller)) return true
  const target = tabId == null ? '' : mt('permission.browserTarget', {
    n: tabId, origin: accessOrigin(currentUrl) ?? '—'
  })
  const origin = accessOrigin(destination)
  const source = profile === 'builtin' ? mt('panel.builtin')
    : profile === 'external' ? mt('ext.sharedBrowserPermission') : browserPermissionLabels[profile]
  const command = [`${source} · ${name}`, target, origin && mt('permission.browserDestination', { origin })]
    .filter(Boolean).join('\n')
  const parameters = JSON.stringify(args, null, 2)
  return confirmScript({
    command, cwd: '', skill: mt('permission.browserSingleCall'), kind: 'browser', tool: name,
    allowRoundRead,
    preview: parameters.length > 1600 ? parameters.slice(0, 1600) + '…' : parameters
  }, signal)
}

function browserApprovalDenied(): Awaited<ReturnType<ToolExecutor>> {
  return { isError: true, content: [{ type: 'text', text: mt('permission.browserDenied') }] }
}
const skillHandlers = createSkillToolHandlers(confirmScript)
/** 站点权限工具：内置 agent 专用；放宽高危类别时会走 confirmScript 让用户点头。 */
const permHandlers = createSitePermissionHandlers(confirmScript, () => permissions)
/** 浏览器设置类工具（广告拦截开关 + 恢复还原点）。密码不在其中。 */
const settingHandlers = createSettingToolHandlers({
  getAdblock: () => ({
    enabled: adblockEnabled,
    domains: adblock.size.domains,
    regex: adblock.size.blockRegex,
    cosmetic: adblock.size.cosmetic,
    accepted: adblockStats.accepted,
    skipped: adblockStats.skipped
  }),
  setAdblock: (enabled) => applyAdblockEnabled(enabled),
  restore: () => {
    const result = restorePreAiSettings()
    return result
  }
})

const fsHandlers = createFsToolHandlers((payload) =>
  new Promise<boolean>((resolve) => {
    const id = ++confirmSeq
    pendingConfirms.set(id, { resolve, owner: currentCaller() })
    win?.webContents.send('agent:confirm-request', {
      id,
      command: withSensitiveHint(
        payload.kind === 'write' ? mt('app.permDetailWrite', { detail: payload.detail }) : payload.detail
      ),
      cwd: payload.cwd,
      skill: payload.kind === 'write' ? mt('app.permSkillWrite') : mt('app.permSkillRun'),
      tool: payload.kind === 'write' ? 'write_file' : 'run_command',
      kind: payload.kind,
      ...(payload.preview ? { preview: payload.preview } : {}),
      expiresAt: Date.now() + 120_000
    })
    setTimeout(() => {
      if (pendingConfirms.delete(id)) {
        resolve(false)
        try {
          win?.webContents.send('agent:confirm-cancel', { id })
        } catch {
          /* window is going away */
        }
      }
    }, 120_000)
  })
)

// external agent transcripts: history replay + live tail, plus panel replies
// (Codex `exec resume` / Claude Code `--resume` write back to the same transcript)
let agentWatch: AgentWatchState | null = null
let externalEvtSeq = 5_000_000
/** While an external transcript is open, opencode pushes are muted. */
let mirrorSource: 'opencode' | 'external' = 'opencode'

/** The external transcript currently open in the panel (reply target). */
let currentExternalSession: { toolId: string; kind: string; sessionId: string; file: string; title?: string } | null =
  null

// In-memory only. Never replay a stopped prompt when the global gate reopens.
const interruptedSessions = new Set<string>()
function externalKey(toolId: string, sessionId: string): string { return JSON.stringify([toolId, sessionId]) }
function externalState(): import('../shared/protocol').ExternalSessionState | null {
  const cur = currentExternalSession
  return cur ? { toolId: cur.toolId, sessionId: cur.sessionId, file: cur.file, title: cur.title ?? '',
    interrupted: interruptedSessions.has(externalKey(cur.toolId, cur.sessionId)) } : null
}
function emitExternalState(): void { win?.webContents.send('external:state', externalState()) }
let externalSelectionSeq = 0

/** User message just injected via resume — the CLI transcript will echo it; skip that echo. */
let pendingUserEcho: { text: string; since: number } | null = null

/** Live tail state for one external transcript file. */
interface AgentWatchState {
  kind: string
  file: string
  sessionID: string
  toolId: string
  lastSize: number
  /** Message keys already streamed for this file (survives offset resets). */
  emitted: Set<string>
  statMisses: number
  tailErrors: number
  restarts: number
  timer: ReturnType<typeof setTimeout> | null
}

const TAIL_ERROR_LIMIT = 5
const MAX_WATCH_RESTARTS = 3
const STAT_RETRY_DELAYS = [1000, 2000, 5000]

function stopAgentWatch(): void {
  if (agentWatch?.timer) clearTimeout(agentWatch.timer)
  agentWatch = null
}

function emitWatchError(toolId: string, error: string): void {
  logLine(`[agents:watch] ${toolId}: ${error}`)
  try {
    win?.webContents.send('agents:watch-error', { toolId, error })
  } catch {
    /* the window may be going away */
  }
}

function externalEvent(o: Record<string, unknown>): Record<string, unknown> {
  return { ...o, id: externalEvtSeq++ }
}

function transcriptToMirrorEvent(m: TranscriptMessage, sessionID: string): Record<string, unknown> {
  if (m.error) return externalEvent({ kind: 'session', status: 'error', sessionID, error: m.text, ts: m.ts })
  return externalEvent({
    kind: 'text',
    sessionID,
    messageID: sessionID,
    partID: `x${externalEvtSeq}`,
    role: m.role,
    text: m.text,
    done: true,
    ts: m.ts
  })
}

function parseTranscriptChunk(kind: string, chunk: string): TranscriptMessage[] {
  const mapper =
    kind === 'codex' ? codexLineMessages : kind === 'claude' ? claudeLineMessages : customLineMessages
  const out: TranscriptMessage[] = []
  for (const line of chunk.split('\n')) {
    const t = line.trim()
    if (!t) continue
    try {
      out.push(...mapper(JSON.parse(t)))
    } catch {
      /* skip malformed line */
    }
  }
  return out
}

/**
 * Tail a transcript file; stream newly appended messages into the panel.
 *
 * - stat failures retry with backoff (1s / 2s / 5s); after the last retry an
 *   `agents:watch-error` event is sent instead of failing silently;
 * - repeated tail errors restart the watch (up to three times); after that the
 *   same error event is sent and the watch stops;
 * - a truncated/rotated file resets the read offset, while a per-file message
 *   key set prevents re-emitting content already shown.
 */
function startAgentWatch(
  kind: string,
  file: string,
  sessionID: string,
  toolId: string,
  baselineSize?: number,
  carry?: { lastSize: number; emitted: Set<string>; restarts: number }
): void {
  stopAgentWatch()
  const state: AgentWatchState = {
    kind,
    file,
    sessionID,
    toolId,
    lastSize: carry ? carry.lastSize : (baselineSize ?? -1),
    emitted: carry ? carry.emitted : new Set<string>(),
    statMisses: 0,
    tailErrors: 0,
    restarts: carry ? carry.restarts : 0,
    timer: null
  }
  agentWatch = state
  state.timer = setTimeout(() => watchTick(state), state.lastSize < 0 ? 500 : 1500)
}

function watchTick(state: AgentWatchState): void {
  if (agentWatch !== state) return
  const schedule = (ms: number): void => {
    if (agentWatch === state) state.timer = setTimeout(() => watchTick(state), ms)
  }

  let st: fs.Stats
  try {
    st = fs.statSync(state.file)
    state.statMisses = 0
  } catch (e) {
    const delay = STAT_RETRY_DELAYS[state.statMisses] ?? 5000
    state.statMisses++
    if (state.statMisses > STAT_RETRY_DELAYS.length) {
      emitWatchError(
        state.toolId,
        mt('app.readSessionFailed', { err: (e as Error)?.message ?? String(e), file: state.file })
      )
      stopAgentWatch()
      return
    }
    schedule(delay)
    return
  }

  // the first successful stat defines the baseline when no size was captured
  if (state.lastSize < 0) state.lastSize = st.size

  try {
    if (st.size < state.lastSize) {
      // file was truncated or rotated — restart from the beginning; the
      // emitted-key set below keeps already streamed messages from repeating
      state.lastSize = 0
    }
    if (st.size > state.lastSize) {
      const messages = state.kind === DEEPSEEK_HARNESS ? (() => {
        const tail = readHarnessLog(state.file, state.lastSize, st.size - state.lastSize)
        state.lastSize += tail.bytesRead
        return tail.messages
      })() : (() => {
        const fd = fs.openSync(state.file, 'r')
        try {
          const buf = Buffer.alloc(st.size - state.lastSize)
          const n = fs.readSync(fd, buf, 0, buf.length, state.lastSize)
          const cut = buf.subarray(0, n).lastIndexOf(10)
          if (cut < 0) return []
          state.lastSize += cut + 1
          return parseTranscriptChunk(state.kind, buf.subarray(0, cut + 1).toString('utf8'))
        } finally { fs.closeSync(fd) }
      })()
      for (const m of messages) {
        const key = `${m.role}\u0000${m.ts}\u0000${m.text}`
        if (state.emitted.has(key)) continue
        state.emitted.add(key)
        if (
          m.role === 'user' &&
          pendingUserEcho &&
          m.text === pendingUserEcho.text &&
          m.ts >= pendingUserEcho.since - 15_000
        ) {
          pendingUserEcho = null
          continue
        }
        if (currentPanelMode === 'external') win?.webContents.send('mirror:event', transcriptToMirrorEvent(m, state.sessionID))
      }
      if (state.emitted.size > 5000) {
        state.emitted = new Set(Array.from(state.emitted).slice(-2500))
      }
    }
    state.tailErrors = 0
  } catch (e) {
    state.tailErrors++
    if (state.tailErrors >= TAIL_ERROR_LIMIT) {
      if (state.restarts < MAX_WATCH_RESTARTS) {
        // restart the watch from the last known offset (bounded retries)
        startAgentWatch(state.kind, state.file, state.sessionID, state.toolId, state.lastSize, {
          lastSize: state.lastSize,
          emitted: state.emitted,
          restarts: state.restarts + 1
        })
        return
      }
      emitWatchError(
        state.toolId,
        mt('app.sessionWatchStopped', { err: (e as Error)?.message ?? String(e), file: state.file })
      )
      stopAgentWatch()
      return
    }
  }
  schedule(1500)
}

/**
 * Resolve a session's real title from its transcript metadata (the first user
 * message, computed by the list readers); '' when it cannot be resolved.
 */
function externalSessionTitle(
  tool: { kind: string; sessionsDir?: string },
  sessionId: string,
  resolvedFile: string
): string {
  if (!tool.sessionsDir) return ''
  try {
    if (tool.kind === DEEPSEEK_HARNESS) return listHarnessSessions(tool.sessionsDir, sessionId)[0]?.title ?? ''
    const list =
      tool.kind === 'codex'
        ? listCodexSessions(tool.sessionsDir)
        : tool.kind === 'claude'
          ? listClaudeSessions(tool.sessionsDir)
          : tool.kind === 'gemini' || tool.kind === 'qwen'
            ? listGeminiSessions(tool.sessionsDir)
            : listCustomSessions(tool.sessionsDir)
    const hit =
      list.find((s) => path.resolve(s.file) === resolvedFile) ??
      list.find((s) => s.id === sessionId)
    return hit?.title ?? ''
  } catch {
    return ''
  }
}

function readExternalTranscript(kind: string, file: string): TranscriptMessage[] {
  switch (kind) {
    case 'codex': return readCodexSession(file)
    case 'claude': return readClaudeSession(file)
    case 'gemini':
    case 'qwen': return readGeminiSession(file)
    case DEEPSEEK_HARNESS: return readHarnessLog(file).messages
    default: return readCustomSession(file)
  }
}

/** Open a transcript file: reset the panel, stream history, then tail live. */
function openExternalSession(
  tool: { id: string; kind: string; sessionsDir?: string },
  sessionId: string,
  file: string
): { ok: boolean; count?: number; title?: string; error?: string } {
  const root = path.resolve(tool.sessionsDir ?? '')
  const resolvedFile = path.resolve(file)
  const resolvedRoot = path.resolve(root)
  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep
  if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(rootWithSep)) {
    return { ok: false, error: mt('app.invalidPath') }
  }
  const harness = tool.kind === DEEPSEEK_HARNESS
  let harnessLog: ReturnType<typeof readHarnessLog> | undefined
  if (harness) {
    try {
      const actualRoot = fs.realpathSync(root)
      const actualFile = fs.realpathSync(resolvedFile)
      if (!actualFile.startsWith(actualRoot + path.sep) || !listHarnessSessions(root, sessionId).some(s => s.file === resolvedFile)) {
        return { ok: false, error: mt('app.invalidPath') }
      }
      harnessLog = readHarnessLog(resolvedFile)
      if (harnessLog.header?.id !== sessionId) return { ok: false, error: mt('app.invalidPath') }
    } catch { return { ok: false, error: mt('app.invalidPath') } }
  }
  stopAgentWatch()
  externalSelectionSeq++
  if (currentPanelMode === 'external') mirrorSource = 'external'
  currentExternalSession = { toolId: tool.id, kind: tool.kind, sessionId, file }
  pendingUserEcho = null
  const sid = `${tool.id}:${String(sessionId)}`
  // capture the tail baseline BEFORE reading history so nothing in between
  // is lost (messages appended during the read will still be tailed)
  let baseline = 0
  try {
    baseline = fs.statSync(file).size
  } catch {
    /* ignore */
  }
  const msgs = harnessLog?.messages ?? readExternalTranscript(tool.kind, file)
  if (harnessLog) baseline = harnessLog.bytesRead
  // real session title from transcript metadata; file basename only as fallback
  const title = harnessLog?.title || externalSessionTitle(tool, String(sessionId), resolvedFile) || path.basename(file)
  currentExternalSession.title = title
  emitExternalState()
  if (currentPanelMode === 'external') win?.webContents.send(
    'mirror:event',
    externalEvent({
      kind: 'session-info',
      activeSessionID: sid,
      activeTitle: title,
      reason: 'selected',
      ts: Date.now()
    })
  )
  for (const m of currentPanelMode === 'external' ? msgs : []) {
    win?.webContents.send('mirror:event', transcriptToMirrorEvent(m, sid))
  }
  startAgentWatch(tool.kind, file, sid, tool.id, baseline)
  return { ok: true, count: msgs.length, title }
}

/** A spawned external-agent child plus the state needed to explain failures. */
interface LiveChild {
  resumeKey?: string
  startup?: StartedSessionTracker
  child: ReturnType<typeof spawn>
  toolId: string
  /** Last ~2KB of stderr (ring buffer). */
  stderrTail: string
  exited: boolean
  exitCode: number | null
  spawnError?: string
  /** Set when we terminated the process ourselves. */
  killed: boolean
  /** Resolves when the process exits or fails to spawn. */
  settled: Promise<void>
  markSettled: () => void
}

/** Live child processes spawned for external sessions (killed on quit). */
const liveChildren = new Set<LiveChild>()
let startSessionCancelled = false
let startSessionBusy = false
let startingCustomTool: { id: string; controller: AbortController } | undefined
let codexStopSeq = 0

function broadcastChildren(): void {
  win?.webContents.send('agents:children', liveChildren.size, Array.from(liveChildren, entry => entry.toolId))
}

/** Track a spawned child: stderr ring buffer, exit/error state, set bookkeeping. */
function trackChild(child: ReturnType<typeof spawn>, toolId: string, kind?: string): LiveChild {
  let markSettled = (): void => {}
  const settled = new Promise<void>((resolve) => {
    markSettled = resolve
  })
  const entry: LiveChild = {
    child,
    toolId,
    startup: kind ? new StartedSessionTracker(kind) : undefined,
    stderrTail: '',
    exited: false,
    exitCode: null,
    killed: false,
    settled,
    markSettled
  }
  const finish = (): void => {
    entry.markSettled()
    liveChildren.delete(entry)
    broadcastChildren()
  }
  child.stderr?.on('data', (d: Buffer) => {
    entry.stderrTail = (entry.stderrTail + d.toString('utf8')).slice(-2048)
  })
  child.stdout?.setEncoding('utf8').on('data', (data: string) => entry.startup?.feed(data))
  child.on('error', (e: Error) => {
    entry.spawnError = e?.message ?? String(e)
    // A failed kill can emit 'error' while the child is still alive.
    if (child.pid && child.exitCode == null && child.signalCode == null) return
    entry.exited = true
    finish()
  })
  child.on(kind === 'codex' ? 'close' : 'exit', (code: number | null) => {
    entry.exited = true
    entry.exitCode = code
    finish()
  })
  liveChildren.add(entry)
  broadcastChildren()
  return entry
}

// Prefer the persistent task_complete error. Older CLIs and early failures
// may only emit turn.failed on stdout or a nonzero exit.
function watchCodexExit(live: LiveChild, session: NonNullable<typeof currentExternalSession>): void {
  const check = (): void => {
    if (live.killed || live.spawnError || live.exitCode === 0 || currentExternalSession !== session || currentPanelMode !== 'external') return
    const last = readCodexSession(session.file).at(-1)
    if (last?.error && (!live.startup?.failure || last.text === live.startup.failure)) return
    const error = live.startup?.failure || mt('app.processExited', { code: live.exitCode ?? '?', stderr: stderrSummary(live) })
    win?.webContents.send('mirror:event', externalEvent({ kind: 'session', status: 'error',
      sessionID: session.toolId + ':' + session.sessionId, error, ts: Date.now() }))
  }
  if (live.exited) check()
  else live.child.once('close', check)
}

/** Last non-empty stderr line, appended to failure messages when present. */
function stderrSummary(entry: LiveChild): string {
  if (entry.startup?.failure) return mt('app.lastOutput', { text: entry.startup.failure })
  const lines = entry.stderrTail
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const last = lines[lines.length - 1]
  return last ? mt('app.lastOutput', { text: last.slice(0, 300) }) : ''
}

/** Kill a child and its whole process tree (Windows grandchildren included). */
function killChildTree(child: ReturnType<typeof spawn>): void {
  try {
    if (process.platform === 'win32' && child.pid) {
      const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'],
        { stdio: 'ignore', windowsHide: true, timeout: 2500 })
      if (result.status !== 0) logLine('[agents] taskkill failed, awaiting process exit')
    } else {
      child.kill('SIGKILL')
    }
  } catch {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
  }
}

/**
 * Kill external-session children. With a toolId only that tool's processes are
 * terminated (panel "stop" for one tool); without one every child is killed
 * (emergency stop).
 */
function stopExternalChildren(toolId?: string): number {
  if (!toolId || toolId === 'codex') codexStopSeq++
  if (!toolId) startSessionCancelled = true
  if (startingCustomTool && (!toolId || toolId === startingCustomTool.id)) startingCustomTool.controller.abort()
  if (toolId) {
    const matchesOwner = (owner: string): boolean =>
      (owner.startsWith(PANEL_CODEX_CALLER_PREFIX) || owner.startsWith(PANEL_AGENT_CALLER_PREFIX)) &&
      browserProfile(owner) === toolId
    abortOperation({ matchesOwner })
    for (const { owner } of pendingConfirms.values()) {
      if (matchesOwner(owner)) denyAllPendingConfirms(owner)
    }
    for (const caller of panelCodexReadGrants) {
      if (matchesOwner(caller)) panelCodexReadGrants.delete(caller)
    }
  }
  let killed = 0
  for (const entry of [...liveChildren]) {
    if (toolId && entry.toolId !== toolId) continue
    entry.killed = true
    if (entry.resumeKey) interruptedSessions.add(entry.resumeKey)
    killChildTree(entry.child)
    // Only trackChild's exit/close callback can release this slot.
    killed++
  }
  broadcastChildren()
  emitExternalState()
  return killed
}

function continueEmergencyTasks(): void {
  if (resumeAi()) {
    mirror.setInjectionPaused(false)
    saveAiPaused(false)
    try {
      win?.webContents.send('emergency:state', { paused: false })
    } catch {
      /* window is going away */
    }
    logLine('[takeover] Continued via task button')
  }
  agentRuntime?.continueAfterEmergency()
  parallelRunnerRef?.continueAfterEmergency()
}

function emergencyStop(via: string): void {
  if (!pauseAi()) return
  highRiskEpoch++
  for (const profile of highRiskGrants.keys()) revokeHighRisk(profile)
  panelCodexReadGrants.clear()
  mirror.setInjectionPaused(true)
  const tasks = listBuiltinTasks().length
  const aborted = abortOperation()
  agentRuntime?.abortForEmergency()
  parallelRunnerRef?.abortAll()
  const killed = stopExternalChildren()
  const confirms = denyAllPendingConfirms()
  const dropped = mirror.clearInjections()
  saveAiPaused(true)
  hideAllVisuals(tabs?.getActive() ?? null)
  if (win && !win.isDestroyed()) {
    win.webContents.send('emergency:stop', { via, aborted, killed, dropped, tasks })
    win.webContents.send('emergency:state', { paused: true })
    win.webContents.send('agent:confirm-cancel', {})
  }
  logLine(`[takeover] via ${via} (aborted=${aborted}, killed=${killed}, confirms=${confirms}, sends-dropped=${dropped}, held-tasks=${tasks})`)
}

let systemEmergencyKeys: string[] = []

function registerSystemEmergencyKeys(keys: string[]): void {
  for (const key of systemEmergencyKeys) globalShortcut.unregister(key)
  systemEmergencyKeys = []
  for (const key of keys) {
    const binding = parseBinding(key)
    // Keep bare keys such as F2 local so they stay available in other apps.
    if (!binding || !(binding.ctrl || binding.alt || binding.shift || binding.meta)) continue
    try {
      if (globalShortcut.register(key, () => emergencyStop('system-hotkey'))) {
        systemEmergencyKeys.push(key)
        continue
      }
    } catch {
      // This binding remains usable in the window when Electron cannot register it.
    }
    logLine(`[takeover] System shortcut unavailable: ${key}`)
  }
}

/** Emergency stop dismisses every confirmation dialog still waiting for an answer. */
function denyAllPendingConfirms(owner?: string): number {
  let n = 0
  for (const [id, entry] of pendingConfirms) {
    if (owner && entry.owner !== owner) continue
    pendingConfirms.delete(id)
    entry.resolve(false)
    win?.webContents.send('agent:confirm-cancel', { id })
    n++
  }
  return n
}

/**
 * Per-invocation Duplex wiring. Nothing is installed globally: Codex receives
 * the MCP server through -c flags and Claude Code through a temporary
 * --mcp-config file, so standalone sessions cannot discover Duplex at all.
 */
function browserBridgeRuntime(): { command: string; electron: boolean } {
  const name = process.platform === 'win32' ? 'node.exe' : 'node'
  const node = (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)
    .map(directory => path.join(directory, name)).find(file => fs.existsSync(file))
  return node ? { command: node, electron: false } : { command: process.execPath, electron: true }
}

function duplexLaunchOptions(kind: string): {
  bridgeRuntime: ReturnType<typeof browserBridgeRuntime>
  bridgePath: string
  dataDir?: string
  claudeMcpConfigPath?: string
} {
  const bridgePath = bridgeCjsPath()
  const dataDir = process.env['DUPLEX_DATA_DIR'] || undefined
  const bridgeRuntime = browserBridgeRuntime()
  return {
    bridgePath, bridgeRuntime,
    dataDir,
    claudeMcpConfigPath:
      kind === 'claude' ? ensureClaudeMcpConfig(bridgePath, dataDir, bridgeRuntime) : undefined
  }
}

function launchHarnessTurn(message: string, resume?: { id: string; cwd: string }): Promise<{ ok: boolean; title?: string; error?: string }> {
  const selection = externalSelectionSeq
  const root = harnessSessionDir()
  let cwd = resume?.cwd
  const plan = harnessLaunch()
  let child: ReturnType<typeof spawn>
  try {
    if (!cwd) {
      const workspace = path.join(app.getPath('documents'), 'deepseek-harness', 'default-workspace')
      cwd = fs.existsSync(workspace) ? workspace : path.join(app.getPath('userData'), 'deepseek-workspace')
      fs.mkdirSync(cwd, { recursive: true })
    }
    const env: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: path.dirname(root) }
    if (plan.desktop) env.ELECTRON_RUN_AS_NODE = '1'
    child = spawn(plan.file, plan.args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch { return Promise.resolve({ ok: false, error: mt('app.toolUnavailable', { name: 'DeepSeek Harness' }) }) }
  const live = trackChild(child, DEEPSEEK_HARNESS)
  if (resume) live.resumeKey = externalKey(DEEPSEEK_HARNESS, resume.id)
  if (!child.stdin || !child.stdout) {
    killChildTree(child)
    return Promise.resolve({ ok: false, error: mt('app.toolUnavailable', { name: 'DeepSeek Harness' }) })
  }
  const authorization = new AbortController()
  void live.settled.then(() => authorization.abort())
  return new Promise(resolve => {
    let openedId: string | undefined
    const turn = runHarnessTurn({ stdin: child.stdin!, stdout: child.stdout! }, {
      cwd, sessionId: resume?.id, message, server: harnessBridge(bridgeCjsPath()),
      authorize: title => live.killed || isAiPaused() ? Promise.resolve(false) : confirmScript({
        command: title, kind: 'command', cwd, skill: 'DeepSeek Harness'
      }, authorization.signal),
      onOpen: id => {
        if (live.killed || isAiPaused()) throw new Error(mt('app.cancelledStop'))
        live.resumeKey = externalKey(DEEPSEEK_HARNESS, id)
        if (interruptedSessions.delete(live.resumeKey)) emitExternalState()
        if (!resume && selection === externalSelectionSeq) {
          const file = listHarnessSessions(root, id)[0]?.file
          if (!file) throw new Error(mt('app.sessionDirMissing'))
          const result = openExternalSession({ id: DEEPSEEK_HARNESS, kind: DEEPSEEK_HARNESS, sessionsDir: root }, id, file)
          if (!result.ok) throw new Error(result.error)
          resolve(result)
        } else resolve({ ok: true })
        openedId = id
      }
    })
    void turn.catch(error => {
      const message = live.killed ? mt('app.cancelledStop') : String(error instanceof Error ? error.message : error)
      resolve({ ok: false, error: message })
      if (!live.killed && openedId && currentExternalSession?.toolId === DEEPSEEK_HARNESS && currentExternalSession.sessionId === openedId) {
        win?.webContents.send('mirror:event', externalEvent({ kind: 'session', status: 'error',
          sessionID: `${DEEPSEEK_HARNESS}:${openedId}`, error: message, ts: Date.now() }))
      }
    }).finally(() => authorization.abort())
  })
}

/** Spawn a headless CLI run that starts a brand-new session (generalized). */
function startExternalSessionSpawn(
  tool: { id?: string; kind: string; command?: string },
  message: string,
  model?: string,
  codexPath?: string
): { ok: true; live: LiveChild } | { ok: false; error: string } {
  let plan: ReturnType<typeof buildStartPlan>
  try {
    plan = buildStartPlan(tool as never, message, model, { ...duplexLaunchOptions(tool.kind), codexPath })
  } catch (e) { return { ok: false, error: (e as Error).message } }
  if ('error' in plan) return { ok: false, error: plan.error }
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(plan.file, plan.args, {
      cwd: plan.cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: duplexShimEnv(ensureOpenShim(), { ...process.env, DUPLEX_PANEL_AGENT: tool.kind })
    })
  } catch (e) {
    return { ok: false, error: `启动失败：${(e as Error)?.message ?? String(e)}` }
  }
  const live = trackChild(child, tool.id ?? tool.kind, tool.kind)
  // a broken pipe / missing binary must never crash the main process
  child.stdin?.on('error', () => undefined)
  if (plan.useStdin) {
    try {
      child.stdin?.write(message)
    } catch {
      /* child may already be gone */
    }
  }
  child.stdin?.end()
  return { ok: true, live }
}

/** Spawn a headless CLI run that CONTINUES an existing session ("reply from the panel"). */
function resumeExternalSessionSpawn(
  tool: { id?: string; kind: string },
  cliSessionId: string,
  cwdHint: string,
  message: string,
  sessionID: string,
  model?: string,
  codexPath?: string
): { ok: true; live: LiveChild } | { ok: false; error: string } {
  let plan: ReturnType<typeof buildResumePlan>
  try {
    plan = buildResumePlan(tool as never, cliSessionId, cwdHint, model, { ...duplexLaunchOptions(tool.kind), codexPath })
  } catch (e) { return { ok: false, error: (e as Error).message } }
  if ('error' in plan) return { ok: false, error: plan.error }
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(plan.file, plan.args, {
      cwd: plan.cwd,
      windowsHide: true,
      stdio: ['pipe', tool.kind === 'codex' ? 'pipe' : 'ignore', 'pipe'],
      env: duplexShimEnv(ensureOpenShim(), { ...process.env, DUPLEX_PANEL_AGENT: tool.kind })
    })
  } catch (e) {
    return { ok: false, error: `启动失败：${(e as Error)?.message ?? String(e)}` }
  }
  const live = trackChild(child, tool.id ?? tool.kind, tool.kind === 'codex' ? tool.kind : undefined)
  if (tool.kind === 'codex' && currentExternalSession) watchCodexExit(live, currentExternalSession)
  const toolLabel =
    tool.kind === 'codex' ? 'Codex' : tool.kind === 'claude' ? 'Claude Code' : tool.kind
  child.on('error', (e: Error) => {
    // spawn failed asynchronously: drop the pending echo and tell the panel
    if (pendingUserEcho && pendingUserEcho.text === message) pendingUserEcho = null
    win?.webContents.send(
      'mirror:event',
      externalEvent({
        kind: 'session',
        status: 'error',
        sessionID,
        error: mt('app.sendFailedNoTool', { tool: toolLabel, err: e?.message ?? String(e) }),
        ts: Date.now()
      })
    )
  })
  child.on('exit', (code) => {
    const detail = live.stderrTail.trim()
    if (!live.killed && tool.kind !== 'codex' && code !== 0 && detail) {
      win?.webContents.send(
        'mirror:event',
        externalEvent({
          kind: 'session',
          status: 'error',
          sessionID,
          error: detail.split('\n').slice(-3).join('\n'),
          ts: Date.now()
        })
      )
    }
  })
  child.stdin?.on('error', () => undefined)
  try {
    child.stdin?.write(message)
  } catch {
    /* child may already be gone */
  }
  child.stdin?.end()
  return { ok: true, live }
}

/**
 * Resume the currently open external session with a message (used by the
 * panel's composer AND by page annotations delivered in external mode).
 */
async function sendToCurrentExternalSession(
  toolId: string,
  message: string,
  opts?: { expectedSessionId?: string; resume?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const tool = findAgentTool(String(toolId))
  if (!tool) return { ok: false, error: mt('app.toolMissing') }
  const cur = currentExternalSession
  if (!cur || cur.toolId !== tool.id) {
    return { ok: false, error: mt('app.openSessionFirst') }
  }
  if (opts?.expectedSessionId && cur.sessionId !== opts.expectedSessionId) return { ok: false, error: mt('app.annotationSessionSwitched') }
  const key = externalKey(cur.toolId, cur.sessionId)
  if (opts?.resume && (opts.expectedSessionId !== cur.sessionId || !interruptedSessions.has(key))) {
    return { ok: false, error: mt('app.annotationSessionSwitched') }
  }
  const input = String(message ?? '').trim()
  const msg = opts?.resume ? mt('panel.externalResumeInstruction') + (input ? '\n' + input : '') : input
  if (!msg) return { ok: false, error: mt('app.messageEmpty') }
  if (liveChildren.size > 0) {
    return { ok: false, error: mt('app.taskRunning') }
  }
  if (isAiPaused()) return { ok: false, error: mt('app.aiPausedBanner') }
  if (tool.kind === DEEPSEEK_HARNESS) {
    try {
      const { header } = readHarnessLog(cur.file, 0, 64 * 1024, 1)
      if (!header || header.id !== cur.sessionId) return { ok: false, error: mt('app.invalidPath') }
      return launchHarnessTurn(msg, { id: header.id, cwd: header.cwd })
    } catch { return { ok: false, error: mt('app.invalidPath') } }
  }
  let codexPath: string | undefined
  if (tool.kind === 'codex') {
    const stop = codexStopSeq
    const binary = await resolveCodex(getCodexPath())
    if (!binary) return { ok: false, error: mt('ext.noCodex') }
    if (stop !== codexStopSeq || isAiPaused() || currentExternalSession !== cur) return { ok: false, error: mt('app.cancelledStop') }
    if (startSessionBusy || liveChildren.size) return { ok: false, error: mt('app.taskRunning') }
    codexPath = binary.file
  }
  const meta = readSessionMeta(tool.kind, cur.file)
  const cliSessionId = meta.cliSessionId ?? path.basename(cur.file, '.jsonl')
  const spawnResult = resumeExternalSessionSpawn(
    tool,
    cliSessionId,
    meta.cwd ?? '',
    msg,
    `${cur.toolId}:${cur.sessionId}`,
    getToolModel(tool.id), codexPath
  )
  if (!spawnResult.ok) return { ok: false, error: spawnResult.error }
  const { live } = spawnResult
  live.resumeKey = key
  if (interruptedSessions.delete(key)) {
    emitExternalState()
    live.child.once('error', () => {
      interruptedSessions.add(key)
      emitExternalState()
    })
  }
  // optimistic echo — only after the spawn succeeded
  pendingUserEcho = { text: msg, since: Date.now() }
  win?.webContents.send(
    'mirror:event',
    transcriptToMirrorEvent({ role: 'user', text: msg, ts: Date.now() }, `${cur.toolId}:${cur.sessionId}`)
  )
  return { ok: true }
}

let acrylicWindow = false
let agentRuntime: AgentRuntime | null = null
/** 并行内置会话的运行器（窗口创建时装配，演示脚本在 ready-to-show 里用）。 */
let parallelRunnerRef: BackgroundSessionRunner | null = null

function listBuiltinTasks(): AgentTask[] {
  return [...(agentRuntime?.listTasks() ?? []), ...(parallelRunnerRef?.listTasks() ?? [])]
}

function publishBuiltinTasks(): void {
  if (win && !win.isDestroyed()) win.webContents.send('agent:tasks-state', listBuiltinTasks())
}
/** 本地资产库（start 时创建）。 */
let assetStore: AssetStore | null = null

// 画布图片只通过本地协议加载：duplex-asset://asset/<id>
protocol.registerSchemesAsPrivileged([
  { scheme: 'duplex-asset', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

/** Absolute path of the MCP bridge entry point external CLIs (node) will execute. */
function tUnknown(): string {
  return mt('common.error')
}

function bridgeCjsPath(): string {
  const root = app.isPackaged
    ? app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked')
    : app.getAppPath()
  return path.join(root, 'dist-bridge', 'index.cjs')
}
const mirror = new MirrorStore()
const sessionBus = new SessionBus()

if (process.env['DUPLEX_DATA_DIR']) {
  const previewData = path.resolve(process.env['DUPLEX_DATA_DIR'])
  fs.mkdirSync(previewData, { recursive: true })
  app.setPath('userData', path.join(previewData, 'electron'))
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, commandLine) => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    // A URL passed by another launch (e.g. Duplex is the chosen browser) opens
    // in a new tab of this running instance.
    const sharedUrl = extractHttpUrl(commandLine ?? [])
    if (sharedUrl) tabs?.createTab(sharedUrl)
  })
  app.on('open-url', (e, url) => {
    e.preventDefault()
    if (/^https?:\/\//i.test(url)) tabs?.createTab(url)
  })
  void app.whenReady().then(start)
}

async function start(): Promise<void> {
  setMainLanguage(resolveLang(loadSettings().language, app.getLocale()))
  // 让 cdp 层的"读操作走进程内/回退 CDP"这类事实落到 app.log，便于复查
  setIoLogger(logLine)
  /**
   * 去掉 UA 里的 `Electron/x.y.z` 与应用名 token：不少站点据此把浏览器判定为
   * "非常规客户端"而走降级/挑战流程。
   *
   * 刻意**只摘 token、不改 Chrome 版本号**：`navigator.userAgentData` 的品牌与版本
   * 来自真实引擎，若把 Chrome 版本改高会与它不一致，反而更像伪装浏览器，还可能让
   * 站点启用本引擎并不具备的特性。
   *
   * 必须在任何 webContents 创建之前设置（createWindow 在 start 末尾调用）。
   */
  try {
    const stripped = app.userAgentFallback
      .replace(/\s?Electron\/[\d.]+/gi, '')
      .replace(/\s?duplex\/[\d.]+/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
    if (stripped) app.userAgentFallback = stripped
    logLine(`[ua] ${app.userAgentFallback}`)
  } catch (error) {
    logLine(`[ua] 设置失败（保留默认 UA）：${(error as Error)?.message ?? error}`)
  }
  app.setAppUserModelId('Duplex')
  browserData = new BrowserDataStore(cobrowseDir())
  browserSession = new BrowserSessionStore(cobrowseDir())
  timeline = new TimelineStore(cobrowseDir())
  permissions = new PermissionStore(cobrowseDir())
  // 旧格式（只有 origin、没有 actor）在加载时会被丢弃，日志走应用日志文件。
  siteConsent = new SiteConsentStore(cobrowseDir(), (line) => logLine(line))
  permissionRuntime = new PermissionRuntime({
    store: permissions,
    tabIdOf: (wc) => (wc ? findTabIdBySender(wc) : null),
    topOriginOf: (wc) => topOriginOfWebContents(wc),
    isAiPaused: () => isAiPaused(),
    isTabDriven: (tabId) =>
      tabId != null &&
      collaboration.snapshot().tabs.some((state) => state.tabId === tabId && state.owner != null),
    // 只在窗口可见、且请求来自当前标签时打扰用户（后台标签不许刷弹窗）
    canPrompt: (tabId) =>
      permissionUiReady &&
      !!win &&
      !win.isDestroyed() &&
      win.isVisible() &&
      (tabId == null || tabId === tabs?.activeId),
    ask: askPermission,
    log: (line) => logLine(line)
  })
  configurePlaywright(app.getPath('userData'))
  downloads = new DownloadManager(
    session.fromPartition('persist:cobrowse'),
    browserData,
    (rows) => {
      if (win && !win.isDestroyed()) win.webContents.send('downloads:update', rows)
    },
    (contents) => isAgentDownloadSource(contents) ||
      loadSettings().confirmBeforeDownload,
    // 跨重启续传：Chromium 的 resume() 出了进程就失效，这里自己记半成品
    new PartialDownloadStore(cobrowseDir())
  )
  const settings = loadSettings()
  // 广告拦截：先按设置决定是否加载规则，再挂上元素隐藏的注入钩子
  adblockEnabled = settings.adblockEnabled !== false
  if (adblockEnabled) loadAdblockList()
  else logLine('[adblock] 已在设置中关闭')
  void refreshAdblockRules()
  attachCosmeticFiltering()
  attachChallengeWatch()
  // 自动更新：延迟检查，避免和首屏抢资源；未配置 feed 时状态是 disabled
  appUpdater = new AppUpdater({
    load: loadAutoUpdater,
    feedConfigured: updateFeedConfigured(),
    log: (line) => logLine(line)
  })
  setTimeout(() => {
    void appUpdater?.check()
  }, 15_000)
  nativeTheme.themeSource = settings.theme
  if (settings.aiPaused) {
    // the emergency stop survives restarts until the user explicitly resumes
    pauseAi()
    mirror.setInjectionPaused(true)
    logLine('[takeover] emergency stop restored from settings')
  }
  logLine(`[duplex] theme source: ${settings.theme}`)
  nativeTheme.on('updated', () => applyWindowBackground())
  setupIpc()
  registerSystemEmergencyKeys(settings.emergencyStopKeys)
  createWindow()

  // restore the previously connected session (panel shows its context)
  if (settings.session) {
    sessionBus.select({ sessionID: settings.session.id, title: settings.session.title })
    mirror.add({
      kind: 'session-info',
      activeSessionID: settings.session.id,
      activeTitle: settings.session.title || undefined,
      reason: 'selected'
    })
    sessionBus.push({ action: 'history', sessionID: settings.session.id })
    logLine(`[session] restored ${settings.session.id}`)
  }

  const execute = createToolExecutor(tabs!, {
    authorizeFrame: async (url) => {
      const gate = await ensureAgentAccess(url, currentCaller())
      if (!gate.ok) throw new Error(gate.error)
    },
    getSearchEngine: () => loadSettings().searchEngine,
    // A new tab is shown to the human unless they are actively using the
    // current page (fresh trusted input) or are annotating on it.
    isHumanBusy: () => foregroundInput.active || humanBusyOnTab(tabs?.activeId)
  })
  const executeWithWake: ToolExecutor = async (name, args, taskSignal, options) => {
    taskSignal?.throwIfAborted()
    if (isAiPaused()) {
      logLine('[takeover] AI paused (emergency stop); tool call rejected')
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: '已急停：请等待用户点击「继续任务」。不要重试。'
          }
        ]
      }
    }
    const caller = currentCaller()
    // 功能插件工具（含 design_*）：不需要标签，直接走宿主路由。
    // 插件被禁用时宿主返回明确的 isError，而不是落到 unknown tool。
    const featureTool = featureHost?.resolveToolOwner(name)
    if (featureTool) {
      const featureAc = beginOperation({ owner: caller, mutates: true }, taskSignal)
      try {
        if (!await approveBrowserCall(name, args, featureAc.signal)) return browserApprovalDenied()
        featureAc.signal.throwIfAborted()
        return await runInOperation(featureAc, () => featureHost!.runTool(name, args))
      } finally {
        endOperation(featureAc)
      }
    }
    if (name === 'resume_tab') {
      try {
        const requested = typeof args.tabId === 'number' ? args.tabId : undefined
        if (requested != null && !tabs?.getTab(requested)) throw new Error('指定的标签页已关闭或不可用。')
        const targetId = collaboration.resolveTab(
          caller,
          requested,
          tabs?.activeId ?? null,
          false
        )
        const target = tabs?.getTab(targetId)
        if (!target || target.settings) throw new Error('任务标签页已关闭或不可用。')
        const operation = beginOperation({ owner: caller, tabId: targetId, mutates: true }, taskSignal)
        try {
          if (!await approveBrowserCall(name, args, operation.signal, targetId, tabUrlOf(targetId))) return browserApprovalDenied()
          operation.signal.throwIfAborted()
          if (tabs?.getTab(targetId) !== target) throw new Error('任务标签页已关闭或不可用。')
          collaboration.resume(targetId, true)
          collaboration.bind(caller, targetId)
          return { content: [{ type: 'text', text: JSON.stringify({ tabId: targetId, resumed: true }) }] }
        } finally {
          endOperation(operation)
        }
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: (e as Error)?.message ?? String(e) }] }
      }
    }
    const tabScoped = !['list_tabs', 'new_tab'].includes(name)
    const mutates = !PAGE_READ_TOOLS.has(name) || (name === 'get_console' && args.clear === true)
    let tabId: number | undefined
    try {
      if (tabScoped) {
        const requested = typeof args.tabId === 'number' ? args.tabId : undefined
        const requestedTab = requested == null ? undefined : tabs?.getTab(requested)
        if (requestedTab?.settings) throw new Error('Duplex 设置标签由用户操作。')
        const usable = requestedTab ? requested : undefined
        if (requested != null && usable == null) {
          throw new Error(`指定的标签页 ${requested} 不可用。请先查看标签页列表并确认目标。`)
        }
        tabId = collaboration.resolveTab(caller, usable, tabs?.activeId ?? null, false)
        if (tabs?.getTab(tabId)?.settings) throw new Error('请先选择一个网页标签。')
        if (!tabs?.getTab(tabId)) {
          throw new Error(`任务绑定的标签页 ${tabId} 已关闭或不可用。请明确选择其他标签页，或用 new_tab 打开新页面。`)
        }
      }
    } catch (e) { return { isError: true, content: [{ type: 'text', text: (e as Error).message }] } }
    const targetTab = tabId == null ? undefined : tabs?.getTab(tabId) ?? undefined
    const contents = targetTab?.view.webContents
    const observation = targetTab ? foregroundObservation(targetTab) : undefined
    const observationRevision = observation?.revision
    const selectionRevision = foregroundSelectionRevision
    const startingGeneration = contents ? documentGeneration.get(contents) : undefined
    const startingUrl = contents?.getURL()
    const ac = beginOperation({ owner: caller, tabId, mutates, tool: name }, taskSignal)
    const verifyTarget = (): void => {
      ac.signal.throwIfAborted()
      if (contents && (contents.isDestroyed() || documentGeneration.get(contents) !== startingGeneration || contents.getURL() !== startingUrl)) {
        throw new Error('浏览器页面已变化。请重新观察页面，再决定是否继续操作。')
      }
    }
    const foregroundAvailable = (): boolean => Boolean(targetTab && contents && !contents.isDestroyed() &&
      tabs?.activeId === tabId && win && !win.isDestroyed() && win.isFocused() && targetTab.view.getVisible() &&
      !humanBusyOnTab(tabId))
    // Locator tools resolve their target on the live page. Raw coordinates and
    // keyboard shortcuts also depend on what this caller last observed.
    const requiresOwnObservation = name === 'click_at' || name === 'press'
    const viewChanged = (): boolean => observation?.revision !== observationRevision ||
      Boolean(requiresOwnObservation && observation && observationRevision != null &&
        observation.isStale(caller, observationRevision))
    let hasForegroundTurn = false
    const foreground: ForegroundPageInput | undefined = observation && observationRevision != null ? {
      canDispatch: () => hasForegroundTurn && foregroundAvailable() && !viewChanged(),
      check: () => {
        verifyTarget()
        if (viewChanged()) {
          throw new Error('页面显示状态已变化。请重新观察目标标签，再继续鼠标或键盘操作。')
        }
        if (!hasForegroundTurn || !foregroundAvailable()) {
          throw new Error('此操作需要当前显示的网页。请等待用户完成操作，再确认标签并重新观察。')
        }
      },
      revision: () => observation.revision
    } : undefined
    // 多 agent 仲裁：登记在途操作，导航先等别人，同一目标串行。
    // 单 agent 时这些人全是空操作（没有别的操作/没有争用）。
    const arbiterTab = tabId ?? -1
    const arbiterToken =
      mutates && arbiterTab >= 0 ? multiAgentArbiter.beginOperation(caller, arbiterTab) : null
    try {
      verifyTarget()
      // Challenge detection is part of the operation so emergency stop also interrupts preflight.
      if (contents && mutates && !['navigate', 'close_tab'].includes(name)) {
        const live = detectChallenge(await challengeSignalsFor(contents))
        verifyTarget()
        if (shouldPauseAgent(live)) {
          challengeContents.add(contents.id)
          return { isError: true, content: [{ type: 'text', text: '这个页面要求人工验证。请用户在浏览器里手动完成验证后再继续。' }] }
        }
        challengeContents.delete(contents.id)
      }
      const targetUrlArg =
        typeof (args as { url?: unknown })?.url === 'string' ? String((args as { url?: unknown }).url) : ''
      // 闸门必须按**解析后的落地 URL** 判。只喂原始参数的话，`mail.google.com`
      // 或 `//mail.google.com` 这种无 scheme 写法会让 accessOrigin 返回 null、
      // decideAccess 直接放行，随后 resolveAddress 才补成 https 并加载。
      let resolvedTarget = targetUrlArg
      if (targetUrlArg) {
        try {
          const addr = resolveAddress(targetUrlArg)
          // 搜索词不指向站点，按原文判（不会有敏感站点被放行的问题）
          resolvedTarget = addr.kind === 'url' ? addr.url : targetUrlArg
        } catch {
          resolvedTarget = targetUrlArg
        }
      }
      const accessUrl =
        (name === 'navigate' || name === 'new_tab') && resolvedTarget ? resolvedTarget : tabUrlOf(tabId)
      const profile = browserProfile(caller)
      const destination = name === 'navigate' || name === 'new_tab' ? resolvedTarget : undefined
      // High risk covers this provider across tabs. Only HTTP(S) documents
      // may use the extra script privilege. Other pages retain normal prompts.
      const grant = name !== 'evaluate' || /^https?:\/\//i.test(startingUrl ?? '')
        ? highRiskGrantFor(profile) : undefined
      const elevated = grant != null && automaticallyAllowsCodexTool('dangerous', name, args) &&
        !automaticallyAllowsCodexTool(browserPermissionLevels.get(profile) ?? 'minimal', name, args)
      if (!await approveBrowserCall(name, args, ac.signal, tabId, startingUrl, resolvedTarget, elevated)) return browserApprovalDenied()
      verifyTarget()
      if (accessUrl) {
        // caller 在进入工具链时已经捕获（builtin / mcp:<id>）；授权必须按它判定，
        // 不能退化成全局 origin 列表。
        const gate = await ensureAgentAccess(accessUrl, caller)
        if (!gate.ok) {
          return { isError: true, content: [{ type: 'text', text: gate.error }] }
        }
      }
      // 发起动作前最后一道检查：本 agent 若被别人的导航抢占过，必须失败而不是带脏状态继续。
      if (arbiterToken) multiAgentArbiter.assertNotAborted(arbiterToken, name)
      verifyTarget()

      // 导航屏障：等该标签上其它 agent 的操作结束（有上限，超时才抢占）。
      if ((name === 'navigate' || name === 'new_tab') && arbiterTab >= 0) {
        const decision = await multiAgentArbiter.requestNavigation(caller, arbiterTab, { signal: ac.signal })
        if (decision.preempted.length > 0) {
          logLine(
            `[arbiter] ${caller} 的导航抢占了 ${decision.preempted.join(', ')}` +
              `（等待 ${Math.round(decision.waitedMs)}ms${decision.timedOut ? '，已超时' : ''}）`
          )
        }
        pendingNavigation.set(arbiterTab, { actorId: caller, at: Date.now() })
      }

      // 同一目标（同一个按钮/输入框）的动作串行化：按 agent 编号加权，不会两个 agent 同时按同一个键。
      const targetArg =
        typeof (args as { target?: unknown })?.target === 'string'
          ? String((args as { target?: unknown }).target)
          : ''
      const guardedInvoke = async () => {
        const invoke = async () => {
          await options?.verifyRecord?.()
          verifyTarget()
          const toolArgs = tabId == null ? args : { ...args, tabId }
          const verifyElevation = (): void => {
            if (grant && highRiskGrantFor(profile) !== grant) {
              throw new Error(mt('ext.dangerousExpired'))
            }
          }
          const authorizeElevatedFrame = elevated && grant ? async (url: string): Promise<void> => {
            verifyElevation()
            const access = await ensureAgentAccess(url, caller)
            if (!access.ok) throw new Error(access.error)
            verifyTarget()
            verifyElevation()
          } : undefined
          if (elevated) verifyElevation()
          // Automatic inspection must never fall through to raw page JavaScript,
          // even when permission changes while waiting for the tab.
          const expression = name === 'evaluate' ? browserInspectionExpression(args.script) : undefined
          if (expression) {
            if (!contents) throw new Error(mt('app.invalidPath'))
            const value: unknown = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: expression }])
            verifyTarget()
            if (elevated) verifyElevation()
            return { content: [{ type: 'text' as const, text: JSON.stringify(value) ?? 'returned undefined' }] }
          }
          if (contents && mutates && !['close_tab', 'switch_tab', 'annotation_mode', 'get_console'].includes(name)) {
            markAgentDownloadSource(contents)
          }
          if (name !== 'screenshot' || !options?.forwardScreenshotPixels || !contents) {
            if (name === 'switch_tab' && tabs?.activeId !== tabId &&
                (selectionRevision !== foregroundSelectionRevision || humanBusyOnTab(tabs?.activeId))) {
              throw new Error('当前标签已变化或用户正在操作。请确认当前显示，或由用户切换标签。')
            }
            return execute(name, toolArgs, ac.signal, { ...options, authorizeElevatedFrame, foreground })
          }
          const frames = () => contents.mainFrame.framesInSubtree.map(frame => ({
            id: frame.frameTreeNodeId, process: frame.processId, route: frame.routingId, url: frame.url, origin: frame.origin
          }))
          const before = frames()
          const main = contents.mainFrame
          for (const frame of before) {
            if (frame.id === main.frameTreeNodeId) continue
            if (/^about:(blank|srcdoc)$/.test(frame.url) && frame.origin === main.origin) continue
            if (!/^https?:\/\//i.test(frame.url) || !/^https?:\/\//i.test(frame.origin)) {
              throw new Error('页面包含来源无法核验的嵌入内容，本次截图无法发送给模型。请使用结构化页面快照。')
            }
            if (authorizeElevatedFrame) {
              await authorizeElevatedFrame(frame.url)
              continue
            }
            const access = await ensureAgentAccess(frame.url, caller)
            if (!access.ok) throw new Error(access.error)
            verifyTarget()
          }
          const verifyFrames = (): void => {
            verifyTarget()
            if (JSON.stringify(frames()) !== JSON.stringify(before)) throw new Error('截图期间嵌入页面已变化，请重新截图。')
          }
          verifyFrames()
          const result = await execute(name, toolArgs, ac.signal, { ...options, foreground })
          verifyFrames()
          return result
        }
        if (!arbiterToken || arbiterTab < 0 || !targetArg) return invoke()
        return multiAgentArbiter.withTarget(caller, arbiterTab, `${name}:${targetArg}`, invoke)
      }
      const invokeOnTab = () => tabId == null ? guardedInvoke() : collaboration.run(tabId, caller, mutates, guardedInvoke, ac.signal)
      const needsForeground = FOREGROUND_TOOLS.has(name) || (name === 'type' && Boolean(args.submit)) ||
        ((name === 'click' || name === 'type') && foregroundAvailable())
      const result = await runInOperation(ac, () => needsForeground ? foregroundInput.run(ac.signal, async () => {
        hasForegroundTurn = true
        try { return await invokeOnTab() } finally { hasForegroundTurn = false }
      }) : invokeOnTab())
      if (!result.isError && !ac.signal.aborted && observationRevision != null && FOREGROUND_OBSERVATIONS.has(name)) {
        observation?.observe(caller, observationRevision)
      }
      // 旁路审计：AI 在页面上做过什么，落到时间线（写失败不影响调用）
      timeline?.record({
        kind: 'tool',
        name,
        ...(tabId != null ? { tabId } : {}),
        ok: !result.isError,
        ...(result.isError
          ? {
              detail: (
                result.content?.find((c) => c.type === 'text') as { text?: string } | undefined
              )?.text
            }
          : {})
      })
      if (name === 'new_tab' && !result.isError && !ac.signal.aborted) {
        const item = result.content.find(c => c.type === 'text')
        if (item?.type === 'text') {
          try { const newId = JSON.parse(item.text).tabId; if (typeof newId === 'number') collaboration.bind(caller, newId) } catch { /* result can be a plain explanation */ }
        }
      } else if (tabId != null && !result.isError && !ac.signal.aborted && tabs?.getTab(tabId)) {
        collaboration.bind(caller, tabId)
      }
      return result
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: (e as Error)?.message ?? String(e) }] }
    } finally {
      if (arbiterToken) multiAgentArbiter.endOperation(arbiterToken)
      endOperation(ac)
    }
  }

  // skill tools (read_skill / run_skill_script / run_command …) are only wired
  // into the built-in agent path; they go through the same emergency-stop gate
  // and run inside an abortable operation context
  const executeWithSkills: ToolExecutor = async (name, args, taskSignal, options) => {
    taskSignal?.throwIfAborted()
    const h = skillHandlers[name] ?? fsHandlers[name] ?? permHandlers[name] ?? settingHandlers[name]
    // 身份来自外层：主实例是 builtin，后台并行会话是 builtin:<sessionId>。
    const owner = currentCaller() === 'direct' ? 'builtin' : currentCaller()
    if (!h) return withCaller(owner, () => executeWithWake(name, args, taskSignal, options))
    if (isAiPaused()) {
      logLine('[takeover] AI paused (emergency stop); tool call rejected')
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: '已急停：请等待用户点击「继续任务」。不要重试。'
          }
        ]
      }
    }
    const ac = beginOperation({ owner, mutates: true }, taskSignal)
    try {
      return await withCaller(owner, () => runInOperation(ac, () => h(args)))
    } finally {
      endOperation(ac)
    }
  }

  // built-in agent mode (optional alternative to the opencode path)
  const requireAgentConfig = (): AgentConfig => {
    const cfg = activeAgentConfig()
    if (!cfg) {
      throw new Error(mt('app.modelMissing'))
    }
    return cfg
  }
  const readTabRecordIdentity = async (tabId: number): Promise<string | undefined> => {
    const contents = tabs?.getTab(tabId)?.view.webContents
    if (!contents || contents.isDestroyed()) return undefined
    const identity: unknown = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: `(() => {
      const markers = ['data-record-id', 'data-order-id', 'data-ticket-id', 'data-case-id'];
      const matches = document.querySelectorAll(markers.map(name => '[' + name + ']').join(','));
      if (matches.length > 100) return;
      const identities = new Set();
      for (const node of matches) {
        if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || node.closest('[inert], [aria-hidden="true"]')) continue;
        for (const name of markers) {
          const value = node.getAttribute(name)?.trim();
          if (!value) continue;
          if (value.length > 256) return;
          identities.add(name + '=' + value);
        }
      }
      if (identities.size === 1) return identities.values().next().value;
    })()` }])
    return typeof identity === 'string' ? identity : undefined
  }
  agentRuntime = new AgentRuntime(
    executeWithSkills,
    requireAgentConfig,
    (ev) => {
      win?.webContents.send('agent:event', ev)
    },
    undefined,
    {
      getActiveTabId: () => tabs?.activeId ?? null,
      getTaskTabId: () => collaboration.boundTab('builtin'),
      getTabUrl: id => tabUrlOf(id) || undefined,
      getTabRecordIdentity: readTabRecordIdentity,
      getAutoContinueRounds: () => loadSettings().agentAutoContinueRounds,
      onRunStart: (tabId, opts) => {
        collaboration.release('builtin')
        if (tabId != null) {
          collaboration.bind('builtin', tabId)
          if ((!opts?.fromQueue || opts.fromHandoff) && !annotationTabState.get(tabId)) collaboration.resume(tabId, false)
        }
      },
      onRunEnd: () => collaboration.release('builtin'),
      onTasksChanged: publishBuiltinTasks,
      cancelTools: () => { abortOperation({ owner: 'builtin' }); denyAllPendingConfirms('builtin') },
      // 插件禁用后，内置 agent 的 tools schema 里不再出现它的工具
      isToolAvailable: (name) => featureHost?.isToolAvailable(name) ?? true
    }
  )

  // 并行内置会话：每个后台会话一个 AgentRuntime 实例，工具调用包在它自己的身份里
  // （builtin:<sessionId>），因此授权、ref 命名空间、仲裁都按会话隔离。
  const parallelRunner = new BackgroundSessionRunner({
    makeExecutor: (sessionId) => (name, args, signal, options) =>
      withCaller(sessionCallerId(sessionId), () => executeWithSkills(name, args, signal, options)),
    getConfig: requireAgentConfig,
    getActiveTabId: () => tabs?.activeId ?? null,
    getTaskTabId: (callerId) => collaboration.boundTab(callerId),
    getTabUrl: id => tabUrlOf(id) || undefined,
    getTabRecordIdentity: readTabRecordIdentity,
    isToolAvailable: (name) => featureHost?.isToolAvailable(name) ?? true,
    onStart: (callerId, tabId, fromHandoff) => {
      collaboration.release(callerId)
      if (tabId != null) {
        collaboration.bind(callerId, tabId)
        if (fromHandoff && !annotationTabState.get(tabId)) collaboration.resume(tabId, false)
      }
    },
    onEnd: (callerId) => collaboration.release(callerId),
    cancelTools: (callerId) => { abortOperation({ owner: callerId }); denyAllPendingConfirms(callerId) },
    onTasksChanged: publishBuiltinTasks,
    emit: (sessionId, event) => {
      try {
        win?.webContents.send('agent:background-event', { sessionId, event })
      } catch {
        /* window closing */
      }
    },
    onSessionSaved: session => agentRuntime?.adoptBackgroundSession(session)
  })
  ipcMain.handle('agent:parallel-start', (_event, text: unknown, sessionId: unknown) => {
    if (isAiPaused()) return { ok: false, error: mt('app.aiPausedBanner') }
    const id = sessionId == null ? undefined : String(sessionId)
    if (id && agentRuntime?.currentSessionId === id) return { ok: false, error: mt('app.taskRunning') }
    return parallelRunner.start(String(text ?? ''), id)
  })
  parallelRunnerRef = parallelRunner
  ipcMain.handle('agent:parallel-running', () => parallelRunner.runningIds())

  assetStore = new AssetStore(path.join(cobrowseDir(), 'assets'))
  // 画布标签跑在 persist:cobrowse 分区里，协议必须注册到同一个 session，
  // 默认 session 上的 handler 对画布不可见（fetch 会直接 Failed to fetch）。
  session.fromPartition('persist:cobrowse').protocol.handle('duplex-asset', async (request) => {
    try {
      const url = new URL(request.url)
      const id = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
      const entry = assetStore?.get(id)
      const file = assetStore?.filePath(id)
      if (!entry || !file) return new Response('asset not found', { status: 404 })
      // 直接读文件返回 Response：net.fetch(file://) 在自定义 scheme 下不可靠
      const data = fs.readFileSync(file)
      return new Response(data, {
        headers: {
          'content-type': entry.mime,
          'cache-control': 'private, max-age=3600'
        }
      })
    } catch {
      return new Response('bad asset request', { status: 400 })
    }
  })

  // 功能插件宿主：内置设计画布 + 外部 features/<id>/，启用状态持久化到 features.json。
  featureHost = new FeatureHost({
    dir: cobrowseDir(),
    win: () => win,
    log: logLine,
    caller: () => currentCaller(),
    assets: assetStore ?? undefined,
    openCanvasTab: () => {
      if (!tabs) return null
      tabs.setCanvasSource(
        path.join(app.getAppPath(), 'out', 'preload', 'canvas.cjs'),
        path.join(app.getAppPath(), 'out', 'canvas', 'index.html')
      )
      return tabs.createCanvasTab()?.view.webContents ?? null
    },
    onChange: () => scheduleFeaturesChanged()
  })
  featureHost.registerBuiltin(
    createDesignFeature({
      // 画布标签的 Ctrl+Z / Shift+Z / Y 由主进程拦截并交给当前插件实例。
      setCanvasShortcutHandler: (handler) => tabs?.setCanvasShortcutHandler(handler)
    })
  )
  await featureHost.start()

  httpServer = await startHttpServer({
    token: TOKEN,
    version: VERSION,
    mirror,
    tabs: tabs!,
    executeTool: executeWithWake,
    isToolAvailable: (name) => featureHost?.isToolAvailable(name) ?? true,
    abortCaller: (caller: string) => {
      abortOperation({ owner: caller })
      panelCodexReadGrants.delete(caller)
    },
    sessionBus,
    sendAgent: async (text) => isAiPaused() ? { ok: false, error: mt('app.aiPausedBanner') } : await agentRuntime?.send(text),
    agentBusy: () => agentRuntime?.isRunning ?? false,
    uiAction:
      process.env['COBROWSE_DEBUG_UI'] === '1'
        ? (action: string) => {
            try {
              win?.webContents.send('browser:shortcut', action)
            } catch {
              /* window is going away */
            }
          }
        : undefined,
    mirrorGate: () => mirrorSource === 'opencode',
    captureUI: async () => {
      try {
        const img = await win?.webContents.capturePage()
        if (!img) return null
        const file = path.join(cobrowseDir(), 'ui-snapshot.png')
        fs.writeFileSync(file, img.toPNG())
        return file
      } catch {
        return null
      }
    },
    panelEval:
      process.env['COBROWSE_DEBUG_UI'] === '1'
        ? (js: string) => win!.webContents.executeJavaScript(js)
        : undefined,
    debugExec:
      process.env['COBROWSE_DEBUG_UI'] === '1'
        ? async (target, js) => {
            const wc =
              target === 'page' ? tabs?.getActive()?.view.webContents : win?.webContents
            if (!wc || wc.isDestroyed()) throw new Error(`no webContents for ${target}`)
            return wc.executeJavaScript(js)
          }
        : undefined,
    debugKey:
      process.env['COBROWSE_DEBUG_UI'] === '1'
        ? async (target, key, modifiers = []) => {
            const wc =
              target === 'page' ? tabs?.getActive()?.view.webContents : win?.webContents
            if (!wc || wc.isDestroyed()) throw new Error(`no webContents for ${target}`)
            wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
            wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
          }
        : undefined,
    debugType:
      process.env['COBROWSE_DEBUG_UI'] === '1'
        ? async (target, text, delayMs = 50) => {
            const wc =
              target === 'page' ? tabs?.getActive()?.view.webContents : win?.webContents
            if (!wc || wc.isDestroyed()) throw new Error(`no webContents for ${target}`)
            for (const ch of text) {
              wc.sendInputEvent({ type: 'char', keyCode: ch })
              await new Promise((resolve) => setTimeout(resolve, delayMs))
            }
          }
        : undefined
  })

  // Annotation routing: in built-in-agent mode the annotation goes straight
  // into the agent conversation; opencode / external panels get the default
  // queue + side-panel mirror delivery.
  const deliverAnnotation = (d: AnnotationDelivery, recipient: {
    mode: typeof currentPanelMode; external: typeof currentExternalSession;
    target: { sessionID: string | null; consumerID?: string }
    builtinSessionId?: string
  }): void | Promise<void> => {
    if (annotationElementCounts.size > 100) annotationElementCounts.clear()
    annotationElementCounts.set(d.annotationId, d.elementCount)
    // Deliver into the selected resumable external session.
    if (recipient.mode === 'external') {
      const cur = recipient.external
      if (cur && (cur.kind === 'codex' || cur.kind === 'claude' || cur.kind === DEEPSEEK_HARNESS)) {
        return Promise.resolve(sendToCurrentExternalSession(cur.toolId, d.text, { expectedSessionId: cur.sessionId })).then(r => {
          if (!r.ok) throw new Error(mt('app.annotationToExternalFailed', { err: r.error ?? tUnknown() }))
        })
      }
      throw new Error(
        mt('app.annotationExternalUnavailable')
      )
    }
    if (recipient.mode === 'agent' && agentRuntime) {
      if (recipient.builtinSessionId !== agentRuntime.currentSessionId) throw new Error(mt('app.annotationBuiltinSwitched'))
      try {
        agentRuntime.injectAnnotation(d.text, {
          question: d.question,
          summary: d.summary,
          url: d.url,
          annotationId: d.annotationId,
          tool: d.tool,
          elementCount: d.elementCount,
          tabId: d.tabId
        })
        return
      } catch (e) { throw new Error(mt('app.annotationBuiltinFailed', { err: String(e) })) }
    }
    mirror.addInjection(d.text, 'annotation', recipient.target)
    mirror.add({
      kind: 'annotation',
      annotationId: d.annotationId,
      text: d.text,
      question: d.question,
      tool: d.tool,
      url: d.url,
      summary: d.summary,
      elementCount: d.elementCount,
      ...(recipient.mode === 'agent' ? { source: 'agent' as const } : {})
    })
  }
  annotationSubmitHandler = async (payload) => {
    if (isAiPaused()) {
      return { ok: false, error: mt('app.annotationAiPaused') }
    }
    const recipient = { mode: currentPanelMode, external: currentExternalSession, builtinSessionId: agentRuntime?.currentSessionId,
      target: { sessionID: sessionBus.state.activeSessionID, consumerID: sessionBus.state.activeConsumerID ?? undefined } }
    const ac = beginOperation({ owner: `annotation:${payload.annotationId}`, tabId: payload.tabId, mutates: false })
    try { return await runInOperation(ac, () => createAnnotationSubmitHandler(tabs!, mirror, (d) => deliverAnnotation(d, recipient), { isAiPaused })(payload)) }
    finally { endOperation(ac) }
  }

  try {
    writeEndpoint({
      port: httpServer.port,
      token: TOKEN,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      version: VERSION
    })
  } catch (e) {
    logLine(`[duplex] failed to write endpoint file: ${String(e)}`)
  }
  logLine(`[duplex] ready on 127.0.0.1:${httpServer.port} (pid ${process.pid})`)

  if (process.env['COBROWSE_DEBUG_UI'] === '1') {
    setTimeout(() => {
      void (async (): Promise<void> => {
        try {
          const img = await win?.webContents.capturePage()
          if (img) {
            fs.writeFileSync(path.join(cobrowseDir(), 'ui-snapshot.png'), img.toPNG())
            logLine('[debug] ui snapshot written')
          }
        } catch (e) {
          logLine(`[debug] ui snapshot failed: ${String(e)}`)
        }
      })()
    }, 6000)
  }
}

/** Windows 11 (build >= 22000) supports system-drawn acrylic material. */
function supportsAcrylic(): boolean {
  if (process.platform !== 'win32') return false
  try {
    const parts = os.release().split('.')
    return Number(parts[2] ?? 0) >= 22000
  } catch {
    return false
  }
}

/** Keep the native window background in sync with the theme (no-op under acrylic). */
function applyWindowBackground(): void {
  if (!win || acrylicWindow) return
  try {
    win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0f1216' : '#eef1f5')
  } catch {
    /* ignore */
  }
}

function createWindow(): void {
  const acrylic = supportsAcrylic()
  acrylicWindow = acrylic
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Duplex',
    backgroundColor: acrylic ? '#00000000' : '#0f1216',
    ...(acrylic ? { backgroundMaterial: 'acrylic' as const } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(app.getAppPath(), 'out', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  const invalidateWindowObservation = (): void => {
    const active = tabs?.getActive()
    if (active) foregroundObservations.get(active)?.advance()
  }
  win.on('resize', invalidateWindowObservation)
  win.on('move', invalidateWindowObservation)

  // The app window may not navigate away from its own renderer, and page-
  // initiated window.open is denied; http(s) opens as a managed tab instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      try {
        tabs?.createTab(url)
      } catch {
        /* tabs not ready yet */
      }
    }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, target) => {
    if (!isAppRendererUrl(target)) event.preventDefault()
  })

  win.on('ready-to-show', () => {
    win?.show()
    win?.focus()
    // 多 agent 仲裁实验：只在显式开启时跑，产物写到 userData，方便外部读数值。
    // 实验必须显式开启：环境变量 + 数据目录里的 marker 文件，双重开关。
    // 只认环境变量会出意外——本机就发生过反复 `electron .` 导致窗口反复弹出/闪烁。
    const marker = path.join(app.getPath('userData'), 'run-arbiter-experiment')
    if (process.env['DUPLEX_ARBITER_EXPERIMENT'] === '1' && fs.existsSync(marker)) {
      void (async () => {
        try {
          fs.unlinkSync(marker) // 一次性：跑完即失效，绝不在下次启动时重跑
          const tab = tabs?.createTab(PROBE_URL)
          if (!tab) return
          const wc = tab.view.webContents
          await new Promise<void>((resolve) => {
            if (!wc.isLoading()) return resolve()
            wc.once('did-finish-load', () => resolve())
            setTimeout(resolve, 8000)
          })
          // 真实输入需要 webContents 有焦点；但抢焦点会打扰用户，
          // 所以实验默认走 CDP 派发（只影响测量路径，不影响产品行为）。
          const report = await runArbiterExperiment({ page: wc, log: logLine })
          const out = path.join(app.getPath('userData'), 'arbiter-experiment.json')
          fs.writeFileSync(out, JSON.stringify(report, null, 2), 'utf8')
          logLine(`[arbiter-exp] 报告已写入 ${out}`)
        } catch (error) {
          logLine(`[arbiter-exp] 实验失败：${(error as Error).message}`)
        }
      })()
    }

    // 并行内置会话演示：两个独立 runtime 同时跑，各自身份、各自工具调用。
    // 双重开关（环境变量 + 一次性 marker），绝不自动重跑。
    const agentDemoMarker = path.join(app.getPath('userData'), 'run-agent-parallel-demo')
    if (process.env['DUPLEX_AGENT_PARALLEL_DEMO'] === '1' && fs.existsSync(agentDemoMarker)) {
      void (async () => {
        try {
          fs.unlinkSync(agentDemoMarker)
          const tab = tabs?.createTab(PROBE_URL)
          if (!tab) return
          const wc = tab.view.webContents
          await new Promise<void>((resolve) => {
            if (!wc.isLoading()) return resolve()
            wc.once('did-finish-load', () => resolve())
            setTimeout(resolve, 8000)
          })
          const started = Date.now()
          const starts = [
            parallelRunnerRef!.start('点击按钮两次，每次先 snapshot 看一下计数。只用工具，不要写长解释。', 'demo-a'),
            parallelRunnerRef!.start('在输入框里输入 duplex。只用工具，不要写长解释。', 'demo-b')
          ]
          const deadline = Date.now() + 150_000
          while (parallelRunnerRef!.runningIds().length > 0 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 500))
          }
          const raw = await wc.executeJavaScript(
            'JSON.stringify({ clicks: (window.__CLICKS__ && window.__CLICKS__.count) ?? -1, input: ((document.querySelector("#probe-input") || {}).value) || "" })',
            true
          )
          const report = {
            startedAt: new Date(started).toISOString(),
            wallMs: Date.now() - started,
            starts,
            toolCounts: parallelRunnerRef!.toolCounts(),
            stillRunning: parallelRunnerRef!.runningIds(),
            final: JSON.parse(String(raw)),
            callers: ['demo-a', 'demo-b'].map((id) => sessionCallerId(id))
          }
          const out = path.join(app.getPath('userData'), 'agent-parallel-demo.json')
          fs.writeFileSync(out, JSON.stringify(report, null, 2), 'utf8')
          logLine(`[agent-demo] 报告已写入 ${out}`)
        } catch (error) {
          logLine(`[agent-demo] 演示失败：${(error as Error).message}`)
        }
      })()
    }
  })

  win.on('closed', () => {
    // macOS keeps the app resident after the window closes; drop the window and
    // its tab manager so a later `activate` can rebuild both cleanly.
    // 插件先停用（移除 IPC/快捷键处理器），下次 activate 时 featureHost.start() 重新激活。
    void featureHost?.deactivateAll()
    if (featureChangeTimer) {
      clearTimeout(featureChangeTimer)
      featureChangeTimer = null
    }
    const oldTabs = tabs
    win = null
    tabs = null
    oldTabs?.destroy()
  })

  win.webContents.on('before-input-event', (e, input) => {
    const devToolsShortcut = input.key === 'F12' ||
      ((input.control || input.meta) && input.shift && !input.alt && input.key.toLowerCase() === 'i')
    if (input.type === 'keyDown' && devToolsShortcut) {
      e.preventDefault()
      if (!input.isAutoRepeat) togglePageDevTools(activePageWebContents())
    }
  })

  win.webContents.on('console-message', (...args: unknown[]) => {
    const a0 = args[0] as Record<string, unknown> | undefined
    const msg = (a0?.message ?? args[2] ?? '') as string
    const lvl = (a0?.level ?? args[1] ?? '') as string
    logLine(`[renderer:${lvl}] ${msg}`)
  })
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logLine(`[renderer:did-fail-load] ${code} ${desc} ${url}`)
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    logLine(`[renderer:gone] ${JSON.stringify(details)}`)
  })
  win.on('unresponsive', () => logLine('[window] unresponsive'))
  win.on('responsive', () => logLine('[window] responsive again'))

  const appRoot = app.getAppPath()
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(path.join(appRoot, 'out', 'renderer', 'index.html'))
  }

  tabs = new TabManager(
    win,
    path.join(app.getAppPath(), 'out', 'preload', 'overlay.cjs'),
    () => {
      try {
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
        win.webContents.send('tabs:update', tabs!.list(), tabs!.activeId)
        const list = tabs!.list()
        if (!restoringBrowserSession) browserSession?.update(list, tabs!.activeId)
        const liveTabIds = new Set(list.map(t => t.id))
        for (const state of collaboration.snapshot().tabs) if (!liveTabIds.has(state.tabId)) collaboration.forget(state.tabId)
        // drop per-tab human-activity timestamps for tabs that are gone
        if (lastHumanActivityAt.size > 0) {
          for (const id of [...lastHumanActivityAt.keys()]) {
            if (!liveTabIds.has(id)) lastHumanActivityAt.delete(id)
          }
        }
        // drop annotation state for tabs that are gone
        if (annotationTabState.size > 0) {
          const alive = new Set(list.map((t) => t.id))
          for (const id of [...annotationTabState.keys()]) {
            if (!alive.has(id)) annotationTabState.delete(id)
          }
        }
        // keep the renderer's annotation toggle in sync when switching tabs
        if (tabs!.activeId !== lastActiveTabId) {
          foregroundSelectionRevision++
          const previous = lastActiveTabId == null ? null : tabs!.getTab(lastActiveTabId)
          if (previous) foregroundObservations.get(previous)?.advance()
          const current = tabs!.getActive()
          if (current) foregroundObservations.get(current)?.advance()
          lastActiveTabId = tabs!.activeId
          sendAnnotationState(
            lastActiveTabId != null ? (annotationTabState.get(lastActiveTabId) ?? false) : false
          )
        }
      } catch {
        /* window is going away */
      }
    },
    (url, title, favicon, incognito) => {
      // incognito tabs never leave a trace in history
      if (!incognito && /^https?:\/\//i.test(url))
        browserData.addHistory({ url, title, favicon, visitedAt: Date.now() })
      emitBrowserData()
      // 真人浏览的可疑站点预警：只提示、不拦截（判定只基于技术事实）
      const risk = assessSiteRisk(url)
      if (shouldWarn(risk)) {
        try {
          win?.webContents.send('site:risk', {
            url,
            level: risk.level,
            reasons: risk.reasons
          })
        } catch {
          /* window is going away */
        }
      }
    },
    (action) => {
      if (
        action === 'newTab' ||
        action === 'newTabIncognito' ||
        action === 'reopenClosed' ||
        action === 'nextTab' ||
        action === 'previousTab'
      ) {
        if (action === 'nextTab' || action === 'previousTab') {
          const all = tabs?.list() ?? []
          const index = all.findIndex((t) => t.id === tabs?.activeId)
          const next = all[(index + (action === 'nextTab' ? 1 : -1) + all.length) % all.length]
          if (next) tabs?.setActive(next.id)
        } else if (action === 'newTab') tabs?.createTab()
        else if (action === 'newTabIncognito') tabs?.createTab(undefined, { incognito: true })
        else tabs?.reopenClosed()
      } else if (action === 'menu:fullscreen') toggleBrowserFullscreen()
      else if (action === 'menu:bookmarks') sendBrowserShortcut('menu:library-bookmarks')
      else if (action === 'menu:history') sendBrowserShortcut('menu:library-history-full')
      else if (action === 'menu:downloads') sendBrowserShortcut('menu:library-downloads')
      else win?.webContents.send('browser:shortcut', action)
    },
    (url, title, favicon, incognito) => {
      if (!incognito) {
        browserData.updateLatestHistory(url, title, favicon)
        emitBrowserData()
      }
    },
    (info) => {
      try {
        win?.webContents.send('browser:load-error', info)
      } catch {
        /* window is going away */
      }
    },
    (result) => {
      try {
        win?.webContents.send('browser:find-result', result)
      } catch {
        /* window is going away */
      }
    },
    (tab, info) => showPageContextMenu(tab, info),
    (tab, action) => {
      // 页面级快捷键：消费者按 Ctrl+P 想打印，开发者按 F12 想调试
      try {
        const wc = tab.view.webContents
        if (wc.isDestroyed()) return
        if (action === 'devtools') togglePageDevTools(wc)
        else if (action === 'print') printActivePage(wc)
        else if (action === 'savePdf') void saveActivePageAsPdf(wc)
      } catch (e) {
        logLine(`[shortcut] 页面快捷键失败：${(e as Error)?.message ?? e}`)
      }
    },
    // 隐身标签用各自的内存分区：挂同一套策略，但规则不落盘
    (ses) => {
      attachPermissionHandlers(ses, true)
      downloads.attachPrivateSession(ses)
      attachAdblock(ses)
    },
    (action, repeat) => {
      if (!pendingConfirms.size || !win?.isFocused() || isAiPaused()) return false
      // Page key events may also originate from the AI keyboard tool.
      if (repeat || foregroundInput.active || pendingConfirms.size !== 1) return true
      const [id, request] = [...pendingConfirms][0]
      if (action !== 'allowRoundRead' || request.allowRoundRead) {
        win.webContents.send('browser:shortcut', action, id)
      }
      return true
    }
  )
  attachPermissionHandlers(session.defaultSession)
  attachAdblock(session.defaultSession)
  attachPermissionHandlers(session.fromPartition('persist:cobrowse'))
  attachAdblock(session.fromPartition('persist:cobrowse'))
  restoringBrowserSession = true
  const savedBrowser = browserSession.read()
  if (savedBrowser?.tabs.length) {
    const restored = savedBrowser.tabs.map(t => tabs!.createTab(t.url, { background: true }))
    tabs.setActive(restored[Math.min(savedBrowser.activeIndex, restored.length - 1)].id)
  } else tabs.createTab()
  restoringBrowserSession = false
  browserSession.update(tabs.list(), tabs.activeId)
  win.on('close', () => { browserSession.update(tabs?.list() ?? [], tabs?.activeId ?? null); browserSession.flushNow(); browserData.flushNow() })
  tabs.setShortcuts(activeShortcuts(loadSettings().shortcuts, loadSettings().emergencyStopKeys, process.platform))
  // FB-001: route CLI-opened pages to Duplex.
  // (a) a URL passed on the command line (Duplex launched as the browser)
  const startupUrl = extractHttpUrl(process.argv)
  if (startupUrl) tabs.createTab(startupUrl)
  // (b) candidate-browser registration (packaged builds only, HKCU, never the
  // default). Deferred so the first paint is never blocked by registry calls.
  setTimeout(() => {
    try {
      registerAsCandidateBrowser()
    } catch {
      /* best effort */
    }
  }, 3000)
  // (c) the BROWSER shim used when Duplex spawns CLIs / commands
  const shim = ensureOpenShim()
  logLine(`[browser] candidate registration + open shim ready (${shim})`)

  mirror.onEvent = (ev) => {
    try {
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
      win.webContents.send('mirror:event', ev)
    } catch {
      /* window is going away */
    }
  }

  applyWindowBackground()
}

/** Toggle annotation mode for the active tab (shared by IPC and the tools menu). */
function toggleAnnotationMode(): { ok: boolean; active: boolean } {
  const tab = tabs?.getActive()
  if (!tab) return { ok: false, active: false }
  const next = !(annotationTabState.get(tab.id) ?? false)
  annotationTabState.set(tab.id, next)
  overlaySend(tab, { kind: 'annotationMode', active: next, lang: currentLang() })
  return { ok: true, active: next }
}

/** Persist + apply a theme setting (shared by IPC and the tools menu). */
function applyThemeSetting(theme: ThemeSetting): { ok: boolean; error?: string } {
  const saved = saveTheme(theme)
  if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
  nativeTheme.themeSource = theme
  applyWindowBackground()
  logLine(`[theme] set to ${theme}`)
  return { ok: true }
}

/** Validate + persist a search engine (shared by IPC and the engine menu). */
function applySearchEngine(engine: string): { ok: boolean; error?: string } {
  if (typeof engine !== 'string' || !(engine in SEARCH_ENGINES)) {
    return { ok: false, error: mt('app.unknownEngine') }
  }
  const saved = saveSearchEngine(engine as SearchEngine)
  if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
  return { ok: true }
}

/**
 * Imported OAuth credentials must not be sent to unlisted hosts unless the
 * gateway was explicitly trusted (same gate as the runtime auth-import check).
 */
function providerTrustError(
  authType: string,
  authSource: string | undefined,
  baseUrl: string,
  allowCustomHost: boolean | undefined
): string | null {
  if (authType !== 'import') return null
  if (allowCustomHost === true) return null
  if (isTrustedImportedHost(baseUrl, authSource)) return null
  return '该地址不在官方白名单；如确认信任此网关请勾选「我信任此网关」，或改用官方地址'
}

/** Push a browser shortcut action to the renderer (native menu entry points). */
function sendBrowserShortcut(action: string): void {
  try {
    win?.webContents.send('browser:shortcut', action)
  } catch {
    /* window is going away */
  }
}

function prepareHumanNavigation(tab: Tab): void {
  const interrupted = abortOperation({ tabId: tab.id, writesOnly: true })
  if (!interrupted && !collaboration.hasTask(tab.id)) return
  collaboration.humanActivity(tab.id, 'navigate')
}

/** Native popup via Menu.popup — rendered by the OS, never blanks the page view. */
function popupAppMenu(template: MenuItemConstructorOptions[], x: number, y: number): void {
  if (!win || win.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return
  try {
    const menu = Menu.buildFromTemplate(template)
    menu.popup({ window: win, x: Math.round(x), y: Math.round(y) })
  } catch (e) {
    logLine(`[menu] popup failed: ${(e as Error)?.message ?? String(e)}`)
  }
}

/** Single-line menu label, truncated with an ellipsis when too long. */
function truncateMenuLabel(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

/** WebContents of the active page tab, or null when there is none/already gone. */
function activePageWebContents(): WebContents | null {
  try {
    const tab = tabs?.getActive()
    if (!tab || tab.settings) return null
    const wc = tab.view.webContents
    return wc.isDestroyed() ? null : wc
  } catch {
    return null
  }
}

/** Copy `[title](url)` of the given page to the clipboard and notify the renderer. */
function copyPageAsMarkdown(wc: WebContents | null | undefined): void {
  if (!wc || wc.isDestroyed()) return
  try {
    const url = wc.getURL()
    if (!url || url === 'about:blank') return
    const title = wc.getTitle() || url
    clipboard.writeText(`[${title}](${url})`)
    sendBrowserShortcut('menu:copied-markdown')
  } catch (e) {
    logLine(`[menu] copy markdown failed: ${(e as Error)?.message ?? String(e)}`)
  }
}

/** Add every http(s) tab to a freshly named bookmark folder. */
function bookmarkAllTabs(): void {
  if (!tabs) return
  const items = tabs.list().filter((t) => /^https?:\/\//i.test(t.url))
  if (items.length === 0) return
  const pad = (n: number): string => String(n).padStart(2, '0')
  const now = new Date()
  const folder = `标签组 ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
  browserData.addFolder(folder) // already existing (same minute) is fine
  for (const item of items) {
    browserData.addBookmark({
      url: item.url,
      title: item.title || item.url,
      favicon: item.favicon,
      folder
    })
  }
  emitBrowserData()
  sendBrowserShortcut(`menu:bookmarked-all:${items.length}`)
}

/**
 * Native menu for a right-click on page content. Sections are built from the
 * click context (link / image / selection / editable) and share a common tail.
 */
/**
 * 划词即问：把网页里选中的文字交给 AI 面板（展开侧栏并预填到输入框）。
 *
 * 走原生右键菜单而不是往每个页面注入浮动按钮——选区文本主进程本来就有
 * （`context-menu` 的 `selectionText`），少一层"注入到所有网页"的风险。
 */
function askAiAboutSelection(text: string, tab: Tab): void {
  const trimmed = text.trim().slice(0, 4000)
  if (!trimmed) return
  let url = ''
  let title = ''
  try {
    url = tab.view.webContents.getURL()
    title = tab.view.webContents.getTitle()
  } catch {
    /* page already gone: the selection is still worth sending */
  }
  try {
    win?.webContents.send('agent:selection', { text: trimmed, url, title })
  } catch {
    /* window is going away */
  }
}

/**
 * 自动更新：用户停在下载当天的版本，等于修好的问题永远推不出去。
 *
 * 三道保护，缺一不可：
 *  1. 只有**打包后且真的带了 feed**（`app-update.yml` 存在）才允许联网检查，
 *     开发态与未配置发布源的构建一律 disabled；
 *  2. `electron-updater` 用 try/catch 动态加载，缺包不能让浏览器起不来；
 *  3. 状态是拉取式的，UI 自己轮询，主进程不推事件。
 */
const requireFromMain = createRequire(import.meta.url)
/** 多 agent 共用一个标签时的仲裁器（导航屏障 / 抢占失败 / 同目标互斥）。 */
const multiAgentArbiter = new MultiAgentArbiter()
/** 最近一次「由谁发起」的导航：用来区分我们自己的跳转与页面意外跳转。 */
const pendingNavigation = new Map<number, { actorId: string; at: number }>()
const documentGeneration = new WeakMap<WebContents, number>()
/** 每个页面最后一次已知 URL（判断“跳转是否被预期”时用）。 */
const lastUrlByContents = new Map<number, string>()
/** 多 agent 仲裁实验用的本地探针页（tools/probe-server.mjs）。 */
const PROBE_URL = 'http://127.0.0.1:8799/'

function updateFeedConfigured(): boolean {
  // `DUPLEX_UPDATE_FEED=0/1` 只用于已打包构建的 staging 开关：
  // 未打包时一律 false，让"开发态绝不联网检查更新"是代码保证而不是上游实现细节。
  if (!app.isPackaged) return false
  if (process.env['DUPLEX_UPDATE_FEED'] === '0') return false
  if (process.env['DUPLEX_UPDATE_FEED'] === '1') return true
  try {
    return fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))
  } catch {
    return false
  }
}

function loadAutoUpdater(): UpdaterLike | null {
  try {
    const mod = requireFromMain('electron-updater') as { autoUpdater?: UpdaterLike }
    return mod?.autoUpdater ?? null
  } catch (error) {
    logLine(`[updater] electron-updater 不可用：${(error as Error)?.message ?? error}`)
    return null
  }
}

let appUpdater: AppUpdater | null = null

/** 把 Electron 的 webContents 适配成可测试的打印接口。 */
function printable(wc: WebContents): PrintableContents {
  return {
    print: (options, callback) =>
      wc.print(options as unknown as Electron.WebContentsPrintOptions, callback),
    printToPDF: (options) => wc.printToPDF(options as unknown as Electron.PrintToPDFOptions)
  }
}

/** 打印当前页面（弹系统对话框，silent 默认 false）。 */
function printActivePage(wc: WebContents | null): void {
  if (!wc || wc.isDestroyed()) return
  void printPage(printable(wc)).then((result) => {
    if (!result.ok) logLine(`[print] ${result.error ?? 'unknown'}`)
  })
}

function isInspectablePage(page: WebContents | null): page is WebContents {
  if (!page || page.isDestroyed()) return false
  const url = page.getURL()
  return Boolean(url && url !== 'about:blank')
}

function reportDevToolsError(error: unknown): void {
  logLine(`[devtools] ${error instanceof Error ? error.message : String(error)}`)
  sendBrowserShortcut('menu:devtools-failed')
}

function changeDevToolsDock(side: DevToolsDock): void {
  const saved = saveDevToolsDock(side)
  if (!saved.ok) throw new Error(saved.error ?? 'Failed to save DevTools dock position')
  tabs?.devTools.setDock(side)
}

function togglePageDevTools(page: WebContents | null): boolean {
  if (!tabs || !isInspectablePage(page)) {
    sendBrowserShortcut('menu:devtools-no-page')
    return false
  }
  try {
    if (!tabs.devTools.isFor(page)) sendBrowserShortcut('menu:show-page')
    tabs.devTools.setDock(loadSettings().devToolsDock)
    tabs.devTools.toggle(page)
    return true
  } catch (error) {
    reportDevToolsError(error)
    return false
  }
}

function toggleBrowserFullscreen(): void {
  if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen())
}

async function savePageScreenshot(page: WebContents | null): Promise<void> {
  if (!win || !page || page.isDestroyed()) return
  try {
    const image = await page.capturePage()
    if (image.isEmpty()) throw new Error('empty capture')
    if (!win || win.isDestroyed()) return
    const fileName = suggestedPdfName(page.getTitle()).replace(/\.pdf$/i, '.png')
    const picked = await dialog.showSaveDialog(win, {
      title: mt('menu.screenshot'),
      defaultPath: path.join(app.getPath('downloads'), fileName),
      filters: [{ name: 'PNG', extensions: ['png'] }]
    })
    if (!picked.canceled && picked.filePath) await fs.promises.writeFile(picked.filePath, image.toPNG())
  } catch (error) {
    logLine(`[screenshot] ${(error as Error).message}`)
    sendBrowserShortcut('menu:screenshot-failed')
  }
}

/** 另存为 PDF：文件名与清洗交给 printing.ts（它用本地时间，不会因为 UTC 差一天）。 */
async function saveActivePageAsPdf(wc: WebContents | null): Promise<void> {
  if (!wc || !win || wc.isDestroyed()) return
  try {
    const picked = await dialog.showSaveDialog(win, {
      title: mt('menu.savePdf'),
      defaultPath: path.join(app.getPath('downloads'), suggestedPdfName(wc.getTitle())),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (picked.canceled || !picked.filePath) return
    const result = await savePageAsPdf(printable(wc))
    if (!result.ok || !result.data) {
      logLine(`[print] 另存 PDF 失败：${result.error ?? 'unknown'}`)
      sendBrowserShortcut('menu:pdf-failed')
      return
    }
    fs.writeFileSync(picked.filePath, result.data)
    shell.showItemInFolder(picked.filePath)
    timeline?.record({ kind: 'takeover', detail: `导出 PDF：${path.basename(picked.filePath)}` })
  } catch (e) {
    logLine(`[print] 另存 PDF 失败：${(e as Error)?.message ?? e}`)
    sendBrowserShortcut('menu:pdf-failed')
  }
}

function showPageContextMenu(tab: Tab, info: PageContextMenuInfo): void {
  const template: MenuItemConstructorOptions[] = []
  // 拼写建议必须排在最前：用户在输入框里右键时，第一诉求就是改正拼错的词。
  if (info.misspelledWord) {
    const word = info.misspelledWord
    const wc0 = tab.view.webContents
    for (const suggestion of info.dictionarySuggestions) {
      template.push({
        label: suggestion,
        click: () => {
          try {
            wc0.replaceMisspelling(suggestion)
          } catch {
            /* 页面已销毁 */
          }
        }
      })
    }
    if (info.dictionarySuggestions.length === 0) {
      template.push({ label: word, enabled: false })
    }
    template.push(
      {
        label: mt('menu.spellAddToDictionary'),
        click: () => {
          try {
            wc0.session.addWordToSpellCheckerDictionary(word)
          } catch {
            /* 词库不可用 */
          }
        }
      },
      { type: 'separator' }
    )
  }
  const copyText = (text: string, action: string): void => {
    try {
      clipboard.writeText(text)
      sendBrowserShortcut(action)
    } catch (e) {
      logLine(`[menu] clipboard write failed: ${(e as Error)?.message ?? String(e)}`)
    }
  }
  if (info.linkURL) {
    template.push(
      { label: mt('menu.openLinkNewTab'), click: () => tabs?.createTab(info.linkURL) },
      { label: mt('menu.copyLink'), click: () => copyText(info.linkURL, 'menu:copied-link') },
      { type: 'separator' }
    )
  }
  if (info.mediaType === 'image' && info.srcURL) {
    const srcURL = info.srcURL
    template.push(
      { label: mt('menu.openImageNewTab'), click: () => tabs?.createTab(srcURL) },
      { label: mt('menu.copyImage'), click: () => copyText(srcURL, 'menu:copied-image') },
      {
        label: mt('menu.saveImageAs'),
        click: () => {
          try {
            const wc = tab.view.webContents
            if (!wc.isDestroyed()) wc.downloadURL(srcURL)
          } catch {
            /* page already gone */
          }
        }
      },
      { type: 'separator' }
    )
  }
  if (info.selectionText) {
    const selectionText = info.selectionText
    // 划词即问：选中文字后直接问 AI，是最高频的入口之一
    template.push({
      label: mt('menu.askSelection'),
      click: () => askAiAboutSelection(selectionText, tab)
    })
    const engine = loadSettings().searchEngine
    const engineName = SEARCH_ENGINES[engine]?.name ?? SEARCH_ENGINES.baidu.name
    template.push(
      { label: mt('menu.copy'), role: 'copy' },
      {
        label: mt('menu.searchWith', { engine: engineName, text: truncateMenuLabel(selectionText, 30) }),
        click: () => tabs?.createTab(searchUrl(selectionText, engine))
      },
      { type: 'separator' }
    )
  }
  if (info.isEditable) {
    template.push(
      { label: mt('menu.cut'), role: 'cut', enabled: info.editFlags.canCut },
      { label: mt('menu.copy'), role: 'copy', enabled: info.editFlags.canCopy },
      { label: mt('menu.paste'), role: 'paste', enabled: info.editFlags.canPaste },
      { label: mt('menu.selectAll'), role: 'selectAll', enabled: info.editFlags.canSelectAll },
      { type: 'separator' }
    )
  }
  // common tail: navigation of the page the menu belongs to (the active one,
  // since only visible views can receive a right-click)
  const targetTab = tabs?.getActive() ?? tab
  const wcAtClick = (): WebContents | null => {
    try {
      const wc = targetTab.view.webContents
      return wc.isDestroyed() ? null : wc
    } catch {
      return null
    }
  }
  let canGoBack = false
  let canGoForward = false
  let pageUrl = ''
  try {
    const wc = wcAtClick()
    if (wc) {
      canGoBack = wc.navigationHistory.canGoBack()
      canGoForward = wc.navigationHistory.canGoForward()
      pageUrl = wc.getURL()
    }
  } catch {
    /* page already gone */
  }
  template.push(
    {
      label: mt('menu.back'),
      enabled: canGoBack,
      click: () => {
        const wc = wcAtClick()
        if (!wc) return
        const nav = wc.navigationHistory
        if (nav.canGoBack()) nav.goBack()
      }
    },
    {
      label: mt('menu.forward'),
      enabled: canGoForward,
      click: () => {
        const wc = wcAtClick()
        if (!wc) return
        const nav = wc.navigationHistory
        if (nav.canGoForward()) nav.goForward()
      }
    },
    {
      label: mt('menu.reload'),
      enabled: pageUrl !== '',
      click: () => {
        const wc = wcAtClick()
        if (wc) wc.reload()
      }
    },
    { type: 'separator' },
    { label: mt('menu.copyPageUrl'), enabled: pageUrl !== '', click: () => copyText(pageUrl, 'menu:copied-url') },
    { label: mt('menu.copyPageMarkdown'), enabled: pageUrl !== '', click: () => copyPageAsMarkdown(wcAtClick()) },
    { type: 'separator' },
    // 消费级浏览器基本功：打印 / 另存 PDF / 页面开发者工具
    {
      label: mt('menu.print'),
      enabled: pageUrl !== '',
      // 打印走 printing.ts（有单测覆盖取消/失败/默认参数）
      click: () => printActivePage(wcAtClick())
    },
    { label: mt('menu.savePdf'), enabled: pageUrl !== '', click: () => void saveActivePageAsPdf(wcAtClick()) },
    {
      label: mt('menu.inspect'),
      enabled: pageUrl !== '',
      click: () => {
        const wc = wcAtClick()
        if (!wc) return
        try {
          if (tabs) {
            tabs.devTools.setDock(loadSettings().devToolsDock)
            tabs.devTools.open(wc)
          }
          wc.inspectElement(info.px, info.py)
        } catch (e) {
          reportDevToolsError(e)
        }
      }
    }
  )
  popupAppMenu(template, info.x, info.y)
}

function setupIpc(): void {
  // 渲染层的权限提示条挂载完成后调用一次；在此之前主进程一律不弹窗（fail-closed）
  ipcMain.handle('permission:ui-ready', () => {
    permissionUiReady = true
    return { ok: true }
  })
  ipcMain.handle('permission:respond', (_e, payload: { id?: number; answer?: string }) => {
    const finish = pendingPermissionPrompts.get(Number(payload?.id))
    if (!finish) return { ok: false }
    const raw = payload?.answer
    finish(raw === 'allow' || raw === 'allow-session' ? raw : 'deny')
    return { ok: true }
  })
  ipcMain.handle('approval:get', () => ({ mode: loadSettings().approvalMode }))
  ipcMain.handle('approval:set', (_e, mode: unknown) => {
    if (!isApprovalMode(mode)) return { ok: false, error: 'invalid approval mode' }
    const result = saveApprovalMode(mode)
    if (result.ok) {
      const labels = { strict: '严格', critical: '仅关键操作', auto: '全自动' } as const
      logLine(`[approval] 审批模式切换为 ${labels[mode]}`)
      timeline?.record({ kind: 'takeover', detail: `审批模式：${labels[mode]}` })
      try {
        win?.webContents.send('approval:changed', mode)
      } catch {
        /* window is going away */
      }
    }
    return { ...result, mode }
  })
  ipcMain.handle('site-permissions:get', () => ({
    global: permissions?.globalDecisions() ?? {},
    origins: (permissions?.list() ?? []).map((rule) => ({
      origin: rule.origin,
      decisions: rule.decisions,
      source: rule.source,
      updatedAt: rule.updatedAt
    }))
  }))
  ipcMain.handle('site-permissions:clear', () => {
    permissions?.clearAll()
    return { ok: true }
  })
  ipcMain.handle(
    'site-permissions:set',
    (_e, payload: { origin?: string; category?: string; decision?: string }) => {
      if (!permissions) return { ok: false, error: 'not-ready' }
      const decision = payload?.decision
      if (decision !== 'allow' && decision !== 'ask' && decision !== 'deny') {
        return { ok: false, error: 'bad-decision' }
      }
      const result = permissions.set(
        typeof payload?.origin === 'string' ? payload.origin : '',
        (typeof payload?.category === 'string' ? payload.category : '') as PermissionCategory,
        decision as Decision,
        'user'
      )
      return result
    }
  )
  ipcMain.handle(
    'site-permissions:remove',
    (_e, payload: { origin?: string; category?: string }) => {
      if (!permissions) return { ok: false, removed: 0 }
      const category = typeof payload?.category === 'string' ? payload.category : undefined
      return permissions.remove(
        typeof payload?.origin === 'string' ? payload.origin : '',
        category as PermissionCategory | undefined
      )
    }
  )
  // 模型能力探测：把"这个本地模型到底能不能调工具"从猜谜变成可见事实
  ipcMain.handle(
    'provider:capabilities',
    async (_e, payload: { baseUrl?: string; model?: string }) => {
      const baseUrl = typeof payload?.baseUrl === 'string' ? payload.baseUrl : ''
      const model = typeof payload?.model === 'string' ? payload.model : ''
      if (!baseUrl || !model || !isOllamaEndpoint(baseUrl)) return null
      return await probeOllamaModel(baseUrl, model)
    }
  )
  ipcMain.handle('ui:ready', () => {
    const state = {
      tabs: tabs?.list() ?? [],
      activeTabId: tabs?.activeId ?? null,
      mirror: mirror.snapshot(),
      devToolsToolbar: tabs?.devTools.toolbar ?? null
    }
    // The renderer registers its state listeners right after calling ready();
    // push the latched main-process state once its effects have run.
    setTimeout(() => {
      try {
        win?.webContents.send('emergency:state', { paused: isAiPaused() })
        win?.webContents.send(
          'annotation:state',
          tabs?.activeId != null ? (annotationTabState.get(tabs.activeId) ?? false) : false
        )
      } catch {
        /* window is going away */
      }
    }, 400)
    return state
  })

  ipcMain.handle('devtools:toolbar-action', (event, id: number, action: DevToolsDock | 'close') => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        !tabs || tabs.devTools.toolbar?.id !== id) return
    try {
      if (action === 'close') tabs.devTools.close()
      else if (action === 'right' || action === 'bottom') changeDevToolsDock(action)
    } catch (error) {
      reportDevToolsError(error)
    }
  })
  ipcMain.on('devtools:resize', (event, id: number, dock: DevToolsDock, position: number) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return
    tabs?.devTools.resize(id, dock, position)
  })

  ipcMain.handle('browser:data', () => browserData.snapshot())
  let browserMenu: {
    window: BrowserWindow
    tabId: number | null
    tools?: BrowserWindow
    hoverClose?: NodeJS.Timeout
  } | null = null
  const closeFavorites = (restoreFocus = false): void => {
    const popup = favorites?.window
    if (popup && !popup.isDestroyed()) popup.close()
    if (restoreFocus && win && !win.isDestroyed()) win.focus()
  }
  ipcMain.on('favorites:open', (event, anchor: { right: number; bottom: number }) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        !Number.isFinite(anchor?.right) || !Number.isFinite(anchor?.bottom)) return
    if (favorites && !favorites.window.isDestroyed()) {
      closeFavorites()
      return
    }
    if (browserMenu) closeBrowserMenu(browserMenu)
    const popup = createToolbarPopup(win, anchor, 'favorites', { width: 390, height: 470 })
    favorites = { window: popup, tabId: tabs?.activeId ?? null }
    popup.once('closed', () => {
      if (favorites?.window === popup) favorites = null
    })
  })
  ipcMain.handle('favorites:state', (event) => {
    if (!favorites || event.sender !== favorites.window.webContents) return null
    const { bookmarks, bookmarkFolders } = browserData.snapshot()
    const current = favorites.tabId == null ? undefined : tabs?.getTab(favorites.tabId)
    const url = current?.view.webContents.getURL() ?? ''
    return { bookmarks, bookmarkFolders, currentUrl: /^https?:\/\//i.test(url) ? url : null }
  })
  ipcMain.handle('favorites:action', (event, action: string, url?: string) => {
    if (!favorites || event.sender !== favorites.window.webContents || !tabs) return { ok: false }
    const current = favorites.tabId == null ? undefined : tabs.getTab(favorites.tabId)
    switch (action) {
      case 'close':
        closeFavorites(true)
        return { ok: true }
      case 'manage':
        closeFavorites(true)
        sendBrowserShortcut('menu:library-bookmarks')
        return { ok: true }
      case 'save': {
        const wc = current?.view.webContents
        if (!wc || wc.isDestroyed() || wc.getURL() !== url || !/^https?:\/\//i.test(url)) return { ok: false }
        if (browserData.snapshot().bookmarks.some(bookmark => bookmark.url === url)) return { ok: true }
        const result = browserData.addBookmark({ url, title: wc.getTitle(), favicon: current?.favicon })
        if (result.ok) emitBrowserData()
        return result
      }
      case 'open':
        if (!url || !/^https?:\/\//i.test(url) ||
            !browserData.snapshot().bookmarks.some(bookmark => bookmark.url === url) ||
            (!current && favorites.tabId != null)) return { ok: false }
        sendBrowserShortcut('menu:show-page')
        if (current && !current.settings) {
          prepareHumanNavigation(current)
          tabs.setActive(current.id)
          void navigateAsHuman(current.view.webContents, url).catch(() => undefined)
        } else tabs.createTab(url)
        closeFavorites()
        return { ok: true }
      default:
        return { ok: false }
    }
  })
  ipcMain.handle('browser:bookmark-toggle', (_e, record: { url: string; title: string; favicon?: string }) => {
    const bookmarked = browserData.toggleBookmark(record)
    emitBrowserData()
    return { bookmarked }
  })
  ipcMain.handle(
    'browser:bookmark-add',
    (_e, record: { url: string; title: string; favicon?: string; folder?: string }) => {
      const result = browserData.addBookmark(record)
      if (result.ok) emitBrowserData()
      return result
    }
  )
  ipcMain.handle(
    'browser:bookmark-update',
    (_e, url: string, patch: { title?: string; url?: string; folder?: string }) => {
      const result = browserData.updateBookmark(url, patch)
      if (result.ok) emitBrowserData()
      return result
    }
  )
  ipcMain.handle('browser:bookmark-remove', (_e, url: string) => {
    browserData.removeBookmark(url)
    emitBrowserData()
    return { ok: true }
  })
  ipcMain.handle('browser:bookmark-folder-add', (_e, name: string) => {
    const result = browserData.addFolder(name)
    if (result.ok) emitBrowserData()
    return result
  })
  ipcMain.handle('browser:bookmark-folder-remove', (_e, name: string) => {
    browserData.removeFolder(name)
    emitBrowserData()
    return { ok: true }
  })
  ipcMain.handle('browser:bookmark-folder-rename', (_e, oldName: string, newName: string) => {
    const result = browserData.renameFolder(oldName, newName)
    if (result.ok) emitBrowserData()
    return result
  })
  ipcMain.handle('browser:bookmark-import', async () => {
    const picked = await dialog.showOpenDialog(win!, {
      title: mt('menu.importBookmarksTitle'),
      filters: [{ name: mt('menu.importBookmarksFilter'), extensions: ['html', 'htm'] }],
      properties: ['openFile']
    })
    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: true, added: 0, skipped: 0, canceled: true }
    }
    try {
      const file = picked.filePaths[0]!
      if (fs.statSync(file).size > 30 * 1024 * 1024) {
        return { ok: false, error: mt('app.bookmarkHtmlTooBig') }
      }
      const records = parseNetscapeBookmarks(fs.readFileSync(file, 'utf8'))
      if (records.length === 0) {
        return { ok: false, error: mt('app.noBookmarksInHtml') }
      }
      const result = browserData.importBookmarks(records)
      emitBrowserData()
      return { ok: true, added: result.added, skipped: result.skipped }
    } catch (e) {
      return { ok: false, error: (e as Error)?.message ?? String(e) }
    }
  })
  ipcMain.handle('browser:bookmark-import-local', () => {
    try {
      const local = process.env.LOCALAPPDATA
      if (!local) return { ok: false, error: mt('app.noLocalAppData') }
      const scan = scanLocalBrowserBookmarks(local)
      if (scan.records.length === 0) {
        return { ok: false, error: mt('app.noLocalBookmarks') }
      }
      const result = browserData.importBookmarks(scan.records)
      emitBrowserData()
      return {
        ok: true,
        added: result.added,
        skipped: result.skipped,
        sources: scan.sources
      }
    } catch (e) {
      return { ok: false, error: (e as Error)?.message ?? String(e) }
    }
  })
  ipcMain.handle('browser:history-remove', (_e, url: string, visitedAt: number) => {
    browserData.removeHistory(url, visitedAt)
    emitBrowserData()
    return { ok: true }
  })
  ipcMain.handle('browser:history-clear', () => { browserData.clearHistory(); emitBrowserData(); return { ok: true } })
  ipcMain.handle('downloads:list', () => downloads.list())
  ipcMain.handle('downloads:cancel', (_e, id: string) => ({ ok: downloads.cancel(id) }))
  // 原生续传：Chromium 按 Range 续传，服务端不支持时 canResume() 为 false
  ipcMain.handle('downloads:resume', (_e, id: string) => downloads.resume(id))
  ipcMain.handle('downloads:can-resume', (_e, id: string) => downloads.canResume(id))
  // ── 浏览器设置（用户侧调节面）────────────────────────────────────────────
  ipcMain.handle('settings:adblock-status', () => ({
    enabled: adblockEnabled,
    domains: adblock.size.domains,
    regex: adblock.size.blockRegex,
    cosmetic: adblock.size.cosmetic,
    source: adblockRuleSource,
    accepted: adblockStats.accepted,
    skipped: adblockStats.skipped
  }))
  ipcMain.handle('settings:adblock-set', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return { ok: false, error: 'bad-request' }
    const result = applyAdblockEnabled(enabled)
    return result.ok
      ? { ok: true, enabled: adblockEnabled, domains: adblock.size.domains }
      : { ok: false, error: result.error }
  })
  ipcMain.handle('settings:adblock-refresh', async () => {
    await refreshAdblockRules(true)
    return {
      ok: true,
      enabled: adblockEnabled,
      domains: adblock.size.domains,
      regex: adblock.size.blockRegex,
      cosmetic: adblock.size.cosmetic
    }
  })
  ipcMain.handle('settings:restore-pre-ai', () => {
    const result = restorePreAiSettings()
    return result
  })
  // AI 访问授权：让用户看得见、撤得掉（只有能授权没有能撤销是不对称的）
  // ── 关于与更新 ───────────────────────────────────────────────────────────
  ipcMain.handle('app:version', () => ({ version: app.getVersion(), packaged: app.isPackaged }))
  ipcMain.handle('app:update-status', () => appUpdater?.status() ?? { state: 'disabled' })
  ipcMain.handle('app:update-check', async () => (appUpdater ? await appUpdater.check() : { state: 'disabled' }))
  ipcMain.handle('app:update-download', async () => (appUpdater ? await appUpdater.download() : { state: 'disabled' }))
  ipcMain.handle('app:update-install', () => ({ ok: appUpdater?.install() ?? false }))
  ipcMain.handle('assets:list', () => ({ assets: assetStore?.list() ?? [] }))
  ipcMain.handle('assets:import', (_event, paths: unknown) => {
    if (!assetStore) return { ok: false, error: '资产库未就绪', imported: [], assets: [] }
    const list = Array.isArray(paths) ? paths.filter((item): item is string => typeof item === 'string') : []
    const imported: string[] = []
    const errors: string[] = []
    for (const candidate of list.slice(0, 50)) {
      try {
        if (!fs.statSync(candidate).isFile()) continue
        imported.push(assetStore.importFile(candidate).id)
      } catch (error) {
        errors.push(`${path.basename(candidate)}：${(error as Error).message}`)
      }
    }
    return { ok: imported.length > 0, imported, errors, assets: assetStore.list() }
  })
  ipcMain.handle('assets:import-dialog', async () => {
    if (!assetStore) return { ok: false, error: '资产库未就绪', imported: [], assets: [] }
    const picked = await dialog.showOpenDialog(win!, {
      title: '导入资产',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '图片与文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'pdf', 'txt', 'md', 'json'] },
        { name: '全部文件', extensions: ['*'] }
      ]
    })
    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: false, canceled: true, imported: [], assets: assetStore.list() }
    }
    const imported: string[] = []
    const errors: string[] = []
    for (const candidate of picked.filePaths.slice(0, 50)) {
      try {
        imported.push(assetStore.importFile(candidate).id)
      } catch (error) {
        errors.push(`${path.basename(candidate)}：${(error as Error).message}`)
      }
    }
    return { ok: imported.length > 0, imported, errors, assets: assetStore.list() }
  })
  ipcMain.handle('assets:paste', async () => {
    if (!assetStore) return { ok: false, error: '资产库未就绪', imported: [], assets: [] }
    try {
      // Electron 44 的 clipboard 是新的异步 ClipboardItem API，没有 readImage
      const items = await clipboard.read()
      for (const item of items) {
        const type = item.types.find((entry) => entry.startsWith('image/'))
        if (!type) continue
        const payload = await item.getType(type)
        if (!(payload instanceof Blob)) continue
        const buffer = Buffer.from(await payload.arrayBuffer())
        const ext = type === 'image/jpeg' ? '.jpg' : type === 'image/gif' ? '.gif' : '.png'
        const entry = assetStore.importBuffer(buffer, {
          name: `clipboard-${Date.now().toString(36)}${ext}`,
          mime: type,
          source: 'clipboard'
        })
        return { ok: true, imported: [entry.id], assets: assetStore.list() }
      }
      return { ok: false, error: '剪贴板里没有图片', imported: [], assets: assetStore.list() }
    } catch (error) {
      return { ok: false, error: (error as Error).message, imported: [], assets: assetStore.list() }
    }
  })
  ipcMain.handle('shell:show-item', (_event, target: unknown) => {
    if (typeof target !== 'string' || !target.trim()) return { ok: false }
    shell.showItemInFolder(target)
    return { ok: true }
  })
  ipcMain.handle('clipboard:write', (_event, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text)
    return { ok: true }
  })
  // 设计专用 IPC 保留兼容（资产托盘仍会调用），但实际逻辑已经收进设计插件的命令；
  // 插件被禁用时返回明确错误，不会因为"handler 未注册"变成 rejected promise。
  ipcMain.handle('design:state-get', async () => {
    const reply = await featureHost?.invokeCommand('design.state')
    if (!reply || !reply.ok) return { ok: false, error: reply?.error ?? '设计插件未启用' }
    return reply.result
  })
  ipcMain.handle('design:insert-image', async (_event, payload: { assetId?: unknown }) => {
    const assetId = typeof payload?.assetId === 'string' ? payload.assetId.trim() : ''
    if (!assetId) return { ok: false, error: '缺少资产 id' }
    const reply = await featureHost?.invokeCommand('design.insert-image', { assetId })
    if (!reply || !reply.ok) return { ok: false, error: reply?.error ?? '设计插件未启用' }
    return reply.result
  })
  // ── 通用功能插件 ───────────────────────────────────────────────────────
  ipcMain.handle('features:list', () => featuresPayload())
  ipcMain.handle('features:status', () => ({ statuses: featureHost?.statuses() ?? [] }))
  ipcMain.handle('features:set-enabled', async (_event, payload: { id?: unknown; enabled?: unknown }) => {
    if (!featureHost) return { ok: false, error: '功能宿主未启动', features: [] }
    const id = typeof payload?.id === 'string' ? payload.id.trim() : ''
    if (!id) return { ok: false, error: '缺少功能 id', features: featureHost.list() }
    return await featureHost.setEnabled(id, payload?.enabled === true)
  })
  ipcMain.handle('features:install-folder', async () => {
    if (!featureHost) return { ok: false, error: '功能宿主未启动', features: [] }
    const options: Electron.OpenDialogOptions = {
      title: mt('settings.featureInstall'),
      properties: ['openDirectory']
    }
    const parent = win && !win.isDestroyed() ? win : undefined
    const picked = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, canceled: true, features: featureHost.list() }
    }
    return await featureHost.installFolder(picked.filePaths[0])
  })
  ipcMain.handle(
    'features:invoke',
    async (_event, payload: { command?: unknown; args?: unknown; featureId?: unknown }) => {
      if (!featureHost) return { ok: false, error: '功能宿主未启动' }
      const command = typeof payload?.command === 'string' ? payload.command : ''
      const featureId =
        typeof payload?.featureId === 'string' && payload.featureId.trim()
          ? payload.featureId.trim()
          : undefined
      const args =
        payload?.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
          ? (payload.args as Record<string, unknown>)
          : {}
      const reply = await featureHost.invokeCommand(command, args, featureId)
      if (!reply.ok) return { ok: false, error: reply.error }
      // 插件命令约定返回 { ok, error? }：把内层失败提升成 IPC 失败，
      // 渲染层只需要看一个 ok，不会把"导出取消/画布打不开"当成功。
      const result = reply.result
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        const error = (result as { error?: unknown }).error
        return {
          ok: false,
          error: typeof error === 'string' ? error : '命令执行失败',
          result
        }
      }
      return { ok: true, result }
    }
  )
  ipcMain.handle('settings:consents', () => ({ consents: siteConsent?.list() ?? [] }))
  ipcMain.handle('settings:consent-revoke', (_e, actor: unknown, origin: unknown) => {
    if (typeof actor !== 'string' || typeof origin !== 'string' || !siteConsent) {
      return { ok: false, removed: false }
    }
    const result = siteConsent.revoke(actor, origin)
    if (result.removed) logLine(`[consent] 用户撤销了 ${actor} 对 ${origin} 的授权`)
    return result
  })
  ipcMain.handle('settings:consent-trust', () => ({ trusted: siteConsent?.isTrustedSession() ?? false }))
  ipcMain.handle('settings:consent-trust-set', async (_event, enabled: unknown) => {
    if (!siteConsent) return { ok: false, trusted: false }
    if (enabled !== true) {
      const trusted = siteConsent.setTrustedSession(false)
      return { ok: true, trusted }
    }
    // 打开必须由用户在原生对话框里明确确认：默认按钮是"取消"，关闭对话框也算取消。
    const choice = await dialog.showMessageBox(win!, {
      type: 'warning',
      title: '本会话全部放行',
      message: '要让 AI 在本次运行里跳过站点访问确认吗？',
      detail:
        '这只会跳过"询问你"这一步，不会绕过访问策略里明令禁止的站点。\n\n' +
        '风险：AI 可能在你没看到的情况下访问敏感站点（邮箱、支付、政务、医疗等）。\n' +
        '关闭窗口或重启应用后自动失效，也可以随时在设置里关掉。',
      buttons: ['取消', '我确认，本会话全部放行'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (choice.response !== 1) return { ok: false, trusted: false, canceled: true }
    const trusted = siteConsent.setTrustedSession(true)
    logLine('[consent] 用户开启了本会话全部放行')
    timeline?.record({ kind: 'takeover', detail: '用户开启本会话全部放行（站点访问不再逐次确认）' })
    return { ok: true, trusted }
  })
  ipcMain.handle('downloads:clear', () => { downloads.clear(); return { ok: true } })
  ipcMain.handle('downloads:open', (_e, id: string) => downloads.open(id))
  ipcMain.handle('downloads:reveal', (_e, id: string) => downloads.reveal(id))
  ipcMain.handle('downloads:confirm-get', () => ({ enabled: loadSettings().confirmBeforeDownload }))
  ipcMain.handle('downloads:confirm-set', (_e, enabled: boolean) => {
    const saved = saveConfirmBeforeDownload(enabled === true)
    if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
    return { ok: true }
  })

  ipcMain.on('ui:bounds', (_e, bounds: ContentBounds) => {
    tabs?.updateBounds(bounds)
  })

  ipcMain.on('browser:chrome-overlay', (_e, id: string, open: boolean) => {
    tabs?.setChromeOverlay(id, open === true)
  })

  ipcMain.handle(
    'tabs:action',
    (_e, action: { type: string; url?: string; tabId?: number; value?: number }) => {
      if (!tabs) return { ok: false }
      const noTab = { ok: false, error: mt('app.noTabs') }
      try {
        const targetTab = (): Tab | null => action.tabId != null ? tabs!.getTab(action.tabId) : tabs!.getActive()
        const humanTab = targetTab()
        const section = (value?: string): SettingsSection | undefined => SETTINGS_SECTIONS.find(item => item === value?.toLowerCase())
        if (humanTab && ['navigate', 'search', 'back', 'forward', 'reload', 'closeTab'].includes(action.type)) {
          prepareHumanNavigation(humanTab)
        }
        switch (action.type) {
          case 'settings':
            tabs.openSettings(section(action.url))
            break
          case 'settingsSection': {
            const next = section(action.url)
            if (humanTab?.settings && next) tabs.selectSettingsSection(humanTab, next)
            break
          }
          case 'defaultBrowser':
            openDefaultAppsSettings()
            break
          case 'navigate':
          case 'search': {
            // 地址栏/搜索在零标签时也应有去路：先建一个标签页再执行
            const settingsLink = action.type === 'navigate' ? /^duplex:\/\/settings(?:\/([a-z]+))?\/?$/i.exec(action.url?.trim() ?? '') : null
            if (settingsLink) {
              tabs.openSettings(section(settingsLink[1]?.toLowerCase()))
              break
            }
            const tab = humanTab?.settings ? tabs.createTab() : action.tabId != null ? tabs.getTab(action.tabId) : (tabs.getActive() ?? tabs.createTab())
            if (!tab) return { ok: false, error: mt('app.tabClosed') }
            if (action.url) {
              let url: string
              if (action.type === 'search') {
                url = searchUrl(action.url, loadSettings().searchEngine)
              } else {
                const addr = resolveAddress(action.url)
                url =
                  addr.kind === 'url' ? addr.url : searchUrl(addr.query, loadSettings().searchEngine)
              }
              void navigateAsHuman(tab.view.webContents, url).catch(() => undefined)
            }
            break
          }
          case 'back': {
            const tab = targetTab()
            if (!tab) return noTab
            if (tab.settings) { tabs.stepSettings(tab, -1); break }
            const nav = tab.view.webContents.navigationHistory
            if (nav.canGoBack()) nav.goBack()
            break
          }
          case 'forward': {
            const tab = targetTab()
            if (!tab) return noTab
            if (tab.settings) { tabs.stepSettings(tab, 1); break }
            const nav = tab.view.webContents.navigationHistory
            if (nav.canGoForward()) nav.goForward()
            break
          }
          case 'reload': {
            const tab = targetTab()
            if (!tab) return noTab
            tab.view.webContents.reload()
            break
          }
          case 'newTab': {
            let url: string | undefined
            if (action.url) {
              const addr = resolveAddress(action.url)
              url =
                addr.kind === 'url' ? addr.url : searchUrl(addr.query, loadSettings().searchEngine)
            }
            tabs.createTab(url)
            break
          }
          case 'newTabIncognito':
            tabs.createTab(undefined, { incognito: true })
            break
          case 'closeTab':
            if (action.tabId != null) tabs.closeTab(action.tabId)
            break
          case 'switchTab':
            if (action.tabId != null) tabs.setActive(action.tabId)
            break
          case 'reopenClosed':
            tabs.reopenClosed()
            break
          case 'duplicateTab':
            if (action.tabId != null) tabs.duplicateTab(action.tabId)
            break
          case 'closeOthers':
            if (action.tabId != null) tabs.closeOthers(action.tabId)
            break
          case 'closeToRight':
            if (action.tabId != null) tabs.closeToRight(action.tabId)
            break
          case 'toggleMute': {
            if (action.tabId == null) return noTab
            if (!tabs.toggleMute(action.tabId)) return { ok: false, error: mt('app.tabMissing') }
            break
          }
          case 'find': {
            const tab = targetTab()
            if (!tab) return noTab
            if (action.url) tab.view.webContents.findInPage(action.url)
            else tab.view.webContents.stopFindInPage('clearSelection')
            break
          }
          case 'findNext':
          case 'findPrev': {
            const tab = targetTab()
            if (!tab) return noTab
            if (action.url) {
              tab.view.webContents.findInPage(action.url, {
                forward: action.type === 'findNext',
                findNext: true
              })
            }
            break
          }
          case 'stopLoad': {
            const tab = targetTab()
            if (!tab) return noTab
            tab.view.webContents.stop()
            break
          }
          case 'zoom': {
            const tab = targetTab()
            if (!tab) return noTab
            const wc = tab.view.webContents
            const delta =
              typeof action.value === 'number' && Number.isFinite(action.value) ? action.value : 0
            const next = delta === 0 ? 0 : Math.max(-5, Math.min(5, wc.getZoomLevel() + delta))
            wc.setZoomLevel(next)
            break
          }
          case 'annotationMode': {
            const tab = tabs.getActive()
            if (!tab) return noTab
            tab.view.webContents.send('overlay:cmd', { kind: 'annotationMode' })
            break
          }
          default:
            return { ok: false, error: `unknown action ${action.type}` }
        }
      } catch (e) {
        return { ok: false, error: (e as Error)?.message ?? String(e) }
      }
      return { ok: true }
    }
  )

  // ---------- native menus (OS-rendered, so the page view is never covered) ----------
  ipcMain.on('tabs:context-menu', (_e, tabId: number, x: number, y: number) => {
    if (!tabs) return
    const id = Number(tabId)
    if (!Number.isFinite(id)) return
    const infos = tabs.list()
    const index = infos.findIndex((t) => t.id === id)
    const tab = tabs.getTab(id)
    const info = infos.find((t) => t.id === id)
    const closed = tabs.getClosedTabs()
    const recentClosed: MenuItemConstructorOptions[] =
      closed.length > 0
        ? [...closed].reverse().map((entry, i) => {
            const full = entry.title || entry.url
            return {
              label: truncateMenuLabel(full, 40),
              toolTip: full,
              click: () => tabs?.reopenClosed(closed.length - 1 - i)
            }
          })
        : [{ label: mt('menu.empty'), enabled: false }]
    popupAppMenu(
      [
        { label: mt('menu.tabCopy'), enabled: tab != null, click: () => tabs?.duplicateTab(id) },
        {
          label: info?.audioMuted ? mt('menu.tabUnmute') : mt('menu.tabMute'),
          enabled: tab != null,
          click: () => tabs?.toggleMute(id)
        },
        {
          label: mt('menu.closeOtherTabs'),
          enabled: tab != null && infos.length > 1,
          click: () => tabs?.closeOthers(id)
        },
        {
          label: mt('menu.closeRightTabs'),
          enabled: tab != null && index >= 0 && index < infos.length - 1,
          click: () => tabs?.closeToRight(id)
        },
        {
          label: mt('menu.bookmarkAllTabs'),
          enabled: infos.some((t) => /^https?:\/\//i.test(t.url)),
          click: () => bookmarkAllTabs()
        },
        { type: 'separator' },
        { label: mt('menu.recentClosed'), submenu: recentClosed },
        {
          label: mt('menu.reopenClosed'),
          enabled: tabs.canReopenClosed(),
          click: () => tabs?.reopenClosed()
        }
      ],
      Number(x),
      Number(y)
    )
  })

  ipcMain.on('search:engine-menu', (_e, x: number, y: number) => {
    const current = loadSettings().searchEngine
    const template: MenuItemConstructorOptions[] = Object.entries(SEARCH_ENGINES).map(
      ([key, engine]) => ({
        label: engine.name,
        type: 'radio',
        checked: key === current,
        click: () => {
          const r = applySearchEngine(key)
          if (!r.ok) {
            logLine(`[search] engine save failed: ${r.error ?? ''}`)
            return
          }
          try {
            win?.webContents.send('search:engine-changed', key)
          } catch {
            /* window is going away */
          }
        }
      })
    )
    popupAppMenu(template, Number(x), Number(y))
  })

  const browserMenuState = (): BrowserMenuState => {
    const page = activePageWebContents()
    const config = loadSettings()
    const shortcuts = activeShortcuts(config.shortcuts, config.emergencyStopKeys, process.platform)
    const availableKey = (binding: string): string =>
      bindingConflicts(binding, shortcuts, { platform: process.platform }) ||
      config.emergencyStopKeys.some(key => sameShortcut(key, binding, process.platform)) ? '' : binding
    return {
      devToolsDock: config.devToolsDock,
      devToolsAvailable: isInspectablePage(page),
      devToolsOpen: page != null && (tabs?.devTools.isFor(page) ?? false),
      zoom: page ? Math.round(page.getZoomFactor() * 100) : null,
      fullscreen: win?.isFullScreen() ?? false,
      pageAvailable: page != null,
      annotationActive: tabs?.activeId != null && annotationTabState.get(tabs.activeId) === true,
      canReopen: tabs?.canReopenClosed() ?? false,
      canSplit: tabs?.canStartSplit() ?? false,
      splitActive: tabs?.hasActiveSplit() ?? false,
      splitTabs: tabs?.splitCandidates() ?? [],
      shortcuts: {
        newTab: shortcuts.newTab, newTabIncognito: shortcuts.newTabIncognito,
        reopenClosed: shortcuts.reopenClosed, find: shortcuts.find, print: 'Ctrl+P', devtools: 'F12',
        bookmarks: availableKey(BROWSER_MENU_KEYS.bookmarks), history: availableKey(BROWSER_MENU_KEYS.history),
        downloads: availableKey(BROWSER_MENU_KEYS.downloads), fullscreen: availableKey(BROWSER_MENU_KEYS.fullscreen)
      }
    }
  }
  ipcMain.on('tools:menu', (event, anchor: ToolbarPopupAnchor) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        !Number.isFinite(anchor?.right) || !Number.isFinite(anchor?.bottom)) return
    closeFavorites()
    if (browserMenu && !browserMenu.window.isDestroyed()) {
      closeBrowserMenu(browserMenu)
      return
    }
    const popup = createToolbarPopup(win, anchor, 'browser-menu', { width: 350, height: 510 }, { manageFocus: true })
    const menu: NonNullable<typeof browserMenu> = { window: popup, tabId: tabs?.activeId ?? null }
    browserMenu = menu
    popup.on('blur', () => checkBrowserMenuFocus(menu))
    popup.once('closed', () => {
      clearTimeout(menu.hoverClose)
      if (browserMenu?.window === popup) browserMenu = null
    })
  })
  function closeBrowserMenu(menu: NonNullable<typeof browserMenu>): void {
    clearTimeout(menu.hoverClose)
    if (menu.tools && !menu.tools.isDestroyed()) menu.tools.close()
    if (!menu.window.isDestroyed()) menu.window.close()
  }
  function checkBrowserMenuFocus(menu: NonNullable<typeof browserMenu>): void {
    // Focus can move between native windows during the same interaction.
    setTimeout(() => {
      if (browserMenu !== menu || menu.window.isDestroyed() || menu.window.isFocused()) return
      if (menu.tools && !menu.tools.isDestroyed() && menu.tools.isFocused()) return
      closeBrowserMenu(menu)
    }, 100)
  }
  function isBrowserMenuSender(sender: WebContents): boolean {
    return Boolean(browserMenu && (sender === browserMenu.window.webContents || sender === browserMenu.tools?.webContents))
  }
  ipcMain.handle('tools:state', event => {
    if (!isBrowserMenuSender(event.sender)) return null
    return browserMenuState()
  })
  ipcMain.on('tools:submenu-open', (event, rowTop: number, focus: boolean) => {
    const menu = browserMenu
    if (!menu || event.sender !== menu.window.webContents || !Number.isFinite(rowTop)) return
    clearTimeout(menu.hoverClose)
    if (menu.tools && !menu.tools.isDestroyed()) {
      if (focus === true) {
        if (menu.tools.isVisible()) menu.tools.focus()
        else menu.tools.once('ready-to-show', () => menu.tools?.focus())
      }
      return
    }
    const bounds = menu.window.getContentBounds()
    const { workArea } = screen.getDisplayMatching(bounds)
    const width = Math.min(265, workArea.width)
    const height = Math.min(248, workArea.height)
    const rightEdge = workArea.x + workArea.width
    const bottomEdge = workArea.y + workArea.height
    const leftRoom = bounds.x - workArea.x
    const rightRoom = rightEdge - bounds.x - bounds.width
    const gap = 2
    const side: BrowserToolsSide = leftRoom >= width + gap || leftRoom >= rightRoom ? 'left' : 'right'
    const x = side === 'left' ? bounds.x - width - gap : bounds.x + bounds.width + gap
    const y = bounds.y + Math.max(0, Math.min(rowTop, bounds.height))
    const popup = createToolbarPopup(menu.window, { right: 0, bottom: 0 }, 'browser-tools', { width, height }, {
      bounds: {
        x: Math.round(Math.max(workArea.x, Math.min(x, rightEdge - width))),
        y: Math.round(Math.max(workArea.y, Math.min(y, bottomEdge - height))),
        width,
        height
      },
      manageFocus: true,
      showInactive: focus !== true
    })
    menu.tools = popup
    popup.on('blur', () => checkBrowserMenuFocus(menu))
    popup.once('ready-to-show', () => {
      if (!menu.window.isDestroyed()) menu.window.webContents.send('tools:submenu-changed', side)
    })
    popup.once('closed', () => {
      if (menu.tools !== popup) return
      menu.tools = undefined
      if (!menu.window.isDestroyed()) menu.window.webContents.send('tools:submenu-changed', null)
    })
  })
  ipcMain.on('tools:submenu-pointer', (event, inside: boolean) => {
    const menu = browserMenu
    if (!menu || !isBrowserMenuSender(event.sender)) return
    clearTimeout(menu.hoverClose)
    if (inside !== true) {
      menu.hoverClose = setTimeout(() => {
        if (menu.tools && !menu.tools.isDestroyed() && !menu.tools.isFocused()) menu.tools.close()
      }, 300)
    }
  })
  ipcMain.on('tools:submenu-close', event => {
    const menu = browserMenu
    if (!menu || !isBrowserMenuSender(event.sender)) return
    clearTimeout(menu.hoverClose)
    if (menu.tools && !menu.tools.isDestroyed()) menu.tools.close()
    menu.window.focus()
    menu.window.webContents.send('tools:submenu-changed', null, true)
  })
  ipcMain.handle('tools:action', (event, action: BrowserMenuAction, targetTabId?: number) => {
    if (!browserMenu || !isBrowserMenuSender(event.sender) || !tabs) return { ok: false }
    const sameTab = browserMenu.tabId === tabs.activeId
    const page = sameTab ? activePageWebContents() : null
    if (action === 'zoomIn' || action === 'zoomOut' || action === 'zoomReset') {
      if (!page) return { ok: false }
      tabs.zoom(action)
      return { ok: true, zoom: Math.round(page.getZoomFactor() * 100) }
    }
    closeBrowserMenu(browserMenu)
    switch (action) {
      case 'close': win?.focus(); break
      case 'newTab':
      case 'newTabIncognito':
        sendBrowserShortcut('menu:show-page')
        tabs.createTab(undefined, { incognito: action === 'newTabIncognito' })
        break
      case 'reopenClosed':
        if (tabs.reopenClosed()) sendBrowserShortcut('menu:show-page')
        break
      case 'fullscreen': toggleBrowserFullscreen(); break
      case 'bookmarks': sendBrowserShortcut('menu:library-bookmarks'); break
      case 'history': sendBrowserShortcut('menu:library-history-full'); break
      case 'downloads': sendBrowserShortcut('menu:library-downloads'); break
      case 'extensions':
        sendBrowserShortcut('menu:show-page')
        tabs.openSettings('extensions')
        break
      case 'settings': sendBrowserShortcut('menu:browser-settings'); break
      case 'split':
        if (!sameTab || !tabs.startSplit(targetTabId)) return { ok: false }
        sendBrowserShortcut('menu:show-page')
        break
      case 'endSplit': if (sameTab) tabs.stopSplit(); break
      case 'print': printActivePage(page); break
      case 'savePdf': void saveActivePageAsPdf(page); break
      case 'find': if (page) sendBrowserShortcut('find'); break
      case 'devtools': return { ok: togglePageDevTools(page) }
      case 'devtoolsRight':
      case 'devtoolsBottom': {
        if (!isInspectablePage(page)) {
          sendBrowserShortcut('menu:devtools-no-page')
          return { ok: false }
        }
        const side = action === 'devtoolsRight' ? 'right' : 'bottom'
        try {
          changeDevToolsDock(side)
          sendBrowserShortcut('menu:show-page')
          tabs.devTools.open(page)
        } catch (error) {
          reportDevToolsError(error)
          return { ok: false }
        }
        break
      }
      case 'screenshot': void savePageScreenshot(page); break
      case 'annotation': if (page) sendAnnotationState(toggleAnnotationMode().active); break
      case 'copyMarkdown': copyPageAsMarkdown(page); break
      default: return { ok: false }
    }
    return { ok: true }
  })

  // The renderer tells us which panel is visible — annotations are routed to
  // the built-in agent only when that panel is the active one.
  ipcMain.handle('ui:panel-mode', (_e, mode: string) => {
    if (currentPanelMode !== mode) externalSelectionSeq++
    currentPanelMode = mode === 'opencode' || mode === 'external' ? mode : 'agent'
    return { ok: true }
  })

  // Toggle annotation mode for the active tab (state is mirrored per tab and
  // echoed back through `annotation:state` when the overlay confirms).
  ipcMain.handle('annotation:toggle', () => toggleAnnotationMode())
  ipcMain.handle('external:get', () => externalState())
  ipcMain.handle('collaboration:get', () => collaboration.snapshot())
  ipcMain.handle('collaboration:resume', (_e, tabId: number) => {
    if (!tabs?.getTab(tabId)) return { ok: false, error: mt('app.tabClosed') }
    if (annotationTabState.get(tabId)) return { ok: false, error: mt('app.annotationAiPaused') }
    collaboration.resume(tabId)
    timeline?.record({ kind: 'resume', tabId, detail: '用户交回 AI' })
    return { ok: true }
  })
  /**
   * 一键"我来接管"：把标签置为人工接管态，并中止在途的写操作。
   * 与用户真的在页面上敲键盘/滚动走的是同一条路径（humanActivity + abortOperation），
   * 区别只是这里由界面上的一次点击触发——原来只能把方向盘交回给 AI，
   * 想收回却只能靠"随便动一下页面"。
   */
  ipcMain.handle('collaboration:pause', (_e, tabId: number) => {
    const id = Number(tabId)
    if (!Number.isInteger(id)) return { ok: false, error: 'bad tab id' }
    if (!tabs?.getTab(id)) return { ok: false, error: mt('app.tabClosed') }
    collaboration.humanActivity(id, 'manual')
    abortOperation({ tabId: id, writesOnly: true })
    timeline?.record({ kind: 'takeover', tabId: id, detail: '界面点击「我来接管」' })
    return { ok: true }
  })
  ipcMain.handle('timeline:recent', (_e, limit?: number) =>
    (timeline?.recent(Number(limit) || 120) ?? [])
  )
  /**
   * 导出文件名用的本地时间戳。
   * 用本地时间而不是 UTC：UTC+8 下晚上导出的文件会看着差 8 小时，
   * 与 printing.ts 的 `suggestedPdfName` 口径也不一致。
   */
  const localStamp = (): string => {
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    return (
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
      `T${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
    )
  }

  /**
   * 对话导出：把一次 AI 会话写成可分享的 Markdown。
   * 渲染层只传事件与标题，文件名与落盘全在主进程决定（渲染层不能传路径）。
   */
  ipcMain.handle(
    'transcript:export',
    (
      event,
      payload?: { events?: TranscriptEvent[]; title?: string; startedAt?: number; model?: string;
        externalSession?: { toolId: string; id: string } }
    ) => {
      if (event.sender !== win?.webContents) return { ok: false }
      try {
        let events = payload?.events ?? []
        let title = payload?.title
        let startedAt = payload?.startedAt
        if (payload?.externalSession) {
          const selected = currentExternalSession
          if (!selected || selected.toolId !== payload.externalSession.toolId ||
              selected.sessionId !== payload.externalSession.id) {
            return { ok: false, error: mt('ext.openFailed') }
          }
          const messages = readExternalTranscript(selected.kind, selected.file)
          if (!messages.length) return { ok: false, error: mt('panel.transcriptEmpty') }
          events = messages.map(message => ({ kind: 'text', role: message.role, text: message.text, at: message.ts }))
          title = selected.title
          startedAt = messages[0]?.ts
        }
        const markdown = exportTranscriptMarkdown(events, {
          title: title || 'Duplex 对话',
          startedAt,
          exportedAt: Date.now(),
          appVersion: app.getVersion(),
          model: payload?.model
        })
        const stamp = localStamp()
        const file = path.join(app.getPath('downloads'), `duplex-transcript-${stamp}-${crypto.randomUUID().slice(0, 8)}.md`)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, markdown, 'utf8')
        return { ok: true, file }
      } catch (error) {
        return { ok: false, error: (error as Error)?.message ?? String(error) }
      }
    }
  )
  ipcMain.handle('timeline:export', () => {
    if (!timeline) return { ok: false, error: 'not-ready' }
    try {
      const stamp = localStamp()
      const file = path.join(app.getPath('downloads'), `duplex-timeline-${stamp}.md`)
      fs.writeFileSync(file, timeline.toMarkdown(300), 'utf8')
      return { ok: true, file }
    } catch (error) {
      return { ok: false, error: (error as Error)?.message ?? String(error) }
    }
  })

  ipcMain.on(
    'overlay:event',
    (
      _e,
      ev: {
        kind?: string
        via?: string
        annotationId?: string
        active?: boolean
        question?: string
        activity?: string
        documentURL?: string
        documentToken?: string
      }
    ) => {
      if (ev?.kind === 'humanActivity') {
        const activity = ev.activity ?? 'input'
        const tabId = findTabIdBySender(_e.sender)
        if (tabId == null) return
        lastHumanActivityAt.set(tabId, Date.now())
        if (activity === 'scroll') {
          const tab = tabs?.getTab(tabId)
          if (tab) foregroundObservations.get(tab)?.advance()
          collaboration.humanActivity(tabId, activity)
        }
        if (activity === 'inputConflict') abortOperation({ tabId, tool: 'type' })
        return
      }
      if (ev?.kind === 'ready') {
        try {
          _e.sender.send('overlay:cmd', {
            kind: 'hotkeys',
            keys: loadSettings().emergencyStopKeys
          })
        } catch {
          /* frame is going away */
        }
        // A freshly loaded document always starts with its overlay inactive.
        // Resync the per-tab annotation state, otherwise the first ✎ click
        // after a navigation / reload would toggle a stale "on" state off and
        // look like it did nothing (drawing then silently fails too).
        const readyTabId = findTabIdBySender(_e.sender)
        if (readyTabId != null && annotationTabState.get(readyTabId) === true) {
          annotationTabState.set(readyTabId, false)
          if (readyTabId === tabs?.activeId) sendAnnotationState(false)
        }
        return
      }
      if (ev?.kind === 'takeover') {
        emergencyStop(ev.via ?? 'unknown')
        return
      }
      if (ev?.kind === 'annotationState') {
        const active = ev.active === true
        const senderTabId = findTabIdBySender(_e.sender)
        const tabId = senderTabId
        if (tabId != null) {
          annotationTabState.set(tabId, active)
          if (active) {
            collaboration.humanActivity(tabId, 'annotation')
            abortOperation({ tabId, writesOnly: true })
          } else {
            collaboration.resume(tabId, false)
          }
        }
        // only mirror the active tab's state into the chrome UI
        if (tabId == null || tabId === tabs?.activeId) sendAnnotationState(active)
        return
      }
      if (ev?.kind === 'annotationSubmit') {
        if (!annotationSubmitHandler) return
        const originTabId = findTabIdBySender(_e.sender)
        if (originTabId == null || !ev.documentToken || !ev.documentURL) return
        const annotationId = String(ev.annotationId ?? '')
        const replyResult = (ok: boolean, error?: string, warning?: string): void => {
          // reply to the tab that submitted (not whichever tab is active now)
          const tab = tabs?.getTab(originTabId)
          if (!tab) return
          const elementCount = annotationElementCounts.get(annotationId)
          annotationElementCounts.delete(annotationId)
          overlaySend(tab, {
            kind: 'annotationResult',
            annotationId,
            ok,
            ...(error ? { error } : {}),
            ...(warning ? { warning } : {}),
            ...(elementCount != null ? { elementCount } : {})
          })
        }
        try {
          void annotationSubmitHandler({ ...ev, tabId: originTabId } as unknown as AnnotationSubmitPayload).then(
            (r) => {
              logLine(
                `[annotation] submit ${annotationId || '?'} -> ${r.ok ? 'queued' : 'error: ' + (r.error ?? '')}`
              )
              let warning: string | undefined
              if (r.ok) {
                if (currentPanelMode === 'opencode' && !mirror.hasConsumer()) {
                  warning = mt('app.annotateQueued')
                } else if (currentPanelMode === 'agent' && !(ev.question ?? '').trim()) {
                  warning = mt('app.annotateRecordedNoAsk')
                }
              }
              replyResult(r.ok, r.error, warning)
            },
            (err) => {
              const message = (err as Error)?.message ?? String(err)
              logLine(`[annotation] submit ${annotationId || '?'} -> rejected: ${message}`)
              replyResult(false, message)
            }
          )
        } catch (err) {
          const message = (err as Error)?.message ?? String(err)
          logLine(`[annotation] submit ${annotationId || '?'} -> threw: ${message}`)
          replyResult(false, message)
        }
        return
      }
      if (ev?.kind === 'annotationDismiss') {
        logLine(`[annotation] dismissed ${ev.annotationId ?? '?'}`)
      }
    }
  )

  ipcMain.handle('chat:send', (_e, text: string): ChatSendResult => {
    const t = String(text ?? '').trim()
    if (!t) return { ok: false }
    if (isAiPaused()) return { ok: false, warning: mt('app.aiPausedBanner') }
    const inj = mirror.addInjection(t, 'panel', { sessionID: sessionBus.state.activeSessionID, consumerID: sessionBus.state.activeConsumerID ?? undefined })
    if (!mirror.hasConsumer()) {
      return {
        ok: true,
        id: inj.id,
        warning: mt('app.messageQueued')
      }
    }
    return { ok: true, id: inj.id }
  })

  ipcMain.handle('theme:get', () => ({ theme: loadSettings().theme }))
  const commitStartBackground = (background: StartPageBackground): StartPageBackgroundResult => {
    try {
      saveStartPageBackground(background)
      return { ok: true, background }
    } catch {
      return { ok: false, error: mt('settings.saveFailed') }
    }
  }
  ipcMain.handle('start-background:get', event =>
    win && event.sender === win.webContents ? readStartPageBackground() : { mode: DEFAULT_START_PAGE_BACKGROUND_MODE }
  )
  ipcMain.handle('start-background:set', (event, mode: unknown): StartPageBackgroundResult => {
    if (!win || event.sender !== win.webContents || (mode !== 'default' && mode !== 'none' && mode !== 'custom')) return { ok: false }
    const background = readStartPageBackground()
    if (mode === 'custom' && !background.custom) return { ok: false }
    return commitStartBackground({ ...background, mode })
  })
  ipcMain.handle('start-background:pick', async (event): Promise<StartPageBackgroundResult> => {
    const owner = win
    if (!owner || event.sender !== owner.webContents) return { ok: false }
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
        title: mt('settings.background.choose'),
        properties: ['openFile'],
        filters: [{ name: 'JPEG / PNG', extensions: ['jpg', 'jpeg', 'png'] }]
      })
      if (canceled || !filePaths[0]) return { ok: false, canceled: true }
      const custom = await decodeStartPageBackground(filePaths[0])
      if (!custom) return { ok: false, error: mt('settings.background.invalid') }
      return commitStartBackground({ mode: 'custom', custom })
    } catch {
      return { ok: false, error: mt('settings.background.invalid') }
    }
  })
  ipcMain.handle('agent:auto-continue-get', () => ({ rounds: loadSettings().agentAutoContinueRounds }))
  ipcMain.handle('agent:auto-continue-set', (_e, rounds: number) => saveAgentAutoContinueRounds(rounds))

  ipcMain.handle(
    'session:command',
    (_e, cmd: { action?: string; sessionID?: string | null; title?: string }) => {
      const action = cmd?.action
      if (action !== 'list' && action !== 'select' && action !== 'create') {
        return { ok: false, error: 'bad action' }
      }
      if (action === 'select') {
        // authoritative state change — every plugin instance reads it via
        // /api/session/state, so no command broadcast is needed
        sessionBus.select({ sessionID: cmd.sessionID ?? null, title: cmd.title })
        mirror.add({
          kind: 'session-info',
          activeSessionID: sessionBus.state.activeSessionID,
          activeTitle: sessionBus.state.activeTitle ?? undefined,
          reason: sessionBus.state.activeSessionID ? 'selected' : 'auto'
        })
        let saved: { ok: boolean; error?: string }
        if (sessionBus.state.activeSessionID) {
          // ask some plugin instance to push the session's history so the
          // panel shows the context of the session we just switched to
          sessionBus.push({ action: 'history', sessionID: sessionBus.state.activeSessionID })
          saved = saveSession({
            id: sessionBus.state.activeSessionID,
            title: sessionBus.state.activeTitle ?? ''
          })
        } else {
          saved = saveSession(null)
        }
        if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
        return { ok: true }
      }
      sessionBus.push({
        action,
        sessionID: cmd.sessionID ?? null,
        title: cmd.title
      })
      return { ok: true }
    }
  )

  ipcMain.handle('session:state', () => sessionBus.state)

  ipcMain.handle('theme:set', (_e, theme: string) => {
    const t: ThemeSetting = theme === 'light' || theme === 'dark' ? theme : 'system'
    const r = applyThemeSetting(t)
    if (!r.ok) return r
    return { ok: true, theme: t }
  })

  ipcMain.handle('app:language-get', () => ({
    language: loadSettings().language,
    systemLocale: app.getLocale()
  }))

  ipcMain.handle('app:language-set', (_e, language: string) => {
    if (!isValidLangSetting(language)) return { ok: false, error: 'bad language' }
    const r = saveLanguage(language)
    if (!r.ok) return r
    setMainLanguage(resolveLang(language, app.getLocale()))
    try {
      win?.webContents.send('app:language-changed', language)
    } catch {
      /* window is going away */
    }
    return { ok: true, language }
  })

  ipcMain.handle('agent:send', async (_e, text: string, opts?: { interrupt?: boolean; revisionTask?: { id: string; backgroundSessionId?: string } }) => {
    if (!agentRuntime) return { ok: false, error: 'agent not ready' }
    if (!activeAgentConfig()) {
      return { ok: false, error: mt('app.modelMissing') }
    }
    try {
      if (opts?.revisionTask) {
        const { id, backgroundSessionId } = opts.revisionTask
        const input = String(text ?? '').trim()
        if (!input) return { ok: false, error: mt('app.messageEmpty') }
        const result = backgroundSessionId
          ? parallelRunnerRef?.discussEmergencyChange(backgroundSessionId, id, input)
          : agentRuntime.discussEmergencyChange(id, input)
        return await result ?? { ok: false, error: mt('app.aiPausedBanner') }
      }
      if (isAiPaused()) return { ok: false, error: mt('app.aiPausedBanner') }
      return await agentRuntime.send(String(text ?? ''), { interrupt: opts?.interrupt === true })
    } catch (e) {
      return { ok: false, error: (e as Error)?.message ?? String(e) }
    }
  })

  /**
   * 急停状态会跨重启保留（settings.aiPaused）。渲染层必须在挂载时主动拉一次，
   * 否则重启后没有任何横幅/恢复入口，用户只会看到"所有操作都执行不了"。
   */
  ipcMain.handle('emergency:state-get', () => ({ paused: isAiPaused(), pausedAt: aiPausedAt() }))

  ipcMain.on('emergency:resume', (event) => {
    if (event.sender === win?.webContents) continueEmergencyTasks()
  })

  ipcMain.handle('agent:abort', () => {
    agentRuntime?.abort()
    return { ok: true }
  })

  ipcMain.handle('agent:reset', () => {
    agentRuntime?.reset()
    return { ok: true }
  })

  ipcMain.handle('agent:new-session', () => agentRuntime?.newSession() ?? { ok: false })

  ipcMain.handle('agent:sessions', () => agentRuntime?.listSessions() ?? [])

  ipcMain.handle('agent:switch-session', (_e, id: string) => {
    if (parallelRunnerRef?.ownsSession(id)) return { ok: false, error: mt('app.taskRunning') }
    return agentRuntime?.switchSession(String(id)) ?? { ok: false }
  })

  ipcMain.handle('agent:delete-session', (_e, id: string) => {
    if (parallelRunnerRef?.ownsSession(id)) return { ok: false, error: mt('app.taskRunning') }
    return agentRuntime?.deleteSession(String(id)) ?? { ok: false }
  })

  ipcMain.handle('agent:events', () => agentRuntime?.events() ?? [])
  ipcMain.handle('agent:report-confirm', (event, partID: string) =>
    event.sender === win?.webContents && agentRuntime?.confirmReport(partID) === true)
  ipcMain.handle('agent:submission-verified', (event, partID: string, pendingId: string) =>
    event.sender === win?.webContents && agentRuntime?.verifySubmission(partID, pendingId) === true)
  ipcMain.handle('agent:tasks', listBuiltinTasks)
  ipcMain.handle('agent:task-pause', (_e, id: string, paused: boolean, backgroundSessionId?: string) =>
    backgroundSessionId
      ? parallelRunnerRef?.setTaskPausedFromUi(backgroundSessionId, id, paused) ?? false
      : agentRuntime?.setTaskPausedFromUi(id, paused) ?? false)

  ipcMain.handle('agent:providers', () => {
    const s = loadSettings()
    return {
      providers: maskProviders(s.agentProviders),
      activeId: s.activeProviderId
    }
  })

  ipcMain.handle(
    'agent:provider-save',
    (
      _e,
      input: {
        id?: string
        name?: string
        baseUrl?: string
        apiKey?: string
        model?: string
        protocol?: string
        authType?: string
        authSource?: string
        allowCustomHost?: boolean
        idleTimeoutMs?: number
        imageInput?: boolean
        clearApiKey?: boolean
      }
    ) => {
      const s = loadSettings()
      // Explicit key clearing (the renderer sends only {id, clearApiKey}):
      // an empty apiKey alone means "keep the stored key", so this dedicated
      // path is what makes clearing possible at all.
      if (input?.clearApiKey === true) {
        const idx = input?.id ? s.agentProviders.findIndex((p) => p.id === input.id) : -1
        if (idx < 0) return { ok: false, error: mt('app.noModelConfig') }
        const list = s.agentProviders.slice()
        list[idx] = { ...list[idx], apiKey: '' }
        const saved = saveProviders(list, s.activeProviderId)
        if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
        logLine(`[agent] provider key cleared: ${list[idx].name}`)
        return { ok: true }
      }
      const baseUrl = String(input?.baseUrl ?? '').trim()
      if (!baseUrl) return { ok: false, error: mt('app.baseUrlEmpty') }
      const list = s.agentProviders.slice()
      const idx = input?.id ? list.findIndex((p) => p.id === input.id) : -1
      const apiKeyInput = typeof input?.apiKey === 'string' ? input.apiKey.trim() : ''
      const model = String(input?.model ?? '').trim()
      const protocol = isLlmProtocol(input?.protocol) ? input.protocol : list[idx]?.protocol ?? 'openai-chat'
      const allowCustomHost =
        typeof input?.allowCustomHost === 'boolean' ? input.allowCustomHost : undefined
      const idleTimeoutMs =
        typeof input?.idleTimeoutMs === 'number' &&
        Number.isFinite(input.idleTimeoutMs) &&
        input.idleTimeoutMs >= 0
          ? Math.floor(input.idleTimeoutMs)
          : undefined
      if (idx >= 0) {
        const prev = list[idx]
        const nextAuthType =
          input?.authType === 'import' ? 'import' : input?.authType === 'key' ? 'key' : prev.authType
        const nextAuthSource =
          input?.authSource === 'codex' || input?.authSource === 'opencode'
            ? input.authSource
            : input?.authType === 'key'
              ? undefined
              : prev.authSource
        const nextAllowCustomHost =
          typeof input?.allowCustomHost === 'boolean' ? input.allowCustomHost : prev.allowCustomHost
        const trustError = providerTrustError(
          nextAuthType,
          nextAuthSource,
          baseUrl,
          nextAllowCustomHost
        )
        if (trustError) return { ok: false, error: trustError }
        list[idx] = {
          ...prev,
          name: String(input?.name ?? '').trim() || prev.name || deriveName(baseUrl),
          baseUrl,
          model,
          apiKey: apiKeyInput || prev.apiKey,
          protocol,
          imageInput: protocol === 'openai-responses' && (input.imageInput ?? (prev.baseUrl === baseUrl && prev.model === model && prev.protocol === protocol && prev.imageInput)) === true,
          authType: nextAuthType,
          authSource: nextAuthSource,
          allowCustomHost: nextAllowCustomHost,
          idleTimeoutMs:
            typeof input?.idleTimeoutMs === 'number' &&
            Number.isFinite(input.idleTimeoutMs) &&
            input.idleTimeoutMs >= 0
              ? Math.floor(input.idleTimeoutMs)
              : prev.idleTimeoutMs
        }
        const saved = saveProviders(list, s.activeProviderId)
        if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
        logLine(`[agent] provider updated: ${deriveName(baseUrl)}`)
        return { ok: true }
      }
      const authType: 'key' | 'import' = input?.authType === 'import' ? 'import' : 'key'
      const authSource =
        input?.authSource === 'codex' || input?.authSource === 'opencode'
          ? input.authSource
          : undefined
      const trustError = providerTrustError(authType, authSource, baseUrl, allowCustomHost)
      if (trustError) return { ok: false, error: trustError }
      const id = newProviderId()
      list.push({
        id,
        name: String(input?.name ?? '').trim() || deriveName(baseUrl),
        baseUrl,
        model,
        apiKey: apiKeyInput,
        protocol,
        imageInput: protocol === 'openai-responses' && input.imageInput === true,
        authType,
        authSource,
        allowCustomHost,
        idleTimeoutMs
      })
      const active = s.activeProviderId ?? id
      const saved = saveProviders(list, active)
      if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
      logLine(`[agent] provider added: ${deriveName(baseUrl)} (active=${active === id})`)
      return { ok: true, id }
    }
  )

  ipcMain.handle('agent:provider-remove', (_e, id: string) => {
    const s = loadSettings()
    const list = s.agentProviders.filter((p) => p.id !== id)
    const active = s.activeProviderId === id ? (list[0]?.id ?? null) : s.activeProviderId
    const saved = saveProviders(list, active)
    if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
    logLine(`[agent] provider removed: ${String(id)}`)
    return { ok: true }
  })

  ipcMain.handle('agent:provider-test', async (event, id: string) => {
    const provider = event.sender === win?.webContents && loadSettings().agentProviders.find(p => p.id === id)
    if (!provider || providerTrustError(provider.authType, provider.authSource, provider.baseUrl, provider.allowCustomHost)) {
      return { status: 'endpoint' }
    }
    return testProvider(provider)
  })

  ipcMain.handle('agent:provider-activate', (_e, id: string) => {
    const s = loadSettings()
    const target = s.agentProviders.find((p) => p.id === id)
    if (!target) return { ok: false, error: 'provider not found' }
    const saved = saveProviders(s.agentProviders, id)
    if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
    logLine(`[agent] provider activated: ${target.name}`)
    return { ok: true }
  })

  ipcMain.handle('agent:import-opencode', () => {
    try {
      const p = path.join(os.homedir(), '.config', 'opencode', 'opencode.json')
      const j = JSON.parse(fs.readFileSync(p, 'utf8')) as unknown
      const imported = providersFromOpencode(j)
      if (imported.length === 0) {
        return {
          ok: false,
          error: mt('app.modelNotInOpencode')
        }
      }
      const s = loadSettings()
      const { providers, added } = mergeProviders(s.agentProviders, imported)
      const saved = saveProviders(providers, s.activeProviderId ?? providers[0]?.id ?? null)
      if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
      logLine(`[agent] imported ${added} provider(s) from opencode (total ${providers.length})`)
      return { ok: true, added }
    } catch (e) {
      return { ok: false, error: mt('app.readOpencodeFailed', { err: (e as Error)?.message ?? String(e) }) }
    }
  })

  ipcMain.handle('agent:confirm-respond', (event, id: number, ok: boolean, roundRead?: boolean) => {
    if (event.sender !== win?.webContents) return { ok: false }
    const r = pendingConfirms.get(Number(id))
    if (!r || (roundRead === true && (!r.allowRoundRead || ok !== true))) return { ok: false }
    pendingConfirms.delete(Number(id))
    if (roundRead === true) {
      panelCodexReadGrants.add(r.owner)
      // Bound the in-memory history of completed turns. Their IDs are never reused.
      if (panelCodexReadGrants.size > 256) {
        const oldest = panelCodexReadGrants.values().next().value
        if (oldest !== undefined) panelCodexReadGrants.delete(oldest)
      }
    }
    r.resolve(ok === true)
    return { ok: true }
  })

  ipcMain.handle('agent:import-status', (_e, source: string) =>
    importStatus(source === 'codex' ? 'codex' : 'opencode')
  )

  ipcMain.handle('skills:list', () => listSkills())
  ipcMain.handle('skills:toggle', (_e, id: string, enabled: boolean) => {
    setSkillEnabled(String(id), !!enabled)
    return { ok: true }
  })
  ipcMain.handle('skills:remove', (_e, id: string) => removeSkill(String(id)))
  ipcMain.handle('skills:import-folder', async () => {
    if (!win) return { ok: false, error: mt('app.windowNotReady') }
    const r = await dialog.showOpenDialog(win, {
      title: mt('app.skillFolderPickTitle'),
      properties: ['openDirectory']
    })
    if (r.canceled || r.filePaths.length === 0) return { ok: false, error: mt('app.cancelled') }
    return importSkillFromFolder(r.filePaths[0])
  })

  ipcMain.handle('setup:codex-status', () => codexConfigStatus())
  ipcMain.handle('setup:codex-install', () => installCodexMcp(bridgeCjsPath()))
  ipcMain.handle('setup:claude-command', () => {
    const bridgePath = bridgeCjsPath()
    return {
      command: claudeMcpCommand(bridgePath),
      hint: claudeDesktopConfigHint(bridgePath),
      bridgeFound: fs.existsSync(bridgePath)
    }
  })

  ipcMain.handle('agents:list', async () => {
    const tools = listAgentTools()
    const codex = tools.find(tool => tool.kind === 'codex')
    if (codex && !codex.available) codex.available = !!await resolveCodex(getCodexPath())
    return tools
  })

  ipcMain.handle('agents:check-bridge', (event) => {
    if (event.sender !== win?.webContents) return { ok: false }
    const { command, electron } = browserBridgeRuntime()
    return new Promise(resolve => {
      execFile(command, [bridgeCjsPath(), '--check-connection'], {
        windowsHide: true, timeout: 10000, maxBuffer: 8192, encoding: 'utf8',
        env: { ...process.env, ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
      }, (error, stdout) => {
        const count = Number(stdout.trim())
        resolve(!error && Number.isSafeInteger(count) && count > 0 ? { ok: true, count } : { ok: false })
      })
    })
  })
  ipcMain.handle('agents:codex-cli', async (event, action: string) => {
    if (!win || event.sender !== win.webContents || !['check', 'pick', 'auto', 'test'].includes(action)) return null
    const stop = codexStopSeq
    let file = getCodexPath()
    if (action === 'pick') {
      const selected = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: process.platform === 'win32' ? [{ name: 'Codex CLI', extensions: ['exe', 'cmd', 'bat'] }] : []
      })
      if (selected.canceled || !selected.filePaths[0]) return null
      file = selected.filePaths[0]
    }
    if (action === 'auto') file = ''
    const binary = await resolveCodex(file, true)
    if (action === 'pick' && !binary) throw new Error(mt('ext.noCodex'))
    if (action === 'pick' || action === 'auto') setCodexPath(file)
    const selectedModel = getToolModel('codex')
    const model = selectedModel || configuredModel()
    let test: string | undefined
    if (action === 'test' && binary) {
      if (isAiPaused() || stop !== codexStopSeq) throw new Error(mt('app.aiPausedBanner'))
      if (liveChildren.size || startSessionBusy) throw new Error(mt('app.taskRunning'))
      const cmd = codexCommand(binary.file, ['exec', '--ephemeral', '--json', '--skip-git-repo-check',
        '--sandbox', 'read-only', ...(selectedModel ? ['-m', selectedModel] : []), '-'])
      const child = spawn(cmd.file, cmd.args, { cwd: os.tmpdir(), windowsHide: true, stdio: 'pipe' })
      const live = trackChild(child, 'codex', 'codex')
      child.stdin?.on('error', () => undefined)
      child.stdin?.end('Reply only OK. Do not use tools.')
      const timer = setTimeout(() => { live.killed = true; killChildTree(child) }, 45000)
      await new Promise<void>(resolve => child.once('close', () => resolve()))
      clearTimeout(timer)
      test = live.killed ? mt('app.processStopped') : live.spawnError || live.startup?.failure ||
        (live.exitCode === 0 && live.startup?.replied ? '' : mt('ext.cliFailed') + stderrSummary(live))
    }
    return {
      file: binary?.file || file, version: binary?.version || '', manual: !!file,
      test, login: binary ? await codexLogin(binary.file) : null, model,
      listed: !!model && listCandidateModels({ kind: 'codex' }).some(item => item.id === model)
    }
  })

  ipcMain.handle(
    'agents:add',
    (_e, name: string, dir: string, command?: string, cwd?: string) =>
      addCustomAgent(String(name ?? ''), String(dir ?? ''), String(command ?? ''), String(cwd ?? ''))
  )

  ipcMain.handle('agents:remove', (_e, id: string) => {
    stopAgentWatch()
    return removeCustomAgent(String(id))
  })

  ipcMain.handle('agents:sessions', (_e, toolId: string) => {
    const tool = findAgentTool(String(toolId))
    if (!tool?.sessionsDir) return []
    if (tool.kind === 'codex') return listCodexSessions(tool.sessionsDir)
    if (tool.kind === 'claude') return listClaudeSessions(tool.sessionsDir)
    if (tool.kind === 'gemini' || tool.kind === 'qwen') return listGeminiSessions(tool.sessionsDir)
    if (tool.kind === 'custom') return listCustomSessions(tool.sessionsDir)
    if (tool.kind === DEEPSEEK_HARNESS) return listHarnessSessions(tool.sessionsDir)
    return []
  })

  ipcMain.handle('agents:session-open', (_e, toolId: string, sessionId: string, filePath: string) => {
    const tool = findAgentTool(String(toolId))
    if (!tool?.sessionsDir) return { ok: false, error: mt('app.noSessionsDir') }
    return openExternalSession(tool, String(sessionId), String(filePath ?? ''))
  })

  ipcMain.handle('agents:session-send', (_e, toolId: string, message: string, expectedSessionId?: string, resume?: boolean) =>
    sendToCurrentExternalSession(String(toolId), String(message ?? ''), { expectedSessionId, resume })
  )

  ipcMain.handle('agents:browser-permission-get', (event, profile: unknown) =>
    event.sender === win?.webContents && isBrowserPermissionProfile(profile) ? browserPermissionLevel(profile) : null
  )
  ipcMain.handle('agents:browser-permission-set', (event, profile: unknown, level: unknown) => {
    if (event.sender !== win?.webContents || !isBrowserPermissionProfile(profile) || !isCodexBrowserPermissionLevel(level)) return false
    if (level === 'dangerous') return enableHighRisk(profile)
    highRiskEpoch++
    revokeHighRisk(profile)
    if (browserPermissionLevels.get(profile) !== level) {
      browserPermissionLevels.set(profile, level)
      panelCodexReadGrants.clear()
    }
    publishBrowserPermission(profile)
    return true
  })

  ipcMain.handle('agents:models', (_e, toolId: string) => {
    const tool = findAgentTool(String(toolId))
    if (!tool) return { current: '', candidates: [] }
    return { current: getToolModel(tool.id), candidates: listCandidateModels(tool) }
  })

  ipcMain.handle('agents:model-set', (_e, toolId: string, model: string) => {
    const tool = findAgentTool(String(toolId))
    if (!tool) return { ok: false, error: mt('app.toolMissing') }
    return setToolModel(tool.id, String(model ?? ''))
  })

  ipcMain.handle('agents:model-sync-global', (_e, toolId: string) => {
    const tool = findAgentTool(String(toolId))
    if (!tool) return { ok: false, error: mt('app.toolMissing') }
    const model = getToolModel(tool.id)
    if (!model) return { ok: false, error: mt('app.pickModelFirst') }
    return syncModelToGlobal(tool, model)
  })

  ipcMain.handle('agents:start-session', async (_e, toolId: string, message: string) => {
    if (startSessionBusy || liveChildren.size > 0) {
      return { ok: false, error: mt('app.taskRunning') }
    }
    if (isAiPaused()) return { ok: false, error: mt('app.aiPausedBanner') }
    startSessionCancelled = false
    const tool = findAgentTool(String(toolId))
    if (!tool) return { ok: false, error: mt('app.toolMissing') }
    if (!tool.available && tool.kind !== 'codex') return { ok: false, error: mt('app.toolUnavailable', { name: tool.name }) }
    if (tool.kind === DEEPSEEK_HARNESS) {
      const prompt = String(message ?? '').trim()
      return prompt ? launchHarnessTurn(prompt) : { ok: false, error: mt('app.messageEmpty') }
    }
    const probe = buildStartPlan(tool, '')
    if ('error' in probe) return { ok: false, error: probe.error }
    if (!tool.sessionsDir) return { ok: false, error: mt('app.sessionDirMissing') }
    const msg = String(message ?? '').trim()
    if (!msg) return { ok: false, error: mt('app.messageEmpty') }
    startSessionBusy = true
    const selectionAtStart = externalSelectionSeq
    try {
      if (tool.kind === 'custom') {
        const controller = new AbortController()
        startingCustomTool = { id: tool.id, controller }
        const approved = await confirmScript({
          command: [probe.file, ...probe.args].join(' '),
          cwd: probe.cwd,
          skill: mt('app.startCustomTool')
        }, controller.signal)
        if (controller.signal.aborted) return { ok: false, error: mt('app.processStopped') }
        if (!approved) return { ok: false, error: mt('app.userRejected') }
      }
      const listFn =
        tool.kind === 'codex'
          ? listCodexSessions
          : tool.kind === 'claude'
            ? listClaudeSessions
            : tool.kind === 'gemini' || tool.kind === 'qwen'
              ? listGeminiSessions
              : listCustomSessions
      const existingIds = new Set(listFn(tool.sessionsDir).map(s => s.id))
      const before = Date.now()
      const stop = codexStopSeq
      const binary = tool.kind === 'codex' ? await resolveCodex(getCodexPath()) : undefined
      if (tool.kind === 'codex') {
        if (!binary) return { ok: false, error: mt('ext.noCodex') }
        if (stop !== codexStopSeq || isAiPaused() || selectionAtStart !== externalSelectionSeq) return { ok: false, error: mt('app.cancelledStop') }
        if (liveChildren.size) return { ok: false, error: mt('app.taskRunning') }
      }
      const spawnResult = startExternalSessionSpawn(tool, msg, getToolModel(tool.id), binary?.file)
      if (!spawnResult.ok) return spawnResult
      const live = spawnResult.live
      // Async polling (never blocks the main process between iterations; the
      // list readers themselves are cached by the transcripts module): starts
      // at 500ms and backs off up to 2s within the 20s window.
      const deadline = Date.now() + 20_000
      let delay = 500
      while (Date.now() < deadline) {
        // exit / spawn error wakes the loop immediately instead of waiting
        // for the next poll tick
        await Promise.race([
          new Promise((r) => setTimeout(r, delay)),
          live.settled
        ])
        delay = Math.min(2000, Math.round(delay * 1.5))
        if (startSessionCancelled) {
          startSessionCancelled = false
          killChildTree(live.child)
          live.killed = true
          return { ok: false, error: mt('app.cancelledStop') }
        }
        if (live.killed) {
          return { ok: false, error: mt('app.processStopped') }
        }
        const newlyCreated = listFn(tool.sessionsDir).filter(s => !existingIds.has(s.id) && s.updatedAt >= before - 1000)
        const startupId = live.startup?.sessionId
        const candidates = startupId
          ? newlyCreated.filter(s => s.id === startupId || readSessionMeta(tool.kind, s.file).cliSessionId === startupId)
          : ['codex', 'claude'].includes(tool.kind) ? [] : newlyCreated
        if (candidates.length > 1) {
          killChildTree(live.child); live.killed = true
          return { ok: false, error: mt('app.ambiguousSessions') }
        }
        if (candidates.length === 1) {
          const created = candidates[0]
          if (tool.kind === 'codex' || tool.kind === 'claude') live.resumeKey = externalKey(tool.id, created.id)
          if (externalSelectionSeq !== selectionAtStart) {
            logLine(`[agents:start] created ${tool.id}:${created.id}; later user selection preserved`)
            return { ok: true, title: created.title }
          }
          const result = openExternalSession(tool, created.id, created.file)
          if (result.ok && tool.kind === 'codex' && currentExternalSession) watchCodexExit(live, currentExternalSession)
          return result
        }
        if (live.spawnError) {
          return { ok: false, error: mt('app.startFailed', { err: live.spawnError + stderrSummary(live) }) }
        }
        if (live.exited) {
          return {
            ok: false,
            error: mt('app.processExited', { code: live.exitCode ?? '?', stderr: stderrSummary(live) })
          }
        }
      }
      // timed out: terminate the child before reporting, it cannot be followed
      killChildTree(live.child)
      live.killed = true
      return {
        ok: false,
        error: mt('app.startTimeout', { stderr: stderrSummary(live) })
      }
    } finally {
      startingCustomTool = undefined
      startSessionBusy = false
    }
  })

  ipcMain.handle('agents:children-get', () => Array.from(liveChildren, entry => entry.toolId))
  ipcMain.handle('agents:stop', async (e, toolId?: string) => {
    if (e.sender !== win?.webContents) return { ok: false, killed: 0 }
    const targets = [...liveChildren].filter(entry => !toolId || entry.toolId === toolId)
    stopExternalChildren(toolId)
    await Promise.race([Promise.all(targets.map(entry => entry.settled)), new Promise(resolve => setTimeout(resolve, 3000))])
    const killed = targets.filter(entry => entry.exited).length
    return { ok: killed === targets.length, killed }
  })

  ipcMain.handle('agents:session-close', () => {
    externalSelectionSeq++
    stopAgentWatch()
    mirrorSource = 'opencode'
    currentExternalSession = null
    emitExternalState()
    pendingUserEcho = null
    return { ok: true }
  })

  ipcMain.handle('search:engine-get', () => ({
    engine: loadSettings().searchEngine,
    engines: Object.entries(SEARCH_ENGINES).map(([key, v]) => ({ key, name: v.name }))
  }))

  ipcMain.handle('search:engine-set', (_e, engine: string) => {
    const r = applySearchEngine(engine)
    if (r.ok) {
      try {
        win?.webContents.send('search:engine-changed', engine)
      } catch {
        /* window is going away */
      }
      return { ok: true }
    }
    return r
  })

  ipcMain.handle('shortcuts:get', () => ({
    shortcuts: activeShortcuts(loadSettings().shortcuts, loadSettings().emergencyStopKeys, process.platform),
    defaults: { ...DEFAULT_SHORTCUTS }
  }))

  ipcMain.handle('shortcuts:set', (_e, partial: unknown) => {
    if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
      return { ok: false, error: mt('app.invalidShortcuts') }
    }
    const overrides: Record<string, string> = { ...loadSettings().shortcuts }
    for (const [action, value] of Object.entries(partial as Record<string, unknown>)) {
      if (!isShortcutAction(action)) continue
      if (value === null) {
        delete overrides[action]
        continue
      }
      if (typeof value !== 'string') {
        return { ok: false, error: mt('app.invalidBinding', { label: shortcutLabel(action, currentLang()) }) }
      }
      const norm = normalizeBinding(value)
      if (!norm) return { ok: false, error: mt('app.bindingUnrecognized', { label: shortcutLabel(action, currentLang()) }) }
      overrides[action] = norm
    }
    const effective = effectiveShortcuts(overrides)
    const check = validateShortcuts(effective, {
      platform: process.platform,
      emergencyKeys: loadSettings().emergencyStopKeys
    })
    if (!check.ok) return { ok: false, error: check.error }
    const saved = saveShortcuts(overrides)
    if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
    tabs?.setShortcuts(effective)
    try {
      win?.webContents.send('shortcuts:changed', effective)
    } catch {
      /* window is going away */
    }
    return { ok: true, shortcuts: effective }
  })

  ipcMain.handle('emergency:keys-get', () => ({ keys: loadSettings().emergencyStopKeys, systemKeys: systemEmergencyKeys }))

  ipcMain.handle('emergency:keys-set', (_e, keys: unknown) => {
    const list: string[] = []
    const shortcutsMap = activeShortcuts(loadSettings().shortcuts, loadSettings().emergencyStopKeys, process.platform)
    for (const k of Array.isArray(keys) ? keys : []) {
      if (typeof k !== 'string' || k.length === 0 || k.length > 32) continue
      const v = validateBinding(k)
      if (v.ok) {
        const conflict = bindingConflicts(v.combo, shortcutsMap, { platform: process.platform })
        if (conflict) {
          return { ok: false, error: mt('app.comboUsed', { label: translate(currentLang(), `shortcut.${conflict.action}`) }) }
        }
        list.push(v.combo)
      }
      if (list.length >= 5) break
    }
    const unique = [...new Set(list)]
    if (unique.length === 0) {
      return {
        ok: false,
        error: mt('app.emergencyKeyNeeded')
      }
    }
    const saved = saveEmergencyStopKeys(unique)
    if (!saved.ok) return { ok: false, error: saved.error ?? mt('settings.saveFailed') }
    registerSystemEmergencyKeys(unique)
    tabs?.broadcastOverlay({ kind: 'hotkeys', keys: unique })
    return { ok: true, keys: unique }
  })

  ipcMain.handle('agents:mirror-source', (_e, source: string) => {
    const next = source === 'external' ? 'external' : 'opencode'
    if (next === 'opencode' && mirrorSource === 'external') {
      // resume after an external-tool gap: reset the panel stream to the
      // opencode session (clears external leftovers + stale busy state)
      win?.webContents.send(
        'mirror:event',
        externalEvent({
          kind: 'session-info',
          activeSessionID: sessionBus.state.activeSessionID,
          activeTitle: sessionBus.state.activeTitle ?? undefined,
          reason: 'selected',
          ts: Date.now()
        })
      )
      win?.webContents.send(
        'mirror:event',
        externalEvent({
          kind: 'session',
          sessionID: sessionBus.state.activeSessionID ?? 'opencode',
          status: 'idle',
          ts: Date.now()
        })
      )
    }
    mirrorSource = next
    return { ok: true }
  })
}

app.on('window-all-closed', () => {
  // standard app behavior: stay resident on macOS until Cmd+Q
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  // macOS dock click: recreate the window when none is open, else bring it back
  if (!app.isReady()) return
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return
  }
  // 窗口重建后重新激活已启用插件（design 的 IPC/画布快捷键随之恢复）。
  void featureHost?.start()
  createWindow()
})

app.on('will-quit', () => {
  for (const key of systemEmergencyKeys) globalShortcut.unregister(key)
  browserSession?.flushNow()
  browserData?.flushNow()
  // agent 会话是 800ms 防抖落盘：不在这里 flush，退出瞬间的最后一条消息就丢了
  agentRuntime?.flushPersistence()
  void closePlaywright()
  for (const entry of liveChildren) {
    killChildTree(entry.child)
  }
  liveChildren.clear()
  removeEndpoint(process.pid)
  httpServer?.close()
})

