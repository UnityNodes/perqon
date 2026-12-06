//! The options pool: senior deposits and withdrawals, the junior (first-loss)
//! tranche, the weekly roll, inventory rebalance and fee sweeps.
//!
//! Deposits and withdrawals never touch the epoch in progress: they wait in
//! `pending_*` and convert at the roll, when no option is open, at the share
//! price written into that epoch's record. Members convert lazily on their
//! next instruction.

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::seeds;

use crate::events::{self, EV_CLAIM, EV_DEPOSIT, EV_FEE_SWEEP, EV_JUNIOR, EV_REBALANCE, EV_ROLL, EV_WITHDRAW_REQUEST};
use crate::state::*;
use crate::token22::mint_info;
use crate::util::*;
use crate::{ID, args_len, now};

/// Converts a member's pending deposit / withdrawal from a finished epoch.
fn sync_member(m: &mut Member, epoch_record: &AccountInfo, pool: &Pool) -> Result<(), ProgramError> {
    if (m.pending_deposit == 0 && m.pending_withdraw_shares == 0) || m.pending_epoch >= pool.epoch {
        return Ok(());
    }
    let ep = EpochRecord::load(epoch_record)?;
    require(ep.epoch == m.pending_epoch, errors::BAD_ACCOUNT)?;
    let price = ep.share_price_e12.max(1);
    if m.pending_deposit > 0 {
        let minted = mul_div(m.pending_deposit, PRICE_ONE as u64, price as u128)?;
        m.shares = add(m.shares, minted)?;
        m.pending_deposit = 0;
    }
    if m.pending_withdraw_shares > 0 {
        // Pay each member a pro-rata slice of the USDC the epoch actually set
        // aside for withdrawals (`withdraw_usdc`, already capped at senior NAV in
        // `roll`), not the raw share price. In a near-total wipeout the share-price
        // floor (`.max(1_000_000)`) over-prices shares; converting each member at
        // that raw price with no cap could make the members' claims sum to more
        // than the pool reserved, letting the first claimers take from other
        // buckets. Pro-rata keeps Σ(members) <= withdraw_usdc by floor-subadditivity.
        let usdc = if ep.withdraw_shares > 0 {
            mul_div(m.pending_withdraw_shares, ep.withdraw_usdc, ep.withdraw_shares as u128)?
        } else {
            0
        };
        m.claimable = add(m.claimable, usdc)?;
        m.pending_withdraw_shares = 0;
    }
    Ok(())
}

fn load_member(owner: &AccountInfo, member: &AccountInfo) -> Result<Member, ProgramError> {
    let m = Member::load(member)?;
    require(&m.owner == owner.key(), errors::UNAUTHORIZED)?;
    Ok(m)
}

pub fn deposit(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [owner, config, pool, member, epoch_record, owner_usdc, pool_usdc, usdc_mint, tok, sys, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 8)?;
    let amount = Rd::new(args).u64();
    require(owner.is_signer(), errors::UNAUTHORIZED)?;
    require(amount > 0, errors::SIZE_OUT_OF_RANGE)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    check_key(sys, &SYSTEM_PROGRAM)?;
    let cfg = Config::load(config)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    let mut pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;

    let mut m = if member.is_owned_by(&ID) {
        load_member(owner, member)?
    } else {
        let (key, bump) = find_program_address(&[MEMBER_SEED, owner.key()], &ID);
        check_key(member, &key)?;
        let b = [bump];
        let s = seeds!(MEMBER_SEED, owner.key(), &b);
        create_pda(owner, member, Member::LEN, &ID, Signer::from(&s))?;
        Member {
            bump,
            pending_epoch: pl.epoch,
            owner: *owner.key(),
            shares: 0,
            pending_deposit: 0,
            pending_withdraw_shares: 0,
            claimable: 0,
            deposited_total: 0,
            withdrawn_total: 0,
        }
    };
    sync_member(&mut m, epoch_record, &pl)?;

    // Tranche caps: per wallet, in total, and senior <= ratio x junior.
    let member_value = mul_div(m.shares, pl.share_price_e12, PRICE_ONE)?;
    let wallet_total = add(add(member_value, m.pending_deposit)?, amount)?;
    require(wallet_total <= cfg.senior_cap_wallet, errors::TRANCHE_LIMIT)?;
    let senior_total = add(add(pl.senior_nav, pl.pending_usdc)?, amount)?;
    require(senior_total <= cfg.senior_cap_total, errors::TRANCHE_LIMIT)?;
    let junior = add(pl.junior_nav, pl.junior_pending)?;
    require(
        (senior_total as u128) <= (junior as u128) * (cfg.senior_ratio as u128),
        errors::TRANCHE_LIMIT,
    )?;

    transfer_checked(tok, owner_usdc, usdc_mint, pool_usdc, owner, amount, USDC_DECIMALS, &[])?;
    m.pending_deposit = add(m.pending_deposit, amount)?;
    m.pending_epoch = pl.epoch;
    m.deposited_total = add(m.deposited_total, amount)?;
    pl.pending_usdc = add(pl.pending_usdc, amount)?;
    m.store(member)?;
    pl.store(pool)?;
    let ts = now()?;
    events::log(|w| {
        w.u8(EV_DEPOSIT);
        w.put(owner.key());
        w.u64(amount);
        w.u32(pl.epoch);
        w.i64(ts);
    });
    Ok(())
}

