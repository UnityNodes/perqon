# Vita program: binary interface (v1)

Source of truth for the server (`server/src/program.ts`) and the site (`web/src/lib/tx.js`).
Everything is little-endian and tightly packed (no padding except the explicit `_pad` fields).

- **Program ID:** `CwufjafBinx28bbJ6L9MzwmKyyXZ96Fky8YafXuSb82M`
- **Token-2022:** `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` (xStocks, 8 decimals)
- **SPL Token:** `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` (USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 6 decimals)
- **ATA program:** `ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL`
- **Ed25519 precompile:** `Ed25519SigVerify111111111111111111111111111`
- **Instructions sysvar:** `Sysvar1nstructions1111111111111111111111111`

## Units
- `size_raw`: xStock raw units, 8 decimals. 0.01 token = `1_000_000`.
- `strike_per_token`: USDC (6 dp) per 1.00000000 token. Equals share price × token multiplier at quote time.
- `strike_usdc = strike_per_token * size_raw / 100_000_000` (integer floor, u128 intermediate).
- `premium`, `fee`, all pool amounts: USDC 6 dp.
- Shares of the senior tranche: 6 dp. `usdc = shares * share_price_e12 / 1e12`.
- Multiplier: stored as raw `f64` bits (`mult_bits`), read from the mint's ScaledUiAmount extension (the effective one at that time).

## PDAs
| Account | Seeds |
|---|---|
| Config | `["config"]` |
| Pool | `["pool"]` |
| Market | `["market", mint]` |
| Position | `["pos", quote_id(16 bytes)]` |
| Member | `["member", owner]` |
| Epoch record | `["epoch", epoch_u32_le]` |

Vaults are associated token accounts (ATA):
- position token vault = ATA(position, xStock mint, Token-2022)
- position USDC vault = ATA(position, USDC, SPL Token)
- pool USDC vault = ATA(pool, USDC, SPL Token)
- pool token vault of a market = ATA(pool, xStock mint, Token-2022)

## Account layouts
First byte is a tag: 1 Config, 2 Market, 3 Position, 4 Pool, 5 Member, 6 Epoch.

### Config (208 bytes)
| off | field | type |
|---|---|---|
| 0 | tag = 1 | u8 |
| 1 | bump | u8 |
| 2 | desk_paused | u8 |
| 3 | market_count | u8 |
| 4 | fee_bps (500) | u16 |
| 6 | locked_bps (6000) | u16 |
| 8 | premium_budget_bps (500) | u16 |
| 10 | strike_cap_bps (1000) | u16 |
| 12 | senior_ratio (5) | u16 |
| 14 | _pad | u16 |
| 16 | admin | Pubkey |
| 48 | quoter (ed25519 key of the bot) | Pubkey |
| 80 | operator | Pubkey |
| 112 | usdc_mint | Pubkey |
| 144 | strike_cap_min (100e6) | u64 |
| 152 | senior_cap_total (1000e6) | u64 |
| 160 | senior_cap_wallet (100e6) | u64 |
| 168 | rebalance_cap (200e6) | u64 |
| 176 | exercise_window_s (3600) | i64 |
| 184 | min_tenor_s (900) | i64 |
| 192 | close_cutoff_s (900) | i64 |
| 200 | pause_grace_s (86400) | i64 |

### Market (112 bytes)
| off | field | type |
|---|---|---|
| 0 | tag = 2 | u8 |
| 1 | bump | u8 |
| 2 | enabled | u8 |
| 3 | decimals | u8 |
| 4 | index (creation order, used by roll) | u8 |
| 5 | _pad | [u8;3] |
| 8 | mint | Pubkey |
| 40 | pool_vault | Pubkey |
| 72 | min_size_raw | u64 |
| 80 | max_size_raw | u64 |
| 88 | written_calls_raw (open calls written by the pool) | u64 |
| 96 | oi_raw (open size, all positions) | u64 |
| 104 | last_roll_price (USDC per 1.0 token) | u64 |

