import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { BrowserMenuAction, BrowserMenuState, BrowserToolsSide } from '../../../shared/protocol'
import { matchesBinding } from '../../../shared/hotkeys'
import { useI18n } from '../i18n'
import './browser-menu.css'

type Section = 'main' | 'split'

export function BrowserMenu({ toolsOnly }: { toolsOnly: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const root = useRef<HTMLElement>(null)
  const returnTo = useRef<Section>('main')
  const emergencyKeys = useRef<string[]>([])
  const toolsTrigger = useRef<HTMLButtonElement>(null)
  const hoverOpen = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [state, setState] = useState<BrowserMenuState | null>(null)
  const [section, setSection] = useState<Section>('main')
  const [toolsSide, setToolsSide] = useState<BrowserToolsSide | null>(null)
  const ready = state != null

  useEffect(() => {
    let alive = true
    void window.cobrowse.browserMenuState().then(value => {
      if (alive) setState(value)
    }).catch(() => undefined)
    void window.cobrowse.emergencyKeysGet().then(value => {
      if (alive) emergencyKeys.current = value.keys
    }).catch(() => undefined)
    const offTools = toolsOnly ? undefined : window.cobrowse.onBrowserToolsChanged((side, restore) => {
      setToolsSide(side)
      if (restore) toolsTrigger.current?.focus()
    })
    return () => {
      alive = false
      clearTimeout(hoverOpen.current)
      offTools?.()
    }
  }, [toolsOnly])

  useEffect(() => {
    if (!ready) return
    const previous = returnTo.current
    const restore = section === 'main' && previous === 'split'
      ? root.current?.querySelector<HTMLButtonElement>('[data-action="split"]')
      : null
    const focusTarget = restore ?? root.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    focusTarget?.focus()
    returnTo.current = section
  }, [ready, section])

  const openTools = (focus: boolean): void => {
    clearTimeout(hoverOpen.current)
    if (toolsTrigger.current) window.cobrowse.browserToolsOpen(toolsTrigger.current.getBoundingClientRect().top, focus)
  }

  const closeTools = (): void => {
    clearTimeout(hoverOpen.current)
    window.cobrowse.browserToolsClose()
  }

  const run = (action: BrowserMenuAction, target?: number): void => {
    void window.cobrowse.browserMenuAction(action, target).then(result => {
      if (result.zoom == null) return
      const zoom = result.zoom
      setState(current => current ? { ...current, zoom } : null)
    }).catch(() => undefined)
  }

  const handleKey = (event: KeyboardEvent<HTMLElement>): void => {
    const platform = window.cobrowse.getPlatform()
    if (emergencyKeys.current.some(key => matchesBinding(key, event, platform))) {
      event.preventDefault()
      event.stopPropagation()
      window.cobrowse.emergencyTakeover()
      return
    }
    if (event.key === 'Escape' || (toolsOnly && event.key === 'ArrowLeft')) {
      event.preventDefault()
      if (toolsOnly || toolsSide) closeTools()
      else if (section === 'main') run('close')
      else setSection('main')
      return
    }
    if (event.key === 'ArrowRight' && document.activeElement?.matches('[data-action=moreTools]')) {
      event.preventDefault()
      openTools(true)
      return
    }
    const menuShortcut = Object.entries(state?.shortcuts ?? {}).find(([action, binding]) =>
      binding && matchesBinding(binding, event, platform) && (
        action === 'reopenClosed' ? state?.canReopen
          : ['print', 'find'].includes(action) ? state?.pageAvailable : true
      ))
    if (menuShortcut) {
      event.preventDefault()
      run(menuShortcut[0] as BrowserMenuAction)
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    const currentPane = document.activeElement?.closest('.browser-menu__pane') ?? root.current
    const buttons = [...(currentPane?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    if (!buttons.length) return
    event.preventDefault()
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  const shortcut = (key: string | undefined): string | undefined =>
    window.cobrowse.getPlatform() === 'darwin' ? key?.replace('Ctrl+', '⌘').replace('Shift+', '⇧') : key
  const item = (action: BrowserMenuAction | 'moreTools', label: string, options: {
    key?: string
    disabled?: boolean
    drill?: Section
    checked?: boolean
    target?: number
  } = {}): React.JSX.Element => (
    <button key={options.target ?? action} ref={action === 'moreTools' ? toolsTrigger : undefined}
      type="button" className="browser-menu__item" data-action={action}
      disabled={options.disabled} aria-pressed={options.checked} title={label}
      aria-expanded={action === 'moreTools' ? toolsSide !== null : undefined}
      onPointerEnter={action === 'moreTools' ? event => {
        if (event.pointerType !== 'mouse') return
        window.cobrowse.browserToolsPointer(true)
        clearTimeout(hoverOpen.current)
        hoverOpen.current = setTimeout(() => openTools(false), 150)
      } : undefined}
      onPointerLeave={action === 'moreTools' ? event => {
        if (event.pointerType !== 'mouse') return
        clearTimeout(hoverOpen.current)
        window.cobrowse.browserToolsPointer(false)
      } : undefined}
      onClick={() => {
        if (action === 'moreTools') openTools(true)
        else if (options.drill) {
          if (toolsSide) closeTools()
          setSection(options.drill)
        }
        else run(action, options.target)
      }}>
      <span>{label}</span>
      {options.drill || action === 'moreTools' ? <span aria-hidden="true">{action === 'moreTools' && toolsSide === 'left' ? '‹' : '›'}</span> : options.checked
        ? <span aria-hidden="true">✓</span> : options.key ? <kbd>{shortcut(options.key)}</kbd> : null}
    </button>
  )

  return (
    <main ref={root} className={`browser-menu${toolsOnly ? ' browser-menu--tools' : ''}`}
      aria-label={t(toolsOnly ? 'menu.moreTools' : 'toolbar.tools')} onKeyDown={handleKey}
      onPointerEnter={toolsOnly ? () => window.cobrowse.browserToolsPointer(true) : undefined}
      onPointerLeave={toolsOnly ? () => window.cobrowse.browserToolsPointer(false) : undefined}>
      {state && !toolsOnly && section === 'main' && <div className="browser-menu__pane">
        <div className="browser-menu__group">
          {item('newTab', t('shortcut.newTab'), { key: state.shortcuts.newTab })}
          {item('newTabIncognito', t('menu.newIncognitoTab'), { key: state.shortcuts.newTabIncognito })}
        </div>
        <div className="browser-menu__group browser-menu__zoom" role="group" aria-label={t('menu.zoom')}>
          <span>{t('menu.zoom')}</span>
          <button type="button" data-action="zoomOut" aria-label={t('shortcut.zoomOut')}
            title={t('shortcut.zoomOut')} disabled={state.zoom == null} onClick={() => run('zoomOut')}>−</button>
          <button type="button" data-action="zoomReset" title={t('shortcut.zoomReset')}
            aria-label={t('shortcut.zoomReset')} disabled={state.zoom == null} onClick={() => run('zoomReset')}>
            <span aria-live="polite">{state.zoom == null ? '—' : `${state.zoom}%`}</span>
          </button>
          <button type="button" data-action="zoomIn" aria-label={t('shortcut.zoomIn')}
            title={t('shortcut.zoomIn')} disabled={state.zoom == null} onClick={() => run('zoomIn')}>+</button>
          <button type="button" data-action="fullscreen" aria-label={t(state.fullscreen ? 'menu.exitFullscreen' : 'menu.fullscreen')}
            title={[t(state.fullscreen ? 'menu.exitFullscreen' : 'menu.fullscreen'), shortcut(state.shortcuts.fullscreen)].filter(Boolean).join(' · ')}
            onClick={() => run('fullscreen')}>{state.fullscreen ? '↙' : '↗'}</button>
        </div>
        <div className="browser-menu__group">
          {item('bookmarks', t('favorites.title'), { key: state.shortcuts.bookmarks })}
          {item('history', t('menu.libraryHistory'), { key: state.shortcuts.history })}
          {item('downloads', t('menu.libraryDownloads'), { key: state.shortcuts.downloads })}
          {item('extensions', t('menu.extensions'))}
        </div>
        <div className="browser-menu__group">
          {item('print', t('menu.print'), { key: state.shortcuts.print, disabled: !state.pageAvailable })}
          {state.splitActive ? item('endSplit', t('menu.endSplit'))
            : item('split', t('menu.split'), { drill: 'split', disabled: !state.canSplit })}
          {item('screenshot', t('menu.screenshot'), { disabled: !state.pageAvailable })}
          {item('find', t('shortcut.find'), { key: state.shortcuts.find, disabled: !state.pageAvailable })}
          {item('moreTools', t('menu.moreTools'))}
        </div>
        <div className="browser-menu__group">{item('settings', t('menu.browserSettings'))}</div>
      </div>}
      {state && !toolsOnly && section === 'split' && <div className="browser-menu__pane">
        <div className="browser-menu__group">
          <button type="button" data-action="back" className="browser-menu__item browser-menu__back"
            onClick={() => setSection('main')}><span>‹ {t('menu.split')}</span></button>
        </div>
        <div className="browser-menu__group">
          <p className="browser-menu__hint">{t('menu.splitTab')}</p>
          {state.splitTabs.map(tab => item('split', tab.title || tab.url, { target: tab.id }))}
          {item('split', t('menu.splitCopy'))}
        </div>
      </div>}
      {state && toolsOnly && <div className="browser-menu__pane">
        <div className="browser-menu__group">
          {item('savePdf', t('menu.savePdf'), { disabled: !state.pageAvailable })}
          {item('copyMarkdown', t('menu.copyPageMarkdownShort'), { disabled: !state.pageAvailable })}
        </div>
        <div className="browser-menu__group">
          {item('reopenClosed', t('menu.reopenClosed'), { key: state.shortcuts.reopenClosed, disabled: !state.canReopen })}
          {item('annotation', t('menu.annotation'), { disabled: !state.pageAvailable, checked: state.annotationActive })}
          {item('devtools', t(state.devToolsOpen ? 'menu.devtoolsClose' : 'menu.devtools'), {
            key: state.shortcuts.devtools, disabled: !state.devToolsAvailable
          })}
          {state.devToolsAvailable ? <div className="browser-menu__devtools-dock" role="group" aria-label={t('menu.devtoolsDock')}>
            <span>{t('menu.devtoolsDock')}</span>
            <button type="button" data-action="devtoolsRight"
              aria-pressed={state.devToolsDock === 'right'} onClick={() => run('devtoolsRight')}>
              {t('menu.devtoolsRight')}
            </button>
            <button type="button" data-action="devtoolsBottom"
              aria-pressed={state.devToolsDock === 'bottom'} onClick={() => run('devtoolsBottom')}>
              {t('menu.devtoolsBottom')}
            </button>
          </div> : <p className="browser-menu__hint">{t('menu.devtoolsNoPage')}</p>}
        </div>
      </div>}
    </main>
  )
}
