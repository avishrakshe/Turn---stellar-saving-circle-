import { useState } from 'react'
import { BackLink, Choices, Facts, FundsGate } from '../components.tsx'
import type { Signer } from '../lib/chain.ts'
import { TOKEN_CODE } from '../lib/config.ts'
import { money, parseAmount, period } from '../lib/format.ts'
import { go } from '../lib/router.ts'
import { useTx } from '../lib/tx.tsx'
import { createCircle, potSplit, RESERVE_BPS } from '../lib/turn.ts'
import { useWallet } from '../lib/wallet.tsx'

const ROUNDS = [
  { value: 120, label: '2 minutes (to try it)' },
  { value: 86_400, label: 'Daily' },
  { value: 604_800, label: 'Weekly' },
  { value: 2_592_000, label: 'Monthly' },
]
const MAX_NAME_BYTES = 24

export function Create({ signer }: { signer: Signer }) {
  const { funds } = useWallet()
  const { run, busy } = useTx()
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('10')
  const [members, setMembers] = useState(4)
  const [roundSecs, setRoundSecs] = useState(604_800)

  const contribution = parseAmount(amount)
  // The contract counts bytes, and many scripts use several per letter.
  const nameTooLong = new TextEncoder().encode(name.trim()).length > MAX_NAME_BYTES
  const affordable = !!funds && !!contribution && funds.balance >= contribution
  const split = contribution && potSplit({ contribution, holdback_bps: 10_000, reserve_bps: RESERVE_BPS }, members, 0)

  const submit = async () => {
    if (!contribution) return
    const circleName = name.trim() || 'Savings circle'
    const result = await run({
      label: 'Creating your circle',
      done: 'Circle created',
      confirm: {
        title: `Create “${circleName}”?`,
        facts: [
          ['You lock now', money(contribution)],
          ['Goes to', 'The new circle’s contract'],
          ['You pay each round', money(contribution)],
        ],
        note: 'What you lock comes back at the end. You can leave and get it back any time before the circle fills.',
        action: `Create and lock ${money(contribution)}`,
      },
      send: () => createCircle(signer, { name: circleName, contribution, members, roundSecs }),
    })
    if (result) go(`circle/${result.circle}`)
  }

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div className="profile">
        <BackLink />
        <h1>Create a circle</h1>
      </div>

      <div>
        <label className="label" htmlFor="name">
          What do you call it?
        </label>
        <div className="input">
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Family chama" autoComplete="off" aria-invalid={nameTooLong} />
        </div>
        {nameTooLong && <p className="small note danger">This name is too long. Use a shorter one.</p>}
      </div>

      <div>
        <label className="label" htmlFor="amount">
          Everyone pays each round
        </label>
        <div className="input">
          <input id="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" aria-invalid={!contribution} />
          <span>{TOKEN_CODE}</span>
        </div>
        {!contribution && <p className="small note danger">Enter an amount above zero, such as 10 or 12.50.</p>}
      </div>

      <Choices
        legend="Members"
        name="members"
        options={[2, 3, 4, 5, 6, 8, 10, 12, 20].map((n) => ({ value: n, label: String(n) }))}
        value={members}
        onChange={setMembers}
      />
      <Choices legend="Each round lasts" name="round" options={ROUNDS} value={roundSecs} onChange={setRoundSecs} />

      {split && contribution && (
        <section className="card">
          <div>
            <p className="muted">The pot, every {period(roundSecs)}</p>
            <p className="big num">{money(split.pot)}</p>
          </div>
          <Facts
            rows={[
              ['First winner gets at once', money(split.now)],
              ['Held back until they’ve paid it off', money(split.heldBack)],
              ['To the shared reserve', money(split.reserveCut)],
            ]}
          />
          <p className="small muted">
            Holding part back means the others are covered if the first winner walks away. Later winners get more at once. What’s
            left in the reserve is shared out at the end.
          </p>
        </section>
      )}

      {contribution && <FundsGate need={contribution} />}
      <button className="btn full" type="submit" disabled={busy || !contribution || nameTooLong || !affordable}>
        Review and create
      </button>
    </form>
  )
}