### Position (264 bytes)
| off | field | type |
|---|---|---|
| 0 | tag = 3 | u8 |
| 1 | bump | u8 |
| 2 | action (0 UserSellsCall, 1 UserSellsPut, 2 UserBuysCall, 3 UserBuysPut) | u8 |
| 3 | is_call | u8 |
| 4 | pool_is_writer (1 if the user bought) | u8 |
| 5 | state (0 Open, 1 Exercised, 2 Settled, 3 Expired, 4 Closed) | u8 |
| 6 | pause_seen | u8 |
| 7 | _pad | u8 |
| 8 | quote_id | [u8;16] |
| 24 | mint | Pubkey |
| 56 | user (the wallet on the other side of the pool; also the rent payer) | Pubkey |
| 88 | token_vault | Pubkey |
| 120 | usdc_vault | Pubkey |
| 152 | strike_per_token | u64 |
| 160 | size_raw | u64 |
| 168 | strike_usdc | u64 |
| 176 | expiry_ts | i64 |
| 184 | premium | u64 |
| 192 | fee | u64 |
| 200 | collateral_recorded | u64 |
| 208 | epoch | u32 |
| 212 | _pad | u32 |
| 216 | opened_ts | i64 |
| 224 | exercised_ts | i64 |
| 232 | pause_ts | i64 |
| 240 | resume_ts | i64 |
| 248 | closed_ts | i64 |
| 256 | mult_bits | u64 |

Holder = pool if `pool_is_writer == 0`, else user. Writer = the other side.
Find a wallet's positions with `getProgramAccounts` filters `dataSize = 264` and `memcmp {offset: 56, bytes: wallet}`.

### Pool (192 bytes)
| off | field | type |
|---|---|---|
| 0 | tag = 4 | u8 |
| 1 | bump | u8 |
| 2 | _pad | [u8;2] |
| 4 | epoch | u32 |
| 8 | epoch_start_ts | i64 |
| 16 | epoch_end_ts | i64 |
| 24 | senior_shares | u64 |
| 32 | senior_nav | u64 |
| 40 | junior_nav | u64 |
| 48 | nav_start (junior + senior at epoch start) | u64 |
| 56 | pending_usdc (senior deposits waiting for roll) | u64 |
| 64 | withdraw_shares_pending | u64 |
| 72 | claimable_usdc (senior, converted, not yet claimed) | u64 |
| 80 | junior_pending | u64 |
| 88 | junior_withdraw_pending | u64 |
| 96 | junior_claimable | u64 |
| 104 | locked_usdc (notional of options the pool wrote, this epoch, still open) | u64 |
| 112 | premium_paid_epoch (premium − fee paid by the pool) | u64 |
| 120 | premium_in_epoch (premium received by the pool) | u64 |
| 128 | fees_in_epoch (fee_sweep income) | u64 |
| 136 | share_price_e12 (senior, at last roll) | u64 |
| 144 | open_positions | u32 |
| 148 | _pad | u32 |
| 152 | total_positions | u64 |
| 160 | usdc_vault | Pubkey |

Free pool USDC = `usdc_vault.amount − pending_usdc − claimable_usdc − junior_pending − junior_claimable`.

### Member (88 bytes)
| off | field | type |
|---|---|---|
| 0 | tag = 5 | u8 |
| 1 | bump | u8 |
| 2 | _pad | [u8;2] |
| 4 | pending_epoch | u32 |
| 8 | owner | Pubkey |
| 40 | shares | u64 |
| 48 | pending_deposit | u64 |
| 56 | pending_withdraw_shares | u64 |
| 64 | claimable | u64 |
| 72 | deposited_total | u64 |
| 80 | withdrawn_total | u64 |

Pending amounts convert lazily: when `pending_epoch < pool.epoch`, the next member instruction must pass the Epoch record of `pending_epoch`, and the program converts with that epoch's `share_price_e12`. A client that shows the member should do the same math off-chain.

