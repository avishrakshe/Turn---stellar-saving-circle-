// Who is signing: a real wallet through Stellar Wallets Kit, or a throwaway
// testnet account kept in this browser for people without a wallet.
import { Keypair } from '@stellar/stellar-sdk'
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { fundsOf, keypairSigner } from './chain.ts'
import type { Funds, Signer } from './chain.ts'
import { PASSPHRASE } from './config.ts'

const KIND = 'turn.wallet'
const TEST_KEY = 'turn.test-account'

type Kind = 'wallet' | 'test'

// Loaded on demand: the kit carries code for many wallets.
let kitPromise: ReturnType<typeof importKit> | undefined
async function importKit() {
  const [{ StellarWalletsKit, Networks }, { defaultModules }] = await Promise.all([
    import('@creit-tech/stellar-wallets-kit'),
    import('@creit-tech/stellar-wallets-kit/modules/utils'),
  ])
  StellarWalletsKit.init({ modules: defaultModules(), network: Networks.TESTNET })
  return StellarWalletsKit
}
const loadKit = () => (kitPromise ??= importKit())

const walletSigner = (address: string): Signer => ({
  address,
  signTransaction: async (xdr) => {
    const kit = await loadKit()
    return kit.signTransaction(xdr, { networkPassphrase: PASSPHRASE, address })
  },
})

function testAccount(): Signer {
  let secret = localStorage.getItem(TEST_KEY)
  if (!secret) {
    secret = Keypair.random().secret()
    localStorage.setItem(TEST_KEY, secret)
  }
  return keypairSigner(Keypair.fromSecret(secret))
}

interface Wallet {
  signer: Signer | null
  kind: Kind | null
  /** Still restoring the last session. */
  loading: boolean
  funds: Funds | null
  refreshFunds: () => Promise<void>
  connectWallet: () => Promise<void>
  useTestAccount: () => void
  disconnect: () => void
}

const WalletContext = createContext<Wallet | null>(null)

export function useWallet(): Wallet {
  const wallet = use(WalletContext)
  if (!wallet) throw new Error('useWallet needs a WalletProvider')
  return wallet
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<{ signer: Signer; kind: Kind } | null>(() =>
    localStorage.getItem(KIND) === 'test' ? { signer: testAccount(), kind: 'test' } : null,
  )
  const [loading, setLoading] = useState(() => localStorage.getItem(KIND) === 'wallet')
  const [funds, setFunds] = useState<Funds | null>(null)
  const address = session?.signer.address

  useEffect(() => {
    if (localStorage.getItem(KIND) !== 'wallet') return
    loadKit()
      .then((kit) => kit.getAddress())
      .then(({ address }) => setSession({ signer: walletSigner(address), kind: 'wallet' }))
      .catch(() => localStorage.removeItem(KIND))
      .finally(() => setLoading(false))
  }, [])

  const refreshFunds = useCallback(async () => {
    if (address) setFunds(await fundsOf(address))
  }, [address])

  useEffect(() => {
    setFunds(null)
    if (!address) return
    let current = true
    fundsOf(address).then(
      (next) => current && setFunds(next),
      () => {}, // shown as "unknown"; any action will report the network problem
    )
    return () => {
      current = false
    }
  }, [address])

  const value = useMemo<Wallet>(
    () => ({
      signer: session?.signer ?? null,
      kind: session?.kind ?? null,
      loading,
      funds,
      refreshFunds,
      connectWallet: async () => {
        const kit = await loadKit()
        const { address } = await kit.authModal()
        localStorage.setItem(KIND, 'wallet')
        setSession({ signer: walletSigner(address), kind: 'wallet' })
      },
      useTestAccount: () => {
        localStorage.setItem(KIND, 'test')
        setSession({ signer: testAccount(), kind: 'test' })
      },
      // Keeps the test account's key, so coming back finds the same circles.
      disconnect: () => {
        if (session?.kind === 'wallet') void loadKit().then((kit) => kit.disconnect())
        localStorage.removeItem(KIND)
        setSession(null)
      },
    }),
    [session, loading, funds, refreshFunds],
  )
  return <WalletContext value={value}>{children}</WalletContext>
}
