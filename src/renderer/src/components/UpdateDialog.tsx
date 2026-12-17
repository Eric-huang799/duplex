import { useEffect, useState } from 'react'
import { useI18n } from '../i18n'

type Stage = 'prompt' | 'confirmIgnore' | 'downloading' | 'ready' | 'error'

/**
 * 主界面的更新弹窗（不属于 AI 面板）。
 * 发现新版本时由用户选择更新/暂不更新；勾选「不再提醒」会先二次确认，
 * 并明确告知设置里的手动检查入口。
 */
export function UpdateDialog({
  version,
  onDismiss,
  onReady
}: {
  version: string
  onDismiss: (ignore: boolean) => void
  onReady: (version: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [stage, setStage] = useState<Stage>('prompt')
  const [remember, setRemember] = useState(false)
  const [percent, setPercent] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    if (stage !== 'downloading') return
    let alive = true
    const timer = window.setInterval(() => {
      void window.cobrowse.updateStatus().then((status) => {
        if (!alive) return
        if (typeof status.percent === 'number') setPercent(status.percent)
        if (status.state === 'ready') {
          setPercent(100)
          setStage('ready')
          onReady(version)
        } else if (status.state === 'error') {
          setError(status.error ?? t('update.errorUnknown'))
          setStage('error')
        }
      })
    }, 800)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [stage, version, onReady, t])

  const startUpdate = async (): Promise<void> => {
    setStage('downloading')
    setPercent(0)
    setError('')
    const status = await window.cobrowse.updateDownload()
    if (status.state === 'ready') {
      setPercent(100)
      setStage('ready')
      onReady(status.version ?? version)
    } else if (status.state === 'error') {
      setError(status.error ?? t('update.errorUnknown'))
      setStage('error')
    }
  }

  const dismiss = (): void => {
    if (remember) setStage('confirmIgnore')
    else onDismiss(false)
  }

  return (
    <div className="update-dialog-backdrop" role="presentation">
      <div className="update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-dialog-title">
        <div className="update-dialog__head">
          <div>
            <div className="update-dialog__eyebrow">{t('update.eyebrow')}</div>
            <h2 id="update-dialog-title">
              {stage === 'confirmIgnore'
                ? t('update.confirmTitle', { version })
                : t('update.dialogTitle', { version })}
            </h2>
          </div>
          {stage !== 'confirmIgnore' && (
            <button
              type="button"
              className="update-dialog__close"
              aria-label={t('common.close')}
              onClick={() => onDismiss(false)}
            >
              ×
            </button>
          )}
        </div>

        {stage === 'prompt' && (
          <>
            <p className="update-dialog__text">{t('update.body')}</p>
            <div className="update-dialog__actions">
              <button type="button" className="update-dialog__later" onClick={dismiss}>
                {t('update.later')}
              </button>
              <button type="button" className="update-dialog__primary" onClick={() => void startUpdate()}>
                {t('update.now')}
              </button>
            </div>
            <label className="update-dialog__remember">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              {t('update.remember')}
            </label>
          </>
        )}

        {stage === 'confirmIgnore' && (
          <>
            <p className="update-dialog__text">{t('update.confirmBody', { version })}</p>
            <p className="update-dialog__hint">{t('update.manualHint')}</p>
            <div className="update-dialog__actions">
              <button type="button" className="update-dialog__later" onClick={() => setStage('prompt')}>
                {t('update.back')}
              </button>
              <button type="button" className="update-dialog__primary" onClick={() => onDismiss(true)}>
                {t('update.confirmYes')}
              </button>
            </div>
          </>
        )}

        {stage === 'downloading' && (
          <>
            <p className="update-dialog__text">{t('update.downloading', { percent })}</p>
            <div className="update-dialog__progress" aria-hidden="true">
              <span style={{ width: `${Math.max(2, Math.min(100, percent))}%` }} />
            </div>
            <p className="update-dialog__hint">{t('update.downloadHint')}</p>
          </>
        )}

        {stage === 'ready' && (
          <>
            <p className="update-dialog__text">{t('update.readyBody', { version })}</p>
            <div className="update-dialog__actions">
              <button type="button" className="update-dialog__later" onClick={() => onDismiss(false)}>
                {t('update.later')}
              </button>
              <button
                type="button"
                className="update-dialog__primary"
                onClick={() => void window.cobrowse.updateInstall()}
              >
                {t('update.restart')}
              </button>
            </div>
          </>
        )}

        {stage === 'error' && (
          <>
            <p className="update-dialog__text">{t('update.error', { err: error })}</p>
            <div className="update-dialog__actions">
              <button type="button" className="update-dialog__later" onClick={() => onDismiss(false)}>
                {t('common.close')}
              </button>
              <button type="button" className="update-dialog__primary" onClick={() => void startUpdate()}>
                {t('update.retry')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
