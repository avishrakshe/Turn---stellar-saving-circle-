# Demo

Everything here runs on Stellar testnet with a worthless test token.

## In the app (about 10 minutes, no wallet needed)

1. Open the app and choose **Create an account with a passkey** (your fingerprint,
   face or device PIN; no fees), or **Try it without a passkey**, which keeps a test
   key in your browser.
2. Tap **Get test funds**. This creates the account on testnet and gives it 500 TUSD.
3. Tap **Start a demo circle**. Three bots are set up, and one of them creates a circle
   with two-minute rounds.
4. Check the terms, then join. The other two bots join after you, and round 1 starts.
5. Each round, tap **Pay 10 TUSD**. When the time runs out, tap **Run the circle**.

| Round | What to watch |
|---|---|
| 1 | Bot 1 gets the pot. Part of it is held back, because it still owes three rounds |
| 2 | Bot 1 stops paying. After a 20-second grace period it is marked as "Walked away", and what it left behind pays its share. **You get your pot** |
| 3, 4 | Bots 2 and 3 get their pots. Bot 1's share keeps being covered |
| End | Tap **Return everyone's savings**. You end with slightly more than you started with |

The order above is for a new account. If you have finished a circle before, your Turn
score puts you first.

Keep the page open during the demo: the bots run in your browser, and their keys are
stored there. They are throwaway testnet keys.

## With other people

Choose **Create a circle**, pick two-minute rounds, and share the invite link or QR code.
Everyone needs the app and their own account.

## From the command line (about 10 minutes)

```sh
npm run demo
```

This plays the same story with four bots, prints a link for every transaction, and fails
if anyone who kept paying lost money.
