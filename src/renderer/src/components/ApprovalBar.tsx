import { useEffect, useState } from 'react'
import { APPROVAL_MODES, type ApprovalMode } from '../../../shared/approval'
import { useI18n } from '../i18n'

const MODE_LABEL = {
  strict: 'approval.strict',
  critical: 'approval.critical',
  auto: 'approval.auto'
} as const

const MODE_HINT = {
  strict: 'approval.strictHint',
  critical: 'approval.criticalHint',
  auto: 'approval.autoHint'
} as const

export function ApprovalBar(): React.JSX.Element {
  const { t } = useI18n()
  const [mode, setMode] = useState<ApprovalMode>('strict')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    void window.cobrowse.approvalGet().then((result) => {
      if (alive) setMode(result.mode)
    })
    const off = window.cobrowse.onApprovalChanged((next) => setMode(next))
    return () => {
      alive = false
      off()
    }
  }, [])

  const apply = async (next: ApprovalMode): Promise<void> => {
    if (saving || next === mode) return
    setSaving(true)
    const before = mode
    setMode(next)
    const result = await window.cobrowse.approvalSet(next)
    if (!result.ok) setMode(before)
    setSaving(false)
  }

  return (
    <div className="approval-bar" title={t('approval.scopeHint')}>
      <span className="approval-bar__label">{t('approval.label')}</span>
      <div className="approval-bar__seg" role="group" aria-label={t('approval.label')}>
        {APPROVAL_MODES.map((item) => (
          <button
            key={item}
            type="button"
            className={item === mode ? 'on' : undefined}
            title={t(MODE_HINT[item])}
            aria-pressed={item === mode}
            disabled={saving}
            onClick={() => void apply(item)}
          >
            {t(MODE_LABEL[item])}
          </button>
        ))}
      </div>
      <span className="approval-bar__hint">{t(MODE_HINT[mode])}</span>
    </div>
  )
}
