import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'

/**
 * 运行中的水豚小剧场。
 *
 * 默认只显示真实进度（已用秒数）；无厘头句子由随机函数决定何时出现、
 * 出现哪一句。一次显示 3.5–4.5 秒，之后回到静默；两次之间隔 10–25 秒。
 * 这样短任务通常一句都看不到，长任务才会偶尔冒一句。
 */

const QUIPS = [
  'quip.crocPass',
  'quip.crocLog',
  'quip.crocTeeth',
  'quip.birdShifts',
  'quip.birdPay',
  'quip.sneeze',
  'quip.dragonfly',
  'quip.turtle',
  'quip.duck',
  'quip.puddleMeet',
  'quip.babyBath',
  'quip.rollCall',
  'quip.stranger',
  'quip.counting',
  'quip.vote',
  'quip.wifi',
  'quip.rounder',
  'quip.rollOver'
] as const

export type QuipKey = (typeof QUIPS)[number]

/** 随机挑一句；避免与上一句重复。 */
export function pickRandomQuip(random: () => number = Math.random, previous?: QuipKey | null): QuipKey {
  if (QUIPS.length <= 1) return QUIPS[0]
  let index = Math.floor(random() * QUIPS.length) % QUIPS.length
  if (previous && QUIPS[index] === previous) index = (index + 1) % QUIPS.length
  return QUIPS[index]
}

/** 下一次冒泡的延迟：4–9 秒；之后 10–25 秒。 */
export function nextQuipDelay(random: () => number = Math.random, first: boolean): number {
  const min = first ? 4000 : 10000
  const span = first ? 5000 : 15000
  return min + Math.floor(random() * span)
}

/** 一句话停留时长：3.5–4.5 秒。 */
export function quipHoldMs(random: () => number = Math.random): number {
  return 3500 + Math.floor(random() * 1000)
}

export function RunMood({ busy }: { busy: boolean }): React.JSX.Element | null {
  const { t } = useI18n()
  const [now, setNow] = useState(() => Date.now())
  const [quip, setQuip] = useState<QuipKey | null>(null)
  const startedAtRef = useRef(Date.now())
  const previousQuipRef = useRef<QuipKey | null>(null)

  useEffect(() => {
    if (!busy) {
      setQuip(null)
      return
    }
    startedAtRef.current = Date.now()
    setNow(Date.now())
    let cancelled = false
    let showTimer = 0
    let hideTimer = 0

    const schedule = (first: boolean): void => {
      showTimer = window.setTimeout(() => {
        if (cancelled) return
        const next = pickRandomQuip(Math.random, previousQuipRef.current)
        previousQuipRef.current = next
        setQuip(next)
        hideTimer = window.setTimeout(() => {
          if (cancelled) return
          setQuip(null)
          schedule(false)
        }, quipHoldMs())
      }, nextQuipDelay(Math.random, first))
    }
    schedule(true)

    return () => {
      cancelled = true
      window.clearTimeout(showTimer)
      window.clearTimeout(hideTimer)
      setQuip(null)
    }
  }, [busy])

  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  if (!busy) return null

  const elapsedSec = Math.max(0, Math.floor((now - startedAtRef.current) / 1000))

  return (
    <div className="composer-progress run-mood" aria-live="polite">
      <span className="run-mood__dot" aria-hidden="true" />
      <span className="run-mood__body">
        {quip && (
          <span className="run-mood__phrase" key={quip} aria-hidden="true">
            {t(quip)}
          </span>
        )}
        <span className="run-mood__meta" aria-hidden="true">
          {t('run.mood.real', { s: elapsedSec })}
        </span>
      </span>
    </div>
  )
}
