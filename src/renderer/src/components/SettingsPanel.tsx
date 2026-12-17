import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { FeatureInfo } from '../../../shared/features'
import type { I18nKey, LangSetting } from '../../../shared/i18n'
import { DEFAULT_START_PAGE_BACKGROUND_MODE, SETTINGS_SECTIONS, type SettingsSection, type StartPageBackground, type StartPageBackgroundMode, type StartPageBackgroundResult } from '../../../shared/protocol'
import { useI18n } from '../i18n'
import { ProvidersPanel } from './ProvidersPanel'
import { SitePermissionsPanel } from './SitePermissionsPanel'
import './settings-panel.css'

interface AdblockStatus {
  enabled: boolean
  domains: number
  regex: number
  cosmetic: number
}

const TITLES: Record<SettingsSection, I18nKey> = {
  browser: 'settings.page.browser', appearance: 'settings.page.appearance', downloads: 'settings.page.downloads',
  privacy: 'settings.page.privacy', ai: 'settings.page.ai', extensions: 'settings.features', about: 'settings.about'
}

function SettingRow({ id, label, children }: { id: string; label: string; children: ReactNode }): React.JSX.Element {
  return <div id={id} className="setp-row" tabIndex={-1}>
    <div className="setp-label">{label}</div>
    {children}
  </div>
}

/**
 * 浏览器设置：用户侧唯一的调节面。
 *
 * 这里只放"用户自己也要能改"的东西——AI 能改的每一项，用户都必须有同样的开关，
 * 否则能力就不对称了。密码库不在此列（见 vault 的红线）。
 */
