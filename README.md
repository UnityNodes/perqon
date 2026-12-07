# Perqon: options on xStocks and stock perps, on Solana

Live demo (Solana devnet, test tokens only): https://perqon.unitynodes.com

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
4. Expiry is 3:00 PM ET. The holder can exercise for the window set on chain (30 minutes on the live program, so until 3:30 PM ET) by paying the strike (call) or delivering the xStock (put). Physical settlement: `settle` swaps the two legs. Unexercised options return collateral to the writer through `collect`. Anyone can call both.

Token-2022 handling for xStocks (layout checked on the mainnet NVDAx mint):
- `transfer_checked` only;
- new positions are refused while the issuer has paused the token or set a transfer hook;
- vault payouts pay `min(recorded, actual)` because the issuer's permanent delegate can move tokens;
- an issuer pause during the exercise window keeps the window open until 24 hours after the resume.

## Perpetual (everlasting) options
The flagship instrument is a self-contained capped-call book alongside the pool (`program/src/perp.rs`, design in `docs/07_ПЕРП_ОПЦІОНИ.md`). The holder posts margin and pays funding (`mark − intrinsic` per day) instead of an expiry; the book reserves `cap × size` up front, so its liability is bounded and it never touches the weekly roll. A price fall never forces the position out: only funding can, once it has eaten the margin. The USDC pool is the other side.

## Why Solana
- **One-transaction fills:** the Ed25519 precompile plus instruction introspection lets a signed off-chain quote and the on-chain fill travel in a single transaction of about one kilobyte.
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

## Run
- Program: `scripts/build.sh`, then `scripts/test.sh` (WSL, Agave 4.1.1).
- Server: see `server/README.md`.
- Site: see `web/README.md`.
- Deploy: `docs/05_ДЕПЛОЙ.md`.
