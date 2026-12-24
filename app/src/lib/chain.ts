// Everything that talks to Stellar: free reads, signed contract calls and the
// few classic operations a new account needs.
import { contract, Keypair, Operation, rpc, TransactionBuilder } from '@stellar/stellar-sdk'
import { FACTORY, FAUCET, PASSPHRASE, RPC_URL, TOKEN, TOKEN_ASSET } from './config.ts'

export interface Signer {
  address: string
  /** Missing for passkey accounts: they authorize calls, and a sponsor pays the fees. */
  signTransaction?: contract.SignTransaction
  /** Signs, sends and waits until the call is final. */
  send: <T>(tx: contract.AssembledTransaction<T>) => Promise<{ result: T; hash: string }>
}

export const server = new rpc.Server(RPC_URL)

/** An ordinary `G...` account, which signs and pays for its own transactions. */
export const classicSigner = (address: string, signTransaction: contract.SignTransaction): Signer => ({
  address,
  signTransaction,
  send: async (tx) => {
    const sent = await tx.signAndSend()
    return { result: sent.result, hash: sent.sendTransactionResponse?.hash ?? '' }
  },
})

export const keypairSigner = (key: Keypair): Signer =>
  classicSigner(key.publicKey(), contract.basicNodeSigner(key, PASSPHRASE).signTransaction)

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The public RPC has several servers, and one can be a ledger behind. */
const LAG_TIMEOUT_MS = 12_000

// A contract's interface never changes for a given page visit, so fetch it once.
const specs = new Map<string, Promise<contract.Spec>>()

function specOf(contractId: string): Promise<contract.Spec> {
  let spec = specs.get(contractId)
  if (!spec) {
    spec = contract.Client.from({ contractId, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE }).then((c) => c.spec)
    spec.catch(() => specs.delete(contractId))
    specs.set(contractId, spec)
  }
  return spec
}

type Args = Record<string, unknown>

async function simulate<T>(contractId: string, name: string, args: Args, signer?: Signer) {
  const client = new contract.Client(await specOf(contractId), {
    contractId,
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    publicKey: signer?.signTransaction && signer.address,
    signTransaction: signer?.signTransaction,
  })
  const tx = await contract.Client.invoke<T>(client, name, args)
  // Throws if the contract refused. `tx.result` would return the error instead.
  void tx.simulationData
  return tx
}

export async function read<T>(contractId: string, name: string, args: Args = {}): Promise<T> {
  return (await simulate<T>(contractId, name, args)).result
}

/**
 * Simulates, signs and sends a contract call, and waits until it is final. Only
 * the free simulation is ever retried, never a sent transaction.
 */
export async function call<T>(signer: Signer, contractId: string, name: string, args: Args): Promise<{ result: T; hash: string }> {
  const giveUp = Date.now() + LAG_TIMEOUT_MS
  for (;;) {
    let tx: contract.AssembledTransaction<T>
    try {
      tx = await simulate<T>(contractId, name, args, signer)
    } catch (error) {
      if (Date.now() > giveUp) throw error
      await sleep(2_000)
      continue
    }
    return signer.send(tx)
  }
}

export interface Funds {
  /** The account exists on testnet (a new address doesn't until it is funded). */
  exists: boolean
  /** It can hold the test token. */
  trusts: boolean
  balance: bigint
}

export async function fundsOf(address: string): Promise<Funds> {
  // A smart account exists already and needs no trustline.
  if (address.startsWith('C')) return { exists: true, trusts: true, balance: await tokenBalance(address) }
  try {
    await server.getAccount(address)
  } catch (error) {
    if (/not found/i.test(String(error))) return { exists: false, trusts: false, balance: 0n }
    throw error
  }
  const { balanceEntry } = await server.getAssetBalance(address, TOKEN_ASSET, PASSPHRASE)
  return { exists: true, trusts: !!balanceEntry, balance: BigInt(balanceEntry?.amount ?? 0) }
}

async function trustToken(signer: Signer): Promise<void> {
  if (!signer.signTransaction) throw new Error('This account can’t sign a trustline.')
  const account = await server.getAccount(signer.address)
  const tx = new TransactionBuilder(account, { fee: '100000', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset: TOKEN_ASSET }))
    .setTimeout(180)
    .build()
  const { signedTxXdr } = await signer.signTransaction(tx.toXDR(), { networkPassphrase: PASSPHRASE, address: signer.address })
  const sent = await server.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, PASSPHRASE))
  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') throw new Error(`Transaction not accepted (${sent.status})`)
  const done = await server.pollTransaction(sent.hash, { attempts: 40 })
  if (done.status !== 'SUCCESS') throw new Error(`Transaction ${done.status}: ${sent.hash}`)
}

/** Creates the account, lets it hold the test token, and claims some. */
export async function getTestFunds(signer: Signer, onStep: (step: string) => void = () => {}): Promise<string> {
  const funds = await fundsOf(signer.address)
  if (!funds.exists) {
    onStep('Creating your testnet account')
    await server.fundAddress(signer.address)
  }
  if (!funds.trusts) {
    onStep('Letting your account hold the test token')
    await trustToken(signer)
  }
  onStep('Sending you test tokens')
  return (await call(signer, FAUCET, 'claim', { to: signer.address })).hash
}

export const tokenBalance = (address: string, token = TOKEN) => read<bigint>(token, 'balance', { id: address })

const CIRCLE_ERRORS: Record<number, string> = {
  1: 'The circle’s settings are not allowed.',
  2: 'This circle has already started.',
  3: 'This circle is not running.',
  4: 'This circle has not finished yet.',
  5: 'You are already in this circle.',
  6: 'This address is not in the circle.',
  7: 'This circle is full.',
  8: 'New joins are paused right now.',
  10: 'That is more than you owe.',
  11: 'This round is not over yet.',
  12: 'Some members have not paid or been covered yet.',
  13: 'This round is already paid.',
  14: 'The grace period is not over yet.',
  15: 'This member can’t be marked as defaulted.',
  16: 'This member was marked as defaulted.',
  17: 'The reserve can’t cover this yet.',
  18: 'This was already collected.',
  19: 'There is nothing to release yet.',
}

/** The factory numbers its errors separately, and 2 means something else in a circle. */
const FACTORY_ERRORS: Record<number, string> = {
  2: 'This account is already in 50 circles, the most Turn allows.',
}

/** OpenZeppelin's Pausable: only new circles and joins can be paused. */
const PAUSED = '1000'

/** Turns a wallet, network or contract error into something a person can act on. */
export function explain(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === 'object' ? JSON.stringify(error) : String(error)
  if (/reject|declin|denied|cancel|closed the modal|not allowed by the user agent|timed out or was not allowed/i.test(text)) return 'You cancelled. Nothing was sent.'
  if (/trustline/i.test(text)) return 'This account can’t hold the test token yet. Get test funds first.'
  if (/balance is not (sufficient|within)/i.test(text)) return 'There isn’t enough in this account. Get test funds first.'
  if (/failed to fetch|network ?error|load failed/i.test(text)) return 'Can’t reach Stellar testnet. Check your connection and try again.'
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1]
  if (code && text.includes(FAUCET) && code === '1') return 'This account already got test funds in the last hour.'
  if (code === PAUSED) return 'New circles are paused right now. Circles that are running are not affected.'
  if (code && text.includes(FACTORY) && FACTORY_ERRORS[Number(code)]) return FACTORY_ERRORS[Number(code)]
  if (code && CIRCLE_ERRORS[Number(code)]) return CIRCLE_ERRORS[Number(code)]
  return text.split('\n')[0].slice(0, 200) || 'Something went wrong. Try again.'
}
