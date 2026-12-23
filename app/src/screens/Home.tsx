import { CircleCard, CircleStories, FundsGate, Loading } from '../components.tsx'
import { SparkIcon } from '../icons.tsx'
import type { Signer } from '../lib/chain.ts'
import { TOKEN, UNIT } from '../lib/config.ts'
import { startDemo } from '../lib/demo.ts'
import { money } from '../lib/format.ts'
import { useLoad } from '../lib/hooks.ts'
import { go } from '../lib/router.ts'
import { useTx } from '../lib/tx.tsx'
import { circlesOf, loadCircle, newestCircles, scoreOf, Status } from '../lib/turn.ts'
import { useWallet } from '../lib/wallet.tsx'

const OPEN_LOOKBACK = 12

async function loadHome(address: string) {
  const [mine, newest, score] = await Promise.all([circlesOf(address), newestCircles(OPEN_LOOKBACK), scoreOf(address)])
  const load = async (ids: string[]) =>
    (await Promise.allSettled(ids.map(loadCircle))).flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  const [own, recent] = await Promise.all([
    load(mine.toReversed().slice(0, 10)),
    load(newest.filter((id) => !mine.includes(id))),
  ])
  return {
    score,
    // Someone who left before the start is still in the factory's list.
    mine: own.filter((c) => c.members.some((m) => m.address === address)),
    // Bot demos belong to whoever started them, so they aren't offered here.
    open: recent.filter((c) => c.state.status === Status.Forming && c.config.token === TOKEN && c.config.local_name !== 'Demo circle'),
  }
}

export function Home({ signer }: { signer: Signer }) {
  const { funds } = useWallet()
  const { run, busy } = useTx()
  const { data, error } = useLoad(signer.address, () => loadHome(signer.address))

  const demo = async () => {
    const result = await run({
      label: 'Setting up a demo circle',
      done: 'Your demo circle is ready',
      send: async (onStep) => ({ circle: await startDemo(onStep), hash: undefined }),
    })
    if (result) go(`join/${result.circle}`)
  }

  return (
    <div className="stack">
      <section className="stack tight">
        <p className="eyebrow">Your balance</p>
        <h1 className="big">{funds ? money(funds.balance) : '…'}</h1>
        {data && (
          <p className="row small muted">
            <span className="pill dark">Turn score {data.score}</span>
            <span className="grow">Grows when you pay on time and finish circles.</span>
          </p>
        )}
      </section>

      {data && data.mine.length > 0 && <CircleStories circles={data.mine} me={signer.address} />}

      <FundsGate need={10n * UNIT} />

      <section className="card dark">
        <p className="row eyebrow">
          <SparkIcon size={16} />
          Demo
        </p>
        <h2>See it work in 10 minutes</h2>
        <p className="muted">Join a circle with three bots. One of them takes the pot and stops paying. Watch what happens to your money.</p>
        <button className="btn light full" type="button" disabled={busy} onClick={demo}>
          Start a demo circle
        </button>
      </section>

      <a className="btn quiet full" href="#/create">
        Create a circle
      </a>

      <section className="stack">
        <h2>Your circles</h2>
        {error && <p className="note danger">{error}</p>}
        {!data && !error && <Loading text="Loading circles" />}
        {data?.mine.map((c) => <CircleCard key={c.id} circle={c} me={signer.address} />)}
        {data?.mine.length === 0 && <p className="muted">None yet. Create one, or open an invite link.</p>}
      </section>

      {data && data.open.length > 0 && (
        <section className="stack">
          <h2>Open circles</h2>
          {data.open.map((c) => (
            <CircleCard key={c.id} circle={c} me={signer.address} />
          ))}
        </section>
      )}
    </div>
  )
}
