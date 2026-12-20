import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  // The kit is published under two names, and one of its wallets imports the
  // other one. Both must be the same copy.
  resolve: { alias: { '@creit.tech/stellar-wallets-kit': '@creit-tech/stellar-wallets-kit' } },
  // deployments/testnet.json lives one level up and is shared with the scripts.
  server: { fs: { allow: ['..'] } },
  build: { target: 'es2023' },
})
