import { QRCodeSVG } from 'qrcode.react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowIcon, BackIcon, ClockIcon, PotIcon, UsersIcon } from './icons.tsx'
import { explain, getTestFunds } from './lib/chain.ts'
import { TOKEN, TOKEN_CODE } from './lib/config.ts'
import { money, period, short } from './lib/format.ts'
import { inviteUrl } from './lib/router.ts'
import { useTx } from './lib/tx.tsx'
import { Status } from './lib/turn.ts'
import type { Circle } from './lib/turn.ts'
import { useWallet } from './lib/wallet.tsx'

/** Turn's mark: six seats around a table, one taking its turn. Follows the text colour. */
export function Logo({ size = 28 }: { size?: number }) {
  const seats = [
    [32, 14],
    [47.6, 41],
    [32, 50],
    [16.4, 41],
    [16.4, 23],
  ]
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <circle cx="32" cy="32" r="18" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.6" />
      {seats.map(([cx, cy]) => (
        <circle key={`${cx}${cy}`} cx={cx} cy={cy} r="5.6" fill="currentColor" />
      ))}
      <circle cx="47.6" cy="23" r="5.6" fill="var(--accent)" />
    </svg>
  )
}

/** Warm tones that keep bold white initials readable (at least 4.5:1). */
const TONES = ['#946251', '#6b5e56', '#5f7385', '#542c20', '#4b6a55', '#2f221a']

function tone(seed: string) {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return TONES[h % TONES.length]
}

export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 'T'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
}

/** A round badge with initials, coloured from a stable seed (an address or circle ID). */
export function Monogram({ text, seed, size }: { text: string; seed: string; size?: 'lg' }) {
  return (
    <span className={`mono ${size ?? ''}`} style={{ background: tone(seed) }} aria-hidden="true">
      {text}
    </span>
  )
}

export function BackLink({ href = '#/', label = 'Back' }: { href?: string; label?: string }) {
  return (
    <a className="back" href={href} aria-label={label}>
      <BackIcon size={20} />
    </a>
  )
}

