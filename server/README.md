# Vita on Solana: desk server

Off-chain part of Vita: option chains and signed quotes for xStocks (the on-chain program in `../program` checks the
signature and the limits), the keeper, the event indexer, Phoenix perps and Jupiter spot proxies, the leaderboard and
referrals, and the HTTP API for the site. Binary formats follow `../program/INTERFACE.md`.

## Run

Node 24 (tested on 24.14.1; `node:sqlite` needs ≥ 22.13). No native modules.

```sh
cd server
npm install
cp .env.example .env    # fill in what you have; every part runs without its keys and says so
npm start               # tsx src/index.ts, API on http://localhost:8790/api/health
npm test                # node --test via tsx, no network
npm run typecheck       # tsc --noEmit
npm run preflight       # read-only mainnet readiness check: program, config, keys, markets, pool, env (docs/05_ДЕПЛОЙ.md)
```

What runs without which setting (warnings are printed at start and shown in `/api/health`):

| Missing | Effect |
|---|---|
| `SOLANA_RPC_URL` | Public mainnet RPC: read-mostly, rate-limited; `getProgramAccounts` and `logsSubscribe` may be refused |
| `QUOTER_SECRET_KEY` | `POST /api/quote` → 503 `Quotes are off: QUOTER_SECRET_KEY is not set on the server` |
| `OPERATOR_SECRET_KEY` | Keeper off (no roll, no pool exercise, no notes, no collect/settle) |
| `JUPITER_API_KEY` | Spot and Cash still work at Jupiter's keyless rate; the server sends at most 4 calls per 10 s to each, and past that answers 429 |
| `PHOENIX_BUILDER_AUTHORITY`, `PHOENIX_FEE_COLLECTOR_TRADER` | `POST /api/perps/order` → 503, perps attribution off |
| `TOKENS_FILE` | Mainnet: real USDC and real xStock mints. Set = the token set of that file (devnet mock mints), see below |
| `FAUCET_SECRET_KEY` | `POST /api/faucet` → 503 (the faucet exists on devnet only) |
| Program not deployed / not initialized | Chain-dependent routes answer 503 or an empty list with the reason; nothing is filled in |

Keys come only from the environment, as a base58 string or a JSON array of 64 bytes (the usual keypair file
content). The server never writes a key to disk or logs it. `server/.gitignore` excludes `.env` and `data/`.

## Environment

See `.env.example` for every variable with its default. Main ones:

| Variable | Default | Use |
|---|---|---|
| `PORT` | 8790 | HTTP port |
| `CORS_ORIGINS` | (any) | Comma-separated site origins |
| `CLIENT_IP_HEADER` | (socket) | e.g. `x-forwarded-for` behind a proxy; used for rate limits and the per-IP quote cap |
| `SOLANA_RPC_URL`, `SOLANA_WS_URL` | public mainnet | RPC and websocket |
| `PROGRAM_ID` | `CwufjafBinx28bbJ6L9MzwmKyyXZ96Fky8YafXuSb82M` | Vita program |
| `QUOTER_SECRET_KEY` | — | ed25519 key that signs quotes; must equal `config.quoter` on chain |
| `OPERATOR_SECRET_KEY` | — | Keeper wallet; must equal `config.operator` |
| `KEEPER_DISABLED`, `INDEXER_DISABLED` | 0 | Turn a loop off |
| `QUOTE_AUTH` | required | `off` skips the wallet sign-in for quotes (local testing only) |
| `TAKER_PREMIUM_24H` | 5 | USDC of premiums one wallet earns per rolling 24 h |
| `IV_FLOOR_<TICKER>` | Vita values for NVDA AAPL TSLA MSFT AMZN | IV floor; SPY and QQQ have none unless set |
| `PRIORITY_FEE_MICROLAMPORTS` | 0 | Compute-unit price for keeper transactions |
| `JUPITER_PRICE_URL`, `JUPITER_SWAP_URL`, `JUPITER_LEND_URL`, `JUPITER_API_KEY` | lite-api price v3, api.jup.ag swap v2, api.jup.ag lend v1, none | Jupiter |
| `PHOENIX_API_URL`, `PHOENIX_BUILDER_AUTHORITY`, `PHOENIX_FEE_COLLECTOR_TRADER` | perp-api.phoenix.trade, —, — | Phoenix |
| `FLIGHT_FEE_DECIMALS` | 6 | Units of the Flight `collected fee` log (NOT VERIFIED) |
| `TOKENS_FILE` | — | Path to a JSON file with the token set of a non-mainnet network (below); relative paths resolve against the working directory. A bad file stops the start with the reason |
| `FAUCET_SECRET_KEY` | — | Devnet only: mint authority of every mock mint and rent payer of the wallets' token accounts |
| `DATA_DIR` | `server/data` | SQLite file `vita.sqlite` and `roll-snapshots/` |

