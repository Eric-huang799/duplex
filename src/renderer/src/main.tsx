import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { FavoritesPopup } from './components/FavoritesPopup'
import { BrowserMenu } from './components/BrowserMenu'
import { I18nProvider } from './i18n'
import './styles.css'

const panel = new URLSearchParams(window.location.search).get('panel')

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      {panel === 'favorites' ? <FavoritesPopup />
        : panel === 'browser-menu' || panel === 'browser-tools' ? <BrowserMenu toolsOnly={panel === 'browser-tools'} />
          : <App />}
    </I18nProvider>
  </React.StrictMode>
)
