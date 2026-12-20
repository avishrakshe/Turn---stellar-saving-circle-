// Testnet only, on purpose: the network can't be changed, so this app can never
// touch real funds.
import { Asset, Networks } from '@stellar/stellar-sdk'
import deployment from '../../../deployments/testnet.json'

export const RPC_URL = 'https://soroban-testnet.stellar.org'
export const PASSPHRASE = Networks.TESTNET

export const FACTORY = deployment.factory
export const REPUTATION = deployment.reputation
export const FAUCET = deployment.faucet
export const TOKEN = deployment.token.contract
export const TOKEN_CODE = deployment.token.code
export const TOKEN_ASSET = new Asset(deployment.token.code, deployment.token.issuer)

/** Classic Stellar assets always have 7 decimals. */
export const UNIT = 10_000_000n

const EXPLORER = 'https://stellar.expert/explorer/testnet'
export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`
export const contractUrl = (id: string) => `${EXPLORER}/contract/${id}`