### Devnet: `TOKENS_FILE` and the faucet

The real xStocks, USDC, Jupiter and Phoenix exist on mainnet only. A devnet desk therefore runs on mock tokens, listed in `TOKENS_FILE`:

```json
{ "network": "devnet", "usdc": "<classic SPL mint, 6 decimals>",
  "markets": { "NVDAx": "<Token-2022 mint, 8 decimals>", "AAPLx": "...", "TSLAx": "...", "SPYx": "...", "QQQx": "..." } }
```

- `network` is `devnet` or `mainnet` (shown in `GET /api/health` and `/api/config`). `usdc` is optional (default: real USDC). `markets` keys must be desk symbols; markets the file does not list are dropped (they have no token on that network). The file is read once at start and validated: a wrong shape, a bad address or a duplicate mint stops the start with the reason.
- Prices still come from Jupiter, which knows only the real mints. The server asks Jupiter for each market's **mainnet** mint (`priceMint` in `config.ts`) and answers by the chain mint; the body hashed by the weekly roll is Jupiter's, untouched. The mock mints carry no ScaledUiAmount extension, so the multiplier read from chain is 1 and a mock token is priced as one share.
- Spot (`/api/spot/*`) and Cash (`/api/cash/*`) go through Jupiter and answer 503 on devnet (`/api/health` shows `spot.enabled: false`). Perps are Phoenix's and are the site's to hide.
- `POST /api/faucet {"wallet"}` mints 5000 USDC and 2 of every listed market to the wallet, creating its token accounts if missing (the faucet key pays the rent, about 0.002 SOL per account). It is on only when the network is `devnet` and `FAUCET_SECRET_KEY` is set; otherwise 503 with the reason. One claim per wallet per 24 h and at most 5 claims per network address per 24 h (`CLIENT_IP_HEADER` behind a proxy), kept in SQLite so a restart does not reset them; a failed send does not use up the turn. Answer: `{ok, signature, signatures, minted: {USDC: 5000, NVDAx: 2, ...}, nextAt}`; a refusal is 429 `{error, nextAt}` with the time left in words. Everything fits one transaction (836 bytes by the local size count); if the token list grows past the limit it is split in two.
- `FAUCET_SECRET_KEY` must be the mint authority of the USDC mock and of every market mock. The server does not check that at start (it would need a network read); a wrong key shows as a failed send (502) on the first claim.

## Layout

