// Who is signing: a passkey account, a wallet through Stellar Wallets Kit, or a
// throwaway testnet account kept in this browser for a quick look.
import { Keypair } from '@stellar/stellar-sdk'
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { classicSigner, fundsOf, keypairSigner } from './chain.ts'
import type { Funds, Signer } from './chain.ts'
import { PASSPHRASE } from './config.ts'

const KIND = 'turn.wallet'
const TEST_KEY = 'turn.test-account'

type Kind = 'passkey' | 'wallet' | 'test'

// Both loaded on demand: the wallets kit carries code for many wallets.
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
const loadPasskeys = () => import('./passkey.ts')

const walletSigner = (address: string): Signer =>
  classicSigner(address, async (xdr) => {
    const kit = await loadKit()
    return kit.signTransaction(xdr, { networkPassphrase: PASSPHRASE, address })
  })

function testAccount(): Signer {
  let secret = localStorage.getItem(TEST_KEY)
  if (!secret) {
    secret = Keypair.random().secret()
    localStorage.setItem(TEST_KEY, secret)
  }
  return keypairSigner(Keypair.fromSecret(secret))
}

/** Opens the last session again. Resolves to null if there is none. */
async function restore(kind: string | null): Promise<Signer | null> {
  if (kind === 'test') return testAccount()
  if (kind === 'passkey') return (await loadPasskeys()).restorePasskeyAccount()
  if (kind === 'wallet') return walletSigner((await (await loadKit()).getAddress()).address)
  return null
}

interface Wallet {
  signer: Signer | null
  kind: Kind | null
  /** Still restoring the last session. */
  loading: boolean
  funds: Funds | null
  refreshFunds: () => Promise<void>
  createPasskey: () => Promise<void>
  openPasskey: () => Promise<void>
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
  const [session, setSession] = useState<{ signer: Signer; kind: Kind } | null>(null)
  const [loading, setLoading] = useState(() => localStorage.getItem(KIND) !== null)
  const [funds, setFunds] = useState<Funds | null>(null)
  const address = session?.signer.address

  const open = useCallback((kind: Kind, signer: Signer) => {
    localStorage.setItem(KIND, kind)
    setSession({ signer, kind })
  }, [])

  useEffect(() => {
    let current = true
    const kind = localStorage.getItem(KIND)
    restore(kind)
      .then((signer) => {
        if (current && signer) setSession({ signer, kind: kind as Kind })
      })
      .catch((error: unknown) => console.error(error))
      .finally(() => current && setLoading(false))
    return () => {
      current = false
    }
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
      createPasskey: async () => open('passkey', await (await loadPasskeys()).createPasskeyAccount()),
      openPasskey: async () => open('passkey', await (await loadPasskeys()).openPasskeyAccount()),
      connectWallet: async () => {
        const { address } = await (await loadKit()).authModal()
        open('wallet', walletSigner(address))
      },
      useTestAccount: () => open('test', testAccount()),
      // Keeps the test account's key, so coming back finds the same circles.
      disconnect: () => {
        if (session?.kind === 'wallet') void loadKit().then((kit) => kit.disconnect())
        if (session?.kind === 'passkey') void loadPasskeys().then((p) => p.closePasskeyAccount())
        localStorage.removeItem(KIND)
        setSession(null)
      },
    }),
    [session, loading, funds, refreshFunds, open],
  )
  return <WalletContext value={value}>{children}</WalletContext>
}
