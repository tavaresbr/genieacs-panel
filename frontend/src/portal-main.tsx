import React from 'react'
import ReactDOM from 'react-dom/client'
import CustomerPortal from './pages/customer-portal'
import ReferralPage from './pages/referral'
import { LanguageProvider } from './contexts/language-context'
import { ToastProvider } from './components/ui/toast'
import { ErrorBoundary } from './components/error-boundary'
import './styles/globals.css'
import { detectLocale, loadDictionary } from './lib/i18n'
import { loadBrand } from './lib/brand'

// Start fetching the visitor's dictionary during module evaluation rather than
// from an effect, so the first paint is already in the right language.
void loadDictionary(detectLocale())
// O favicon enviado pelo console troca o da aba assim que a resposta chega.
void loadBrand()

const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches
document.documentElement.classList.toggle('dark', Boolean(prefersDark))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <LanguageProvider>
        {/* O portal usa `useToast` (revenda, Indique, faturas pagas): sem o provedor a tela inteira caía em branco. */}
        <ToastProvider>
          {window.location.pathname.replace(/\/+$/, '') === '/indique' ? <ReferralPage /> : <CustomerPortal />}
        </ToastProvider>
      </LanguageProvider>
    </ErrorBoundary>
  </React.StrictMode>,
)
