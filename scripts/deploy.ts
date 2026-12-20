// Deploys Turn to Stellar testnet and records the public IDs in
// deployments/testnet.json. Build the contracts first (stellar contract build).
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Asset, contract, Operation } from '@stellar/stellar-sdk'
import type { Keypair } from '@stellar/stellar-sdk'
import {
  call,
  clientOptions,
  DEPLOYMENT_FILE,
  ensureAssetContract,
  ensureFunded,
  explorerTx,
  loadKey,
  ROOT,
  submit,
  TEST_ASSET_CODE,
} from './lib.ts'
import type { Deployment } from './lib.ts'
import { deployFaucet } from './faucet.ts'

const transactions: Record<string, string> = {}

function record(step: string, hash: string) {
  transactions[step] = hash
  console.log(`  ${step}: ${explorerTx(hash)}`)
}

async function upload(deployer: Keypair, name: string): Promise<string> {
  const wasm = readFileSync(join(ROOT, 'target', 'wasm32v1-none', 'release', `${name}.wasm`))
  record(`upload_${name}`, await submit(deployer, [Operation.uploadContractWasm({ wasm })], { isContractCall: true }))
  return createHash('sha256').update(wasm).digest('hex')
}

async function deploy(
  deployer: Keypair,
  name: string,
  wasmHash: string,
  args: Record<string, unknown> | null, // null when the contract has no constructor
): Promise<string> {
  const tx = await contract.Client.deploy(args, { wasmHash, ...clientOptions(deployer) })
  const sent = await tx.signAndSend()
  record(`deploy_${name}`, sent.sendTransactionResponse?.hash ?? '')
  return sent.result.options.contractId
}

async function main() {
  const deployer = loadKey('deployer')
  const issuer = loadKey('issuer')
  await ensureFunded(deployer)
  await ensureFunded(issuer)
  console.log(`Deploying to testnet as ${deployer.publicKey()}`)

  const asset = new Asset(TEST_ASSET_CODE, issuer.publicKey())
  const { id: token, hash: tokenHash } = await ensureAssetContract(deployer, asset)
  if (tokenHash) record('deploy_token', tokenHash)

  const circleWasmHash = await upload(deployer, 'turn_circle')
  const reputationHash = await upload(deployer, 'turn_reputation')
  const factoryHash = await upload(deployer, 'turn_factory')

  const owner = deployer.publicKey()
  const reputation = await deploy(deployer, 'reputation', reputationHash, { owner })
  const factory = await deploy(deployer, 'factory', factoryHash, {
    owner,
    reputation,
    circle_wasm_hash: Buffer.from(circleWasmHash, 'hex'),
  })
  record('set_factory', (await call(deployer, reputation, 'set_factory', { factory })).hash)
  const guard = await deploy(deployer, 'guard', await upload(deployer, 'turn_guard'), null)
  const faucet = await deployFaucet(deployer, issuer, token, record)

  const deployment: Deployment = {
    network: 'testnet',
    deployedAt: new Date().toISOString(),
    owner,
    factory,
    reputation,
    guard,
    faucet,
    circleWasmHash,
    token: {
      code: asset.getCode(),
      issuer: asset.getIssuer() ?? issuer.publicKey(),
      contract: token,
      note: 'Test token issued by Turn for the testnet demo. It is not USDC and has no value.',
    },
    transactions,
  }
  mkdirSync(dirname(DEPLOYMENT_FILE), { recursive: true })
  writeFileSync(DEPLOYMENT_FILE, `${JSON.stringify(deployment, null, 2)}\n`)
  console.log(`\nFactory     ${factory}\nReputation  ${reputation}\nGuard       ${guard}\nFaucet      ${faucet}\nTest token  ${token}\nSaved to deployments/testnet.json`)
}

await main()