export function Facts({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Choices<T extends string | number>(props: {
  legend: string
  name: string
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <fieldset>
      <legend>{props.legend}</legend>
      <div className="choices">
        {props.options.map((o) => (
          <label key={o.value}>
            <input type="radio" name={props.name} checked={o.value === props.value} onChange={() => props.onChange(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export function Loading({ text }: { text: string }) {
  return (
    <p className="row muted" role="status">
      <span className="spinner" aria-hidden="true" />
      {text}
    </p>
  )
}

/** A page that could not load: what went wrong, and a way on. */
export function Unavailable({ text }: { text: string }) {
  return (
    <div className="stack">
      <p className="note danger" role="alert">
        {text}
      </p>
      <div className="stack tight">
        <button className="btn full" type="button" onClick={() => window.location.reload()}>
          Try again
        </button>
        <a className="btn quiet full" href="#/">
          Go to your circles
        </a>
      </div>
    </div>
  )
}

/** Connect choices for someone who isn't signed in yet. */
export function Connect() {
  const { createPasskey, openPasskey, connectWallet, useTestAccount } = useWallet()
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const attempt = (open: () => Promise<void>) => async () => {
    setProblem(null)
    setWorking(true)
    try {
      await open()
    } catch (e) {
      console.error(e)
      setProblem(explain(e))
      setWorking(false)
    }
  }
  return (
    <div className="stack tight">
      <button className="btn full" type="button" disabled={working} onClick={attempt(createPasskey)}>
        Create an account with a passkey
      </button>
      <button className="btn quiet full" type="button" disabled={working} onClick={attempt(openPasskey)}>
        I already have a passkey
      </button>
      {working && <Loading text="Follow the steps on your device. A new account takes a few seconds." />}
      {problem && (
        <p className="note danger" role="alert">
          {problem}
        </p>
      )}
      <p className="small muted">
        A passkey is your fingerprint, face or device PIN. No app to install, no seed phrase and no fees. Testnet only: no real
        money, ever.
      </p>
      <div className="row wrap">
        <button className="btn quiet slim grow" type="button" disabled={working} onClick={useTestAccount}>
          Try it without a passkey
        </button>
        <button className="btn quiet slim grow" type="button" disabled={working} onClick={attempt(connectWallet)}>
          Connect a Stellar wallet
        </button>
      </div>
    </div>
  )
}

/** Shown when the account can't cover `need` yet. Renders nothing otherwise. */
export function FundsGate({ need }: { need: bigint }) {
  const { signer, funds } = useWallet()
  const { run, busy } = useTx()
  if (!signer || !funds || funds.balance >= need) return null
  return (
    <section className="card accent">
      <h2>{funds.balance > 0n ? 'You need more test tokens' : 'Get test funds to start'}</h2>
      <p>
        One tap sets up your testnet account and gives you 500 {TOKEN_CODE}, a test token with no value. You can do this once an
        hour.
      </p>
      <button
        className="btn accent full"
        type="button"
        disabled={busy}
        onClick={() =>
          run({
            label: 'Getting test funds',
            done: `You got 500 ${TOKEN_CODE}`,
            send: async (onStep) => ({ hash: await getTestFunds(signer, onStep) }),
          })
        }
      >
        Get test funds
      </button>
    </section>
  )
}

export function Invite({ circle }: { circle: string }) {
  const url = inviteUrl(circle)
  const [copied, setCopied] = useState(false)
  const share = async () => {
    if (navigator.share) {
      await navigator.share({ title: 'Join my savings circle on Turn', url }).catch(() => {})
      return
    }
    await navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 2_000)
  }
  return (
    <section className="card">
      <h2>Invite members</h2>
      <p className="muted">They scan this code or open the link. The first round starts when every seat is taken.</p>
      <div className="qr">
        <QRCodeSVG value={url} size={176} title="Invite link as a QR code" />
      </div>
      <button className="btn quiet full" type="button" onClick={share}>
        {copied ? 'Link copied' : 'Share invite link'}
      </button>
    </section>
  )
}

/** Seats around a table; the caramel one receives this round's pot. */
export function Ring({ circle, me }: { circle: Circle; me?: string }) {
  const seats = circle.config.max_members
  const active = circle.state.status === Status.Active
  const done = circle.state.status === Status.Completed
  const pot = circle.config.contribution * BigInt(seats)
  const paid = circle.members.filter((m) => m.settled_this_round).length
  const r = Math.min(13, 250 / seats)
  const label = active
    ? `Round ${circle.state.current_round + 1} of ${seats}. ${paid} of ${seats} shares are in.`
    : done
      ? 'Every round is done.'
      : `${circle.members.length} of ${seats} seats taken.`
  return (
    <svg className="ring" viewBox="0 0 240 240" role="img" aria-label={label}>
      <circle cx="120" cy="120" r="98" fill="none" stroke="var(--chip)" strokeWidth="4" />
      {Array.from({ length: seats }, (_, i) => {
        const angle = (i / seats) * 2 * Math.PI - Math.PI / 2
        const [x, y] = [120 + 98 * Math.cos(angle), 120 + 98 * Math.sin(angle)]
        const member = circle.members[i]
        const now = active && i === circle.state.current_round
        const filled = !!member && !member.info.defaulted && (!active || member.settled_this_round)
        const color = member?.info.defaulted ? 'var(--rust)' : now ? 'var(--accent)' : 'var(--primary)'
        return (
          <g key={i}>
            {member?.address === me && me && <circle cx={x} cy={y} r={r + 5} fill="none" stroke="var(--ink)" strokeWidth="2" />}
            <circle cx={x} cy={y} r={r} fill={filled ? color : 'var(--ring-bg, var(--paper))'} stroke={member ? color : 'var(--line-strong)'} strokeWidth="3" />
          </g>
        )
      })}
      <text x="120" y="104" fontSize="13" style={{ fill: 'var(--muted)' }}>
        The pot
      </text>
      <text x="120" y="134" fontSize="28" fontWeight="500" letterSpacing="-0.5">
        {money(pot, circle.config.token === TOKEN ? TOKEN_CODE : 'tokens')}
      </text>
      <text x="120" y="157" fontSize="13" style={{ fill: 'var(--muted)' }}>
        {active ? `${paid} of ${seats} paid` : done ? 'Every round is done' : `${circle.members.length} of ${seats} seats taken`}
      </text>
    </svg>
  )
}

/** Whether `me` still has to pay this round. */
export const owesNow = (circle: Circle, me?: string) =>
  circle.state.status === Status.Active && circle.members.some((m) => m.address === me && !m.settled_this_round && !m.info.defaulted)

export const circleHref = (circle: Circle) => (circle.state.status === Status.Forming ? `#/join/${circle.id}` : `#/circle/${circle.id}`)

const nameOf = (circle: Circle) => circle.config.local_name || short(circle.id)

/** Your circles as a row of tiles, with a tile to start a new one. */
export function CircleStories({ circles, me }: { circles: Circle[]; me: string }) {
  return (
    <nav className="stories" aria-label="Your circles">
      <a className="story" href="#/create">
        <span className="story-tile add" aria-hidden="true">
          +
        </span>
        <span>New</span>
      </a>
      {circles.map((c) => (
        <a key={c.id} className="story" href={circleHref(c)} aria-label={`${nameOf(c)}${owesNow(c, me) ? ', your share is due' : ''}`}>
          <span className={`story-tile ${owesNow(c, me) ? 'turn' : ''}`}>
            <Monogram text={initials(nameOf(c))} seed={c.id} />
          </span>
          <span aria-hidden="true">{nameOf(c)}</span>
        </a>
      ))}
    </nav>
  )
}

function statusPill(circle: Circle, me?: string): { text: string; tone: string } {
  const { config: c, state: s } = circle
  if (s.status === Status.Forming) return { text: `${s.member_count} of ${c.max_members} joined`, tone: '' }
  if (s.status === Status.Completed) return { text: 'Finished', tone: 'good' }
  if (owesNow(circle, me)) return { text: 'Your share is due', tone: 'accent' }
  return { text: `Round ${s.current_round + 1} of ${c.max_members}`, tone: 'dark' }
}

export function CircleCard({ circle, me }: { circle: Circle; me?: string }) {
  const { config: c, state: s } = circle
  const pill = statusPill(circle, me)
  return (
    <a className="post" href={circleHref(circle)}>
      <div className="post-head">
        <Monogram text={initials(nameOf(circle))} seed={circle.id} />
        <div className="grow">
          <h2>{nameOf(circle)}</h2>
          <p className="small muted">
            {money(c.contribution)} every {period(Number(c.round_secs))}
          </p>
        </div>
        <span className={`pill ${pill.tone}`}>{pill.text}</span>
      </div>
      <div className="post-art">
        <Ring circle={circle} me={me} />
      </div>
      <div className="post-foot">
        <span>
          <UsersIcon size={18} />
          {s.member_count}/{c.max_members}
        </span>
        <span>
          <ClockIcon size={18} />
          {s.status === Status.Active ? `Round ${s.current_round + 1}` : s.status === Status.Forming ? 'Not started' : 'Done'}
        </span>
        <span>
          <PotIcon size={18} />
          {money(c.contribution * BigInt(c.max_members))}
        </span>
        <span className="grow" />
        <ArrowIcon size={18} />
      </div>
    </a>
  )
}
