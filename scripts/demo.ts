// Runs one whole savings circle on testnet with four bot members.
// The first member to receive the pot stops paying. The script then checks on
// chain that every other member still ends with at least what they started
// with, and exits with an error if not.
//
// Works from a fresh clone: each run issues its own throwaway test token and
// funds its own accounts with friendbot. Only the factory address is shared.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Asset, contract, Keypair, Operation } from '@stellar/stellar-sdk'
import {
  clientOptions,
  ensureAssetContract,
  ensureFunded,
  explorerTx,
  loadDeployment,
  loadKey,
  ROOT,
  sleep,
  submit,
  TEST_ASSET_CODE,
  UNIT,
} from './lib.ts'

const MEMBERS = 4
const CONTRIBUTION = 10n * UNIT
const START_BALANCE = 100n * UNIT
const ROUND_SECS = 120n
const GRACE_SECS = 20n
/** How long to wait for the ledger clock to pass a deadline before giving up. */
const READY_TIMEOUT_MS = 60_000
/** How long a free read may be retried while an RPC server catches up. */
const LAG_TIMEOUT_MS = 15_000

interface CircleState {
  current_round: number
  round_start: bigint
  reserve: bigint
}
interface MemberInfo {
  received: boolean
  defaulted: boolean
}

const deployment = loadDeployment()
/** Anyone can run the permissionless steps; here it is a separate account. */
const keeper = loadKey('keeper')
const issuer = Keypair.random()
const asset = new Asset(TEST_ASSET_CODE, issuer.publicKey())
const transactions: { step: string; hash: string }[] = []
const clients = new Map<string, Promise<contract.Client>>()

function clientFor(key: Keypair, contractId: string): Promise<contract.Client> {
  const id = `${key.publicKey()}:${contractId}`
  let client = clients.get(id)
  if (!client) {
    client = contract.Client.from({ contractId, ...clientOptions(key) })
    clients.set(id, client)
  }
  return client
}

/**
 * Simulates a call until the contract accepts it. Only this free step is ever
 * retried, never a sent transaction. The public RPC has several servers, and one
 * can be a ledger behind the last transaction.
 */
async function simulate<T>(
  key: Keypair,
  contractId: string,
  name: string,
  args: Record<string, unknown>,
  patienceMs = LAG_TIMEOUT_MS,
): Promise<contract.AssembledTransaction<T>> {
  const giveUp = Date.now() + patienceMs
  for (;;) {
    try {
      const tx = await contract.Client.invoke<T>(await clientFor(key, contractId), name, args)
      // Throws if the contract refused. `tx.result` would return the error instead.
      void tx.simulationData
      return tx
    } catch (error) {
      if (Date.now() > giveUp) throw error
      await sleep(2_000)
    }
  }
}

async function read<T>(contractId: string, name: string, args: Record<string, unknown> = {}): Promise<T> {
  return (await simulate<T>(keeper, contractId, name, args)).result
}

/** Reads until `ok`, for values a lagging server may still show as they were. */
async function readUntil<T>(get: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  const giveUp = Date.now() + READY_TIMEOUT_MS
  for (;;) {
    const value = await get()
    if (ok(value)) return value
    if (Date.now() > giveUp) throw new Error(`Timed out waiting: ${what}`)
    await sleep(2_000)
  }
}

/** Signs and sends a call. `notBefore` (unix seconds) is a deadline it must wait for. */
async function act<T>(
  key: Keypair,
  contractId: string,
  name: string,
  args: Record<string, unknown>,
  label: string,
  notBefore = 0n,
): Promise<T> {
  await sleep(Math.max(0, Number(notBefore) * 1000 - Date.now()))
  const tx = await simulate<T>(key, contractId, name, args, READY_TIMEOUT_MS)
  const sent = await tx.signAndSend()
  const hash = sent.sendTransactionResponse?.hash ?? ''
  transactions.push({ step: label, hash })
  console.log(`  ${label}\n    ${explorerTx(hash)}`)
  return sent.result
}
async function createMembers(): Promise<Keypair[]> {
  const bots = Array.from({ length: MEMBERS }, () => Keypair.random())
  await Promise.all(
    bots.map(async (bot) => {
      await ensureFunded(bot)
      await submit(bot, [Operation.changeTrust({ asset })], { isContractCall: false })
    }),
  )
  const amount = (START_BALANCE / UNIT).toString()
  await submit(
    issuer,
    bots.map((bot) => Operation.payment({ destination: bot.publicKey(), asset, amount })),
    { isContractCall: false },
  )
  return bots
}