export function SettingsPanel({ section, onSection }: { section: SettingsSection; onSection: (section: SettingsSection) => void }): React.JSX.Element {
  const { t } = useI18n()
  const body = useRef<HTMLElement>(null)
  const [query, setQuery] = useState('')
  const [pendingFocus, setPendingFocus] = useState<{ section: SettingsSection; id: string } | null>(null)
  const [engine, setEngine] = useState('')
  const [engines, setEngines] = useState<Array<{ key: string; name: string }>>([])
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system')
  const [background, setBackground] = useState<StartPageBackground | null>(null)
  const [language, setLanguage] = useState<LangSetting>('system')
  const [downloadConfirm, setDownloadConfirm] = useState(false)
  const [autoContinueRounds, setAutoContinueRounds] = useState(0)
  const [preferencesReady, setPreferencesReady] = useState(false)
  const [adblock, setAdblock] = useState<AdblockStatus | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [consents, setConsents] = useState<Array<{ actor: string; origin: string }>>([])
  const [trusted, setTrusted] = useState(false)
  const [rulesNote, setRulesNote] = useState('')
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<{ state: string; version?: string; error?: string }>({
    state: 'idle'
  })
  const [updating, setUpdating] = useState(false)
  const [features, setFeatures] = useState<FeatureInfo[]>([])
  const [featureErrors, setFeatureErrors] = useState<string[]>([])
  const [featureNote, setFeatureNote] = useState('')
  const [installingFeature, setInstallingFeature] = useState(false)

  useEffect(() => {
    void Promise.all([
      window.cobrowse.searchEngineGet(),
      window.cobrowse.getTheme(),
      window.cobrowse.languageGet(),
      window.cobrowse.downloadConfirmGet(),
      window.cobrowse.agentAutoContinueGet()
    ])
      .then(([search, appearance, locale, download, autoContinue]) => {
        setEngine(search.engine)
        setEngines(search.engines)
        setTheme(appearance.theme)
        setLanguage(locale.language as LangSetting)
        setDownloadConfirm(download.enabled)
        setAutoContinueRounds(autoContinue.rounds)
        setPreferencesReady(true)
      }).catch(() => setNote(t('settings.saveFailed')))
    const offSearch = window.cobrowse.onSearchEngineChanged(setEngine)
    return offSearch
  }, [t])

  useEffect(() => { body.current?.scrollTo(0, 0) }, [section])
  useEffect(() => {
    if (section !== 'appearance') return
    let active = true
    void window.cobrowse.startBackgroundGet().then(value => {
      if (active) setBackground(value)
    }).catch(() => { if (active) setNote(t('settings.saveFailed')) })
    return () => { active = false }
  }, [section, t])
  useEffect(() => {
    if (!pendingFocus || pendingFocus.section !== section) return
    const control = document.getElementById(pendingFocus.id)
    control?.scrollIntoView({ block: 'center' })
    control?.focus({ preventScroll: true })
    setPendingFocus(null)
  }, [pendingFocus, section])

  const savePreference = async (action: () => Promise<{ ok: boolean; error?: string }>, finish: () => void): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const result = await action()
      if (result.ok) { finish(); setNote('') }
      else setNote(result.error ?? t('settings.saveFailed'))
    } catch { setNote(t('settings.saveFailed')) }
    finally { setBusy(false) }
  }

  const changeBackground = async (action: () => Promise<StartPageBackgroundResult>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setNote('')
    try {
      const result = await action()
      if (result.ok) {
        setBackground(result.background)
        // 起始页与设置页同处一个渲染进程：广播一次，已打开的起始页立即换背景。
        window.dispatchEvent(new Event('duplex:start-background-changed'))
      }
      else if (!result.canceled) setNote(result.error ?? t('settings.saveFailed'))
    } catch {
      setNote(t('settings.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void window.cobrowse.appVersion().then((info) => setVersion(info.version))
    void window.cobrowse.updateStatus().then(setUpdate)
  }, [])

  const checkUpdate = async (): Promise<void> => {
    setUpdating(true)
    try {
      setUpdate(await window.cobrowse.updateCheck())
    } finally {
      setUpdating(false)
    }
  }

  const downloadUpdate = async (): Promise<void> => {
    setUpdating(true)
    try {
      setUpdate(await window.cobrowse.updateDownload())
    } finally {
      setUpdating(false)
    }
  }

  // 发现新版本后自动轮询状态：模块是拉取式的，不轮询就永远停在 "available"
  useEffect(() => {
    if (update.state !== 'available' && update.state !== 'downloading') return
    const timer = window.setInterval(() => {
      void window.cobrowse.updateStatus().then(setUpdate)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [update.state])

  const installUpdate = async (): Promise<void> => {
    const result = await window.cobrowse.updateInstall()
    // 安装没启动（例如还没到 ready）必须给反馈，不能静默
    if (!result.ok) setNote(t('settings.updateInstallFailed'))
  }

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setAdblock(await window.cobrowse.settingsAdblockStatus())
      setConsents((await window.cobrowse.settingsConsents()).consents ?? [])
      setTrusted((await window.cobrowse.settingsConsentTrust()).trusted ?? false)
    } catch {
      setAdblock(null)
    }
  }, [])

  const refreshFeatures = useCallback(async (): Promise<void> => {
    try {
      const result = await window.cobrowse.featuresList()
      setFeatures(result.features)
      setFeatureErrors(result.errors ?? [])
    } catch {
      setFeatures([])
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    void refreshFeatures()
  }, [refreshFeatures])

  const toggleFeature = async (feature: FeatureInfo): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const result = await window.cobrowse.featuresSetEnabled(
        feature.manifest.id,
        !feature.enabled
      )
      setFeatures(result.features ?? [])
      setFeatureNote(
        result.ok ? '' : result.error ?? t('settings.featureToggleFailed', { err: '?' })
      )
      await refreshFeatures()
    } finally {
      setBusy(false)
    }
  }

  const installFeature = async (): Promise<void> => {
    if (installingFeature) return
    setInstallingFeature(true)
    try {
      const result = await window.cobrowse.featuresInstallFolder()
      if (result.canceled) return
      setFeatures(result.features ?? [])
      if (result.ok && result.feature) {
        setFeatureNote(
          t('settings.featureInstalled', { name: result.feature.manifest.name })
        )
      } else {
        setFeatureNote(
          t('settings.featureInstallFailed', { err: result.error ?? '?' })
        )
      }
      await refreshFeatures()
    } catch (error) {
      setFeatureNote(
        t('settings.featureInstallFailed', { err: (error as Error)?.message ?? '?' })
      )
    } finally {
      setInstallingFeature(false)
    }
  }

  const toggleAdblock = async (): Promise<void> => {
    if (!adblock || busy) return
    setBusy(true)
    try {
      const result = await window.cobrowse.settingsAdblockSet(!adblock.enabled)
      setNote(result.ok ? '' : (result.error ?? 'failed'))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const refreshRules = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setRulesNote(t('settings.refreshing'))
    try {
      const result = await window.cobrowse.settingsAdblockRefresh()
      setRulesNote(
        t('settings.refreshed', {
          domains: result.domains,
          regex: result.regex,
          cosmetic: result.cosmetic
        })
      )
      await refresh()
    } catch {
      setRulesNote(t('settings.refreshFailed'))
    } finally {
      setBusy(false)
    }
  }

  const restore = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const result = await window.cobrowse.settingsRestorePreAi()
      setNote(
        result.ok
          ? t('settings.restoreDone')
          : t('settings.restoreFailed', { err: result.error ?? '?' })
      )
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const rulesLine = adblock
    ? adblock.domains === 0 && adblock.regex === 0
      ? t('settings.adblockEmpty')
      : t('settings.adblockRules', { domains: adblock.domains, regex: adblock.regex })
    : ''

  const entries: Array<{ section: SettingsSection; id: string; label: string; keywords?: string }> = [
    { section: 'browser', id: 'settings-search-engine', label: t('settings.page.searchEngine'), keywords: engines.map(item => item.name).join(' ') },
    { section: 'browser', id: 'settings-default-browser', label: t('menu.defaultBrowser') },
    { section: 'browser', id: 'settings-import-bookmarks', label: t('settings.page.import'), keywords: '收藏夹 favorites bookmarks' },
    { section: 'browser', id: 'settings-shortcuts', label: t('menu.shortcuts') },
    { section: 'appearance', id: 'settings-theme', label: t('settings.page.theme'), keywords: '深色 浅色 dark light' },
    { section: 'appearance', id: 'settings-start-background', label: t('settings.background.label'), keywords: '壁纸 图片 wallpaper image' },
    { section: 'appearance', id: 'settings-language', label: t('settings.page.language'), keywords: '简体中文 English language' },
    { section: 'downloads', id: 'settings-download-confirm', label: t('settings.page.downloadConfirm') },
    { section: 'privacy', id: 'settings-adblock', label: t('settings.adblock') },
    { section: 'privacy', id: 'settings-permissions', label: t('settings.page.permissions'), keywords: 'Cookie 权限 permissions' },
    { section: 'privacy', id: 'settings-consent', label: t('settings.consents') },
    { section: 'privacy', id: 'settings-restore', label: t('settings.restore') },
    { section: 'ai', id: 'settings-providers', label: t('settings.page.ai'), keywords: '模型 接口 图片 provider Responses DeepSeek' },
    { section: 'ai', id: 'settings-ai-shortcuts', label: t('shortcuts.permission'), keywords: '允许 批准 读取 拒绝 权限 approve permission deny' },
    { section: 'ai', id: 'settings-emergency', label: t('menu.stopKeys'), keywords: '急停 暂停 恢复' },
    { section: 'ai', id: 'settings-auto-continue', label: t('menu.autoContinue') },
    { section: 'extensions', id: 'settings-extensions', label: t('settings.features') },
    { section: 'about', id: 'settings-about', label: t('settings.about'), keywords: t('settings.updateCheck') }
  ]
  const needle = query.trim().toLocaleLowerCase()
  const results = entries.filter(entry => `${entry.label} ${t(TITLES[entry.section])} ${entry.keywords ?? ''}`.toLocaleLowerCase().includes(needle))
  const quickIds = ['settings-search-engine', 'settings-download-confirm', 'settings-permissions', 'settings-providers']
  const jump = (entry: typeof entries[number]): void => {
    setQuery('')
    setPendingFocus(entry)
    onSection(entry.section)
  }

  return (
    <div className="setp settings-page">
      <nav className="settings-nav" aria-label={t('settings.title')}>
        <h1>{t('settings.title')}</h1>
        {SETTINGS_SECTIONS.map(item => <button type="button" key={item} data-section={item}
          aria-current={item === section && !needle ? 'page' : undefined}
          onClick={() => { setQuery(''); onSection(item) }}>{t(TITLES[item])}</button>)}
      </nav>
      <main className="settings-main" ref={body}>
        <header className="settings-header">
          <h2 className="settings-heading">{t(needle ? 'settings.page.results' : TITLES[section])}</h2>
          <div className="settings-search">
            <input type="search" autoFocus aria-label={t('settings.page.search')} placeholder={t('settings.page.search')}
              value={query} onChange={event => setQuery(event.target.value)} />
          </div>
        </header>
        {needle ? <section className="settings-card settings-results" aria-label={t('settings.page.results')}>
          {results.length === 0 ? <p>{t('lib.noMatch')}</p> : results.map(entry => <button key={entry.id} type="button" onClick={() => jump(entry)}>
            <strong>{entry.label}</strong><span>{t(TITLES[entry.section])}</span>
          </button>)}
        </section> : <>
          <div className="settings-quick" aria-label={t('settings.page.quick')}>
            <span>{t('settings.page.quick')}</span>
            {quickIds.map(id => entries.find(entry => entry.id === id)).map(entry => entry &&
              <button type="button" key={entry.id} onClick={() => jump(entry)}>{entry.label}</button>)}
          </div>
          <div className="settings-card">
      {section === 'browser' && <>
        <SettingRow id="settings-search-engine" label={t('settings.page.searchEngine')}>
          <select aria-label={t('settings.page.searchEngine')} value={engine} disabled={!preferencesReady || busy}
            onChange={event => { const next = event.target.value; void savePreference(() => window.cobrowse.searchEngineSet(next), () => setEngine(next)) }}>
            {engines.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
          </select>
        </SettingRow>
        <SettingRow id="settings-default-browser" label={t('menu.defaultBrowser')}>
          <button className="setp-btn" onClick={() => void window.cobrowse.tabAction({ type: 'defaultBrowser' })}>{t('settings.page.systemSettings')}</button>
        </SettingRow>
        <SettingRow id="settings-import-bookmarks" label={t('settings.page.import')}>
          <button className="setp-btn" onClick={() => {
            void window.cobrowse.bookmarkImport().then(result => {
              if (result.canceled) return
              setNote(result.ok ? t('settings.page.imported', { n: result.added ?? 0 }) : result.error ?? t('settings.saveFailed'))
            }).catch(() => setNote(t('settings.saveFailed')))
          }}>{t('settings.page.chooseFile')}</button>
        </SettingRow>
        <SettingRow id="settings-shortcuts" label={t('menu.shortcuts')}>
          <button className="setp-btn" onClick={() => window.dispatchEvent(new Event('duplex:open-shortcuts'))}>{t('lib.edit')}</button>
        </SettingRow>
      </>}
      {section === 'appearance' && <>
        <SettingRow id="settings-theme" label={t('settings.page.theme')}>
          <select aria-label={t('settings.page.theme')} value={theme} disabled={!preferencesReady || busy}
            onChange={event => { const next = event.target.value as typeof theme; void savePreference(() => window.cobrowse.setTheme(next), () => setTheme(next)) }}>
            <option value="system">{t('settings.page.system')}</option><option value="light">{t('settings.page.light')}</option><option value="dark">{t('settings.page.dark')}</option>
          </select>
        </SettingRow>
        <SettingRow id="settings-start-background" label={t('settings.background.label')}>
          <div className="setp-background-controls">
            <div className="setp-background-actions">
              <select aria-label={t('settings.background.label')} value={background?.mode ?? DEFAULT_START_PAGE_BACKGROUND_MODE} disabled={!background || busy}
                onChange={event => {
                  const mode = event.target.value as StartPageBackgroundMode
                  void changeBackground(() => window.cobrowse.startBackgroundSet(mode))
                }}>
                <option value="none">{t('settings.background.none')}</option>
                <option value="default">{t('settings.background.default')}</option>
                {background?.custom && <option value="custom">{t('settings.background.custom')}</option>}
              </select>
              <button className="setp-btn" disabled={!background || busy}
                onClick={() => void changeBackground(window.cobrowse.startBackgroundPick)}>
                {t('settings.background.choose')}
              </button>
            </div>
            {background?.mode === 'custom' && background.custom && (
              <div className="setp-background-preview">
                <img src={background.custom.src} alt="" />
                <span title={background.custom.name}>{background.custom.name}</span>
              </div>
            )}
          </div>
        </SettingRow>
        <SettingRow id="settings-language" label={t('settings.page.language')}>
          <select aria-label={t('settings.page.language')} value={language} disabled={!preferencesReady || busy}
            onChange={event => { const next = event.target.value as LangSetting; void savePreference(() => window.cobrowse.languageSet(next), () => setLanguage(next)) }}>
            <option value="system">{t('settings.page.system')}</option><option value="zh">简体中文</option><option value="en">English</option>
          </select>
        </SettingRow>
      </>}
      {section === 'downloads' && <SettingRow id="settings-download-confirm" label={t('settings.page.downloadConfirm')}>
        <button className={`setp-switch ${downloadConfirm ? 'on' : ''}`} role="switch" aria-checked={downloadConfirm}
          aria-label={t('settings.page.downloadConfirm')} disabled={!preferencesReady || busy}
          onClick={() => void savePreference(() => window.cobrowse.downloadConfirmSet(!downloadConfirm), () => setDownloadConfirm(!downloadConfirm))}>
          {t(downloadConfirm ? 'settings.on' : 'settings.off')}
        </button>
      </SettingRow>}
      {section === 'ai' && <>
        <div className="settings-embedded" id="settings-providers" tabIndex={-1}>
          <ProvidersPanel embedded onClose={() => undefined} onChanged={() => window.dispatchEvent(new Event('duplex:providers-changed'))} />
        </div>
        <SettingRow id="settings-ai-shortcuts" label={t('shortcuts.permission')}>
          <button className="setp-btn" onClick={() => window.dispatchEvent(new Event('duplex:open-shortcuts'))}>{t('lib.edit')}</button>
        </SettingRow>
        <SettingRow id="settings-emergency" label={t('menu.stopKeys')}>
          <button className="setp-btn" onClick={() => window.dispatchEvent(new Event('duplex:open-stopkeys'))}>{t('lib.edit')}</button>
        </SettingRow>
        <SettingRow id="settings-auto-continue" label={t('menu.autoContinue')}>
          <select aria-label={t('menu.autoContinue')} value={autoContinueRounds} disabled={!preferencesReady || busy}
            onChange={event => {
              const rounds = Number(event.target.value)
              void savePreference(() => window.cobrowse.agentAutoContinueSet(rounds), () => setAutoContinueRounds(rounds))
            }}>
            <option value={0}>{t('menu.autoContinueOff')}</option>
            {[1, 2, 3, 4, 5].map(rounds => <option key={rounds} value={rounds}>{t('menu.autoContinueN', { n: rounds })}</option>)}
          </select>
        </SettingRow>
      </>}
      {section === 'privacy' && <>
      <div className="setp-row" id="settings-adblock" tabIndex={-1}>
        <div className="setp-main">
          <div className="setp-label">{t('settings.adblock')}</div>
          <div className="setp-hint">{t('settings.adblockHint')}</div>
          {rulesLine && <div className="setp-hint">{rulesLine}</div>}
          <div className="setp-inline">
            <button className="setp-btn" disabled={busy} onClick={() => void refreshRules()}>
              {t('settings.refreshRules')}
            </button>
            {rulesNote && <span className="setp-hint">{rulesNote}</span>}
          </div>
        </div>
        <button
          className={`setp-switch ${adblock?.enabled ? 'on' : ''}`}
          disabled={busy || !adblock}
          onClick={() => void toggleAdblock()}
        >
          {adblock?.enabled ? t('settings.on') : t('settings.off')}
        </button>
      </div>

      <div className="setp-row" id="settings-restore" tabIndex={-1}>
        <div className="setp-main">
          <div className="setp-label">{t('settings.restore')}</div>
          <div className="setp-hint">{t('settings.restoreHint')}</div>
        </div>
        <button className="setp-btn" disabled={busy} onClick={() => void restore()}>
          ↺
        </button>
      </div>

      <div className="settings-embedded" id="settings-permissions" tabIndex={-1}>
        <h3>{t('settings.page.permissions')}</h3>
        <SitePermissionsPanel embedded onClose={() => undefined} />
      </div>
      <div className="setp-row" id="settings-consent" tabIndex={-1}>
        <div className="setp-main">
          <div className="setp-label">{t('settings.consents')}</div>
          <div className="setp-hint">{t('settings.consentsHint')}</div>
          <div className="setp-hint">
            {trusted ? t('settings.trustModeOn') : t('settings.trustMode')}
            {' '}
            <button
              className="setp-btn"
              disabled={busy}
              title={t('settings.trustModeHint')}
              onClick={() => {
                void (async () => {
                  setBusy(true)
                  try {
                    const result = await window.cobrowse.settingsSetConsentTrust(!trusted)
                    if (result.ok) setTrusted(result.trusted)
                    else if (!result.canceled) setNote(t('settings.saveFailed'))
                  } finally {
                    setBusy(false)
                  }
                })()
              }}
            >
              {trusted ? t('settings.trustModeOff') : t('settings.trustModeEnable')}
            </button>
          </div>
          {consents.length === 0 ? (
            <div className="setp-hint">{t('settings.consentsEmpty')}</div>
          ) : (
            <div className="setp-consents">
              {consents.map(({ actor, origin }) => (
                <span className="setp-consent" key={`${actor}\u0000${origin}`}>
                  <span title={t('settings.consentsRequester', { agent: actor })}>{actor}</span>
                  {' · '}
                  {origin}
                  <button
                    className="setp-consent-x"
                    disabled={busy}
                    title={t('settings.revoke')}
                    onClick={() => {
                      void (async () => {
                        setBusy(true)
                        try {
                          await window.cobrowse.settingsConsentRevoke(actor, origin)
                          await refresh()
                        } finally {
                          setBusy(false)
                        }
                      })
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      </>}
      {section === 'extensions' && <>
      <div className="setp-row" id="settings-extensions" tabIndex={-1}>
        <div className="setp-main">
          <div className="setp-label">{t('settings.features')}</div>
          <div className="setp-hint">{t('settings.featuresHint')}</div>
          <div className="setp-hint">
            {t('settings.featureEnabledCount', {
              enabled: features.filter((feature) => feature.enabled).length,
              total: features.length
            })}
          </div>
          <div className="setp-inline">
            <button
              className="setp-btn"
              disabled={installingFeature}
              onClick={() => void installFeature()}
            >
              {installingFeature
                ? t('settings.featureInstalling')
                : t('settings.featureInstall')}
            </button>
          </div>
          {featureErrors.length > 0 && (
            <div className="setp-hint" title={featureErrors.join('\n')}>
              {featureErrors.slice(-3).join(' · ')}
            </div>
          )}
        </div>
      </div>

      {features.length === 0 ? (
        <div className="setp-row">
          <div className="setp-main">
            <div className="setp-hint">{t('settings.featureEmpty')}</div>
          </div>
        </div>
      ) : (
        features.map((feature) => {
          const builtinLabel = feature.builtin
            ? t('settings.featureBuiltin')
            : t('settings.featureExternal')
          const tools = feature.manifest.contributes.tools ?? []
          return (
            <div className="setp-row" key={feature.manifest.id}>
              <div className="setp-main">
                <div className="setp-label">
                  {feature.manifest.name}
                  <span
                    style={{
                      marginLeft: 6,
                      fontSize: 10,
                      padding: '1px 5px',
                      borderRadius: 6,
                      border: '1px solid var(--line-soft)',
                      opacity: 0.8
                    }}
                  >
                    {builtinLabel}
                  </span>
                  {feature.manifest.recommended && (

                    <span

                      style={{

                        marginLeft: 6,

                        fontSize: 10,

                        padding: '1px 5px',

                        borderRadius: 6,

                        border: '1px solid var(--accent-warm)',

                        color: 'var(--accent-warm)'

                      }}

                    >

                      {t('settings.featureRecommended')}

                    </span>

                  )}

                  <span style={{ marginLeft: 6, fontSize: 10, opacity: 0.6 }}>

                    v{feature.manifest.version}

                  </span>
                </div>
                <div className="setp-hint">{feature.manifest.description}</div>
                {tools.length > 0 && (
                  <div className="setp-hint">
                    {t('settings.featureTools', { tools: tools.join(', ') })}
                  </div>
                )}
                {feature.manifest.contributes.statusCard && (
                  <div className="setp-hint">{t('settings.featureStatusCard')}</div>
                )}
                {feature.dir && (
                  <div className="setp-hint" style={{ wordBreak: 'break-all' }}>
                    {t('settings.featureDir')}: {feature.dir}
                  </div>
                )}
              </div>
              <button
                className={`setp-switch ${feature.enabled ? 'on' : ''}`}
                disabled={busy}
                onClick={() => void toggleFeature(feature)}
              >
                {feature.enabled ? t('settings.on') : t('settings.off')}
              </button>
            </div>
          )
        })
      )}

      </>}
      {section === 'about' && <div className="setp-row" id="settings-about" tabIndex={-1}>
        <div className="setp-main">
          <div className="setp-label">{t('settings.about')}</div>
          <div className="setp-hint">
            {t('settings.version', { version: version || '—' })} ·{' '}
            {update.state === 'disabled'
              ? t('settings.updateDisabled')
              : update.state === 'ready'
                ? t('settings.updateReady', { version: update.version ?? '' })
                : update.state === 'available' || update.state === 'downloading'
                  ? t('settings.updateDownloading', { version: update.version ?? '' })
                  : update.state === 'error'
                    ? t('settings.updateError', { err: update.error ?? '?' })
                    : update.state === 'none'
                      ? t('settings.updateNone')
                      : t('settings.updateIdle')}
          </div>
          <div className="setp-inline">
            <button className="setp-btn" disabled={updating} onClick={() => void checkUpdate()}>
              {t('settings.updateCheck')}
            </button>
            {update.state === 'ready' && (
              <button className="setp-btn" onClick={() => void installUpdate()}>
                {t('settings.updateInstall')}
              </button>
            )}
          </div>
        </div>
      </div>}

      {note && <div className="setp-note">{note}</div>}
      {featureNote && <div className="setp-note">{featureNote}</div>}
          </div>
        </>}
      </main>
    </div>
  )
}
