# Vita on Solana

Options on tokenized stocks (xStocks) where a USDC pool takes the other side of every option, plus stock perps through Phoenix and spot through Jupiter.

- **Earn:** sell a covered call on NVDAx you hold, or a cash-secured put with USDC. The pool buys it and pays the premium now.
- **Options:** buy a call or a put from the pool.
- **Pool:** deposit USDC into the senior tranche. The team's junior tranche takes losses first. Deposits and withdrawals move weekly, at the roll, when no option is open.
- **Perps:** Phoenix stock perps with take-profit and stop-loss, routed with the Vita builder code (5 bps).
- **Spot:** xStocks through Jupiter.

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
  - Jupiter routing for spot and prices.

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
- 16 LiteSVM tests pass against mainnet clones of NVDAx, AAPLx, SPYx and USDC, with the mainnet Token-2022 and ATA binaries (`scripts/test.sh`). They cover:
  - fill, exercise, settle, collect, close;
  - quote forgery, expiry and replay;
  - pool limits;
  - issuer pause;
  - a vault shortened by the permanent delegate;
  - deposit, roll, withdraw and claim;
  - junior-first losses;
  - admin paths.
- A mutation check (`scripts/mutate.sh`) breaks six rules one at a time. The tests catch each one.
- The same flows pass on a local validator loaded with those mainnet clones (`scripts/localnet.sh`, `scripts/e2e/localnet-smoke.mjs`).
- The server and its keeper pass an end-to-end run on that validator (`scripts/e2e/localnet-keeper.mjs`, 2026-12-03). The run covers:
  - the keeper rolls epoch 0 to 1, and the served price snapshot hashes to the on-chain `prices_hash`;
  - a firm quote from `/api/quote` fills on chain at the quoted premium, and the same quote cannot fill twice;
  - the keeper exercises an in-the-money short call for the pool and settles it;
  - the keeper collects an out-of-the-money short put after the 30-minute window;
  - the indexer lists both in `/api/positions` and `/api/receipts`.

**Not verified yet:**
- the mainnet deployment;
- wallet behaviour with the fill transaction size;
- Phoenix builder registration;
- public RPC limits.

The program is a hackathon build and is not audited. Pool limits are small for that reason (see `docs/03_ПУЛ.md`).

## Run
- Program: `scripts/build.sh`, then `scripts/test.sh` (WSL, Agave 4.1.1).
- Server: see `server/README.md`.
- Site: see `web/README.md`.
- Deploy: `docs/05_ДЕПЛОЙ.md`.
