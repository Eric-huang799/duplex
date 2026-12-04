import { useRef, type PointerEvent } from 'react'
import type { DevToolsToolbar } from '../../../shared/protocol'

export function DevToolsSplitter({ id, dock, splitterBounds }: DevToolsToolbar) {
  const drag = useRef<{ pointerId: number; offset: number } | null>(null)
  const bottom = dock === 'bottom'
  const axisPosition = (event: PointerEvent<HTMLDivElement>): number =>
    bottom ? event.clientY : event.clientX

  return (
    <div
      className="devtools-splitter"
      data-dock={dock}
      aria-hidden="true"
      style={{ left: splitterBounds.x, top: splitterBounds.y, width: splitterBounds.width, height: splitterBounds.height }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {
          pointerId: event.pointerId,
          offset: axisPosition(event) - (bottom ? splitterBounds.y : splitterBounds.x)
        }
      }}
      onPointerMove={(event) => {
        const active = drag.current
        if (active?.pointerId !== event.pointerId) return
        window.cobrowse.devToolsResize(id, dock, axisPosition(event) - active.offset)
      }}
      onLostPointerCapture={() => { drag.current = null }}
    />
  )
}
