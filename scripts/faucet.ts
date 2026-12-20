// Deploys the test-token faucet and makes it the token's admin, so the web app
// can hand out TUSD without a server or an issuer key. Run on its own, it adds a
// faucet to the existing deployment; deploy.ts uses the same function.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { contract, Operation } from '@stellar/stellar-sdk'
import type { Keypair } from '@stellar/stellar-sdk'
import { call, clientOptions, DEPLOYMENT_FILE, ensureFunded, explorerTx, loadDeployment, loadKey, ROOT, submit, UNIT } from './lib.ts'

/** What one tap on "Get test funds" gives. */
const FAUCET_AMOUNT = 500n * UNIT

export async function deployFaucet(
  deployer: Keypair,
  issuer: Keypair,
  token: string,
  record: (step: string, hash: string) => void,
): Promise<string> {
  const wasm = readFileSync(join(ROOT, 'target', 'wasm32v1-none', 'release', 'turn_faucet.wasm'))
  record('upload_turn_faucet', await submit(deployer, [Operation.uploadContractWasm({ wasm })], { isContractCall: true }))
  const wasmHash = createHash('sha256').update(wasm).digest('hex')
  const tx = await contract.Client.deploy(
    { token, amount: FAUCET_AMOUNT },
    { wasmHash, ...clientOptions(deployer) },
  )
  const sent = await tx.signAndSend()
  record('deploy_faucet', sent.sendTransactionResponse?.hash ?? '')
  const faucet = sent.result.options.contractId
  record('set_token_admin', (await call(issuer, token, 'set_admin', { new_admin: faucet })).hash)
  return faucet
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const deployment = loadDeployment()
  if (deployment.faucet) throw new Error(`This deployment already has a faucet: ${deployment.faucet}`)
  const deployer = loadKey('deployer')
  const issuer = loadKey('issuer')
  if (issuer.publicKey() !== deployment.token.issuer) throw new Error('The local issuer key is not the issuer of the deployed token')
  await ensureFunded(deployer)
  deployment.faucet = await deployFaucet(deployer, issuer, deployment.token.contract, (step, hash) => {
    deployment.transactions[step] = hash
    console.log(`  ${step}: ${explorerTx(hash)}`)
  })
  writeFileSync(DEPLOYMENT_FILE, `${JSON.stringify(deployment, null, 2)}\n`)
  console.log(`\nFaucet ${deployment.faucet}\nSaved to deployments/testnet.json`)
}