async function main() {
  console.log(`Setting up ${MEMBERS} members with ${START_BALANCE / UNIT} ${TEST_ASSET_CODE} (test token) each...`)
  await Promise.all([ensureFunded(keeper), ensureFunded(issuer)])
  const { id: token } = await ensureAssetContract(keeper, asset)
  const balanceOf = (address: string) => read<bigint>(token, 'balance', { id: address })
  const bots = await createMembers()
  const byAddress = new Map(bots.map((bot) => [bot.publicKey(), bot]))
  const [creator, ...joiners] = bots

  const circle = await act<string>(
    creator,
    deployment.factory,
    'create_circle',
    {
      creator: creator.publicKey(),
      config: {
        token,
        contribution: CONTRIBUTION,
        max_members: MEMBERS,
        round_secs: ROUND_SECS,
        grace_secs: GRACE_SECS,
        holdback_bps: 10_000,
        reserve_bps: 200,
        late_fee_bps: 1_000,
        payout_mode: { tag: 'Fixed', values: undefined },
        local_name: 'Demo family chama',
        demo: true,
      },
    },
    'create circle',
  )
  console.log(`Circle ${circle}`)
  // One at a time: every join writes the same circle state.
  for (const [i, bot] of joiners.entries()) {
    await act(bot, circle, 'join', { member: bot.publicKey() }, `member ${i + 2} joins`)
  }

  const order = await read<string[]>(circle, 'payout_order')
  const nameOf = (address: string) => `#${order.indexOf(address) + 1}`
  const walker = order[0]

  for (let round = 0; round < MEMBERS; round++) {
    const state = await readUntil(
      () => read<CircleState>(circle, 'state'),
      (s) => s.current_round === round && s.round_start > 0n,
      `round ${round + 1} to start`,
    )
    const deadline = state.round_start + ROUND_SECS
    console.log(`\nRound ${round + 1} of ${MEMBERS}: ${nameOf(order[round])} receives the pot`)

    for (const address of order) {
      if (address === walker && round > 0) continue
      await act(byAddress.get(address)!, circle, 'contribute', { member: address, amount: CONTRIBUTION }, `${nameOf(address)} pays round ${round + 1}`)
    }
    if (round > 0 && !(await read<MemberInfo>(circle, 'member', { member: walker })).defaulted) {
      console.log(`  ${nameOf(walker)} took the pot and has stopped paying. Waiting for the grace period to end...`)
      await act(keeper, circle, 'slash', { member: walker }, `${nameOf(walker)} is slashed`, deadline + GRACE_SECS)
    }
    await act(keeper, circle, 'payout', {}, `payout of round ${round + 1}`, deadline)
  }

  console.log('\nCircle complete. Members collect their collateral, holdback and reserve share:')
  for (const address of order.slice(1)) {
    await act(byAddress.get(address)!, circle, 'claim', { member: address }, `${nameOf(address)} claims`)
  }

  // Every token must be accounted for: what members hold plus what the circle holds.
  const { results, left } = await readUntil(
    async () => ({
      results: await Promise.all(
        order.map(async (address) => ({ address, change: (await balanceOf(address)) - START_BALANCE })),
      ),
      left: await balanceOf(circle),
    }),
    (b) => b.results.reduce((sum, r) => sum + r.change, b.left) === 0n,
    'all tokens to be accounted for',
  )
  console.log('\nNet result per member:')
  for (const { address, change } of results) {
    console.log(`  ${nameOf(address)} ${address === walker ? '(walked away)' : '(paid every round)'}: ${Number(change) / Number(UNIT)} ${TEST_ASSET_CODE}`)
  }
  console.log(`  Left in the circle contract: ${Number(left) / Number(UNIT)}`)

  const outFile = join(ROOT, 'deployments', 'demo-latest.json')
  writeFileSync(
    outFile,
    `${JSON.stringify({ circle, finishedAt: new Date().toISOString(), transactions, results: results.map((r) => ({ ...r, change: r.change.toString() })) }, null, 2)}\n`,
  )
  const losers = results.filter((r) => r.address !== walker && r.change < 0n)
  if (losers.length > 0) throw new Error(`${losers.length} honest member(s) lost money`)
  console.log('\nOK: nobody who kept paying lost money.')
}

await main()
