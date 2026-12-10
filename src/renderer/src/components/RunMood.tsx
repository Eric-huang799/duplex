import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'

/**
 * 运行中的水豚小剧场。
 *
 * 规则：一屏一句、不超过 12 个汉字、每 4 秒换一句；只做情绪提示，
 * 真实状态（已用秒数）永远在下一行。等待授权/暂停时整行隐藏。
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

type QuipKey = (typeof QUIPS)[number]

/** 纯函数：给定运行时长，返回当前应显示的一句（4 秒一轮）。 */
export function pickQuip(elapsedSec: number, seed: number): QuipKey {
  const index = (Math.floor(elapsedSec / 4) + seed) % QUIPS.length
  return QUIPS[index]
}

export function RunMood({ busy }: { busy: boolean }): React.JSX.Element | null {
  const { t } = useI18n()
  const [now, setNow] = useState(() => Date.now())
  const startedAtRef = useRef(Date.now())
  const seedRef = useRef(0)

  useEffect(() => {
    if (!busy) return
    startedAtRef.current = Date.now()
    seedRef.current = Math.floor(Math.random() * QUIPS.length)
    setNow(Date.now())
  }, [busy])

  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  if (!busy) return null

  const elapsedSec = Math.max(0, Math.floor((now - startedAtRef.current) / 1000))
  const key = pickQuip(elapsedSec, seedRef.current)

  return (
    <div className="composer-progress run-mood" aria-live="polite">
      <span className="run-mood__dot" aria-hidden="true" />
      <span className="run-mood__body">
        <span className="run-mood__phrase" key={key} aria-hidden="true">
          {t(key)}
        </span>
        <span className="run-mood__meta" aria-hidden="true">
          {t('run.mood.real', { s: elapsedSec })}
        </span>
      </span>
    </div>
  )
}
