import { Connect } from '../components.tsx'

export function Welcome() {
  return (
    <div className="stack">
      <h1>Save together, take turns.</h1>
      <p>
        Everyone pays in the same amount each round, and each round one of you takes the whole pot. A chama, a tanda, a committee,
        a susu: now with family in any country.
      </p>
      <ul className="card">
        <li>
          <h2>No one holds the cash</h2>
          <p className="muted">A contract on Stellar keeps the pot. Nobody can take it out of turn, including us.</p>
        </li>
        <li>
          <h2>Covered if someone walks away</h2>
          <p className="muted">Whoever gets the pot early leaves enough behind to cover what they still owe.</p>
        </li>
      </ul>
      <Connect />
    </div>
  )
}
