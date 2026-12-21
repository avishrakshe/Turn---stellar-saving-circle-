// Auto-pay: a member's passkey account lets Turn's Circle Agent pay its share in
// one circle. The account enforces the limits on chain (see docs/ARCHITECTURE.md).
import type { Config } from './turn.ts'

/** The names of the two rules. Must match `autopayRuleNames` in api/relay.ts. */
export const autopayRuleNames = (circle: string) => ({ circle: `autopay:${circle.slice(0, 12)}`, token: `autocap:${circle.slice(0, 12)}` })

export interface AutopayRules {
  /** On the circle: only `contribute`. */
  circleRule: number
  /** On the token: only to the circle, at most `limit` per period. */
  tokenRule: number
  validUntil: number | null
}

/** Testnet closes a ledger about every 5 seconds. */
const LEDGER_SECS = 5

/**
 * The most the agent may send to the circle: one share plus the largest late fee,
 * within any half round. Half a round leaves room for one late payment followed
 * by an early one.
 */
export function autopayLimits(c: Pick<Config, 'contribution' | 'late_fee_bps' | 'round_secs'>) {
  return {
    limit: (c.contribution * BigInt(10_000 + c.late_fee_bps)) / 10_000n,
    periodLedgers: Math.max(1, Math.floor(Number(c.round_secs) / LEDGER_SECS / 2)),
  }
}

export interface AutopayResult {
  paid: { member: string; hash: string }[]
  failed: { member: string; error: string }[]
}

/** Asks the Circle Agent to pay what members with auto-pay owe right now. */
export async function requestAutopay(circle: string): Promise<AutopayResult> {
  const response = await fetch('/api/relay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ autopay: circle }),
  })
  const answer = (await response.json().catch(() => null)) as { success?: boolean; data?: AutopayResult; error?: string } | null
  if (!answer?.success || !answer.data) throw new Error(answer?.error ?? `Auto-pay answered ${response.status}`)
  return answer.data
}