### Epoch record (184 bytes), written at the roll that ends epoch `n`
| off | field | type |
|---|---|---|
| 0 | tag = 6 | u8 |
| 1 | bump | u8 |
| 2 | _pad | [u8;2] |
| 4 | epoch | u32 |
| 8 | start_ts | i64 |
| 16 | end_ts | i64 |
| 24 | rolled_ts | i64 |
| 32 | nav_start | u64 |
| 40 | nav_end | u64 |
| 48 | junior_start | u64 |
| 56 | senior_start | u64 |
| 64 | junior_end | u64 |
| 72 | senior_end | u64 |
| 80 | result | i64 |
| 88 | share_price_e12 | u64 |
| 96 | deposits_converted | u64 |
| 104 | shares_minted | u64 |
| 112 | withdraw_shares | u64 |
| 120 | withdraw_usdc | u64 |
| 128 | premium_in | u64 |
| 136 | premium_paid | u64 |
| 144 | fees_in | u64 |
| 152 | prices_hash | [u8;32] |

## Quote (190 bytes, signed by `config.quoter`)
| off | field | type |
|---|---|---|
| 0 | version = 1 | u8 |
| 1 | program (= program ID) | Pubkey |
| 33 | mint | Pubkey |
| 65 | action (0 UserSellsCall, 1 UserSellsPut, 2 UserBuysCall, 3 UserBuysPut, 4 Close) | u8 |
| 66 | strike_per_token | u64 |
| 74 | size_raw | u64 |
| 82 | expiry_ts | i64 |
| 90 | premium (whole position, before fee) | u64 |
| 98 | wallet | Pubkey |
| 130 | epoch (must equal pool.epoch) | u32 |
| 134 | valid_until | i64 |
| 142 | quote_id | [u8;16] |
| 158 | position (Close only, else zeros) | Pubkey |

Fee = `premium * fee_bps / 10000`, charged only when the user sells (actions 0 and 1, and Close of a position the user holds). The pool then pays `premium − fee`.

### Ed25519 instruction (must be the instruction right before `fill` / `close`)
Data (16-byte header, then pubkey, signature, message):
```
u8  num_signatures = 1
u8  padding = 0
u16 signature_offset = 48
u16 signature_instruction_index = 0xFFFF
u16 public_key_offset = 16
u16 public_key_instruction_index = 0xFFFF
u16 message_data_offset = 112
u16 message_data_size = 190
u16 message_instruction_index = 0xFFFF
[32] quoter pubkey | [64] signature | [190] quote
```
Program id `Ed25519SigVerify111111111111111111111111111`, no accounts. `fill` and `close` carry no quote bytes of their own: the program reads the quote from this instruction through the instructions sysvar.

## Instructions
Data = 1-byte tag + args. `[s]` signer, `[w]` writable.

| tag | name | args |
|---|---|---|
| 0 | InitConfig | quoter [32], operator [32], fee_bps u16, epoch_end_ts i64 |
| 1 | SetConfig | new_admin [32], quoter [32], operator [32], fee_bps u16, locked_bps u16, premium_budget_bps u16, strike_cap_bps u16, senior_ratio u16, strike_cap_min u64, senior_cap_total u64, senior_cap_wallet u64, rebalance_cap u64, exercise_window_s i64, min_tenor_s i64, close_cutoff_s i64, pause_grace_s i64 |
| 2 | SetMarket | enabled u8, min_size_raw u64, max_size_raw u64 |
| 3 | SetDeskPaused | paused u8 |
| 4 | Fill | — |
| 5 | Close | — |
| 6 | Exercise | — |
| 7 | NotePaused | — |
| 8 | NoteResumed | — |
| 9 | Settle | — |
| 10 | Collect | — |
| 11 | PoolDeposit | amount u64 |
| 12 | PoolRequestWithdraw | shares u64 |
| 13 | PoolClaim | — |
| 14 | JuniorDeposit | amount u64 |
| 15 | JuniorWithdrawRequest | amount u64 |
| 16 | JuniorClaim | — |
| 17 | PoolRoll | next_epoch_end_ts i64, prices_hash [32], n u8, prices u64 × n |
| 18 | OperatorRebalance | side u8 (0 pool buys tokens, 1 pool sells tokens), token_amount u64, usdc_amount u64, ref_sig [64] |
| 19 | FeeSweep | amount u64, kind u8 (0 builder fee share, 1 other) |

