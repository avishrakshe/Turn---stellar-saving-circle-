// How a circle splits each pot. Plain arithmetic with no Stellar imports, so the
// home page's calculator can use the same code as the app. The circle contract
// decides; rules.test.ts checks this against the contract's own worked examples.

const BPS = 10_000n

/** The share of each pot that goes to the reserve until the circle ends. */
export const RESERVE_BPS = 200

export interface SplitTerms {
  contribution: bigint
  holdback_bps: number
  reserve_bps: number
}

/** What the winner of a round gets, if they have no debt to the reserve. */
export function potSplit(c: SplitTerms, members: number, round: number) {
  const pot = c.contribution * BigInt(members)
  const reserveCut = (pot * BigInt(c.reserve_bps)) / BPS
  const cap = (pot * BigInt(c.holdback_bps)) / BPS
  const stillOwed = c.contribution * BigInt(members - 1 - round)
  let heldBack = stillOwed > c.contribution ? stillOwed - c.contribution : 0n
  if (heldBack > cap) heldBack = cap
  if (heldBack > pot - reserveCut) heldBack = pot - reserveCut
  return { pot, reserveCut, heldBack, now: pot - reserveCut - heldBack }
}
