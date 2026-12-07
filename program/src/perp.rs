//! Perpetual (everlasting) options: a capped call that never expires. The holder
//! pays funding (the option's time value) each period instead of a premium with an
//! expiry; see Paradigm's Everlasting Options (2021), funding = `mark − payoff`.
//!
//! Self-contained: the perp book is the counterparty, seeded by the operator and
//! kept apart from the senior/junior epoch pool, so a perpetual position never
//! blocks a weekly roll. Cash-settled and capped, so the book's liability is
//! bounded by `cap × size` reserved up front — solvent for any spot.
//!
//! No per-position vaults: margin and reserved collateral are numbers; the USDC
//! all lives in the book vault. Prices (mark and spot) are ed25519-signed by
//! `config.quoter`, the same price bot as the options desk.

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};
use pinocchio::seeds;
use pinocchio::sysvars::instructions::Instructions;

use crate::events::{self, EV_PERP_FUNDING, EV_PERP_LIQUIDATE, EV_PERP_OPEN, EV_PERP_SEED, EV_PERP_SETTLE};
use crate::state::*;
use crate::util::*;
use crate::{ID, args_len, now};

/// One day. Funding of one whole period equals the option's time value.
pub const FUNDING_PERIOD_S: u64 = 86_400;

/// A new position must post at least this many seconds of funding at the signed open mark.
pub const MIN_MARGIN_S: i64 = 3_600;

pub const PERP_QUOTE_LEN: usize = 194;
pub const PQ_VERSION: u8 = 1;
pub const PK_OPEN: u8 = 0;
pub const PK_FUNDING: u8 = 1;
pub const PK_SETTLE: u8 = 2;

/// A quoter-signed perp message. `mark_per_token` and `spot_per_token` are USDC
/// (6 dp) per 1.0 token; which ones matter depends on `kind`.
pub struct PerpQuote {
    pub version: u8,
    pub program: Pubkey,
    pub mint: Pubkey,
    pub kind: u8,
    pub strike_per_token: u64,
    pub cap_per_token: u64,
    pub size_raw: u64,
    pub mark_per_token: u64,
    pub spot_per_token: u64,
    pub wallet: Pubkey,
    pub valid_until: i64,
    pub quote_id: [u8; 16],
    pub position: Pubkey,
}

impl PerpQuote {
    fn parse(m: &[u8]) -> Result<Self, ProgramError> {
        if m.len() != PERP_QUOTE_LEN {
            return Err(err(errors::BAD_QUOTE));
        }
        let mut r = Rd::new(m);
        Ok(Self {
            version: r.u8(),
            program: r.key(),
            mint: r.key(),
            kind: r.u8(),
            strike_per_token: r.u64(),
            cap_per_token: r.u64(),
            size_raw: r.u64(),
            mark_per_token: r.u64(),
            spot_per_token: r.u64(),
            wallet: r.key(),
            valid_until: r.i64(),
            quote_id: r.arr(),
            position: r.key(),
        })
    }
}

