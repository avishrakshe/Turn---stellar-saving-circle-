import { useEffect, useRef, useState } from 'react'
import { BackLink, Connect, Facts, FundsGate, initials, Invite, Loading, Monogram, Ring, Unavailable } from '../components.tsx'
import { autopayLimits, requestAutopay } from '../lib/autopay.ts'
import type { AutopayRules } from '../lib/autopay.ts'
import { explain } from '../lib/chain.ts'
import type { Signer } from '../lib/chain.ts'
import { contractUrl } from '../lib/config.ts'
import { botNumber, demoKeeper, loadDemo, nextBotMove } from '../lib/demo.ts'
import { duration, money, period, short } from '../lib/format.ts'
import { useCircle, useNow } from '../lib/hooks.ts'
import { go } from '../lib/router.ts'
import { useTx } from '../lib/tx.tsx'
import { contribute, deadlineOf, dueSteps, leave, loadCircle, potSplit, runStep, Status } from '../lib/turn.ts'
import type { Circle, Member, Step } from '../lib/turn.ts'
import { useWallet } from '../lib/wallet.tsx'

const now = () => Date.now() / 1000
const passkeys = () => import('../lib/passkey.ts')
/** How often an open circle page asks the Circle Agent to pay, at most. */
const AUTOPAY_RETRY_MS = 60_000

/** Runs the steps that are due in this round, re-reading the circle in between. */
async function runAll(signer: Signer, id: string, describe: (s: Step) => string, onStep: (text: string) => void) {
  const sent = new Set<string>()
  let hash: string | undefined
  let start: string | undefined
  for (;;) {
    const circle = await loadCircle(id)
    // Stop when the circle moves on, so one tap does only what the list showed.
    const stage = `${circle.state.status}:${circle.state.current_round}`
    start ??= stage
    if (stage !== start) return { hash }
    const key = (s: Step) => `${circle.state.current_round}:${s.kind}:${s.member}`
    // A server that is a ledger behind can still list a step we just did.
    const step = dueSteps(circle, now()).find((s) => !sent.has(key(s)))
    if (!step) return { hash }
    onStep(describe(step))
    ;({ hash } = await runStep(signer, id, step))
    sent.add(key(step))
  }
}