pub fn request_withdraw(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [owner, config, pool, member, epoch_record, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 8)?;
    let shares = Rd::new(args).u64();
    require(owner.is_signer(), errors::UNAUTHORIZED)?;
    let _ = Config::load(config)?;
    let mut pl = Pool::load(pool)?;
    let mut m = load_member(owner, member)?;
    sync_member(&mut m, epoch_record, &pl)?;
    require(shares > 0 && shares <= m.shares, errors::INSUFFICIENT_SHARES)?;
    m.shares -= shares;
    m.pending_withdraw_shares = add(m.pending_withdraw_shares, shares)?;
    m.pending_epoch = pl.epoch;
    pl.withdraw_shares_pending = add(pl.withdraw_shares_pending, shares)?;
    m.store(member)?;
    pl.store(pool)?;
    let ts = now()?;
    events::log(|w| {
        w.u8(EV_WITHDRAW_REQUEST);
        w.put(owner.key());
        w.u64(shares);
        w.u32(pl.epoch);
        w.i64(ts);
    });
    Ok(())
}

pub fn claim(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [owner, config, pool, member, epoch_record, owner_usdc, pool_usdc, usdc_mint, tok, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(owner.is_signer(), errors::UNAUTHORIZED)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    let cfg = Config::load(config)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    let mut pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    let mut m = load_member(owner, member)?;
    sync_member(&mut m, epoch_record, &pl)?;
    let amount = m.claimable;
    require(amount > 0, errors::NOTHING_TO_CLAIM)?;
    token_account_of(owner_usdc, &TOKEN_PROGRAM, &cfg.usdc_mint, owner.key())?;
    let pb = [pl.bump];
    let ps = seeds!(POOL_SEED, &pb);
    transfer_checked(tok, pool_usdc, usdc_mint, owner_usdc, pool, amount, USDC_DECIMALS, &[Signer::from(&ps)])?;
    m.claimable = 0;
    m.withdrawn_total = add(m.withdrawn_total, amount)?;
    pl.claimable_usdc = pl.claimable_usdc.saturating_sub(amount);
    m.store(member)?;
    pl.store(pool)?;
    let ts = now()?;
    events::log(|w| {
        w.u8(EV_CLAIM);
        w.put(owner.key());
        w.u64(amount);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- junior tranche

fn junior_event(kind: u8, amount: u64) -> Result<(), ProgramError> {
    let ts = now()?;
    events::log(|w| {
        w.u8(EV_JUNIOR);
        w.u8(kind);
        w.u64(amount);
        w.i64(ts);
    });
    Ok(())
}

fn admin_pool(
    admin: &AccountInfo,
    config: &AccountInfo,
    pool: &AccountInfo,
) -> Result<(Config, Pool), ProgramError> {
    let cfg = Config::load(config)?;
    require(admin.is_signer() && admin.key() == &cfg.admin, errors::UNAUTHORIZED)?;
    Ok((cfg, Pool::load(pool)?))
}

/// Team capital that takes losses first. Joins the pool at the next roll.
pub fn junior_deposit(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [admin, config, pool, admin_usdc, pool_usdc, usdc_mint, tok, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 8)?;
    let amount = Rd::new(args).u64();
    require(amount > 0, errors::SIZE_OUT_OF_RANGE)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    let (cfg, mut pl) = admin_pool(admin, config, pool)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    transfer_checked(tok, admin_usdc, usdc_mint, pool_usdc, admin, amount, USDC_DECIMALS, &[])?;
    pl.junior_pending = add(pl.junior_pending, amount)?;
    pl.store(pool)?;
    junior_event(0, amount)
}

/// Asks to take junior capital out at the next roll; the roll pays out only
/// as much as keeps senior <= ratio x junior.
pub fn junior_withdraw_request(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [admin, config, pool, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 8)?;
    let amount = Rd::new(args).u64();
    let (_, mut pl) = admin_pool(admin, config, pool)?;
    pl.junior_withdraw_pending = amount;
    pl.store(pool)?;
    junior_event(1, amount)
}

/// Pays the junior tranche's own claimable USDC to the admin. This is the only
/// admin path that moves USDC out, and it cannot touch senior money.
pub fn junior_claim(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [admin, config, pool, admin_usdc, pool_usdc, usdc_mint, tok, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    check_key(tok, &TOKEN_PROGRAM)?;
    let (cfg, mut pl) = admin_pool(admin, config, pool)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    let amount = pl.junior_claimable;
    require(amount > 0, errors::NOTHING_TO_CLAIM)?;
    token_account_of(admin_usdc, &TOKEN_PROGRAM, &cfg.usdc_mint, admin.key())?;
    let pb = [pl.bump];
    let ps = seeds!(POOL_SEED, &pb);
    transfer_checked(tok, pool_usdc, usdc_mint, admin_usdc, pool, amount, USDC_DECIMALS, &[Signer::from(&ps)])?;
    pl.junior_claimable = 0;
    pl.store(pool)?;
    junior_event(2, amount)
}

// ---------------------------------------------------------------- roll

pub fn roll(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    if accounts.len() < 6 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let (head, markets) = accounts.split_at(6);
    let [operator, config, pool, epoch_record, pool_usdc, sys] = head else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(args.len() >= 41, errors::BAD_PRICES)?;
    let mut r = Rd::new(args);
    let next_end = r.i64();
    let prices_hash: [u8; 32] = r.arr();
    let n = r.u8() as usize;
    require(args.len() == 41 + 8 * n, errors::BAD_PRICES)?;

    let cfg = Config::load(config)?;
    require(operator.is_signer() && operator.key() == &cfg.operator, errors::UNAUTHORIZED)?;
    check_key(sys, &SYSTEM_PROGRAM)?;
    let mut pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    let ts = now()?;
    require(ts >= pl.epoch_end_ts, errors::ROLL_TOO_EARLY)?;
    require(pl.open_positions == 0, errors::ROLL_NOT_READY)?;
    require(n == cfg.market_count as usize && markets.len() == 2 * n, errors::BAD_PRICES)?;
    require(next_end > ts + 3_600 && next_end <= ts + 14 * 86_400, errors::BAD_PRICES)?;

    // Inventory at the operator's prices (Jupiter snapshot; hash recorded).
    let mut inventory: u128 = 0;
    for i in 0..n {
        let price = r.u64();
        let market = &markets[2 * i];
        let vault = &markets[2 * i + 1];
        let mut mk = Market::load(market)?;
        require(mk.index as usize == i, errors::BAD_PRICES)?;
        check_key(vault, &mk.pool_vault)?;
        let amount = token_amount(vault, &TOKEN_2022_PROGRAM)?;
        if amount > 0 {
            require(price > 0, errors::BAD_PRICES)?;
        }
        inventory += (amount as u128) * (price as u128) / TOKEN_UNIT;
        mk.last_roll_price = price;
        mk.store(market)?;
    }
    let vault_usdc = token_amount(pool_usdc, &TOKEN_PROGRAM)? as u128;
    let reserved = (pl.pending_usdc as u128)
        + (pl.claimable_usdc as u128)
        + (pl.junior_pending as u128)
        + (pl.junior_claimable as u128);
    require(vault_usdc >= reserved, errors::MATH_OVERFLOW)?;
    let nav_end_u = vault_usdc - reserved + inventory;
    let nav_end = u64::try_from(nav_end_u).map_err(|_| err(errors::MATH_OVERFLOW))?;

    // Split the epoch's result between the tranches.
    let (j0, s0) = (pl.junior_nav, pl.senior_nav);
    let start = (j0 as u128) + (s0 as u128);
    let result = nav_end_u as i128 - start as i128;
    let (mut j, mut s) = (j0 as u128, s0 as u128);
    if result >= 0 {
        let gain = result as u128;
        if start == 0 {
            j += gain;
        } else {
            let dj = gain * j / start;
            j += dj;
            s += gain - dj;
        }
    } else {
        let loss = (-result) as u128;
        let lj = loss.min(j);
        j -= lj;
        s -= (loss - lj).min(s);
    }

    // Senior share price for this epoch's conversions.
    let price: u128 = if pl.senior_shares > 0 {
        (s * PRICE_ONE / pl.senior_shares as u128).max(1_000_000)
    } else {
        PRICE_ONE
    };
    let w_shares = pl.withdraw_shares_pending as u128;
    let w_usdc = (w_shares * price / PRICE_ONE).min(s);
    s -= w_usdc;
    let shares_after_w = (pl.senior_shares as u128).saturating_sub(w_shares);
    let dep = pl.pending_usdc as u128;
    let minted = dep * PRICE_ONE / price;
    s += dep;
    let shares = shares_after_w + minted;

    // Junior: deposits join, then withdrawals while senior <= ratio x junior.
    j += pl.junior_pending as u128;
    let ratio = cfg.senior_ratio.max(1) as u128;
    let junior_floor = s.div_ceil(ratio);
    let jw = (pl.junior_withdraw_pending as u128).min(j.saturating_sub(junior_floor));
    j -= jw;
    // Claims are paid in USDC, but NAV counts xStock inventory at the operator's price. While the pool holds tokens a
    // roll could promise more USDC than the vault has, and the first to claim would take what backs the rest. So the
    // roll waits until the operator has sold the inventory (`rebalance`) or users have bought it from the pool.
    require(
        vault_usdc >= pl.claimable_usdc as u128 + w_usdc + pl.junior_claimable as u128 + jw,
        errors::INSUFFICIENT_FUNDS,
    )?;

    let to_u64 = |v: u128| u64::try_from(v).map_err(|_| err(errors::MATH_OVERFLOW));
    let (epoch_key, epoch_bump) = find_program_address(&[EPOCH_SEED, &pl.epoch.to_le_bytes()], &ID);
    check_key(epoch_record, &epoch_key)?;
    let eb = [epoch_bump];
    let el = pl.epoch.to_le_bytes();
    let es = seeds!(EPOCH_SEED, &el, &eb);
    create_pda(operator, epoch_record, EpochRecord::LEN, &ID, Signer::from(&es))?;
    let rec = EpochRecord {
        bump: epoch_bump,
        epoch: pl.epoch,
        start_ts: pl.epoch_start_ts,
        end_ts: pl.epoch_end_ts,
        rolled_ts: ts,
        nav_start: pl.nav_start,
        nav_end,
        junior_start: j0,
        senior_start: s0,
        junior_end: to_u64(j + jw - pl.junior_pending as u128)?,
        senior_end: to_u64(s + w_usdc - dep)?,
        result: result as i64,
        share_price_e12: to_u64(price)?,
        deposits_converted: pl.pending_usdc,
        shares_minted: to_u64(minted)?,
        withdraw_shares: pl.withdraw_shares_pending,
        withdraw_usdc: to_u64(w_usdc)?,
        premium_in: pl.premium_in_epoch,
        premium_paid: pl.premium_paid_epoch,
        fees_in: pl.fees_in_epoch,
        prices_hash,
    };
    rec.store(epoch_record)?;

    let finished = pl.epoch;
    pl.claimable_usdc = to_u64(pl.claimable_usdc as u128 + w_usdc)?;
    pl.junior_claimable = to_u64(pl.junior_claimable as u128 + jw)?;
    pl.withdraw_shares_pending = 0;
    pl.pending_usdc = 0;
    pl.junior_pending = 0;
    pl.junior_withdraw_pending = 0;
    pl.senior_shares = to_u64(shares)?;
    pl.senior_nav = to_u64(s)?;
    pl.junior_nav = to_u64(j)?;
    pl.nav_start = to_u64(s + j)?;
    pl.share_price_e12 = to_u64(price)?;
    pl.epoch = pl.epoch.checked_add(1).ok_or(err(errors::MATH_OVERFLOW))?;
    pl.epoch_start_ts = ts;
    pl.epoch_end_ts = next_end;
    pl.locked_usdc = 0;
    pl.premium_paid_epoch = 0;
    pl.premium_in_epoch = 0;
    pl.fees_in_epoch = 0;
    pl.store(pool)?;

    events::log(|w| {
        w.u8(EV_ROLL);
        w.u32(finished);
        w.u64(rec.nav_start);
        w.u64(nav_end);
        w.i64(rec.result);
        w.u64(rec.junior_end);
        w.u64(rec.senior_end);
        w.u64(rec.share_price_e12);
        w.i64(next_end);
        w.put(&prices_hash);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- rebalance, fees

/// Fallback for a Jupiter CPI swap: the operator trades inventory with the pool
/// at the rate of its own Jupiter trade (`ref_sig`), capped per call.
pub fn rebalance(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [
        operator,
        config,
        market,
        mint,
        usdc_mint,
        pool,
        pool_usdc,
        pool_tok,
        operator_usdc,
        operator_tok,
        t22,
        tok,
        ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 1 + 8 + 8 + 64)?;
    let mut r = Rd::new(args);
    let side = r.u8();
    let token_amount_in = r.u64();
    let usdc_amount = r.u64();
    let ref_sig: [u8; 64] = r.arr();
    check_key(t22, &TOKEN_2022_PROGRAM)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    let cfg = Config::load(config)?;
    require(operator.is_signer() && operator.key() == &cfg.operator, errors::UNAUTHORIZED)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    require(side <= 1 && token_amount_in > 0 && usdc_amount > 0, errors::SIZE_OUT_OF_RANGE)?;
    require(usdc_amount <= cfg.rebalance_cap, errors::CAP_REACHED)?;
    let mk = Market::load(market)?;
    check_key(mint, &mk.mint)?;
    let pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    check_key(pool_tok, &mk.pool_vault)?;
    let ts = now()?;
    let mi = mint_info(mint, ts)?;
    require(!mi.paused, errors::MINT_PAUSED)?;
    let pb = [pl.bump];
    let ps = seeds!(POOL_SEED, &pb);
    let pool_signer = [Signer::from(&ps)];
    if side == 0 {
        // Pool buys tokens from the operator.
        let free = pl.free_usdc(token_amount(pool_usdc, &TOKEN_PROGRAM)?);
        require(free >= usdc_amount, errors::INSUFFICIENT_FUNDS)?;
        token_account_of(operator_usdc, &TOKEN_PROGRAM, &cfg.usdc_mint, operator.key())?;
        transfer_checked(t22, operator_tok, mint, pool_tok, operator, token_amount_in, mi.decimals, &[])?;
        transfer_checked(tok, pool_usdc, usdc_mint, operator_usdc, pool, usdc_amount, USDC_DECIMALS, &pool_signer)?;
    } else {
        // Pool sells tokens to the operator.
        require(token_amount(pool_tok, &TOKEN_2022_PROGRAM)? >= token_amount_in, errors::NO_INVENTORY)?;
        token_account_of(operator_tok, &TOKEN_2022_PROGRAM, &mk.mint, operator.key())?;
        transfer_checked(tok, operator_usdc, usdc_mint, pool_usdc, operator, usdc_amount, USDC_DECIMALS, &[])?;
        transfer_checked(t22, pool_tok, mint, operator_tok, pool, token_amount_in, mi.decimals, &pool_signer)?;
    }
    events::log(|w| {
        w.u8(EV_REBALANCE);
        w.put(mint.key());
        w.u8(side);
        w.u64(token_amount_in);
        w.u64(usdc_amount);
        w.put(&ref_sig);
        w.i64(ts);
    });
    Ok(())
}

/// Anyone can add USDC income to the pool (Vita's share of builder fees).
pub fn fee_sweep(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [payer, config, pool, payer_usdc, pool_usdc, usdc_mint, tok, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 9)?;
    let mut r = Rd::new(args);
    let amount = r.u64();
    let kind = r.u8();
    require(payer.is_signer(), errors::UNAUTHORIZED)?;
    require(amount > 0, errors::SIZE_OUT_OF_RANGE)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    let cfg = Config::load(config)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    let mut pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    transfer_checked(tok, payer_usdc, usdc_mint, pool_usdc, payer, amount, USDC_DECIMALS, &[])?;
    pl.fees_in_epoch = add(pl.fees_in_epoch, amount)?;
    pl.store(pool)?;
    let ts = now()?;
    events::log(|w| {
        w.u8(EV_FEE_SWEEP);
        w.put(payer.key());
        w.u64(amount);
        w.u8(kind);
        w.i64(ts);
    });
    Ok(())
}
