// Passkey accounts: an OpenZeppelin smart account on Stellar that a fingerprint,
// face or device PIN unlocks. There is no seed phrase and no fee to pay; Turn's
// sponsor endpoint pays testnet fees. Loaded only when someone uses a passkey.
import { hash } from '@stellar/stellar-sdk'
import type { contract } from '@stellar/stellar-sdk'
import { IndexedDBStorage, SmartAccountKit } from 'smart-account-kit'
import type { StoredCredential } from 'smart-account-kit'
import { server } from './chain.ts'
import type { Signer } from './chain.ts'
import { ACCOUNT_WASM, HORIZON_URL, PASSPHRASE, RPC_URL, WEBAUTHN_VERIFIER } from './config.ts'

/**
 * Finds the transaction that created a passkey's account. The kit needs it on a
 * browser that never saw the account, and the public testnet indexer often lacks
 * it. This is only a hint: the kit then checks the address, deployer, code and
 * first signer on chain, and that the passkey really signs.
 */
async function findAccount(credentialId: string): Promise<StoredCredential | null> {
  const [account] = (await kit.discoverContractsByCredential(credentialId)) ?? []
  if (!account) return null
  const id = Uint8Array.from(atob(credentialId.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
  const salt = BigInt(`0x${Array.from(hash(id), (b) => b.toString(16).padStart(2, '0')).join('')}`).toString()
  const ledger = account.first_seen_ledger
  let url: string | undefined = `${HORIZON_URL}/ledgers/${ledger}/operations?limit=200`
  while (url) {
    const response = await fetch(url)
    if (!response.ok) return null
    const page = (await response.json()) as {
      _embedded: { records: { salt?: string; transaction_hash: string }[] }
      _links: { next: { href: string } }
    }
    const { records } = page._embedded
    const creation = records.find((operation) => operation.salt === salt)
    if (creation) {
      return {
        credentialId,
        contractId: account.contract_id,
        // Left out on purpose: the kit reads the key from the creation itself.
        publicKey: undefined as unknown as Uint8Array,
        createdAt: Date.now(),
        deploymentStatus: 'occupied',
        birthWasmHash: ACCOUNT_WASM,
        creationTransactionHash: creation.transaction_hash,
        creationLedger: ledger,
      }
    }
    url = records.length === 200 ? page._links.next.href : undefined
  }
  return null
}

class AccountStorage extends IndexedDBStorage {
  override async get(credentialId: string): Promise<StoredCredential | null> {
    return (await super.get(credentialId)) ?? (await findAccount(credentialId))
  }
}

const kit = new SmartAccountKit({
  rpcUrl: RPC_URL,
  networkPassphrase: PASSPHRASE,
  accountWasmHash: ACCOUNT_WASM,
  webauthnVerifierAddress: WEBAUTHN_VERIFIER,
  relayerUrl: `${window.location.origin}/api/relay`,
  rpName: 'Turn',
  storage: new AccountStorage(),
})

async function send<T>(tx: contract.AssembledTransaction<T>): Promise<{ result: T; hash: string }> {
  const operation = tx.built?.operations[0]
  if (operation?.type !== 'invokeHostFunction') throw new Error('This transaction was not prepared.')
  // Steps anyone may run carry no authorization, so there is nothing to sign.
  const sent = operation.auth?.length
    ? await kit.signAndSubmit(tx)
    : await kit.relayer!.send(operation.func.toXdr('base64'), [])
  if (!sent.success) throw sent.error instanceof Error ? sent.error : new Error(sent.error ?? 'The transaction was not sent.')
  if (!sent.hash) throw new Error('The transaction was sent, but its result is unknown. Check again in a moment.')
  const done = await server.pollTransaction(sent.hash, { attempts: 40 })
  if (done.status !== 'SUCCESS') throw new Error(`Transaction ${done.status}: ${sent.hash}`)
  return { result: done.returnValue ? tx.options.parseResultXdr(done.returnValue) : tx.result, hash: sent.hash }
}

const signer = (address: string): Signer => ({ address, send })

export async function createPasskeyAccount(): Promise<Signer> {
  // Shown in the device's passkey list, so two accounts can be told apart.
  const day = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  const { contractId, submitResult } = await kit.createWallet('Turn', `Turn account, ${day}`, { autoSubmit: true })
  if (submitResult && !submitResult.success) throw submitResult.error
  return signer(contractId)
}

/** Asks the device for a passkey made earlier, also on a new phone or browser. */
export async function openPasskeyAccount(): Promise<Signer> {
  const found = await kit.connectWallet({ prompt: true })
  if (!found) throw new Error('No Turn account was found for that passkey.')
  return signer(found.contractId)
}

/** Restores the last session without asking for the passkey. */
export async function restorePasskeyAccount(): Promise<Signer | null> {
  const found = await kit.connectWallet()
  return found && signer(found.contractId)
}

export const closePasskeyAccount = () => kit.disconnect()
