import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.tsx'
import ErrorBoundary from './ErrorBoundary.tsx'
import './index.css'
import './responsive.css'
import { initAnalytics } from './analytics'
import { rememberReferral } from './referral'

// Journey analytics starts before the first render, so the landing page and the
// channel that brought this visitor in are recorded. Idempotent by design.
initAnalytics()

// Keep the words a seller's link carried (`utm_source=instagram` …). The buyer
// may browse for a while before checking out, and the address bar will not still
// be saying `/store/keiko?utm_…` by then; this is the one moment it definitely is.
rememberReferral()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Outside the router on purpose: if a screen throws, the boundary must still offer a way
        out — including a plain link back to the market. */}
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
)