### Account lists
**InitConfig (0):** 0 admin [s,w], 1 config [w], 2 pool [w], 3 usdc_mint, 4 pool_usdc_vault [w], 5 token_program, 6 ata_program, 7 system_program, 8 program_data (the BPF upgradeable loader ProgramData of this program; the admin must be its upgrade authority, so nobody can front-run init)

**SetConfig (1), SetDeskPaused (3):** 0 admin [s], 1 config [w]

**SetMarket (2):** 0 admin [s,w], 1 config [w], 2 market [w], 3 mint, 4 pool, 5 pool_token_vault [w], 6 token_2022_program, 7 ata_program, 8 system_program

**Fill (4) and Close (5):**
0 user [s,w], 1 config, 2 market [w], 3 mint, 4 usdc_mint, 5 position [w], 6 position_token_vault [w], 7 position_usdc_vault [w], 8 pool [w], 9 pool_usdc_vault [w], 10 pool_token_vault [w], 11 user_token (ATA of user for the xStock) [w], 12 user_usdc (ATA of user for USDC) [w], 13 token_2022_program, 14 token_program, 15 ata_program, 16 system_program, 17 instructions_sysvar

**Exercise (6):** 0 signer [s,w] (the user if the user holds; the operator if the pool holds), 1 config, 2 market [w], 3 mint, 4 usdc_mint, 5 position [w], 6 position_token_vault [w], 7 position_usdc_vault [w], 8 pool [w], 9 pool_usdc_vault [w], 10 pool_token_vault [w], 11 user_token [w], 12 user_usdc [w], 13 token_2022_program, 14 token_program

**NotePaused (7), NoteResumed (8):** 0 position [w], 1 mint, 2 config

**Settle (9), Collect (10):** 0 caller [s,w] (pays for a missing user ATA), 1 config, 2 market [w], 3 mint, 4 usdc_mint, 5 position [w], 6 position_token_vault [w], 7 position_usdc_vault [w], 8 pool [w], 9 pool_usdc_vault [w], 10 pool_token_vault [w], 11 user [w] (= position.user, receives vault rent back), 12 user_token [w], 13 user_usdc [w], 14 token_2022_program, 15 token_program, 16 ata_program, 17 system_program

**PoolDeposit (11):** 0 owner [s,w], 1 config, 2 pool [w], 3 member [w], 4 epoch_record (Epoch of member.pending_epoch if it is < pool.epoch, else pass the pool account), 5 owner_usdc [w], 6 pool_usdc_vault [w], 7 usdc_mint, 8 token_program, 9 system_program

**PoolRequestWithdraw (12):** 0 owner [s], 1 config, 2 pool [w], 3 member [w], 4 epoch_record

**PoolClaim (13):** 0 owner [s], 1 config, 2 pool [w], 3 member [w], 4 epoch_record, 5 owner_usdc [w], 6 pool_usdc_vault [w], 7 usdc_mint, 8 token_program

**JuniorDeposit (14), JuniorClaim (16):** 0 admin [s], 1 config, 2 pool [w], 3 admin_usdc [w], 4 pool_usdc_vault [w], 5 usdc_mint, 6 token_program

**JuniorWithdrawRequest (15):** 0 admin [s], 1 config, 2 pool [w]

**PoolRoll (17):** 0 operator [s,w], 1 config, 2 pool [w], 3 epoch_record [w] (new, `["epoch", pool.epoch]`), 4 pool_usdc_vault, 5 system_program, then for each market in index order 0..market_count: market [w], pool_token_vault. `n` must equal `config.market_count`.

**OperatorRebalance (18):** 0 operator [s], 1 config, 2 market, 3 mint, 4 usdc_mint, 5 pool [w], 6 pool_usdc_vault [w], 7 pool_token_vault [w], 8 operator_usdc [w], 9 operator_token [w], 10 token_2022_program, 11 token_program

