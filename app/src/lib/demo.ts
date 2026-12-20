// Demo circles: three bot members whose throwaway testnet keys live in this
// browser. The first bot takes the pot, then stops paying. Every bot action is a
// real testnet transaction.
import { Keypair } from '@stellar/stellar-sdk'
import { getTestFunds, keypairSigner } from './chain.ts'
import type { Signer } from './chain.ts'
import { UNIT } from './config.ts'
import { contribute, createCircle, join, Status } from './turn.ts'
import type { Circle } from './turn.ts'

const STORE = 'turn.demo'
const BOTS = 3
export const DEMO_ROUND_SECS = 120

interface Demo {
  circle: string
  bots: Signer[]
}

export function loadDemo(circle: string): Demo | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as { circle: string; bots: string[] } | null
    if (saved?.circle !== circle) return null
    return { circle, bots: saved.bots.map((secret) => keypairSigner(Keypair.fromSecret(secret))) }
  } catch {
    return null
  }
}

export async function startDemo(onStep: (step: string) => void): Promise<string> {
  const keys = Array.from({ length: BOTS }, () => Keypair.random())
  onStep('Creating three bot members on testnet')
  await Promise.all(keys.map((key) => getTestFunds(keypairSigner(key))))
  onStep('A bot is creating the circle')
  const { circle } = await createCircle(keypairSigner(keys[0]), {
    name: 'Demo circle',
    contribution: 10n * UNIT,
    members: BOTS + 1,
    roundSecs: DEMO_ROUND_SECS,
  })
  localStorage.setItem(STORE, JSON.stringify({ circle, bots: keys.map((key) => key.secret()) }))
  return circle
}

/** Anyone can run the circle, so in a demo a bot pays those network fees. */
export const demoKeeper = (demo: Demo) => demo.bots[0]

export const botNumber = (demo: Demo, address: string) => demo.bots.findIndex((bot) => bot.address === address) + 1

/** The bots' next move, or null if they have nothing to do. */
export function nextBotMove(demo: Demo, c: Circle): (() => Promise<unknown>) | null {
  const isMember = (address: string) => c.members.some((m) => m.address === address)
  if (c.state.status === Status.Forming) {
    // The bots leave the second seat to the person, and fill up after that.
    const personJoined = c.members.some((m) => botNumber(demo, m.address) === 0)
    const waiting = demo.bots.find((bot) => !isMember(bot.address))
    return personJoined && waiting ? () => join(waiting, c.id) : null
  }
  if (c.state.status !== Status.Active) return null
  for (const [i, bot] of demo.bots.entries()) {
    const me = c.members.find((m) => m.address === bot.address)
    if (!me || me.settled_this_round || me.info.defaulted) continue
    if (i === 0 && me.info.received) continue // took the pot, walks away
    return () => contribute(bot, c.id, me.owed_this_round)
  }
  return null
}