export function CircleScreen({ id }: { id: string }) {
  const { signer, funds, kind } = useWallet()
  const { run, busy } = useTx()
  const { circle, error, refresh } = useCircle(id)
  const time = useNow()
  const [demo] = useState(() => loadDemo(id))
  const [botProblem, setBotProblem] = useState<string | null>(null)
  const botBusy = useRef(false)
  const autopayAsked = useRef(new Map<number, number>())
  const [autopay, setAutopay] = useState<AutopayRules | null | undefined>(undefined)
  const isMember = !!circle?.members.some((m) => m.address === signer?.address)

  // Whether this passkey account has turned on auto-pay here.
  useEffect(() => {
    setAutopay(undefined)
    if (kind !== 'passkey' || !isMember) return
    let current = true
    passkeys()
      .then((p) => p.findAutopay(id))
      .then(
        (rules) => current && setAutopay(rules),
        (e: unknown) => console.error(e),
      )
    return () => {
      current = false
    }
  }, [kind, isMember, id, signer?.address])

  // While the page is open, ask the Circle Agent to pay for members with auto-pay.
  // A schedule does the same every 15 minutes for circles nobody is looking at.
  useEffect(() => {
    if (!circle || circle.state.status !== Status.Active) return
    const owing = circle.members.some((m) => !m.settled_this_round && !m.info.defaulted && m.address.startsWith('C'))
    const round = circle.state.current_round
    const last = autopayAsked.current.get(round)
    if (!owing || (last !== undefined && Date.now() - last < AUTOPAY_RETRY_MS)) return
    autopayAsked.current.set(round, Date.now())
    requestAutopay(id).then(
      async (result) => {
        if (result.paid.length > 0) await refresh()
      },
      (e: unknown) => console.error(e),
    )
  }, [circle, id, refresh])

  // Bots act one at a time, each after a fresh look at the circle.
  useEffect(() => {
    const move = demo && circle && !botBusy.current ? nextBotMove(demo, circle) : null
    if (!move) return
    botBusy.current = true
    move()
      .then(() => setBotProblem(null))
      .catch((e: unknown) => setBotProblem(explain(e)))
      .finally(async () => {
        botBusy.current = false
        await refresh()
      })
  }, [demo, circle, refresh])

  if (!circle) return error ? <Unavailable text={error} /> : <Loading text="Loading the circle" />

  const { config: c, state } = circle
  const active = state.status === Status.Active
  const forming = state.status === Status.Forming
  const me = circle.members.find((m) => m.address === signer?.address)
  const nameOf = (address: string) => {
    if (address === signer?.address) return 'You'
    const bot = demo ? botNumber(demo, address) : 0
    return bot ? `Bot ${bot}` : short(address)
  }
  const toWhom = (address: string) => (address === signer?.address ? 'you' : nameOf(address))
  const describe = (s: Step) =>
    ({
      cover: `The reserve pays the share of ${toWhom(s.member)}`,
      slash: `${nameOf(s.member)} took the pot and stopped paying: what they left behind now covers their share`,
      payout: `Pay the pot to ${toWhom(s.member)}`,
      claim: `Return savings to ${toWhom(s.member)}`,
    })[s.kind]

  const steps = dueSteps(circle, time)
  const left = deadlineOf(circle) - time
  const runner = demo ? demoKeeper(demo) : signer
  const waitingForGrace = active && left < 0 && !steps.some((s) => s.kind === 'payout')

  const pay = async () => {
    if (!signer || !me) return
    const amount = me.owed_this_round
    await run({
      label: 'Paying your share',
      done: `You paid ${money(amount)}`,
      confirm: {
        title: `Pay round ${state.current_round + 1}?`,
        facts: [
          ['Amount', money(amount)],
          ['Goes to', `The circle’s contract, ${short(id)}`],
        ],
        action: `Pay ${money(amount)}`,
      },
      send: () => contribute(signer, id, amount),
    })
    await refresh()
  }

  const runDue = async () => {
    if (!runner) return
    await run({ label: 'Running the circle', done: 'The circle moved on', send: (onStep) => runAll(runner, id, describe, onStep) })
    await refresh()
  }

  const quit = async () => {
    if (!signer || !me) return
    const result = await run({
      label: 'Leaving the circle',
      done: 'You left and got your money back',
      confirm: {
        title: 'Leave this circle?',
        facts: [['You get back', money(me.info.collateral)]],
        action: 'Leave the circle',
      },
      send: () => leave(signer, id),
    })
    if (result) go('')
  }

  const faceOf = (address: string) => {
    const name = nameOf(address)
    return name === 'You' ? 'You' : name.startsWith('Bot ') ? `B${name.slice(4)}` : address.slice(1, 3)
  }

  return (
    <div className="stack">
      <div className="stack tight">
        <div className="profile">
          <BackLink />
          <Monogram text={initials(c.local_name || short(id))} seed={id} size="lg" />
          <div className="grow">
            <h1>{c.local_name}</h1>
            <p className="small muted">
              {money(c.contribution)} every {period(Number(c.round_secs))}
            </p>
          </div>
        </div>
        <div className="stats">
          <span>
            <span className="faces">
              {circle.members.slice(0, 4).map((m) => (
                <Monogram key={m.address} text={faceOf(m.address)} seed={m.address} />
              ))}
            </span>
            <span>
              <strong>{circle.members.length}</strong> of {c.max_members} members
            </span>
          </span>
          <span className={`pill ${forming ? '' : active ? 'dark' : 'good'}`}>
            {forming ? 'Waiting for members' : active ? `Round ${state.current_round + 1} of ${c.max_members}` : 'Finished'}
          </span>
        </div>
      </div>
      {error && <p className="note danger">{error}</p>}

      <div className="panel">
        <Ring circle={circle} me={signer?.address} />
      </div>

      {active && (
        <p className="row between" aria-live="off">
          <span>
            {circle.members[state.current_round].address === signer?.address ? (
              <strong>You get this pot</strong>
            ) : (
              `${nameOf(circle.members[state.current_round].address)} gets this pot`
            )}
          </span>
          <span className="pill accent num">{left > 0 ? `${duration(left)} left` : waitingForGrace ? 'Waiting for late payers' : 'Payout due'}</span>
        </p>
      )}

      {active && me && !me.settled_this_round && !me.info.defaulted && (
        <section className="card accent">
          <h2>Your share for round {state.current_round + 1}</h2>
          <p className="big num">{money(me.owed_this_round)}</p>
          {autopay ? (
            <p className="note">Auto-pay is on. Turn’s Circle Agent pays this for you soon after the round starts.</p>
          ) : (
            <FundsGate need={me.owed_this_round} />
          )}
          <button className="btn accent full" type="button" disabled={busy || !funds || funds.balance < me.owed_this_round} onClick={pay}>
            Pay {money(me.owed_this_round)}
          </button>
        </section>
      )}

      {steps.length > 0 && (
        <section className="card dark">
          <h2>{active ? 'Ready to run' : 'Time to collect'}</h2>
          <ul className="list">
            {steps.map((s) => (
              <li key={`${s.kind}${s.member}`}>{describe(s)}</li>
            ))}
          </ul>
          {runner ? (
            <button className="btn light full" type="button" disabled={busy} onClick={runDue}>
              {active ? 'Run the circle' : 'Return everyone’s savings'}
            </button>
          ) : (
            <Connect />
          )}
          <p className="small muted">
            {demo
              ? 'Anyone can do this, so in the demo a bot signs it.'
              : 'Anyone can do this, and the contract decides where the money goes. Your wallet signs once per step.'}
          </p>
        </section>
      )}

      {demo && active && steps.length === 0 && me?.settled_this_round && (
        <p className="note">
          {waitingForGrace
            ? 'Bot 1 took the pot and has stopped paying. After a short grace period, what it left behind covers its share.'
            : 'You’ve paid. When the time runs out, you can run the payout.'}
        </p>
      )}
      {botProblem && <p className="note danger">A bot had a problem and will try again: {botProblem}</p>}

      {kind === 'passkey' && me && !me.info.defaulted && (active || forming) && (
        <AutoPay
          circle={circle}
          rules={autopay}
          onChange={async (rules) => {
            setAutopay(rules)
            autopayAsked.current.clear()
            await refresh()
          }}
        />
      )}

      {me && <YourMoney circle={circle} me={me} />}
      {forming && !demo && <Invite circle={id} />}
      {forming && demo && me && <Loading text="The other bots are joining" />}

      <section className="card">
        <h2>{forming ? 'Who’s in' : active ? 'Who gets the pot when' : 'Who got the pot when'}</h2>
        <ol className="list">
          {circle.members.map((m, i) => (
            <li key={m.address}>
              <span className={`seat ${active && i === state.current_round ? 'now' : ''}`}>{i + 1}</span>
              <span className="grow">
                {nameOf(m.address)}
                {m.info.received && !m.info.defaulted && <span className="small muted"> · got the pot</span>}
              </span>
              <MemberState circle={circle} member={m} />
            </li>
          ))}
        </ol>
      </section>

      {forming && me && (
        <button className="btn quiet full" type="button" disabled={busy} onClick={quit}>
          Leave and get {money(me.info.collateral)} back
        </button>
      )}
      {forming && !me && (
        <a className="btn full" href={`#/join/${id}`}>
          See the terms and join
        </a>
      )}
      <a className="small" href={contractUrl(id)} target="_blank" rel="noreferrer">
        See this circle’s contract on Stellar Expert
      </a>
    </div>
  )
}