**FeeSweep (19):** 0 payer [s], 1 config, 2 pool [w], 3 payer_usdc [w], 4 pool_usdc_vault [w], 5 usdc_mint, 6 token_program

## Rules the program enforces
- **Fill:** quote signed by `config.quoter`; `version == 1`; `program == ID`; `wallet == user`; `now <= valid_until`; desk not paused; market enabled; `min_size <= size <= max_size`; `expiry_ts >= now + min_tenor_s`; `expiry_ts <= pool.epoch_end_ts`; `quote.epoch == pool.epoch`; mint not paused; transfer hook program is null; per-position notional `strike_usdc <= max(strike_cap_min, strike_cap_bps × nav_start)`; pool writes: `locked_usdc + strike_usdc <= locked_bps × nav_start`; pool buys: `premium_paid_epoch + premium − fee <= premium_budget_bps × nav_start`; pool pays only from free USDC; written calls need pool token inventory.
- **Close:** quote action 4, `quote.position == position`, same mint/size/strike/expiry, `now < expiry − close_cutoff_s`.
- **Exercise window:** `expiry_ts <= now <= expiry_ts + exercise_window_s`. If `pause_seen` and not resumed: open. If resumed: until `max(expiry + window, resume_ts + pause_grace_s)`.
- **Position and market:** exercise, settle, collect and close check that the mint passed is the position's own mint as well as the market's.
- **New market (SetMarket):** the mint must be a Token-2022 mint with 8 decimals (6013 otherwise): sizes, strikes, NAV and payouts count 10^8 raw units per token.
- **Collect:** state Open and the window (above) has passed.
- **Payout from a vault:** `min(recorded, actual)`; if less, event ShortVault.
- **Roll:** operator; `now >= epoch_end_ts`; `open_positions == 0`; prices for every market; `next_epoch_end_ts` in `(now + 1h, now + 14d]`; the pool's USDC must cover every withdrawal claim after the roll (`claimable_usdc + junior_claimable`), otherwise 6027 — NAV counts xStock inventory at the operator's price but claims are paid in USDC, so the roll waits until the inventory is sold.
- Admin has no instruction that moves pool or vault USDC to itself, except JuniorClaim, which pays only the junior tranche's own claimable USDC.

## Events
Emitted with `sol_log_data` (log line `Program data: <base64>`). First byte is the event tag.

| tag | event | fields after the tag |
|---|---|---|
| 1 | Fill | position, user, mint, action u8, strike_per_token u64, size_raw u64, expiry_ts i64, premium u64, fee u64, epoch u32, mult_bits u64, ts i64 |
| 2 | Close | position, user, premium u64, fee u64, ts i64 |
| 3 | Exercise | position, signer, ts i64 |
| 4 | Settle | position, token_amount u64, usdc_amount u64, ts i64 |
| 5 | Collect | position, returned u64, ts i64 |
| 6 | ShortVault | position, recorded u64, actual u64 |
| 7 | PauseNoted | position, paused u8, ts i64 |
| 8 | Deposit | owner, amount u64, epoch u32, ts i64 |
| 9 | WithdrawRequest | owner, shares u64, epoch u32, ts i64 |
| 10 | Claim | owner, amount u64, ts i64 |
| 11 | Roll | epoch u32, nav_start u64, nav_end u64, result i64, junior_end u64, senior_end u64, share_price_e12 u64, next_end_ts i64, prices_hash [32], ts i64 |
| 12 | FeeSweep | payer, amount u64, kind u8, ts i64 |
| 13 | ConfigChanged | admin, what u8 (0 init, 1 config, 2 market, 3 pause), ts i64 |
| 14 | Rebalance | mint, side u8, token_amount u64, usdc_amount u64, ref_sig [64], ts i64 |
| 15 | Junior | kind u8 (0 deposit, 1 withdraw request, 2 claim), amount u64, ts i64 |

