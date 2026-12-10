import { useEffect, useMemo, useRef, useState } from 'react'
import type { MirrorEvent } from '../../../shared/protocol'
import { useI18n } from '../i18n'

/**
 * 运行中的“办公室晨间”小叙事。
 *
 * 原则：它只是状态层的情绪表达，真实进度仍在下面一行；不宣称完成度、
 * 不做假进度。文案由「已运行时长 + 最近一次工具事件」驱动，因此可以随
 * 真实执行回退/重复，而不是一条必须走完的线性流程。
 */

const PHRASE_KEYS = [
  'run.mood.boot',
  'run.mood.beans',
  'run.mood.brew',
  'run.mood.nap',
  'run.mood.typing',
  'run.mood.tidy',
  'run.mood.hamster'
] as const

type PhraseKey = (typeof PHRASE_KEYS)[number]

function latestTool(events: MirrorEvent[]): { tool: string; status: string; ts: number } | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event.kind !== 'tool') continue
    return { tool: event.tool, status: event.status, ts: event.ts }
  }
  return null
}

/** 纯函数，便于测试与复盘：给定运行时长/空闲时长/最近工具，返回一句文案。 */
export function pickMoodPhrase(
  elapsedSec: number,
  idleSec: number,
  tool: { tool: string; status: string } | null,
  rotation: number
): PhraseKey {
  if (elapsedSec < 5) return 'run.mood.boot'
  if (tool && tool.status === 'running' && /design_patch|write|edit|apply|commit/i.test(tool.tool)) {
    return 'run.mood.typing'
  }
  if (idleSec > 12) return 'run.mood.nap'
  if (elapsedSec < 12) return 'run.mood.beans'
  if (elapsedSec < 26) return 'run.mood.brew'
  // 长时间运行：在几个办公室动作之间轮换，偶尔冒一句更无厘头的
  const cycle: PhraseKey[] = [
    'run.mood.typing',
    'run.mood.tidy',
    'run.mood.hamster',
    'run.mood.brew',
    'run.mood.nap'
  ]
  return cycle[rotation % cycle.length]
}

export function RunMood({
  busy,
  events
}: {
  busy: boolean
  events: MirrorEvent[]
}): React.JSX.Element | null {
  const { t } = useI18n()
  const [now, setNow] = useState(() => Date.now())
  const startedAtRef = useRef(Date.now())

  useEffect(() => {
    if (busy) startedAtRef.current = Date.now()
  }, [busy])

  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  const mood = useMemo(() => {
    const tool = latestTool(events)
    const startedAt = startedAtRef.current
    const elapsedSec = Math.max(0, Math.floor((now - startedAt) / 1000))
    const idleSec = Math.max(0, Math.floor((now - (tool?.ts ?? startedAt)) / 1000))
    const rotation = Math.floor(Math.max(0, elapsedSec - 26) / 9)
    return {
      key: pickMoodPhrase(elapsedSec, idleSec, tool, rotation),
      elapsedSec
    }
  }, [events, now])

  if (!busy) return null

  return (
    <div className="composer-progress run-mood" aria-live="polite">
      <span className="run-mood__dot" aria-hidden="true" />
      <span className="run-mood__body">
        <span className="run-mood__phrase" aria-hidden="true">
          {t(mood.key)}
        </span>
        <span className="run-mood__meta" aria-hidden="true">
          {t('run.mood.real', { s: mood.elapsedSec })}
        </span>
      </span>
    </div>
  )
}