function MemberState({ circle, member: m }: { circle: Circle; member: Member }) {
  if (m.info.defaulted) return <span className="pill danger">Walked away</span>
  if (circle.state.status === Status.Completed) return <span className="pill good">{m.info.claimed ? 'Savings returned' : 'Finished'}</span>
  if (circle.state.status === Status.Forming) return <span className="pill">Joined</span>
  return m.settled_this_round ? <span className="pill good">Paid</span> : <span className="pill accent">Not yet</span>
}

function YourMoney({ circle, me }: { circle: Circle; me: Member }) {
  const { config: c, state } = circle
  if (me.info.defaulted) {
    return <p className="note danger">You took the pot and missed a payment, so what you had locked and held back now pays your share.</p>
  }
  if (state.status === Status.Completed) {
    return me.info.claimed ? (
      <p className="note">You’re done. What you locked, what was held back and your share of the reserve are back in your account.</p>
    ) : null
  }
  const round = circle.members.findIndex((m) => m.address === me.address)
  const split = potSplit(c, c.max_members, round)
  const locked: [string, string][] = [
    ['Locked when you joined', money(me.info.collateral)],
    ...(me.info.held_back > 0n ? [['Held back from your pot', money(me.info.held_back)] as [string, string]] : []),
    ...(me.info.debt > 0n ? [['You owe the reserve', money(me.info.debt)] as [string, string]] : []),
  ]
  return (
    <section className="card">
      <h2>Your money</h2>
      {state.status === Status.Active && !me.info.received && (
        <Facts
          rows={[
            ['Your pot comes in', `Round ${round + 1}`],
            ['You’ll get at once', `about ${money(split.now - me.info.debt)}`],
            ...(split.heldBack > 0n ? [['Held back until the end', `about ${money(split.heldBack)}`] as [string, string]] : []),
          ]}
        />
      )}
      <Facts rows={locked} />
      <p className="small muted">What is locked and held back is yours. You get it when the circle ends, with your share of the reserve.</p>
    </section>
  )
}

