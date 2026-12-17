import { useEffect, useId, useState, type ReactNode } from 'react'
import { CODEX_BROWSER_PERMISSION_LEVELS, isCodexBrowserPermissionLevel,
  type BrowserPermissionProfile, type CodexBrowserPermissionLevel } from '../../../shared/codex-browser-permissions'
import { useI18n } from '../i18n'
import './workspace-tray.css'

export function PanelWorkspace({ profile, children }: { profile: BrowserPermissionProfile; children?: ReactNode }) {
  const { t } = useI18n()
  const hintId = useId()
  const [level, setLevel] = useState<CodexBrowserPermissionLevel | null>(null)
  const [saving, setSaving] = useState(false)
  const [bridge, setBridge] = useState<number | 'checking' | 'failed' | null>(null)
  const [error, setError] = useState<'ext.saveFailed' | 'ext.dangerousNotEnabled' | null>(null)

  useEffect(() => {
    let active = true
    let received = false
    const off = window.cobrowse.onBrowserPermissionChanged((source, value) => {
      if (source !== profile) return
      received = true
      setLevel(value)
      setError(null)
    })
    void window.cobrowse.browserPermissionGet(profile).then(value => {
      if (!active || received) return
      setLevel(value)
      if (value === null) setError('ext.saveFailed')
    }).catch(() => { if (active && !received) setError('ext.saveFailed') })
    return () => { active = false; off() }
  }, [profile])

  const modeLabel = t(`ext.browserPermission.${level ?? 'minimal'}`)
  return <details className="panel-workspace">
    <summary>
      <span className="ws-summary-title">{t('panel.workspace')}</span>
      {level !== null && <span className="ws-permission-badge" data-level={level}>{modeLabel}</span>}
    </summary>
    <div className="ws-tray">
      <section className="ws-card ws-card--permission">
        <label className="ws-card-title" htmlFor={`${profile}-browser-permission`}
          title={t(profile === 'external' ? 'ext.permissionSharedScope' : profile === 'builtin' ? 'ext.browserPermission' : 'ext.permissionManagedScope')}>
          {t('ext.browserPermission')}
        </label>
        <select id={`${profile}-browser-permission`} className="model-select"
          aria-describedby={hintId} value={level ?? 'minimal'} disabled={level === null || saving}
          onChange={async event => {
            const value = event.currentTarget.value
            if (!isCodexBrowserPermissionLevel(value) || saving) return
            setSaving(true)
            setError(null)
            try {
              if (!await window.cobrowse.browserPermissionSet(profile, value)) {
                setError(value === 'dangerous' ? 'ext.dangerousNotEnabled' : 'ext.saveFailed')
              }
            } catch {
              setError('ext.saveFailed')
            } finally {
              setSaving(false)
            }
          }}>
          {CODEX_BROWSER_PERMISSION_LEVELS.map(value =>
            <option key={value} value={value}>{t(`ext.browserPermission.${value}`)}</option>)}
        </select>
        <small id={hintId} className={`ws-permission-hint${level === 'dangerous' ? ' ws-permission-dangerous' : ''}`}
          role={error ? 'alert' : undefined}>
          {error ? t(error) : t(`ext.browserPermission.${level ?? 'minimal'}.hint`)}
        </small>
      </section>
      {profile !== 'builtin' && <section className="ws-card ws-card--permission">
        <div className="ws-card-head">
          <span className="ws-card-title">{t('ext.bridgeTitle')}</span>
          <button type="button" className="model-sync" disabled={bridge === 'checking'} onClick={async () => {
            setBridge('checking')
            try {
              const result = await window.cobrowse.checkBrowserBridge()
              setBridge(result.ok && result.count ? result.count : 'failed')
            } catch { setBridge('failed') }
          }}>{t(bridge === 'checking' ? 'ext.cliTesting' : 'ext.bridgeTest')}</button>
        </div>
        <small className="ws-permission-hint" role="status">
          {typeof bridge === 'number' ? t('ext.bridgeReady', { n: bridge }) : bridge === 'failed' ? t('ext.bridgeFailed') :
            t(profile === 'gemini' || profile === 'qwen' || profile === 'external' ? 'ext.bridgeManual' : 'ext.bridgeAuto')}
        </small>
      </section>}
      {children}
    </div>
  </details>
}
