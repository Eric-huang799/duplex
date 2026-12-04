import { useEffect, useState } from 'react'
import type { BookmarkRecord } from '../../../shared/protocol'
import { matchesBinding } from '../../../shared/hotkeys'
import { useI18n } from '../i18n'
import './favorites-popup.css'

function bookmarkAddress(url: string): string {
  try { return new URL(url).hostname || url } catch { return url }
}

export function FavoritesPopup(): React.JSX.Element {
  const { t } = useI18n()
  const [data, setData] = useState<Awaited<ReturnType<typeof window.cobrowse.favoritesState>>>(null)
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const bookmarks = data?.bookmarks ?? []
  const folderNames = [...new Set([...(data?.bookmarkFolders ?? []), ...bookmarks.flatMap(item => item.folder ? [item.folder] : [])])]
  const needle = query.trim().toLocaleLowerCase()
  const groups = new Map<string, BookmarkRecord[]>()
  for (const item of bookmarks) {
    if (folder && item.folder !== folder) continue
    if (needle && ![item.title, item.url, item.folder].some(value => value?.toLocaleLowerCase().includes(needle))) continue
    const key = item.folder ?? ''
    const group = groups.get(key) ?? []
    group.push(item)
    groups.set(key, group)
  }
  const currentUrl = data?.currentUrl
  const saved = Boolean(currentUrl && bookmarks.some(item => item.url === currentUrl))

  useEffect(() => {
    void window.cobrowse.favoritesState().then(setData).catch(() => setError(t('favorites.unavailable')))
  }, [t])

  const act = async (action: 'close' | 'manage' | 'save' | 'open', url?: string): Promise<void> => {
    setError('')
    if (action === 'save') setSaving(true)
    try {
      const result = await window.cobrowse.favoritesAction(action, url)
      if (!result.ok) setError(result.error ?? t('favorites.unavailable'))
      else if (action === 'save') setData(await window.cobrowse.favoritesState())
    } catch {
      setError(t('favorites.unavailable'))
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    let keys: string[] = []
    void window.cobrowse.emergencyKeysGet().then(settings => { keys = settings.keys }).catch(() => undefined)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (keys.some(key => matchesBinding(key, event))) {
        event.preventDefault()
        event.stopPropagation()
        window.cobrowse.emergencyTakeover()
        return
      }
      if (event.key === 'Escape') void window.cobrowse.favoritesAction('close').catch(() => undefined)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <main className="favorites-popup" aria-labelledby="favorites-title">
      <header className="favorites-popup__header">
        <h1 id="favorites-title">{t('favorites.title')}</h1>
        <button type="button" className="favorites-popup__close" aria-label={t('common.close')} onClick={() => void act('close')}>×</button>
      </header>
      <div className="favorites-popup__filters">
        <input className="favorites-popup__search" autoFocus type="search" value={query} onChange={event => setQuery(event.target.value)}
          aria-label={t('favorites.search')} placeholder={t('favorites.search')} />
        <select className="favorites-popup__folder" aria-label={t('favorites.folder')} value={folder} onChange={event => setFolder(event.target.value)}>
          <option value="">{t('favorites.allFolders')}</option>
          {folderNames.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      <div className="favorites-popup__list">
        {groups.size ? [...groups].map(([name, items]) => (
          <section key={name}>
            <h2>{name || t('lib.uncategorized')}</h2>
            {items.map(item => (
              <button type="button" className="favorites-popup__entry" key={item.url}
                title={item.url} onClick={() => void act('open', item.url)}>
                <span className="favorites-popup__site">
                  {item.favicon ? <img src={item.favicon} alt="" onError={event => { event.currentTarget.hidden = true }} />
                    : <span aria-hidden="true">{(item.title || bookmarkAddress(item.url)).charAt(0).toUpperCase()}</span>}
                </span>
                <span className="favorites-popup__entry-text">
                  <strong>{item.title || item.url}</strong>
                  <small>{bookmarkAddress(item.url)}</small>
                </span>
              </button>
            ))}
          </section>
        )) : <p className="favorites-popup__empty">{!data && !error ? t('favorites.loading') : query || folder ? t('lib.noMatch') : t('lib.noBookmarks')}</p>}
      </div>
      {error && <p className="favorites-popup__error" role="alert">{error}</p>}
      <footer className="favorites-popup__footer">
        <button type="button" className="favorites-popup__save" disabled={!currentUrl || saved || saving} onClick={() => void act('save', currentUrl ?? undefined)}>
          {saved ? t('favorites.currentSaved') : t('favorites.saveCurrent')}
        </button>
        <button type="button" className="favorites-popup__manage" onClick={() => void act('manage')}>{t('favorites.manage')}</button>
      </footer>
    </main>
  )
}
