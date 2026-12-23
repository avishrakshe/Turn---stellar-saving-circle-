import '@fontsource-variable/hanken-grotesk/wght.css'
import '@fontsource-variable/geist-mono/wght.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { TxProvider } from './lib/tx.tsx'
import { WalletProvider } from './lib/wallet.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WalletProvider>
      <div className="shell">
        <TxProvider>
          <App />
        </TxProvider>
      </div>
    </WalletProvider>
  </StrictMode>,
)
