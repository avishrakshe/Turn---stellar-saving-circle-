import '@fontsource/instrument-serif/latin-400.css'
import '@fontsource/inter-tight/latin-400.css'
import '@fontsource/inter-tight/latin-500.css'
import '@fontsource/inter-tight/latin-600.css'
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
