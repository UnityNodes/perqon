# Perqon: options on xStocks and stock perps, on Solana

The repository is still called `vita-solana` and the program and code identifiers still say Vita; the product is Perqon.

Options on tokenized stocks (xStocks) where a USDC pool takes the other side of every option, plus stock perps through Phoenix.

- **Earn:** sell a covered call on NVDAx you hold, or a cash-secured put with USDC. The pool buys it and pays the premium now.
- **Options:** buy a call or a put from the pool.
- **Pool:** deposit USDC into the senior tranche. The team's junior tranche takes losses first. Deposits and withdrawals move weekly, at the roll, when no option is open.
- **Perps:** Phoenix stock perps with take-profit and stop-loss, routed through a Flight builder code (5 bps; the code is not registered yet, so orders from this desk are off until it is). Phoenix itself is invite-only for new accounts at the moment.

## How an option works on-chain
1. The desk bot prices the option (Black-Scholes on the total-return price: share price × the token's UI multiplier) and signs a quote with ed25519. A quote lives 45 seconds and names one wallet.
2. The user's transaction carries the Ed25519 precompile instruction and `fill`. The program reads the quote out of that instruction through the instructions sysvar, checks the signer, wallet, timing and pool limits, and opens a position account keyed by the quote id (a replayed quote fails because the account exists).
3. Collateral moves into vaults owned by that position alone: xStock for a call, USDC for a put.
4. Expiry is 3:00 PM ET. The holder can exercise until 4:00 PM ET by paying the strike (call) or delivering the xStock (put). Physical settlement: `settle` swaps the two legs. Unexercised options return collateral to the writer through `collect`. Anyone can call both.

Token-2022 handling for xStocks (layout checked on the mainnet NVDAx mint):
- `transfer_checked` only;
- new positions are refused while the issuer has paused the token or set a transfer hook;
- vault payouts pay `min(recorded, actual)` because the issuer's permanent delegate can move tokens;
- an issuer pause during the exercise window keeps the window open until 24 hours after the resume.

## Why Solana
- **One-transaction fills:** the Ed25519 precompile plus instruction introspection lets a signed off-chain quote and the on-chain fill travel in a single 1,070-byte transaction.
- **Real stocks to deliver:** xStocks are Token-2022 tokens with live issuer controls. The program reads them directly instead of mirroring prices.
- **Native venues:**
  - Phoenix stock perps with on-chain builder fees (Flight);
  - Jupiter prices for the xStock share price and its UI multiplier.

## What is new in this hackathon, and what is not
This repository's first commit is from 2026-12-03, after the Solana Foundation Perps and Prediction Markets hackathon opened (2026-12-01). Everything here was written during it: the Solana program, the Ed25519 quote introspection, the tranched pool, the keeper, the indexer, the Phoenix and Jupiter integrations, the site and the tests.

Carried over from Vita, an earlier EVM version of the options desk by the same author (Base Sepolia, not part of this submission):
- the Black-Scholes pricing module and the US market calendar (`server/src/pricing.ts`, `server/src/calendar.ts`; the pricing file is copied unchanged);
- the implied-volatility floors for NVDA, AAPL, TSLA, MSFT and AMZN;
- the product idea and the visual language of the site.

## Repository
| Path | What |
|---|---|
| `program/` | Native Solana program (pinocchio). Interface: `program/INTERFACE.md` |
| `server/` | Desk bot: prices, volatility, signed quotes, keeper, indexer, HTTP API, Phoenix and Jupiter proxies |
| `web/` | Site (Vite, vanilla JS, Wallet Standard) |
| `scripts/` | Build, tests, mainnet-clone fixtures, local validator, end-to-end smoke test |
| `docs/` | Specification and deploy runbook (Ukrainian) |

## Verification status
**Verified:**
- 20 LiteSVM tests pass against mainnet clones of NVDAx, AAPLx, SPYx and USDC, with the mainnet Token-2022 and ATA binaries (`scripts/test.sh`). They cover:
  - fill, exercise, settle, collect, close;
  - quote forgery, expiry and replay;
  - a position that can only settle against its own market;
  - a market that needs an 8-decimal mint;
  - pool limits;
  - issuer pause;
  - a vault shortened by the permanent delegate;
  - deposit, roll, withdraw and claim;
  - a roll that refuses to promise more USDC than the vault holds while the pool holds xStock inventory;
  - junior-first losses;
  - two seniors withdrawing at the same roll share only the reserved USDC;
  - admin paths.
- A mutation check (`scripts/mutate.sh`) breaks eight rules one at a time. The tests catch each one.
- The same flows pass on a local validator loaded with those mainnet clones (`scripts/localnet.sh`, `scripts/e2e/localnet-smoke.mjs`).
- Sign-in for quotes (`QUOTE_AUTH=required`, the production default) is checked against a running desk on that validator (`scripts/e2e/localnet-auth.mjs`, 2026-12-04): no sign-in, another wallet's signature, an expired session and a session reused for another wallet get 401; the wallet's own signature gets a 190-byte firm quote.
- Phoenix request bodies and the USDC deposit and withdraw instructions are compared with Phoenix's public SDK output and live API replies in `web/test/`.
- Unit tests: 24 program (4 cover the perpetual-options book), 124 server (4 pin the perp desk math to the program's), 89 site (6 pin the perp quote and instruction builders). `npm run preflight` in `server/` is a read-only mainnet readiness check; on mainnet it currently reports the program as not deployed.
- The server and its keeper pass an end-to-end run on that validator (`scripts/e2e/localnet-keeper.mjs`, 2026-12-03; run again on 2026-12-05 with the SBPF v3 binary, 116,856 bytes, the one that deploys on devnet and mainnet; start the desk with `SOLANA_WS_URL=ws://127.0.0.1:8900`, and `scripts/localnet.sh` keeps the whole ledger because the test validator otherwise purges history within seconds). The run covers:
  - the keeper rolls epoch 0 to 1, and the served price snapshot hashes to the on-chain `prices_hash`;
  - a firm quote from `/api/quote` fills on chain at the quoted premium, and the same quote cannot fill twice;
  - the keeper exercises an in-the-money short call for the pool and settles it;
  - the keeper collects an out-of-the-money short put after the 30-minute window;
  - the indexer lists both in `/api/positions` and `/api/receipts`.
- The same program and desk are deployed on **devnet** (2026-12-05, `docs/05_ДЕПЛОЙ.md` §7) and passed the same keeper end-to-end run there, in real time (`KEEPER E2E OK`). Devnet has no USDC, xStocks, Jupiter or Phoenix, so that deployment trades TEST tokens: a mock USDC and five mock xStocks that the desk's faucet (`POST /api/faucet`) mints to any wallet. Prices are real, read from Jupiter for the real mainnet mints. The Perps tab there is read-only: live Phoenix mainnet markets and charts, orders off with the reason on screen. It shows that the program, the desk, the keeper and the indexer work on a public cluster; it says nothing about liquidity or demand.
- The site's own transaction code (`web/src/lib/tx.js`) was run against that devnet deployment with a test key instead of a wallet (`scripts/e2e/devnet-web-builders.mjs`, 2026-12-05): a covered-call fill (4 instructions, about 64,000 compute units), the close of that position, a 10 USDC pool deposit, and, with `EXERCISE=1`, an in-the-money put that is bought, exercised and settled (about 6 minutes), and `COLLECT=<position>` for an option that expired unexercised, all confirm on chain. The other e2e scripts use their own transaction builders, so this is the check that what the browser sends is accepted by the program. A real wallet was not involved in that run.

- A real wallet, **Backpack on devnet** (2026-12-05), signed three option fills (sell put, sell call, buy put; four instructions, 52,000 to 65,000 compute units each) and a 100 USDC pool deposit from the site, after getting test tokens from the desk's faucet. All confirmed on chain; the desk's `/api/positions` and the Portfolio tab list the three positions.

- **Perpetual (everlasting) options** are a self-contained capped-call book alongside the pool (`program/src/perp.rs`, design in `docs/07_ПЕРП_ОПЦІОНИ.md`). The holder posts margin and pays funding (`mark − intrinsic` per day) instead of an expiry; the book reserves `cap × size` up front, so its liability is bounded and it never touches the weekly roll. Proven on **devnet** (2026-12-05) with the upgraded binary (139,944 bytes, SBPF v3): `scripts/e2e/localnet-perp.mjs` run against `api.devnet.solana.com` seeds the book, opens a position (reserve 2.5, margin 10 USDC), charges one funding step (`funding_paid` equals the program's `funding_due` for the real elapsed time), settles for the capped payout plus leftover margin, and in a second position drains the margin by funding and liquidates it (an in-margin liquidation is refused, 6014). The same script passes on the local validator. Perp book on devnet: `9puefZZQ4Mbk8bFskEaFdP2HJTyURVxSvRQUe5Gkibwr`. A real wallet was not involved; the keeper charges funding and liquidates automatically (`server/src/keeper.ts`), and the desk serves `/api/perp/{book,positions,open-quote,settle-quote}`.

**Not verified yet:**
- the mainnet deployment;
- wallets other than Backpack (see the next paragraph for what Backpack did);
- Phoenix builder registration, and a funded Phoenix account registration, deposit or order (new accounts need an invite);
- public RPC limits.

The program is a hackathon build and is not audited. Pool limits are small for that reason (see `docs/03_ПУЛ.md`).

## Run
- Program: `scripts/build.sh`, then `scripts/test.sh` (WSL, Agave 4.1.1).
- Server: see `server/README.md`.
- Site: see `web/README.md`.
- Deploy: `docs/05_ДЕПЛОЙ.md`.