## Errors (`custom program error: 0x...`)
| code | name | UI text |
|---|---|---|
| 6000 | QuoteExpired | The price expired. Get a new one. |
| 6001 | BadQuoteSignature | This price wasn't signed by the Vita desk. |
| 6002 | WrongWallet | This price was made for another wallet. |
| 6003 | DeskPaused | Desk paused by our team. Exercise, close and collect still work. |
| 6004 | MintPaused | {TICKER} is paused by the issuer. |
| 6005 | TransferHookSet | {TICKER} now has a transfer hook. New positions are off. |
| 6006 | CapReached | The pool's limit for this strike is full. |
| 6007 | PoolBudgetReached | The pool has paid its premium budget for this epoch. |
| 6008 | NoInventory | Calls on {TICKER} are sold out for this epoch. |
| 6009 | OutsideWindow | This can only happen inside the exercise window, which opens at expiry. |
| 6010 | TooCloseToExpiry | Too close to expiry for this. New positions and closes stop shortly before it. |
| 6011 | RollNotReady | Some positions are not settled yet. |
| 6012 | Unauthorized | This wallet can't do that. |
| 6013 | BadAccount | Wrong account passed. Refresh and try again. |
| 6014 | BadState | This position can't do that in its current state. |
| 6015 | MarketDisabled | This market is off for now. |
| 6016 | SizeOutOfRange | Size is outside the desk's range. |
| 6017 | WrongEpoch | The pool rolled to a new week. Get a new price. |
| 6018 | TrancheLimit | The pool is full for now. |
| 6019 | MathOverflow | Amount too large. |
| 6020 | BadPrices | Roll prices are missing or invalid. |
| 6021 | InsufficientShares | You don't have that many shares. |
| 6022 | NothingToClaim | Nothing to claim yet. |
| 6023 | BadQuote | This price doesn't match the position. |
| 6024 | NotPaused | The token isn't paused. |
| 6025 | StillPaused | The token is still paused. |
| 6026 | RollTooEarly | The epoch hasn't ended yet. |
| 6027 | InsufficientFunds | The pool doesn't have enough free USDC. |
| 6028 | InsufficientMargin | Perp margin is below one hour of funding at the signed open mark. |

## Perpetual options (everlasting), separate book — tags 7/8, ix 20–24

A capped perpetual call, cash-settled against a dedicated **perp book** seeded by the
operator. Kept apart from the senior/junior epoch pool, so a perpetual position never
blocks a roll. No per-position vaults: margin and reserved collateral are numbers; the
USDC all lives in the book vault. Prices are ed25519-signed by `config.quoter`.

