import { Connect, Logo } from '../components.tsx'
import { SparkIcon } from '../icons.tsx'

/** Rows of capsules: seats waiting their turn, and the names savings circles go by. */
function Capsules() {
  return (
    <div className="capsules" aria-hidden="true">
      <div>
        <span className="ink" />
        <span />
        <span />
        <span className="wide t1">
          chama<small>Kenya</small>
        </span>
        <span />
      </div>
      <div>
        <span className="wide t2">
          tanda<small>Mexico</small>
        </span>
        <span />
        <span />
        <span />
        <span className="ink" />
      </div>
      <div>
        <span />
        <span />
        <span className="ink" />
        <span />
        <span className="seats">
          <i />
          <i />
          <i className="now" />
          <i />
          <i />
          <i />
        </span>
      </div>
      <div>
        <span />
        <span className="wide t3">
          committee<small>India</small>
        </span>
        <span />
        <span />
        <span />
      </div>
      <div>
        <span className="ink" />
        <span />
        <span />
        <span className="wide t4">
          susu<small>Ghana</small>
        </span>
        <span className="ink" />
      </div>
    </div>
  )
}

export function Welcome() {
  return (
    <div className="stack">
      <header className="lockup">
        <span className="brand">
          <Logo size={44} />
          Turn
        </span>
        <p className="eyebrow">Save together, take turns</p>
      </header>

      <Capsules />

      <h1>The savings circle your family already knows.</h1>
      <p className="muted">
        Everyone pays in the same amount each round, and each round one of you takes the whole pot. A chama, a tanda, a committee,
        a susu: now with family in any country.
      </p>
      <ul className="points">
        <li>
          <SparkIcon size={18} />
          <div>
            <h2>No one holds the cash</h2>
            <p className="muted">A contract on Stellar keeps the pot. Nobody can take it out of turn, including us.</p>
          </div>
        </li>
        <li>
          <SparkIcon size={18} />
          <div>
            <h2>Covered if someone walks away</h2>
            <p className="muted">Whoever gets the pot early leaves enough behind to cover what they still owe.</p>
          </div>
        </li>
      </ul>
      <Connect />
      <p className="row small muted">
        <span className="pill">Testnet</span>
        Test tokens only. No real money.
      </p>
    </div>
  )
}
