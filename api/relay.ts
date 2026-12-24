// Turn's relay, on testnet. Two jobs, both through OpenZeppelin's Stellar Channels,
// which pays the fees:
//
// 1. Sponsor transactions that members signed themselves. A smart account can't
//    pay fees, and the Channels key must stay on a server. Only what Turn needs is
//    sponsored: new passkey accounts, the faucet, the factory, genuine Turn circles
//    and a passkey account's changes to its own rules.
// 2. Act as the Circle Agent: pay each round's share for members who turned on
//    auto-pay. Their accounts give the agent's key two narrow rules per circle,
//    enforced on chain by turn_guard and a spending limit: call `contribute` on
//    that circle, and send the token only to that circle, at most one share per
//    period. Even if this key leaked, it could do nothing else.
import { createHash, timingSafeEqual } from 'node:crypto'
import { Address, contract, Networks, Operation, rpc, xdr } from '@stellar/stellar-sdk'
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, signAuthEntryWithSigners } from 'smart-account-kit'
import deployment from '../deployments/testnet.json' with { type: 'json' }

const RPC_URL = 'https://soroban-testnet.stellar.org'
const PASSPHRASE = Networks.TESTNET
/** OpenZeppelin's managed service. Same request as its ChannelsClient sends. */
const CHANNELS_URL = 'https://channels.openzeppelin.com/testnet/'
/** OpenZeppelin stellar-accounts v0.8.0, the only account code Turn creates. */
const ACCOUNT_WASM = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'
/** OpenZeppelin's Ed25519 verifier on testnet, which checks the agent's signatures. */
const ED25519_VERIFIER = 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4'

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
/** How long the agent's signature stays valid, in ledgers (about 5 minutes). */
const SIGNATURE_LEDGERS = 60
/** The scheduled sweep stops starting new circles after this, within Vercel's 300 s. */
const SWEEP_MS = 240_000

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
const clients = new Map<string, Promise<contract.Client>>()
let accountSpec: Promise<contract.Spec> | undefined

const clientFor = (contractId: string) => {
  let client = clients.get(contractId)
  if (!client) {
    client = contract.Client.from({ contractId, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE })
    client.catch(() => clients.delete(contractId))
    clients.set(contractId, client)
  }
  return client
}

/** A free simulated call. Throws if the contract refuses. */
async function read<T>(client: contract.Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const tx = await contract.Client.invoke<T>(client, name, args)
  void tx.simulationData
  return tx.result
}

