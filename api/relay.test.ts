// What the relay must refuse. Run with `npm test`. The contract checks read testnet,
// but no case reaches Channels: the test runs without the Channels key, and a
// request it wrongly let through would fail with 503 instead of the expected code.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Address, Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import deployment from '../deployments/testnet.json' with { type: 'json' }

delete process.env.CHANNELS_API_KEY
// A throwaway agent key: no account gives it any rule.
process.env.CIRCLE_AGENT_SECRET = Keypair.random().secret()
process.env.CRON_SECRET = 'test-cron-secret'
const { GET, POST } = await import('./relay.ts')

const SITE = 'https://turn.test'
const call = (id: string, name: string, args: xdr.ScVal[] = []) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({ contractAddress: Address.fromString(id).toScAddress(), functionName: name, args }),
  ).toXdr('base64')

const post = async (body: string, origin: string | null = SITE) => {
  const headers: Record<string, string> = { host: new URL(SITE).host, 'content-type': 'application/json' }
  if (origin !== null) headers.origin = origin
  const response = await POST(new Request(`${SITE}/api/relay`, { method: 'POST', headers, body }))
  return { status: response.status, body: (await response.json()) as { success: boolean; error?: string } }
}

const someone = Keypair.random().publicKey()
const transfer = call(deployment.token.contract, 'transfer', [
  Address.fromString(someone).toScVal(),
  Address.fromString(someone).toScVal(),
  nativeToScVal(1n, { type: 'i128' }),
])
const json = (func: string, auth: string[] = []) => JSON.stringify({ func, auth })

const refusals: [name: string, status: number, body: string, origin?: string | null][] = [
  ['no origin', 403, json(transfer), null],
  ['another website', 403, json(transfer), 'https://example.com'],
  ['origin "null"', 403, json(transfer), 'null'],
  ['not JSON', 400, 'hello'],
  ['unreadable function', 400, json('AAAA')],
  ['unreadable auth', 400, json(transfer, ['AAAA'])],
  // Five entries is one more than any Turn call needs.
  ['too many auth entries', 400, json(transfer, Array(5).fill(entry()))],
  ['too large', 413, 'x'.repeat(100_001)],
  ['a token transfer', 403, json(transfer)],
  ['the faucet, another function', 403, json(call(deployment.faucet, 'drain'))],
  ['pausing the factory', 403, json(call(deployment.factory, 'set_paused', [xdr.ScVal.scvBool(true)]))],
  ['contribute on a contract that is no circle', 403, json(call(deployment.token.contract, 'contribute'))],
  ['add_signer on a contract that is no account', 403, json(call(deployment.token.contract, 'add_signer'))],
  ['auto-pay from another website', 403, JSON.stringify({ autopay: deployment.factory }), 'https://example.com'],
  ['auto-pay for a contract that is no circle', 403, JSON.stringify({ autopay: deployment.token.contract })],
]

for (const [name, status, body, origin] of refusals) {
  test(`refuses ${name}`, async () => {
    const answer = await post(body, origin === undefined ? SITE : origin)
    assert.equal(answer.status, status, answer.body.error)
    assert.equal(answer.body.success, false)
  })
}

test('the scheduled run needs the scheduler secret', async () => {
  for (const authorization of [undefined, 'Bearer wrong', 'test-cron-secret']) {
    const headers: Record<string, string> = authorization ? { authorization } : {}
    const response = await GET(new Request(`${SITE}/api/relay`, { headers }))
    assert.equal(response.status, 401)
  }
})

/** A well-formed auth entry, for the size check. */
function entry() {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(deployment.factory).toScAddress(),
          functionName: 'x',
          args: [],
        }),
      ),
      subInvocations: [],
    }),
  }).toXdr('base64')
}
