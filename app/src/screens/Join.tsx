import { BackLink, Connect, Facts, FundsGate, Loading, Unavailable } from '../components.tsx'
import { botNumber, loadDemo } from '../lib/demo.ts'
import { money, period, short } from '../lib/format.ts'
import { useCircle, useLoad } from '../lib/hooks.ts'
import { go } from '../lib/router.ts'
import { useTx } from '../lib/tx.tsx'
import { join, recordOf, refuseTerms, Status } from '../lib/turn.ts'
import type { TurnRecord } from '../lib/turn.ts'
import { useWallet } from '../lib/wallet.tsx'

function history(r: TurnRecord): { text: string; tone: string } {
  if (r.defaults > 0) return { text: `Walked away ${r.defaults === 1 ? 'once' : `${r.defaults} times`}`, tone: 'danger' }
  if (r.circles_completed > 0) return { text: `Finished ${r.circles_completed} circle${r.circles_completed === 1 ? '' : 's'}`, tone: 'good' }
  return { text: 'New to Turn', tone: '' }
}

export function Join({ id }: { id: string }) {
  const { signer, funds } = useWallet()
  const { run, busy } = useTx()
  const { circle, error, refresh } = useCircle(id)
  const addresses = circle?.members.map((m) => m.address) ?? []
  const { data: records } = useLoad(addresses.join() || undefined, () => Promise.all(addresses.map(recordOf)))

  if (!circle) return error ? <Unavailable text={error} /> : <Loading text="Checking this invite" />

  const { config: c, state } = circle
  const demo = loadDemo(id)
  const joined = signer && addresses.includes(signer.address)
  if (joined || state.status !== Status.Forming) {
    return (
      <div className="stack">
        <h1>{joined ? 'You’re in this circle' : 'This circle has started'}</h1>
        <a className="btn full" href={`#/circle/${id}`}>
          Open the circle
        </a>
      </div>
    )
  }

  const refusal = refuseTerms(c)
  const total = c.contribution * BigInt(c.max_members)

  const submit = async () => {
    if (!signer) return
    const result = await run({
      label: 'Joining the circle',
      done: 'You’re in',
      confirm: {
        title: `Join “${c.local_name}”?`,
        facts: [
          ['You lock now', money(c.contribution)],
          ['Goes to', `The circle’s contract, ${short(id)}`],
        ],
        note: 'What you lock comes back at the end. You can leave and get it back any time before the circle fills.',
        action: `Lock ${money(c.contribution)} and join`,
      },
      send: () => join(signer, id),
    })
    if (result) go(`circle/${id}`)
    else void refresh()
  }

  return (
    <div className="stack">
      <div className="profile">
        <BackLink />
        <div className="grow">
          <p className="eyebrow">
            You’re invited · {state.member_count} of {c.max_members} joined
          </p>
          <h1>{c.local_name}</h1>
        </div>
      </div>

      <section className="card">
        <h2>What you’re agreeing to</h2>
        <Facts
          rows={[
            ['You pay', `${money(c.contribution)} every ${period(Number(c.round_secs))}`],
            ['For', `${c.max_members} rounds, ${money(total)} in all`],
            ['You lock when joining', money(c.contribution)],
            ['You receive the pot', 'Once'],
            ['Reserve, shared out at the end', `${c.reserve_bps / 100}% of each pot`],
            ['Grace if you’re late', period(Number(c.grace_secs))],
            ['Late fee', `${c.late_fee_bps / 100}% of a share`],
          ]}
        />
        <p className="small muted">
          When the circle fills, members with the best Turn scores go first, then in order of joining. If you take the pot and stop
          paying, you lose what is locked and held back, and it stays on your record.
        </p>
      </section>

      {c.holdback_bps < 10_000 && (
        <p className="note danger">
          This circle only holds back up to {c.holdback_bps / 100}% of a pot. If someone walks away early, you could lose money.
        </p>
      )}
      {refusal && <p className="note danger">{refusal}</p>}

      <section className="card">
        <h2>Who’s in</h2>
        <ul className="list">
          {circle.members.map((m, i) => {
            const past = records && history(records[i])
            const bot = demo && botNumber(demo, m.address)
            return (
              <li key={m.address}>
                <span className="seat">{i + 1}</span>
                <span className={bot ? 'grow' : 'grow addr'}>{bot ? `Bot ${bot}` : short(m.address, 5)}</span>
                {past && <span className={`pill ${past.tone}`}>{past.text}</span>}
              </li>
            )
          })}
        </ul>
      </section>

      {signer ? (
        <>
          {!refusal && <FundsGate need={c.contribution} />}
          <button className="btn full" type="button" disabled={busy || !!refusal || !funds || funds.balance < c.contribution} onClick={submit}>
            Review and join
          </button>
        </>
      ) : (
        <Connect />
      )}
    </div>
  )
}
