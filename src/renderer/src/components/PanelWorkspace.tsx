import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { CODEX_BROWSER_PERMISSION_LEVELS, isCodexBrowserPermissionLevel,
  type BrowserPermissionProfile, type CodexBrowserPermissionLevel } from '../../../shared/codex-browser-permissions'
import { useI18n } from '../i18n'
import './workspace-tray.css'

export function PanelWorkspace({ profile, children }: { profile: BrowserPermissionProfile; children?: ReactNode }) {
  const { t } = useI18n()
  const hintId = useId()
  const [level, setLevel] = useState<CodexBrowserPermissionLevel | null>(null)
  const [saving, setSaving] = useState(false)
  const [pendingDangerous, setPendingDangerous] = useState(false)
  const [error, setError] = useState<'ext.saveFailed' | 'ext.dangerousNotEnabled' | null>(null)
  const selectRef = useRef<HTMLSelectElement | null>(null)
  const confirmRef = useRef<HTMLButtonElement | null>(null)

  // 二次确认是行内块而不是模态框：出现时把焦点移到确认按钮，取消则还给下拉。
  useEffect(() => {
    if (pendingDangerous) confirmRef.current?.focus()
  }, [pendingDangerous])
  const cancelDangerous = (): void => {
    setPendingDangerous(false)
    selectRef.current?.focus()
  }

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
  const applyLevel = async (value: CodexBrowserPermissionLevel): Promise<void> => {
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
      setPendingDangerous(false)
    }
  }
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
        <select ref={selectRef} id={`${profile}-browser-permission`} className="model-select"
          aria-describedby={hintId} value={pendingDangerous ? 'dangerous' : (level ?? 'minimal')}
          disabled={level === null || saving}
          onChange={event => {
            const value = event.currentTarget.value
            if (!isCodexBrowserPermissionLevel(value) || saving) return
            // 高危模式必须二次确认，不能一次点击就生效。
            if (value === 'dangerous' && level !== 'dangerous') {
              setPendingDangerous(true)
              return
            }
            void applyLevel(value)
          }}>
          {CODEX_BROWSER_PERMISSION_LEVELS.map(value =>
            <option key={value} value={value}>{t(`ext.browserPermission.${value}`)}</option>)}
        </select>
        {pendingDangerous && <div className="ws-dangerous-confirm" role="group"
          aria-label={t('ext.browserPermission.dangerous')}
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancelDangerous() } }}>
          <p role="alert">{t('ext.browserPermission.dangerous.hint')}</p>
          <div className="ws-dangerous-confirm__actions">
            <button ref={confirmRef} type="button" className="send-btn" disabled={saving}
              onClick={() => void applyLevel('dangerous')}>{t('ext.dangerousConfirmButton')}</button>
            <button type="button" className="ws-btn" disabled={saving}
              onClick={cancelDangerous}>{t('common.cancel')}</button>
          </div>
        </div>}
        <small id={hintId} className={`ws-permission-hint${level === 'dangerous' ? ' ws-permission-dangerous' : ''}`}
          role={error ? 'alert' : undefined}>
          {error ? t(error) : t(`ext.browserPermission.${level ?? 'minimal'}.hint`)}
        </small>
      </section>
      {children}
    </div>
  </details>
}
