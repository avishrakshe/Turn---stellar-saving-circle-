// Passkey accounts: an OpenZeppelin smart account on Stellar that a fingerprint,
// face or device PIN unlocks. There is no seed phrase and no fee to pay; Turn's
// sponsor endpoint pays testnet fees. Loaded only when someone uses a passkey.
import { Address, hash, StrKey, xdr } from '@stellar/stellar-sdk'
import type { contract } from '@stellar/stellar-sdk'
import {
  createCallContractContext,
  createEd25519Signer,
  createSpendingLimitParams,
  IndexedDBStorage,
  SmartAccountKit,
} from 'smart-account-kit'
import type { StoredCredential } from 'smart-account-kit'
import { autopayLimits, autopayRuleNames } from './autopay.ts'
import type { AutopayRules } from './autopay.ts'
import { Status } from './turn.ts'
import type { Circle } from './turn.ts'
import { server } from './chain.ts'
import type { Signer } from './chain.ts'
import {
  ACCOUNT_WASM,
  CIRCLE_AGENT,
  ED25519_VERIFIER,
  GUARD,
  HORIZON_URL,
  PASSPHRASE,
  RPC_URL,
  SPENDING_LIMIT_POLICY,
  TOKEN,
  WEBAUTHN_VERIFIER,
} from './config.ts'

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

// ---------------------------------------------------------------------------
// Auto-pay
// ---------------------------------------------------------------------------

const agentKey = StrKey.decodeEd25519PublicKey(CIRCLE_AGENT)
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

interface RuleView {
  name: string
  context_type: { tag: string; values?: readonly unknown[] }
  signers: readonly { tag: string; values: readonly unknown[] }[]
  valid_until?: number | null
}

const isAgent = (rule: RuleView) =>
  rule.signers.length === 1 &&
  rule.signers[0].tag === 'External' &&
  rule.signers[0].values[0] === ED25519_VERIFIER &&
  sameBytes(rule.signers[0].values[1] as Uint8Array, agentKey)

/** Reads the account's rules in ID order: it has no list function. */
async function scanAutopay(circle: string): Promise<Partial<AutopayRules>> {
  const names = autopayRuleNames(circle)
  const count = await kit.rules.count()
  const found: Partial<AutopayRules> = {}
  // Rule 0 is the passkey's Default rule. Removed rules leave gaps in the IDs.
  for (let id = 1, seen = 1, misses = 0; seen < count && misses < 8 && id <= 100; id++) {
    let rule: RuleView
    try {
      rule = (await kit.rules.get(id)).result as RuleView
    } catch {
      misses++
      continue
    }
    seen++
    misses = 0
    if (rule.context_type.tag !== 'CallContract' || !isAgent(rule)) continue
    const target = rule.context_type.values?.[0]
    if (target === circle && rule.name === names.circle) found.circleRule = id
    if (target === TOKEN && rule.name === names.token) {
      found.tokenRule = id
      found.validUntil = rule.valid_until ?? null
    }
  }
  return found
}

/** This account's auto-pay rules for a circle, if both are there. */
export async function findAutopay(circle: string): Promise<AutopayRules | null> {
  const found = await scanAutopay(circle)
  return found.circleRule !== undefined && found.tokenRule !== undefined ? (found as AutopayRules) : null
}

async function admin<T>(tx: contract.AssembledTransaction<T>): Promise<string> {
  const sent = await kit.signAndSubmitAdmin(tx)
  if (!sent.success) throw sent.error
  return sent.hash
}

/** A turn_guard parameter: `OnlyFunctions([...])` or `OnlyRecipients([...])`. */
const guardParams = (variant: 'OnlyFunctions' | 'OnlyRecipients', values: xdr.ScVal[]) =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant), xdr.ScVal.scvVec(values)])

/** The account stores policies in a map sorted by contract address. */
const policyMap = (entries: [string, xdr.ScVal][]) =>
  new Map(
    entries.sort(([a], [b]) => {
      const x = StrKey.decodeContract(a)
      const y = StrKey.decodeContract(b)
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]
      return 0
    }),
  )

/** A ledger after the circle's last payment, so the rules switch themselves off. */
async function ruleEnd(c: Circle): Promise<number> {
  const now = Date.now() / 1000
  const round = Number(c.config.round_secs)
  const end =
    c.state.status === Status.Active
      ? Number(c.state.round_start) + (c.config.max_members - c.state.current_round) * round
      : now + c.config.max_members * round + 7 * 86_400
  const { sequence } = await server.getLatestLedger()
  // Ledgers are about 5 s apart; counting 4 s each errs on the late side.
  return Math.min(sequence + Math.ceil((end + round + 86_400 - now) / 4), 2 ** 32 - 1)
}

/**
 * Lets the Circle Agent pay this account's share in one circle. Two account
 * changes, each signed with the passkey: a rule on the circle that allows only
 * `contribute`, and a rule on the token that allows paying only this circle,
 * capped by a spending limit.
 */
export async function turnOnAutopay(c: Circle, onStep: (step: string) => void = () => {}): Promise<string> {
  const names = autopayRuleNames(c.id)
  const { limit, periodLedgers } = autopayLimits(c.config)
  const signers = [createEd25519Signer(ED25519_VERIFIER, agentKey)]
  const validUntil = await ruleEnd(c)
  const existing = await scanAutopay(c.id)
  let hash = ''
  if (existing.circleRule === undefined) {
    onStep('Step 1 of 2: let the agent call contribute on this circle')
    const policies = policyMap([[GUARD, guardParams('OnlyFunctions', [xdr.ScVal.scvSymbol('contribute')])]])
    hash = await admin(await kit.rules.add(createCallContractContext(c.id), names.circle, signers, policies, validUntil))
  }
  if (existing.tokenRule === undefined) {
    onStep('Step 2 of 2: let it pay only this circle, up to the limit')
    const policies = policyMap([
      [GUARD, guardParams('OnlyRecipients', [new Address(c.id).toScVal()])],
      [SPENDING_LIMIT_POLICY, kit.convertPolicyParams('spending_limit', createSpendingLimitParams(limit, periodLedgers))],
    ])
    hash = await admin(await kit.rules.add(createCallContractContext(TOKEN), names.token, signers, policies, validUntil))
  }
  return hash
}

/** Removes both auto-pay rules for a circle. */
export async function turnOffAutopay(circle: string, onStep: (step: string) => void = () => {}): Promise<string> {
  const found = await scanAutopay(circle)
  let hash = ''
  if (found.tokenRule !== undefined) {
    onStep('Step 1 of 2: stop the agent paying this circle')
    hash = await admin(await kit.rules.remove(found.tokenRule))
  }
  if (found.circleRule !== undefined) {
    onStep('Step 2 of 2: stop it calling the circle')
    hash = await admin(await kit.rules.remove(found.circleRule))
  }
  return hash
}