async function isCircle(id: string): Promise<boolean> {
  if (knownCircles.has(id)) return true
  const found = await read<boolean>(await clientFor(deployment.factory), 'is_circle', { circle: id })
  if (found) knownCircles.add(id)
  return found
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

interface Submitted {
  transactionId: string | null
  hash: string | null
  status: string | null
}

async function submit(func: string, auth: string[]): Promise<Submitted> {
  const apiKey = process.env.CHANNELS_API_KEY
  if (!apiKey) throw new Refused(503, 'Fee sponsoring is not set up on this server.')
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

// ---------------------------------------------------------------------------
// The Circle Agent
// ---------------------------------------------------------------------------

/** Rule names the app gives the two auto-pay rules. At most 20 bytes each. */
export const autopayRuleNames = (circle: string) => ({ circle: `autopay:${circle.slice(0, 12)}`, token: `autocap:${circle.slice(0, 12)}` })

interface ContextRule {
  id: number
  name: string
  context_type: { tag: string; values?: unknown[] }
  signers: { tag: string; values: unknown[] }[]
}

interface MemberView {
  address: string
  settled_this_round: boolean
  owed_this_round: bigint
  info: { defaulted: boolean }
}

let agentKey: Ed25519Signer | undefined
function agent(): Ed25519Signer {
  const secret = process.env.CIRCLE_AGENT_SECRET
  if (!secret) throw new Refused(503, 'Auto-pay is not set up on this server.')
  agentKey ??= Ed25519Signer.fromSecret(secret, ED25519_VERIFIER)
  return agentKey
}

const isAgent = (signers: ContextRule['signers'], key: Ed25519Signer) =>
  signers.length === 1 &&
  signers[0].tag === 'External' &&
  signers[0].values[0] === ED25519_VERIFIER &&
  Buffer.from(signers[0].values[1] as Uint8Array).equals(Buffer.from(key.publicKey))

const ruleCache = new Map<string, [number, number]>()

/**
 * Finds a member's two auto-pay rules for a circle: [circle rule, token rule].
 * The account has no list function, so this reads rule IDs in order. Whatever it
 * finds, the account checks the rules again when the payment runs.
 */
async function autopayRules(account: string, circle: string, key: Ed25519Signer): Promise<[number, number] | null> {
  const cacheKey = `${account}:${circle}`
  const cached = ruleCache.get(cacheKey)
  if (cached) return cached
  // Every passkey account runs the same code, so its interface is fetched once.
  // Only the spec is kept; the contract ID here is a placeholder.
  accountSpec ??= contract.Client.fromWasmHash(ACCOUNT_WASM, { contractId: account, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE }).then(
    (c) => c.spec,
  )
  accountSpec.catch(() => (accountSpec = undefined))
  const client = new contract.Client(await accountSpec, { contractId: account, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE })
  const names = autopayRuleNames(circle)
  const count = await read<number>(client, 'get_context_rules_count')
  let circleRule: number | undefined
  let tokenRule: number | undefined
  // Rule 0 is the account's Default rule. Removed rules leave gaps in the IDs.
  for (let id = 1, found = 1, misses = 0; found < count && misses < 8 && id <= 100; id++) {
    let rule: ContextRule
    try {
      rule = await read<ContextRule>(client, 'get_context_rule', { context_rule_id: id })
    } catch {
      misses++
      continue
    }
    found++
    misses = 0
    if (rule.context_type.tag !== 'CallContract' || !isAgent(rule.signers, key)) continue
    const target = rule.context_type.values?.[0]
    if (target === circle && rule.name === names.circle) circleRule = id
    if (target === deployment.token.contract && rule.name === names.token) tokenRule = id
  }
  if (circleRule === undefined || tokenRule === undefined) return null
  const ids: [number, number] = [circleRule, tokenRule]
  ruleCache.set(cacheKey, ids)
  return ids
}

/**
 * The address an auth entry is signed for. Since Protocol 27, simulation records
 * the V2 form, which can also carry delegates. Same switch as the SDK's own
 * getAddressCredentials, which it does not export.
 */
function addressOf(credentials: xdr.SorobanCredentials): xdr.SorobanAddressCredentials | null {
  switch (credentials.type) {
    case 'sorobanCredentialsAddress':
      return credentials.address
    case 'sorobanCredentialsAddressV2':
      return credentials.addressV2
    case 'sorobanCredentialsAddressWithDelegates':
      return credentials.addressWithDelegates.addressCredentials
    default:
      return null
  }
}

/** Signs and sends one `contribute` for a member, as the agent. */
async function payFor(circle: contract.Client, member: string, amount: bigint, ids: [number, number], key: Ed25519Signer) {
  // No source account: the sponsor supplies it. The simulation records whose
  // authorization the call needs.
  const tx = await contract.Client.invoke<null>(circle, 'contribute', { member, amount })
  void tx.simulationData
  const op = tx.built?.operations[0] as Operation.InvokeHostFunction | undefined
  const entries = op?.auth ?? []
  // Sign exactly one thing: the member's authorization of this contribute call.
  const [entry] = entries
  const signer = entry && addressOf(entry.credentials)
  if (!op || entries.length !== 1 || !signer || Address.fromScAddress(signer.address).toString() !== member) {
    throw new Error('The contribution needs an authorization the agent does not give.')
  }
  const { sequence } = await server.getLatestLedger()
  const signed = await signAuthEntryWithSigners(entry, [key], {
    networkPassphrase: PASSPHRASE,
    authDigestScheme: KNOWN_AUTH_DIGEST_SCHEMES[ACCOUNT_WASM],
    // Pre-order: the circle call first, then the token transfer inside it.
    contextRuleIds: ids,
    expiration: sequence + SIGNATURE_LEDGERS,
  })
  const sent = await submit(op.func.toXdr('base64'), [signed.toXdr('base64')])
  if (!sent.hash) throw new Error('Sent without a transaction hash')
  const done = await server.pollTransaction(sent.hash, { attempts: 30 })
  if (done.status !== 'SUCCESS') throw new Error(`Transaction ${done.status}: ${sent.hash}`)
  return sent.hash
}

interface AutopayResult {
  paid: { member: string; hash: string }[]
  failed: { member: string; error: string }[]
}

const running = new Map<string, Promise<AutopayResult>>()

/** Pays this round's share for every member of a circle who turned on auto-pay. */
function autopay(circleId: string): Promise<AutopayResult> {
  // Two visitors may ask at once; one run is enough.
  let run = running.get(circleId)
  if (!run) {
    run = runAutopay(circleId).finally(() => running.delete(circleId))
    running.set(circleId, run)
  }
  return run
}

async function runAutopay(circleId: string): Promise<AutopayResult> {
  const key = agent()
  const result: AutopayResult = { paid: [], failed: [] }
  if (!(await isCircle(circleId))) throw new Refused(403, 'That is not a Turn circle.')
  const circle = await clientFor(circleId)
  const state = await read<{ status: number }>(circle, 'state')
  if (state.status !== 1) return result
  for (const m of await read<MemberView[]>(circle, 'member_views')) {
    if (m.settled_this_round || m.owed_this_round <= 0n || m.info.defaulted || !m.address.startsWith('C')) continue
    if (!(await isPasskeyAccount(m.address))) continue
    const ids = await autopayRules(m.address, circleId, key)
    if (!ids) continue
    try {
      result.paid.push({ member: m.address, hash: await payFor(circle, m.address, m.owed_this_round, ids, key) })
    } catch (error) {
      // The member may have removed or changed the rules: look again next time.
      ruleCache.delete(`${m.address}:${circleId}`)
      const message = error instanceof Error ? error.message : String(error)
      console.error(`auto-pay failed for ${m.address} in ${circleId}:`, message)
      result.failed.push({ member: m.address, error: message.slice(0, 300) })
    }
  }
  return result
}

/** The scheduled run: every circle, newest last. */
async function sweep() {
  const started = Date.now()
  const factory = await clientFor(deployment.factory)
  const count = await read<number>(factory, 'circle_count')
  let paid = 0
  let failed = 0
  let checked = 0
  for (let start = 0; start < count && Date.now() - started < SWEEP_MS; start += 50) {
    for (const id of await read<string[]>(factory, 'circles', { start, limit: 50 })) {
      if (Date.now() - started >= SWEEP_MS) break
      checked++
      try {
        const result = await autopay(id)
        paid += result.paid.length
        failed += result.failed.length
      } catch (error) {
        failed++
        console.error(`auto-pay sweep failed for ${id}:`, error instanceof Error ? error.message : error)
      }
    }
  }
  return { checked, of: count, paid, failed }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function checkRate(request: Request) {
  const ip = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local'
  const now = Date.now()
  const times = (recent.get(ip) ?? []).filter((t) => now - t < WINDOW_MS)
  if (times.length >= MAX_REQUESTS) throw new Refused(429, 'Too many requests. Wait a few minutes and try again.')
  recent.set(ip, [...times, now])
  if (recent.size > 5_000) recent.clear()
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  // Other websites must not spend Turn's sponsorship.
  const origin = request.headers.get('origin')
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host')) {
    throw new Refused(403, 'Not allowed from this site.')
  }
  const text = await request.text()
  if (text.length > MAX_BODY_CHARS) throw new Refused(413, 'The transaction is too large.')
  try {
    const body = JSON.parse(text) as unknown
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('shape')
    return body as Record<string, unknown>
  } catch {
    throw new Refused(400, 'The transaction could not be read.')
  }
}

function readTransaction(body: Record<string, unknown>): { func: xdr.HostFunction; funcXdr: string; auth: string[] } {
  try {
    const { func, auth } = body
    if (typeof func !== 'string' || !Array.isArray(auth) || auth.length > MAX_AUTH_ENTRIES) throw new Error('shape')
    for (const entry of auth) xdr.SorobanAuthorizationEntry.fromXdr(entry as string, 'base64')
    return { func: xdr.HostFunction.fromXdr(func, 'base64'), funcXdr: func, auth: auth as string[] }
  } catch {
    throw new Refused(400, 'The transaction could not be read.')
  }
}

const fail = (error: unknown) => {
  if (error instanceof Refused) return Response.json({ success: false, error: error.message }, { status: error.status })
  // Channels reports contract refusals here; the app needs the contract's code.
  const message = error instanceof Error ? error.message : 'Unknown error'
  console.error('relay failed:', message)
  return Response.json({ success: false, error: message.slice(0, 500) }, { status: 502 })
}

/** Sponsors a member's own transaction, or asks the agent to run auto-pay for a circle. */
export async function POST(request: Request): Promise<Response> {
  try {
    checkRate(request)
    const body = await readBody(request)
    if (typeof body.autopay === 'string') {
      return Response.json({ success: true, data: await autopay(body.autopay) })
    }
    const { func, funcXdr, auth } = readTransaction(body)
    if (!(await isAllowed(func))) throw new Refused(403, 'Turn only pays fees for its own circles.')
    const { transactionId, hash, status } = await submit(funcXdr, auth)
    return Response.json({ success: true, data: { transactionId, hash, status } })
  } catch (error) {
    return fail(error)
  }
}

/** Compares secrets in constant time, so the answer's timing says nothing about them. */
const sameSecret = (a: string, b: string) => {
  const digest = (text: string) => createHash('sha256').update(text).digest()
  return timingSafeEqual(digest(a), digest(b))
}

/** The scheduled auto-pay run. Vercel sends CRON_SECRET with it. */
export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET
  if (!secret || !sameSecret(request.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
    return Response.json({ success: false, error: 'Not allowed.' }, { status: 401 })
  }
  try {
    return Response.json({ success: true, data: await sweep() })
  } catch (error) {
    return fail(error)
  }
}
