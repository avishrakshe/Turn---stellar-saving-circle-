// One transaction at a time: confirm, sign, send, then show the result with a
// link to the explorer.
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { explain } from './chain.ts'
import { txUrl } from './config.ts'
import { useWallet } from './wallet.tsx'

export interface Confirmation {
  title: string
  facts: [label: string, value: string][]
  note?: string
  action: string
}

interface Job<T> {
  /** Shown while it runs. */
  label: string
  done: string
  /** Asked first when the person's own money moves. */
  confirm?: Confirmation
  send: (onStep: (step: string) => void) => Promise<T>
}

type Status = { kind: 'busy'; text: string } | { kind: 'done'; text: string; hash?: string } | { kind: 'error'; text: string } | null

interface Tx {
  busy: boolean
  run: <T extends { hash?: string }>(job: Job<T>) => Promise<T | null>
}

const TxContext = createContext<Tx | null>(null)

export function useTx(): Tx {
  const tx = use(TxContext)
  if (!tx) throw new Error('useTx needs a TxProvider')
  return tx
}

export function TxProvider({ children }: { children: ReactNode }) {
  const { refreshFunds } = useWallet()
  const [status, setStatus] = useState<Status>(null)
  const [asking, setAsking] = useState<Confirmation | null>(null)
  const answer = useRef<(yes: boolean) => void>(() => {})
  const running = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (asking) dialog.current?.showModal()
  }, [asking])

  useEffect(() => {
    if (status?.kind !== 'done') return
    const timer = setTimeout(() => setStatus(null), 10_000)
    return () => clearTimeout(timer)
  }, [status])

  const run = useCallback<Tx['run']>(
    async (job) => {
      if (running.current) return null
      running.current = true
      try {
        const { confirm } = job
        if (confirm) {
          const yes = await new Promise<boolean>((resolve) => {
            answer.current = resolve
            setAsking(confirm)
          })
          setAsking(null)
          if (!yes) return null
        }
        setStatus({ kind: 'busy', text: job.label })
        const result = await job.send((text) => setStatus({ kind: 'busy', text }))
        setStatus({ kind: 'done', text: job.done, hash: result.hash })
        refreshFunds().catch(() => {})
        return result
      } catch (error) {
        console.error(error)
        setStatus({ kind: 'error', text: explain(error) })
        return null
      } finally {
        running.current = false
      }
    },
    [refreshFunds],
  )

  const busy = status?.kind === 'busy'
  const value = useMemo(() => ({ busy, run }), [busy, run])

  return (
    <TxContext value={value}>
      {children}
      <div className="status" role="status">
        {status && (
          <div className={`toast ${status.kind}`}>
            {status.kind === 'busy' && <span className="spinner" aria-hidden="true" />}
            <span className="grow">{status.text}</span>
            {status.kind === 'done' && status.hash && (
              <a href={txUrl(status.hash)} target="_blank" rel="noreferrer">
                View
              </a>
            )}
            {status.kind === 'error' && (
              <button className="btn light slim" type="button" onClick={() => setStatus(null)}>
                Close
              </button>
            )}
          </div>
        )}
      </div>
      {asking && (
        <dialog ref={dialog} aria-labelledby="confirm-title" onClose={() => answer.current(false)}>
          <div className="stack">
            <h2 id="confirm-title">{asking.title}</h2>
            <dl className="facts">
              {asking.facts.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {asking.note && <p className="small muted">{asking.note}</p>}
            <div className="stack tight">
              <button className="btn full" type="button" onClick={() => answer.current(true)}>
                {asking.action}
              </button>
              <button className="btn quiet full" type="button" onClick={() => answer.current(false)}>
                Cancel
              </button>
            </div>
          </div>
        </dialog>
      )}
    </TxContext>
  )
}