/// Reads the perp quote from the Ed25519 instruction right before the current one
/// (same scheme as the options desk, only a different message length).
fn load_perp_quote(ix_sysvar: &AccountInfo, quoter: &Pubkey) -> Result<PerpQuote, ProgramError> {
    let ixs = Instructions::try_from(ix_sysvar).map_err(|_| err(errors::BAD_ACCOUNT))?;
    let current = ixs.load_current_index() as usize;
    if current == 0 {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    let prev = ixs.load_instruction_at(current - 1).map_err(|_| err(errors::BAD_QUOTE_SIGNATURE))?;
    if prev.get_program_id() != &ED25519_PROGRAM {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    let d = prev.get_instruction_data();
    if d.len() < 16 || d[0] != 1 {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    let mut r = Rd::at(d, 2);
    let sig_off = r.u16() as usize;
    let sig_ix = r.u16();
    let pk_off = r.u16() as usize;
    let pk_ix = r.u16();
    let msg_off = r.u16() as usize;
    let msg_len = r.u16() as usize;
    let msg_ix = r.u16();
    if sig_ix != u16::MAX || pk_ix != u16::MAX || msg_ix != u16::MAX {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    if msg_len != PERP_QUOTE_LEN || sig_off + 64 > d.len() || pk_off + 32 > d.len() || msg_off + PERP_QUOTE_LEN > d.len() {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    if &d[pk_off..pk_off + 32] != quoter.as_slice() {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    PerpQuote::parse(&d[msg_off..msg_off + PERP_QUOTE_LEN])
}

// ---------------------------------------------------------------- pure math

/// Capped-call intrinsic per 1.0 token: `min(max(0, spot − strike), cap)`, USDC 6dp.
pub fn intrinsic_pt(spot: u64, strike: u64, cap: u64) -> u64 {
    spot.saturating_sub(strike).min(cap)
}

/// USDC owed for `per_token` over `size_raw` (8dp): `per_token × size_raw / 1e8`.
pub fn usdc_of(per_token: u64, size_raw: u64) -> Result<u64, ProgramError> {
    mul_div(per_token, size_raw, TOKEN_UNIT)
}

/// Funding owed over `dt` seconds: `extrinsic_pt × size/1e8 × dt / period`, USDC 6dp.
/// `extrinsic_pt = max(0, mark − intrinsic)` is the option's time value per token.
pub fn funding_due(mark_pt: u64, intrinsic_pt: u64, size_raw: u64, dt: i64, period: u64) -> Result<u64, ProgramError> {
    funding_calc(mark_pt, intrinsic_pt, size_raw, dt, period, false)
}

/// Same as `funding_due`, rounded up to the next USDC unit. Used where the book is owed a final amount (the minimum
/// margin at open, the charge at settle), so a rounding step never favours the holder.
pub fn funding_due_up(mark_pt: u64, intrinsic_pt: u64, size_raw: u64, dt: i64, period: u64) -> Result<u64, ProgramError> {
    funding_calc(mark_pt, intrinsic_pt, size_raw, dt, period, true)
}

fn funding_calc(mark_pt: u64, intrinsic_pt: u64, size_raw: u64, dt: i64, period: u64, up: bool) -> Result<u64, ProgramError> {
    if dt <= 0 || period == 0 {
        return Ok(0);
    }
    let extrinsic = mark_pt.saturating_sub(intrinsic_pt);
    let den = TOKEN_UNIT * period as u128;
    let num = (extrinsic as u128)
        .checked_mul(size_raw as u128)
        .and_then(|v| v.checked_mul(dt as u128))
        .ok_or_else(|| err(errors::MATH_OVERFLOW))?;
    let v = if up { num.div_ceil(den) } else { num / den };
    u64::try_from(v).map_err(|_| err(errors::MATH_OVERFLOW))
}

fn mark_above_intrinsic(mark_pt: u64, intrinsic_pt: u64) -> bool {
    mark_pt > intrinsic_pt
}

/// Seconds of funding that `due` whole USDC units cover at this rate: `due × TOKEN_UNIT × period / (extrinsic × size)`,
/// rounded down, so `last_funding_ts` only advances by time that has been paid for and the sub-unit remainder is not lost.
fn funding_covered_secs(mark_pt: u64, intrinsic_pt: u64, size_raw: u64, due: u64, period: u64) -> Result<i64, ProgramError> {
    let rate = (mark_pt.saturating_sub(intrinsic_pt) as u128) * (size_raw as u128);
    if rate == 0 {
        return Ok(0);
    }
    let secs = (due as u128)
        .checked_mul(TOKEN_UNIT * period as u128)
        .ok_or_else(|| err(errors::MATH_OVERFLOW))?
        / rate;
    Ok(i64::try_from(secs).unwrap_or(i64::MAX))
}

// ---------------------------------------------------------------- seed

/// The operator seeds the perp book with USDC. Creates the book and its vault on
/// the first call. The seed is the book's own backing capital (free USDC).
pub fn seed(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [operator, config, book, book_usdc, operator_usdc, usdc_mint, tok, ata, sys, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 8)?;
    let amount = u64::from_le_bytes(args.try_into().unwrap());
    require(operator.is_signer(), errors::UNAUTHORIZED)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    check_key(ata, &ATA_PROGRAM)?;
    check_key(sys, &SYSTEM_PROGRAM)?;
    let cfg = Config::load(config)?;
    require(operator.key() == &cfg.operator, errors::UNAUTHORIZED)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;

    let (book_key, book_bump) = find_program_address(&[PERP_BOOK_SEED], &ID);
    check_key(book, &book_key)?;

    if book.data_is_empty() {
        let bb = [book_bump];
        let bs = seeds!(PERP_BOOK_SEED, &bb);
        create_pda(operator, book, PerpBook::LEN, &ID, Signer::from(&bs))?;
        create_ata(operator, book_usdc, book, usdc_mint, sys, tok, ata)?;
        PerpBook {
            bump: book_bump,
            open_count: 0,
            total_count: 0,
            collateral_reserved: 0,
            margin_held: 0,
            usdc_vault: *book_usdc.key(),
        }
        .store(book)?;
    }
    let bk = PerpBook::load(book)?;
    check_key(book_usdc, &bk.usdc_vault)?;
    transfer_checked(tok, operator_usdc, usdc_mint, book_usdc, operator, amount, USDC_DECIMALS, &[])?;

    let ts = now()?;
    events::log(|w| {
        w.u8(EV_PERP_SEED);
        w.put(operator.key());
        w.u64(amount);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- open

/// The holder opens a perpetual capped call. The quoter signs the terms (strike,
/// cap, size); the holder posts `margin` USDC to pay funding from. The book sets
/// aside `cap × size` of its free USDC to cover the capped payout.
pub fn open(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [owner, config, book, position, book_usdc, owner_usdc, usdc_mint, tok, sys, ixs, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 8)?;
    let margin = u64::from_le_bytes(args.try_into().unwrap());
    require(owner.is_signer(), errors::UNAUTHORIZED)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    check_key(sys, &SYSTEM_PROGRAM)?;
    let cfg = Config::load(config)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    let q = load_perp_quote(ixs, &cfg.quoter)?;
    require(q.version == PQ_VERSION && q.program == ID && q.kind == PK_OPEN, errors::BAD_QUOTE)?;
    require(&q.wallet == owner.key(), errors::WRONG_WALLET)?;
    let ts = now()?;
    require(ts <= q.valid_until, errors::QUOTE_EXPIRED)?;
    require(!cfg.desk_paused, errors::DESK_PAUSED)?;
    require(q.strike_per_token > 0 && q.cap_per_token > 0 && q.size_raw > 0 && margin > 0, errors::BAD_QUOTE)?;

    let mut bk = PerpBook::load(book)?;
    check_key(book_usdc, &bk.usdc_vault)?;
    let open_intrinsic = intrinsic_pt(q.spot_per_token, q.strike_per_token, q.cap_per_token);
    let min_margin = funding_due_up(q.mark_per_token, open_intrinsic, q.size_raw, MIN_MARGIN_S, FUNDING_PERIOD_S)?;
    require(margin >= min_margin, errors::INSUFFICIENT_MARGIN)?;
    let reserved = usdc_of(q.cap_per_token, q.size_raw)?;
    let vault_amount = token_amount(book_usdc, &TOKEN_PROGRAM)?;
    require(bk.free_usdc(vault_amount) >= reserved, errors::INSUFFICIENT_FUNDS)?;

    let (pos_key, pos_bump) = find_program_address(&[PERP_POS_SEED, &q.quote_id], &ID);
    check_key(position, &pos_key)?;
    let b = [pos_bump];
    let s = seeds!(PERP_POS_SEED, &q.quote_id, &b);
    create_pda(owner, position, PerpPosition::LEN, &ID, Signer::from(&s))?;

    // Margin moves into the book vault; reserved is earmarked from the book's free USDC.
    transfer_checked(tok, owner_usdc, usdc_mint, book_usdc, owner, margin, USDC_DECIMALS, &[])?;

    PerpPosition {
        bump: pos_bump,
        state: PS_OPEN,
        quote_id: q.quote_id,
        owner: *owner.key(),
        mint: q.mint,
        strike_per_token: q.strike_per_token,
        cap_per_token: q.cap_per_token,
        size_raw: q.size_raw,
        margin,
        reserved,
        funding_paid: 0,
        last_funding_ts: ts,
        opened_ts: ts,
        closed_ts: 0,
    }
    .store(position)?;

    bk.collateral_reserved = add(bk.collateral_reserved, reserved)?;
    bk.margin_held = add(bk.margin_held, margin)?;
    bk.open_count += 1;
    bk.total_count += 1;
    bk.store(book)?;

    events::log(|w| {
        w.u8(EV_PERP_OPEN);
        w.put(position.key());
        w.put(owner.key());
        w.put(&q.mint);
        w.u64(q.strike_per_token);
        w.u64(q.cap_per_token);
        w.u64(q.size_raw);
        w.u64(margin);
        w.u64(reserved);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- funding

/// The keeper charges one funding step on a position: the holder pays the book the
/// option's time value for the time elapsed. No transfer — the margin USDC is
/// already in the book vault, so funding moves it from the margin bucket to income.
pub fn funding(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [operator, config, book, position, ixs, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(operator.is_signer(), errors::UNAUTHORIZED)?;
    let cfg = Config::load(config)?;
    require(operator.key() == &cfg.operator, errors::UNAUTHORIZED)?;
    let mut pos = PerpPosition::load(position)?;
    require(pos.state == PS_OPEN, errors::BAD_STATE)?;
    let q = load_perp_quote(ixs, &cfg.quoter)?;
    require(q.version == PQ_VERSION && q.program == ID && q.kind == PK_FUNDING, errors::BAD_QUOTE)?;
    require(&q.position == position.key() && q.mint == pos.mint, errors::BAD_QUOTE)?;
    let ts = now()?;
    require(ts <= q.valid_until, errors::QUOTE_EXPIRED)?;

    let mut bk = PerpBook::load(book)?;
    let dt = ts.saturating_sub(pos.last_funding_ts);
    let intrinsic = intrinsic_pt(q.spot_per_token, pos.strike_per_token, pos.cap_per_token);
    let due = funding_due(q.mark_per_token, intrinsic, pos.size_raw, dt, FUNDING_PERIOD_S)?;
    if due == 0 && dt > 0 && mark_above_intrinsic(q.mark_per_token, intrinsic) {
        return Ok(());
    }
    let pay = due.min(pos.margin);
    let carries = mark_above_intrinsic(q.mark_per_token, intrinsic) && pay == due;
    let covered = if carries { funding_covered_secs(q.mark_per_token, intrinsic, pos.size_raw, due, FUNDING_PERIOD_S)? } else { dt };
    pos.margin -= pay;
    pos.funding_paid = add(pos.funding_paid, pay)?;
    pos.last_funding_ts = pos.last_funding_ts.saturating_add(covered.min(dt).max(0));
    pos.store(position)?;
    bk.margin_held = bk.margin_held.saturating_sub(pay);
    bk.store(book)?;

    events::log(|w| {
        w.u8(EV_PERP_FUNDING);
        w.put(position.key());
        w.u64(pay);
        w.u64(pos.margin);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- settle

/// The holder closes the position at any time and is paid the capped intrinsic
/// plus whatever margin is left. The unused part of the reserve returns to the book.
pub fn settle(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [owner, config, book, position, book_usdc, owner_usdc, usdc_mint, tok, ixs, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(owner.is_signer(), errors::UNAUTHORIZED)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    let cfg = Config::load(config)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    let mut pos = PerpPosition::load(position)?;
    require(pos.state == PS_OPEN, errors::BAD_STATE)?;
    require(owner.key() == &pos.owner, errors::UNAUTHORIZED)?;
    let q = load_perp_quote(ixs, &cfg.quoter)?;
    require(q.version == PQ_VERSION && q.program == ID && q.kind == PK_SETTLE, errors::BAD_QUOTE)?;
    require(&q.position == position.key() && &q.wallet == owner.key() && q.mint == pos.mint, errors::BAD_QUOTE)?;
    let ts = now()?;
    require(ts <= q.valid_until, errors::QUOTE_EXPIRED)?;

    let mut bk = PerpBook::load(book)?;
    check_key(book_usdc, &bk.usdc_vault)?;
    let intrinsic = intrinsic_pt(q.spot_per_token, pos.strike_per_token, pos.cap_per_token);
    let payout = usdc_of(intrinsic, pos.size_raw)?.min(pos.reserved);
    let dt = ts.saturating_sub(pos.last_funding_ts);
    let owed = funding_due_up(q.mark_per_token, intrinsic, pos.size_raw, dt, FUNDING_PERIOD_S)?;
    let pay = owed.min(pos.margin);
    let margin_held = pos.margin;
    let left = pos.margin - pay;
    let to_owner = add(payout, left)?;

    let bb = [bk.bump];
    let bs = seeds!(PERP_BOOK_SEED, &bb);
    let book_signer = [Signer::from(&bs)];
    transfer_checked(tok, book_usdc, usdc_mint, owner_usdc, book, to_owner, USDC_DECIMALS, &book_signer)?;

    bk.collateral_reserved = bk.collateral_reserved.saturating_sub(pos.reserved);
    bk.margin_held = bk.margin_held.saturating_sub(margin_held);
    bk.open_count = bk.open_count.saturating_sub(1);
    bk.store(book)?;

    pos.state = PS_CLOSED;
    pos.closed_ts = ts;
    pos.funding_paid = add(pos.funding_paid, pay)?;
    pos.margin = 0;
    pos.store(position)?;

    events::log(|w| {
        w.u8(EV_PERP_SETTLE);
        w.put(position.key());
        w.put(owner.key());
        w.u64(payout);
        w.u64(left);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- liquidate

/// Anyone may close a position whose margin ran out. The holder forfeits the
/// option; the book keeps the margin it already collected and reclaims the reserve.
/// (The holder's defence is to settle for intrinsic before margin hits zero.)
pub fn liquidate(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [caller, config, book, position, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(caller.is_signer(), errors::UNAUTHORIZED)?;
    let _ = Config::load(config)?;
    let mut pos = PerpPosition::load(position)?;
    require(pos.state == PS_OPEN, errors::BAD_STATE)?;
    require(pos.margin == 0, errors::BAD_STATE)?;

    let mut bk = PerpBook::load(book)?;
    bk.collateral_reserved = bk.collateral_reserved.saturating_sub(pos.reserved);
    bk.open_count = bk.open_count.saturating_sub(1);
    bk.store(book)?;

    let ts = now()?;
    pos.state = PS_LIQUIDATED;
    pos.closed_ts = ts;
    pos.store(position)?;

    events::log(|w| {
        w.u8(EV_PERP_LIQUIDATE);
        w.put(position.key());
        w.put(caller.key());
        w.i64(ts);
    });
    Ok(())
}
