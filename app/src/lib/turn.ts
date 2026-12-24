// Turn's circle rules as the app needs them. The contract decides everything;
// this only predicts what it will accept, so the app can show the next step.
import { StrKey } from '@stellar/stellar-sdk'
import { call, read } from './chain.ts'
import type { Signer } from './chain.ts'
import { FACTORY, REPUTATION, TOKEN } from './config.ts'
import { RESERVE_BPS } from './split.ts'

export { potSplit, RESERVE_BPS } from './split.ts'

export const Status = { Forming: 0, Active: 1, Completed: 2 } as const

export interface Config {
  token: string
  contribution: bigint
  max_members: number
  round_secs: bigint
  grace_secs: bigint
  holdback_bps: number
  reserve_bps: number
  late_fee_bps: number
  payout_mode: { tag: 'Fixed'; values: undefined }
  local_name: string
  demo: boolean
}

export interface State {
  status: number
  current_round: number
  round_start: bigint
  member_count: number
  settled_count: number
  pot: bigint
  reserve: bigint
}

export interface Member {
  address: string
  settled_this_round: boolean
  owed_this_round: bigint
  info: {
    position: number
    score_at_join: number
    collateral: bigint
    held_back: bigint
    debt: bigint
    received: boolean
    defaulted: boolean
    claimed: boolean
  }
}

export interface TurnRecord {
  circles_joined: number
  circles_completed: number
  defaults: number
  on_time: number
  late: number
}

export interface Circle {
  id: string
  config: Config
  state: State
  members: Member[]
}

/**
 * The longest round this app will join. The contract sets no upper limit, and once
 * a circle is full nobody can leave, so a creator could lock everyone's deposit
 * for years. Turn's own circles use a month at most.
 */
export const MAX_ROUND_SECS = 92 * 86_400

/** Why this app won't join a circle, or null if its terms are fine. */
export function refuseTerms(c: Pick<Config, 'token' | 'round_secs'>): string | null {
  if (c.token !== TOKEN) return 'This circle uses a token this app doesn’t know, so you can’t join it here.'
  if (c.round_secs > BigInt(MAX_ROUND_SECS)) {
    return 'Each round of this circle lasts more than three months, and nobody can leave once it is full. To protect your money, you can’t join it here.'
  }
  return null
}

/** The ledger clock runs a few seconds behind ours. */
const CLOCK_MARGIN = 6

const genuine = new Set<string>()
const configs = new Map<string, Config>()

/**
 * Loads a circle, after checking with the factory that it really is one. Anyone
 * can deploy a look-alike contract and send a link to it.
 */
export async function loadCircle(id: string): Promise<Circle> {
  if (!genuine.has(id)) {
    if (!StrKey.isValidContract(id)) throw new NotACircle()
    if (!(await read<boolean>(FACTORY, 'is_circle', { circle: id }))) throw new NotACircle()
    genuine.add(id)
  }
  const known = configs.get(id)
  const [config, state, members] = await Promise.all([
    known ?? read<Config>(id, 'config'),
    read<State>(id, 'state'),
    read<Member[]>(id, 'member_views'),
  ])
  configs.set(id, config)
  return { id, config, state, members }
}

export class NotACircle extends Error {
  constructor() {
    super('This link does not lead to a Turn circle. Don’t send money to it.')
  }
}

export const circlesOf = (member: string) => read<string[]>(FACTORY, 'circles_of', { member })
export const newestCircles = (limit: number) => read<string[]>(FACTORY, 'circles', { start: 0, limit })
export const recordOf = (member: string) => read<TurnRecord>(REPUTATION, 'record', { member })
export const scoreOf = (member: string) => read<number>(REPUTATION, 'score', { member })

export interface NewCircle {
  name: string
  contribution: bigint
  members: number
  roundSecs: number
}

export async function createCircle(signer: Signer, c: NewCircle) {
  const demo = c.roundSecs < 86_400
  const config: Config = {
    token: TOKEN,
    contribution: c.contribution,
    max_members: c.members,
    round_secs: BigInt(c.roundSecs),
    grace_secs: BigInt(demo ? Math.floor(c.roundSecs / 6) : 86_400),
    // Full cover: the only setting where paying members can't lose money.
    holdback_bps: 10_000,
    reserve_bps: RESERVE_BPS,
    // The contract allows at most one contribution in fees and cuts per circle.
    late_fee_bps: Math.min(1_000, Math.floor(10_000 / c.members) - RESERVE_BPS),
    payout_mode: { tag: 'Fixed', values: undefined },
    local_name: c.name,
    demo,
  }
  const { result, hash } = await call<string>(signer, FACTORY, 'create_circle', { creator: signer.address, config })
  return { circle: result, hash }
}

export const join = (signer: Signer, circle: string) => call<void>(signer, circle, 'join', { member: signer.address })
export const leave = (signer: Signer, circle: string) => call<bigint>(signer, circle, 'leave', { member: signer.address })
export const contribute = (signer: Signer, circle: string, amount: bigint) =>
  call<void>(signer, circle, 'contribute', { member: signer.address, amount })

export const deadlineOf = (c: Circle) => Number(c.state.round_start + c.config.round_secs)

export interface Step {
  kind: 'cover' | 'slash' | 'payout' | 'claim'
  member: string
}

/** Steps anyone may trigger now, in the order the contract needs them. */
export function dueSteps(c: Circle, now: number): Step[] {
  if (c.state.status === Status.Completed) {
    return c.members.filter((m) => !m.info.claimed && !m.info.defaulted).map((m) => ({ kind: 'claim', member: m.address }))
  }
  const deadline = deadlineOf(c) + CLOCK_MARGIN
  if (c.state.status !== Status.Active || now < deadline) return []
  const graceOver = now >= deadline + Number(c.config.grace_secs)
  const steps: Step[] = []
  let waiting = false
  for (const m of c.members) {
    if (m.settled_this_round) continue
    if (!m.info.received || m.info.defaulted) steps.push({ kind: 'cover', member: m.address })
    else if (graceOver) steps.push({ kind: 'slash', member: m.address })
    else waiting = true
  }
  if (!waiting) steps.push({ kind: 'payout', member: c.members[c.state.current_round].address })
  return steps
}

export function runStep(signer: Signer, circle: string, step: Step) {
  const fn = { cover: 'cover_shortfall', slash: 'slash', payout: 'payout', claim: 'claim' }[step.kind]
  return call<unknown>(signer, circle, fn, step.kind === 'payout' ? {} : { member: step.member })
}
