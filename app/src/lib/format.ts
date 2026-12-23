import { TOKEN_CODE, UNIT } from './config.ts'

/** 12_500_000n -> "1.25 TUSD" */
export function money(units: bigint, code = TOKEN_CODE): string {
  const sign = units < 0n ? '-' : ''
  const abs = units < 0n ? -units : units
  const cents = (abs * 100n) / UNIT
  const fraction = cents % 100n
  const whole = (cents / 100n).toLocaleString('en-US')
  return `${sign}${whole}${fraction === 0n ? '' : `.${fraction.toString().padStart(2, '0')}`} ${code}`
}

/** "12.5" -> 125_000_000n, or null if it isn't a positive amount with at most 7 decimals. */
export function parseAmount(text: string): bigint | null {
  const match = /^(\d{1,9})(?:\.(\d{1,7}))?$/.exec(text.trim())
  if (!match) return null
  const units = BigInt(match[1]) * UNIT + BigInt((match[2] ?? '').padEnd(7, '0'))
  return units > 0n ? units : null
}

export const short = (address: string, n = 4) => `${address.slice(0, n)}…${address.slice(-n)}`

export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s} s`
  if (s < 3_600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
  if (s < 172_800) {
    const hours = Math.round(s / 3_600)
    return hours === 1 ? '1 hour' : `${hours} hours`
  }
  return `${Math.round(s / 86_400)} days`
}

export function period(seconds: number): string {
  if (seconds === 86_400) return 'day'
  if (seconds === 604_800) return 'week'
  if (seconds === 2_592_000) return 'month'
  return duration(seconds).replace(' 00 s', '')
}
