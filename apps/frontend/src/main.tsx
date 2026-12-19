import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import App from './App.tsx'
import { koalaQueryClient } from './features/platform'

const queryClient = koalaQueryClient()

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err: Error) => console.warn(`[push] the service worker did not start: ${err.message}`))
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
