import { useEffect } from 'react'
import { Loading, Logo } from './components.tsx'
import { BookIcon, HomeIcon, PlusIcon } from './icons.tsx'
import { short } from './lib/format.ts'
import { useRoute } from './lib/router.ts'
import { useWallet } from './lib/wallet.tsx'
import { CircleScreen } from './screens/Circle.tsx'
import { Create } from './screens/Create.tsx'
import { Home } from './screens/Home.tsx'
import { Join } from './screens/Join.tsx'
import { Welcome } from './screens/Welcome.tsx'

export function App() {
  const { page, id } = useRoute()
  const { signer, kind, loading, disconnect } = useWallet()

  useEffect(() => {
    const titles: Record<string, string> = { create: 'Create a circle', join: 'Join a circle', circle: 'Circle' }
    document.title = titles[page] ? `${titles[page]} · Turn` : 'Turn: save together, take turns'
  }, [page])

  let screen = signer ? <Home signer={signer} /> : <Welcome />
  if (loading) screen = <Loading text="Opening your wallet" />
  else if (page === 'create' && signer) screen = <Create signer={signer} />
  // Invites and circles can be read before connecting.
  else if (page === 'join' && id) screen = <Join key={id} id={id} />
  else if (page === 'circle' && id) screen = <CircleScreen key={id} id={id} />

  const welcome = !loading && !signer && page !== 'join' && page !== 'circle'
  const nav = !!signer

  useEffect(() => {
    document.body.classList.toggle('has-nav', nav)
  }, [nav])

  return (
    <>
      {!welcome && (
        <header className="top">
          <a className="brand" href="#/">
            <Logo />
            Turn
          </a>
          {signer ? (
            <div className="row">
              <span className="pill addr" title={signer.address}>
                {kind === 'test' ? 'Test · ' : ''}
                {short(signer.address)}
              </span>
              <button className="btn quiet slim" type="button" onClick={disconnect}>
                Sign out
              </button>
            </div>
          ) : (
            <span className="pill">Testnet</span>
          )}
        </header>
      )}
      <main>{screen}</main>
      <footer className="foot">Stellar testnet only. Test tokens, no real money. Not audited.</footer>
      {nav && (
        <nav className="nav" aria-label="Main">
          <a href="#/" aria-label="Home" aria-current={page === '' ? 'page' : undefined}>
            <HomeIcon filled={page === ''} />
          </a>
          <a href="#/create" aria-label="Create a circle" aria-current={page === 'create' ? 'page' : undefined}>
            <PlusIcon />
          </a>
          <a href="/#how" aria-label="How Turn works">
            <BookIcon />
          </a>
        </nav>
      )}
    </>
  )
}