| File | What |
|---|---|
| `src/pricing.ts` | Vita `pricing.ts`, copied unchanged (Black-Scholes r=0, spread, rounding) |
| `src/calendar.ts` | Vita `calendar.ts` + epoch end (16:00 ET of the week's last trading day), expiries until epoch end, holidays 2026–2027 |
| `src/program.ts` | INTERFACE.md v1 client: PDAs, account decoders, events, Quote encoder (190 bytes), Ed25519 precompile instruction, every instruction builder, error texts |
| `src/mint.ts` | Token-2022 TLV: ScaledUiAmount, Pausable, TransferHook, PermanentDelegate |
| `src/prices.ts` | Jupiter Price v3 every 10 s, mint state every 30 s, multiplier in force, ±15 min blackout around a change |
| `src/vol.ts` | Phoenix 1 h candles (30 days), two-sided: the pool sells at realized vol × 1.15, never below the floor, and buys at bipower realized vol with no markup (a one-off jump such as an earnings gap is left out); refreshed every 30 min. Without an estimate from the last 2 h there is no IV and no quote (the floor alone is not used) |
| `src/risk.ts` | Chain state every 5 s (Config, Pool, Markets, vault balances), 45 s reservations, pool limits |
| `src/quotes.ts` | Port of Vita `desk.ts`: chain rows, firm quotes, close quotes, wallet/IP limits, signing |
| `src/session.ts` | Wallet sign-in text for quotes (7 days) |
| `src/keeper.ts` | Note paused/resumed, pool exercise (≥ 0.5% ITM), collect, settle, weekly roll with a Jupiter snapshot |
| `src/indexer.ts` | `logsSubscribe` + `getSignaturesForAddress` backfill → SQLite, perps attribution, leaderboard, referrals |
| `src/preflight.ts`, `src/preflight-checks.ts` | `npm run preflight`: reads chain and env, sends and signs nothing; the rules are pure and tested in `preflight.test.ts` |
| `src/phoenix.ts`, `src/jupiter.ts` | Cached Phoenix reads, order builders with Vita's Flight builder fields, Jupiter prices (chain mint ↔ mainnet mint) and swap/Lend proxies |
| `src/tokens.ts` | `TOKENS_FILE` parsing and the merge into the market list (read by `config.ts`) |
| `src/faucet.ts` | Devnet faucet: instruction builders (ATA CreateIdempotent + MintToChecked), transaction fit, claim rules, SQLite `faucet_claims` |
| `src/api.ts`, `src/index.ts` | HTTP API and wiring |

## API

All JSON; u64 amounts are strings where they may exceed 2^53. Errors are `{error}` with 400/401/404/429/502/503.

| Route | Answer |
|---|---|
| `GET /api/health` | State of every part: RPC, prices, chain, quoter, keeper, indexer, Phoenix, spot, IV |
| `GET /api/config` | Network (`mainnet`/`devnet`), program id, USDC mint, whether the faucet is usable, PDAs, vaults, markets, quote TTL, sign-in and referral message formats |
| `GET /api/session` | NYSE session, next open/close, today (holiday, early close, expiry, window), Phoenix NVDA calendar |
| `GET /api/markets` | The markets of the active network (9 on mainnet; on devnet the ones listed in `tokens.devnet.json`, 5 today): xStock price, share price, 24 h change, multiplier from chain, token price, pause/hook/blackout, options/perps/spot |
| `GET /api/expiries?market` | Trading-day expiries up to the pool's epoch end |
| `GET /api/limits?market&wallet` | Pool limits and use, market sizes and inventory, wallet 24 h premium and live quotes |
| `GET /api/chain?market&expiry&size` | Rows per strike: call/put bid, ask, mark, Δ, premium, fee, receive, Vita OI, whether sell/buy is open |
| `POST /api/quote` | Firm quote. Body `{wallet, market, action, strike, expiry, size, auth:{expires, signature}}`; `action` `sell_call`/`sell_put`/`buy_call`/`buy_put`/`close` (+ `position`). Returns `quote` (190 bytes, base64), `signature`, `quoterPubkey`, `ed25519IxData`, `premium`, `fee`, `receive`/`pay`, `validUntil`, `position`, `accounts`, `vaults` |
| `GET /api/positions/:wallet` | Program positions of the wallet from chain + indexer signatures, status pill, window end, close-by, actions |
| `GET /api/pool` | Pool account, limits, this epoch so far (estimate, labeled) |
| `GET /api/member/:wallet` | Member account, pending conversion, epoch record to pass |
| `GET /api/epochs`, `GET /api/epochs/:n/snapshot` | Epoch records from chain; the exact roll snapshot bytes whose SHA-256 is the on-chain `prices_hash` |
| `GET /api/receipts` | Finished positions with transaction signatures |
| `GET /api/desk` | Program and vault addresses, keys (on chain vs server), status, uptime, IV, limits, keeper log, fee sweeps, payouts, trust list |
| `GET /api/facts/kamino` | 503: not wired (Kamino API NOT VERIFIED) |
| `POST /api/perps/register`, `/order`, `/tpsl`, `/sent` | Phoenix builders proxied; `/order` adds `flightBuilderAuthority` and `flightFeeCollectorTrader`; `/sent` records the signature as a candidate for attribution |
| `GET /api/perps/candles`, `/market/:symbol`, `/funding/:symbol`, `/user/:wallet/:what` | Cached Phoenix reads (`what`: positions, orders, trades, funding, collateral, state, invite) |
| `GET /api/spot/order`, `POST /api/spot/execute` | Jupiter Swap V2, USDC ↔ xStock only, key kept on the server when set |
| `GET /api/cash`, `GET /api/cash/:wallet`, `POST /api/cash/{deposit,withdraw,redeem}` | Jupiter Lend Earn, USDC only: the rate (cached 60 s), a wallet's position, and an unsigned transaction for the wallet to sign. Vita takes no fee here |
| `GET /api/icon/:symbol` | The xStock's logo from Jupiter Tokens v2, cached on the server so browsers do not call Jupiter |
| `GET /api/leaderboard?week&wallet`, `/api/leaderboard/hall-of-fame` | Weekly table (SQL from docs/04_КОД.md §6), prize estimate |
| `GET /api/referral/:wallet`, `POST /api/referral/bind` | Code, progress, payouts; bind with a wallet signature |
| `GET /api/ack/:wallet`, `POST /api/ack` | Risk acknowledgement flag (wallet and time only) |
| `POST /api/faucet` | Devnet only: test USDC and test xStocks for `{wallet}`; 503 elsewhere, 429 with `nextAt` on cooldown or cap |

Quote sign-in: the wallet signs the UTF-8 bytes of

```
Perqon: sign in to request quotes
No transaction, no fee.

Wallet: <wallet>
Program: <program id>
Valid until: <ISO time of expires>
```

and sends `auth: {expires, signature}` (base58 or base64). Referral bind signs
`Perqon referral. Invited by <code>. Wallet <wallet>. Nonce <nonce>`.

## Units

- Jupiter `usdPrice` is USD per UI token (about one share). The model price per 1.00000000 raw token is
  `usdPrice × multiplier in force` (multiplier read from the mint on chain).
- `strike_per_token = round(strike_per_share × multiplier × 1e6)`; `strike_usdc = floor(strike_per_token × size_raw / 1e8)`.
- `fee = floor(premium × fee_bps / 10000)`, charged when the user sells (and when the pool buys back on close).
- Phoenix `candles_v2` takes `from`/`to` in milliseconds (seconds return no bars); the API converts to seconds.

## What was checked against real responses (2026-12-02/03, a handful of read-only GETs)

- Jupiter Price v3 (`lite-api.jup.ag/price/v3?ids=…`, 1 call): `usdPrice`, `priceChange24h`, `stockData.price`,
  `scaledUiConfig.{multiplier,newMultiplier,newMultiplierEffectiveAt,usdPricePrescaled}`.
- Phoenix: `/v1/view/exchange/markets` (all 9 tickers listed, NVDA `baseLotsDecimals 3`, calendar fields),
  `/v1/candles_v2/NVDA` (ms vs s), `/v1/market/NVDA/mark-price`, `/v1/market/NVDA/stats/latest`,
  `/v1/users/{w}/trades_v2` (needs `trader_pda_index`; fields `signature, fillId, baseLotsBefore/After/Delta, price, realizedPnl, fees`).
- NVDAx mint account (mainnet, slot 476737901): parsed by `mint.test.ts` (decimals 8, multiplier 1.001701196801074 →
  1.0028200945446666 at 1796175000, not paused, hook unset, permanent delegate).
- Public RPC `getTransaction` (1 call): log format used by the event and Flight log parsers.
- Jupiter without a key (2026-12-03): Swap V2 `/order` returns a route and a `requestId` (and `error` with an empty `transaction` for a wallet without funds); Lend Earn `/earn/tokens` (rates in 1e4 units), `/earn/positions?users=` and the `{transaction}` answer of `/earn/deposit`; Tokens v2 `/search` gives the `icon` URL. Lend allows 5 requests per 10 s keyless (read from the rate-limit headers).

## NOT VERIFIED

- Everything that needs the deployed program: account data, events in real logs, `logsSubscribe`, every instruction
  built here (account lists and data follow INTERFACE.md v1; tests check bytes, not execution).
- Phoenix `/v1/ix/*` and `/v1/exchange/*-register-ixs` request/response bodies (passed through; only the two Flight
  fields are added), TP/SL with builder fields, user routes other than `trades_v2`, funding rates, market calendar.
- Flight: which account of the instruction holds the builder authority (any position accepted), the units of the
  `collected fee` log (`FLIGHT_FEE_DECIMALS`), whether Phoenix `fees` in `trades_v2` includes the builder fee.
- Jupiter Swap V2 `/execute` and a signed Lend deposit or withdrawal: both need a real signed mainnet transaction. Kamino (not wired → 503).
- ATA derivation not compared with a real account (same seeds as the ATA program; covered only by unit tests).
- PoolRoll price units (see below), `resume_ts == 0` meaning "not resumed".

## Assumptions on INTERFACE.md (please confirm)

1. PoolRoll `prices[i]` = USDC (6 dp) per 1.00000000 raw token, i.e. Jupiter `usdPrice × multiplier`. PoolRoll gets no
   mint accounts, so the program cannot apply the multiplier itself; `Market.last_roll_price` says "USDC per 1.0 token".
2. `resume_ts == 0` with `pause_seen == 1` = still paused (window open-ended).
3. Close: no partial close; epoch must equal `pool.epoch`; premium budget does not apply to buy-backs.
4. Settle runs right after Exercise (no time rule in INTERFACE.md); the keeper skips it while the mint is paused.
5. Fee rounding is floor.
6. Per-position cap from INTERFACE.md plus the per-strike aggregate from docs/03_ПУЛ.md (server side only).
7. `nav_start == 0` (first epoch before any roll) blocks every pool write and buy: all caps are bps of `nav_start`.
8. The tranche formula behind `TrancheLimit` is not in INTERFACE.md; `/api/pool` shows an estimate.