### PerpBook (64 bytes), PDA `["perpbook"]`
| off | field | type |
|---|---|---|
| 0 | tag = 7 | u8 |
| 1 | bump | u8 |
| 2 | _pad | [u8;2] |
| 4 | open_count | u32 |
| 8 | total_count | u64 |
| 16 | collateral_reserved (Σ cap×size of open positions) | u64 |
| 24 | margin_held (Σ holders' prepaid margin) | u64 |
| 32 | usdc_vault (ATA of the book for USDC) | Pubkey |

Free book USDC = `vault.amount − collateral_reserved − margin_held`; funding income lands here.

### PerpPosition (156 bytes), PDA `["perp", quote_id]`
| off | field | type |
|---|---|---|
| 0 | tag = 8 | u8 |
| 1 | bump | u8 |
| 2 | state (0 open, 1 closed/settled, 2 liquidated) | u8 |
| 3 | _pad | u8 |
| 4 | quote_id | [u8;16] |
| 20 | owner | Pubkey |
| 52 | mint | Pubkey |
| 84 | strike_per_token (USDC 6dp per 1.0 token) | u64 |
| 92 | cap_per_token (payout cap over the strike) | u64 |
| 100 | size_raw (8dp) | u64 |
| 108 | margin (remaining prepaid funding) | u64 |
| 116 | reserved (cap×size, book collateral) | u64 |
| 124 | funding_paid | u64 |
| 132 | last_funding_ts | i64 |
| 140 | opened_ts | i64 |
| 148 | closed_ts | i64 |

Find a wallet's perpetuals with `getProgramAccounts` `dataSize = 156`, `memcmp {offset: 20, bytes: wallet}`.

### Perp quote (194 bytes, signed by `config.quoter`)
| off | field | type |
|---|---|---|
| 0 | version = 1 | u8 |
| 1 | program (= program ID) | Pubkey |
| 33 | mint | Pubkey |
| 65 | kind (0 open, 1 funding, 2 settle) | u8 |
| 66 | strike_per_token | u64 |
| 74 | cap_per_token | u64 |
| 82 | size_raw | u64 |
| 90 | mark_per_token (fair option value, funding) | u64 |
| 98 | spot_per_token (underlying price, funding+settle) | u64 |
| 106 | wallet | Pubkey |
| 138 | valid_until | i64 |
| 146 | quote_id | [u8;16] |
| 162 | position (funding/settle; zeros for open) | Pubkey |

Same ed25519 precompile scheme as the options quote, message size 194. The precompile
instruction must sit right before PerpOpen/PerpFunding/PerpSettle.

Funding math (USDC 6dp): `intrinsic_pt = min(max(0, spot−strike), cap)`;
`funding = max(0, mark − intrinsic_pt) × size/1e8 × Δt / 86400`, charged from margin.
Settle payout = `min(max(0, spot−strike), cap) × size/1e8`, capped by `reserved`.

### Instructions
| tag | name | args |
|---|---|---|
| 20 | PerpSeed | amount u64 |
| 21 | PerpOpen | margin u64 |
| 22 | PerpFunding | — |
| 23 | PerpSettle | — |
| 24 | PerpLiquidate | — |

**PerpSeed (20):** 0 operator [s,w], 1 config, 2 book [w], 3 book_usdc [w], 4 operator_usdc [w], 5 usdc_mint, 6 token_program, 7 ata_program, 8 system. Creates the book and its vault on the first call; operator must be `config.operator`.

**PerpOpen (21):** 0 owner [s,w], 1 config, 2 book [w], 3 position [w], 4 book_usdc [w], 5 owner_usdc [w], 6 usdc_mint, 7 token_program, 8 system, 9 instructions_sysvar. Quote kind 0, `wallet == owner`. `margin >= funding_due_up(mark, intrinsic(spot, strike, cap), size, 3600 s)` (rounded up), else 6028.

**PerpFunding (22):** 0 operator [s], 1 config, 2 book [w], 3 position [w], 4 instructions_sysvar. Quote kind 1, `position` and `mint` must match. Operator-only. When the charge rounds down to 0 USDC units while the option still has time value, the instruction succeeds without changing state, so `last_funding_ts` stays and the fraction keeps accruing; when the mark does not exceed intrinsic there is nothing to carry and the clock moves.

**PerpSettle (23):** 0 owner [s,w], 1 config, 2 book [w], 3 position [w], 4 book_usdc [w], 5 owner_usdc [w], 6 usdc_mint, 7 token_program, 8 instructions_sysvar. Quote kind 2, `wallet == owner`, `position` match. Charges funding since `last_funding_ts` from the signed `mark_per_token`, rounded up to the next USDC unit (capped at the remaining margin) before returning the margin; a mark of 0 charges nothing.

**PerpLiquidate (24):** 0 caller [s], 1 config, 2 book [w], 3 position [w]. Permissionless; only when `margin == 0`.

### Events
| tag | event | fields after the tag |
|---|---|---|
| 16 | PerpSeed | operator, amount u64, ts i64 |
| 17 | PerpOpen | position, owner, mint, strike u64, cap u64, size u64, margin u64, reserved u64, ts i64 |
| 18 | PerpFunding | position, pay u64, margin_left u64, ts i64 |
| 19 | PerpSettle | position, owner, payout u64, margin_returned u64, ts i64 |
| 20 | PerpLiquidate | position, caller, ts i64 |
