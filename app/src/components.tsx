import { QRCodeSVG } from 'qrcode.react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { explain, getTestFunds } from './lib/chain.ts'
import { TOKEN, TOKEN_CODE } from './lib/config.ts'
import { money, period, short } from './lib/format.ts'
import { inviteUrl } from './lib/router.ts'
import { useTx } from './lib/tx.tsx'
import { Status } from './lib/turn.ts'
import type { Circle } from './lib/turn.ts'
import { useWallet } from './lib/wallet.tsx'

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
      {problem && <p className="note danger">{problem}</p>}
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
    <section className="card sun">
      <h2>{funds.balance > 0n ? 'You need more test tokens' : 'Get test funds to start'}</h2>
      <p>
        One tap sets up your testnet account and gives you 500 {TOKEN_CODE}, a test token with no value. You can do this once an
        hour.
      </p>
      <button
        className="btn sun full"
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

/** Seats around a table; the sun-coloured one receives this round's pot. */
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
      <circle cx="120" cy="120" r="98" fill="none" stroke="var(--green-soft)" strokeWidth="5" />
      {Array.from({ length: seats }, (_, i) => {
        const angle = (i / seats) * 2 * Math.PI - Math.PI / 2
        const [x, y] = [120 + 98 * Math.cos(angle), 120 + 98 * Math.sin(angle)]
        const member = circle.members[i]
        const now = active && i === circle.state.current_round
        const filled = !!member && !member.info.defaulted && (!active || member.settled_this_round)
        const color = member?.info.defaulted ? 'var(--danger)' : now ? 'var(--sun)' : 'var(--green)'
        return (
          <g key={i}>
            {member?.address === me && me && <circle cx={x} cy={y} r={r + 5} fill="none" stroke="var(--ink)" strokeWidth="2" />}
            <circle cx={x} cy={y} r={r} fill={filled ? color : 'var(--paper)'} stroke={member ? color : 'var(--line-strong)'} strokeWidth="3" />
          </g>
        )
      })}
      <text x="120" y="104" fontSize="13" style={{ fill: 'var(--muted)' }}>
        The pot
      </text>
      <text x="120" y="133" fontSize="27" fontFamily="var(--serif)">
        {money(pot, circle.config.token === TOKEN ? TOKEN_CODE : 'tokens')}
      </text>
      <text x="120" y="156" fontSize="13" style={{ fill: 'var(--muted)' }}>
        {active ? `${paid} of ${seats} paid` : done ? 'Every round is done' : `${circle.members.length} of ${seats} seats taken`}
      </text>
    </svg>
  )
}

export function CircleCard({ circle }: { circle: Circle }) {
  const { config: c, state: s } = circle
  const open = s.status === Status.Forming
  return (
    <a className="card" href={open ? `#/join/${circle.id}` : `#/circle/${circle.id}`}>
      <div className="row between">
        <h2 className="grow">{c.local_name || short(circle.id)}</h2>
        <span className={`pill ${s.status === Status.Active ? 'sun' : 'green'}`}>
          {open ? `${s.member_count} of ${c.max_members} joined` : s.status === Status.Active ? `Round ${s.current_round + 1} of ${c.max_members}` : 'Finished'}
        </span>
      </div>
      <p className="muted">
        {money(c.contribution)} every {period(Number(c.round_secs))}
      </p>
    </a>
  )
}
