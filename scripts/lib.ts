// Shared helpers for the testnet scripts. Testnet only, on purpose: the
// network is not configurable, so these scripts can never move real funds.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { contract, Keypair, Networks, Operation, rpc, TransactionBuilder } from '@stellar/stellar-sdk'
import type { Asset } from '@stellar/stellar-sdk'

export const ROOT = join(import.meta.dirname, '..')
export const RPC_URL = 'https://soroban-testnet.stellar.org'
export const PASSPHRASE = Networks.TESTNET
export const server = new rpc.Server(RPC_URL)

/** Turn's own test token. Not USDC: Circle's testnet faucet has no API. */
export const TEST_ASSET_CODE = 'TUSD'
/** Classic Stellar assets always have 7 decimals. */
export const UNIT = 10_000_000n

const KEYS_DIR = join(ROOT, '.stellar') // gitignored
const KEYS_FILE = join(KEYS_DIR, 'testnet-keys.json')
export const DEPLOYMENT_FILE = join(ROOT, 'deployments', 'testnet.json')

/**
 * A testnet key by name: from the environment (TURN_DEPLOYER_SECRET, ...) or
 * generated once and kept in the gitignored .stellar/ folder.
 */
export function loadKey(name: string): Keypair {
  const fromEnv = process.env[`TURN_${name.toUpperCase()}_SECRET`]
  if (fromEnv) return Keypair.fromSecret(fromEnv)
  const keys: Record<string, string> = existsSync(KEYS_FILE)
    ? JSON.parse(readFileSync(KEYS_FILE, 'utf8'))
    : {}
  if (!keys[name]) {
    keys[name] = Keypair.random().secret()
    mkdirSync(KEYS_DIR, { recursive: true })
    writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 })
  }
  return Keypair.fromSecret(keys[name])
}

/** Creates the account with friendbot if it doesn't exist yet. */
export async function ensureFunded(key: Keypair): Promise<void> {
  try {
    await server.getAccount(key.publicKey())
  } catch {
    await server.fundAddress(key.publicKey())
  }
}

/**
 * Builds, signs and submits one transaction, and waits for the result.
 * Contract operations must be alone in their transaction (a network rule).
 */
export async function submit(
  source: Keypair,
  operations: Parameters<TransactionBuilder['addOperation']>[0][],
  { isContractCall }: { isContractCall: boolean },
): Promise<string> {
  const account = await server.getAccount(source.publicKey())
  const builder = new TransactionBuilder(account, { fee: '100000', networkPassphrase: PASSPHRASE })
  for (const op of operations) builder.addOperation(op)
  const built = builder.setTimeout(120).build()
  const tx = isContractCall ? await server.prepareTransaction(built) : built
  tx.sign(source)

  let sent = await server.sendTransaction(tx)
  for (let i = 0; sent.status === 'TRY_AGAIN_LATER' && i < 5; i++) {
    await sleep(2_000)
    sent = await server.sendTransaction(tx)
  }
  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
    throw new Error(`Transaction not accepted (${sent.status}): ${sent.hash}`)
  }
  const done = await server.pollTransaction(sent.hash, { attempts: 60 })
  if (done.status !== 'SUCCESS') throw new Error(`Transaction ${done.status}: ${sent.hash}`)
  return sent.hash
}

/** Wraps a classic asset in its Stellar Asset Contract, if nobody has yet. */
export async function ensureAssetContract(source: Keypair, asset: Asset): Promise<{ id: string; hash?: string }> {
  const id = asset.contractId(PASSPHRASE)
  try {
    await server.getContractInstance(id)
    return { id }
  } catch {
    const hash = await submit(source, [Operation.createStellarAssetContract({ asset })], { isContractCall: true })
    return { id, hash }
  }
}

export function clientOptions(key: Keypair) {
  return {
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    publicKey: key.publicKey(),
    ...contract.basicNodeSigner(key, PASSPHRASE),
  }
}

/** Calls a state-changing contract function; returns its result and tx hash. */
export async function call<T>(
  key: Keypair,
  contractId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ result: T; hash: string }> {
  const client = await contract.Client.from({ contractId, ...clientOptions(key) })
  const tx = await contract.Client.invoke<T>(client, name, args)
  const sent = await tx.signAndSend()
  return { result: sent.result, hash: sent.sendTransactionResponse?.hash ?? '' }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`

export interface Deployment {
  network: 'testnet'
  deployedAt: string
  owner: string
  factory: string
  reputation: string
  guard: string
  /** Gives out the test token. Added by deploy.ts or faucet.ts. */
  faucet?: string
  /** Auto-pay key used by api/relay.ts. Only its public address is here. */
  circleAgent?: { address: string; note: string }
  circleWasmHash: string
  token: { code: string; issuer: string; contract: string; note: string }
  transactions: Record<string, string>
}

export function loadDeployment(): Deployment {
  if (!existsSync(DEPLOYMENT_FILE)) {
    throw new Error('No deployments/testnet.json. Run "npm run deploy" first.')
  }
  return JSON.parse(readFileSync(DEPLOYMENT_FILE, 'utf8')) as Deployment
}