function AutoPay({ circle, rules, onChange }: { circle: Circle; rules: AutopayRules | null | undefined; onChange: (rules: AutopayRules | null) => Promise<void> }) {
  const { run, busy } = useTx()
  const { limit, periodLedgers } = autopayLimits(circle.config)
  const every = period(periodLedgers * 5)
  if (rules === undefined) return <Loading text="Checking auto-pay" />

  const turnOn = async () => {
    const result = await run({
      label: 'Turning on auto-pay',
      done: 'Auto-pay is on',
      confirm: {
        title: 'Turn on auto-pay?',
        facts: [
          ['Who pays', 'Turn’s Circle Agent'],
          ['What it can do', 'Pay your share in this circle. Nothing else'],
          ['At most', `${money(limit)} every ${every}`],
          ['Ends', 'When the circle ends, or when you turn it off'],
          ['Your passkey', 'Asked twice, once per account change'],
        ],
        action: 'Turn on auto-pay',
      },
      send: async (onStep) => ({ hash: await (await passkeys()).turnOnAutopay(circle, onStep) }),
    })
    if (result) await onChange(await (await passkeys()).findAutopay(circle.id))
  }

  const turnOff = async () => {
    const result = await run({
      label: 'Turning off auto-pay',
      done: 'Auto-pay is off',
      confirm: {
        title: 'Turn off auto-pay?',
        facts: [
          ['From now on', 'You pay each round yourself'],
          ['Your passkey', 'Asked twice, once per account change'],
        ],
        action: 'Turn off auto-pay',
      },
      send: async (onStep) => ({ hash: await (await passkeys()).turnOffAutopay(circle.id, onStep) }),
    })
    if (result) await onChange(null)
  }

  return (
    <section className="card">
      <h2>Auto-pay {rules ? <span className="pill good">On</span> : <span className="pill">Off</span>}</h2>
      {rules ? (
        <p>Turn’s Circle Agent pays your share each round, soon after the round starts.</p>
      ) : (
        <p>Let Turn’s Circle Agent pay your share each round, so you never miss one.</p>
      )}
      <p className="small muted">
        Your account only lets the agent call <code>contribute</code> on this circle and send it at most {money(limit)} every {every}.
        Nothing else, and only until the circle ends. Stellar checks these limits, not Turn.
      </p>
      {rules ? (
        <button className="btn quiet full" type="button" disabled={busy} onClick={turnOff}>
          Turn off auto-pay
        </button>
      ) : (
        <button className="btn full" type="button" disabled={busy} onClick={turnOn}>
          Turn on auto-pay
        </button>
      )}
    </section>
  )
}