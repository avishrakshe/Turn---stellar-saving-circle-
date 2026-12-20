// Pays testnet fees for passkey accounts, through OpenZeppelin's Stellar Channels.
// A smart account can't pay fees itself, and the Channels key must stay on a
// server. This sponsors only what Turn needs: new passkey accounts, the test
// faucet, the factory, genuine Turn circles and changes to a passkey account's own
// rules. It can't move anyone's money: the member's signature is checked on chain.
import { Address, contract, Networks, rpc, xdr } from '@stellar/stellar-sdk'
import deployment from '../deployments/testnet.json' with { type: 'json' }

const RPC_URL = 'https://soroban-testnet.stellar.org'
/** OpenZeppelin's managed service. Same request as its ChannelsClient sends. */
const CHANNELS_URL = 'https://channels.openzeppelin.com/testnet/'
/** OpenZeppelin stellar-accounts v0.8.0, the only account code Turn creates. */
const ACCOUNT_WASM = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'

const CIRCLE_FUNCTIONS = ['join', 'leave', 'contribute', 'payout', 'cover_shortfall', 'slash', 'release_holdback', 'claim']
const ACCOUNT_FUNCTIONS = [
  'add_context_rule',
  'remove_context_rule',
  'update_context_rule_name',
  'update_context_rule_valid_until',
  'add_signer',
  'remove_signer',
  'add_policy',
  'remove_policy',
]

const MAX_BODY_CHARS = 100_000
const MAX_AUTH_ENTRIES = 4
/** Per address and per server instance, so this is a brake and not a guarantee. */
const MAX_REQUESTS = 60
const WINDOW_MS = 10 * 60_000

class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const server = new rpc.Server(RPC_URL)
const recent = new Map<string, number[]>()
const knownCircles = new Set<string>()
const knownAccounts = new Set<string>()
let factory: Promise<contract.Client> | undefined

async function isCircle(id: string): Promise<boolean> {
  if (knownCircles.has(id)) return true
  factory ??= contract.Client.from({ contractId: deployment.factory, rpcUrl: RPC_URL, networkPassphrase: Networks.TESTNET })
  const { result } = await contract.Client.invoke<boolean>(await factory, 'is_circle', { circle: id })
  if (result === true) knownCircles.add(id)
  return result === true
}

const isAccountWasm = (executable: xdr.ContractExecutable) =>
  executable.type === 'contractExecutableWasm' && Buffer.from(executable.wasmHash.toBytes()).toString('hex') === ACCOUNT_WASM

async function isPasskeyAccount(id: string): Promise<boolean> {
  if (knownAccounts.has(id)) return true
  const found = isAccountWasm((await server.getContractInstance(id)).executable)
  if (found) knownAccounts.add(id)
  return found
}

async function isAllowed(func: xdr.HostFunction): Promise<boolean> {
  if (func.type === 'hostFunctionTypeCreateContractV2') return isAccountWasm(func.createContractV2.executable)
  if (func.type !== 'hostFunctionTypeInvokeContract') return false
  const target = Address.fromScAddress(func.invokeContract.contractAddress).toString()
  const name = func.invokeContract.functionName.toString()
  if (!target.startsWith('C')) return false
  if (target === deployment.factory) return name === 'create_circle'
  if (target === deployment.faucet) return name === 'claim'
  if (CIRCLE_FUNCTIONS.includes(name) && (await isCircle(target))) return true
  return ACCOUNT_FUNCTIONS.includes(name) && (await isPasskeyAccount(target))
}

function checkRate(request: Request) {
  const ip = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local'
  const now = Date.now()
  const times = (recent.get(ip) ?? []).filter((t) => now - t < WINDOW_MS)
  if (times.length >= MAX_REQUESTS) throw new Refused(429, 'Too many requests. Wait a few minutes and try again.')
  recent.set(ip, [...times, now])
  if (recent.size > 5_000) recent.clear()
}

async function readRequest(request: Request): Promise<{ func: string; auth: string[] }> {
  // Other websites must not spend Turn's sponsorship.
  const origin = request.headers.get('origin')
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host')) {
    throw new Refused(403, 'Not allowed from this site.')
  }
  const text = await request.text()
  if (text.length > MAX_BODY_CHARS) throw new Refused(413, 'The transaction is too large.')
  try {
    const { func, auth } = JSON.parse(text) as { func: unknown; auth: unknown }
    if (typeof func !== 'string' || !Array.isArray(auth) || auth.length > MAX_AUTH_ENTRIES) throw new Error('shape')
    for (const entry of auth) xdr.SorobanAuthorizationEntry.fromXdr(entry as string, 'base64')
    return { func, auth: auth as string[] }
  } catch {
    throw new Refused(400, 'The transaction could not be read.')
  }
}

function parseFunction(func: string): xdr.HostFunction {
  try {
    return xdr.HostFunction.fromXdr(func, 'base64')
  } catch {
    throw new Refused(400, 'The transaction could not be read.')
  }
}

interface Submitted {
  transactionId: string | null
  hash: string | null
  status: string | null
}

async function submit(apiKey: string, func: string, auth: string[]): Promise<Submitted> {
  const response = await fetch(CHANNELS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ params: { func, auth } }),
    signal: AbortSignal.timeout(45_000),
  })
  const answer = (await response.json().catch(() => null)) as { success?: boolean; data?: Submitted; error?: string } | null
  if (!answer || typeof answer.success !== 'boolean') throw new Error(`Channels answered ${response.status} without a result`)
  if (!answer.success || !answer.data) throw new Error(answer.error || `Channels refused the transaction (${response.status})`)
  return answer.data
}

export async function POST(request: Request): Promise<Response> {
  try {
    const apiKey = process.env.CHANNELS_API_KEY
    if (!apiKey) throw new Refused(503, 'Fee sponsoring is not set up on this server.')
    checkRate(request)
    const { func, auth } = await readRequest(request)
    if (!(await isAllowed(parseFunction(func)))) throw new Refused(403, 'Turn only pays fees for its own circles.')
    const { transactionId, hash, status } = await submit(apiKey, func, auth)
    return Response.json({ success: true, data: { transactionId, hash, status } })
  } catch (error) {
    if (error instanceof Refused) return Response.json({ success: false, error: error.message }, { status: error.status })
    // Channels reports contract refusals here; the app needs the contract's code.
    const message = error instanceof Error ? error.message : 'Unknown error'
    console.error('relay failed:', message)
    return Response.json({ success: false, error: message.slice(0, 500) }, { status: 502 })
  }
}
