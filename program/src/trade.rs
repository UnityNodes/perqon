//! Options: fill, close, exercise, issuer-pause notes, settle and collect.

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};
use pinocchio::seeds;

use crate::events::{self, EV_CLOSE, EV_COLLECT, EV_EXERCISE, EV_FILL, EV_PAUSE_NOTED, EV_SETTLE};
use crate::quote::*;
use crate::state::*;
use crate::token22::mint_info;
use crate::util::*;
use crate::{ID, now};

fn check_programs(
    t22: &AccountInfo,
    tok: &AccountInfo,
    ata: Option<&AccountInfo>,
    sys: Option<&AccountInfo>,
) -> Result<(), ProgramError> {
    check_key(t22, &TOKEN_2022_PROGRAM)?;
    check_key(tok, &TOKEN_PROGRAM)?;
    if let Some(a) = ata {
        check_key(a, &ATA_PROGRAM)?;
    }
    if let Some(s) = sys {
        check_key(s, &SYSTEM_PROGRAM)?;
    }
    Ok(())
}

/// Pays `min(recorded, actual)` out of a position vault. Returns (paid, left in vault).
#[allow(clippy::too_many_arguments)]
fn pay_out(
    position_key: &Pubkey,
    token_program: &AccountInfo,
    vault: &AccountInfo,
    mint: &AccountInfo,
    dest: &AccountInfo,
    position: &AccountInfo,
    recorded: u64,
    decimals: u8,
    signer: &[Signer],
) -> Result<(u64, u64), ProgramError> {
    let actual = token_amount(vault, token_program.key())?;
    let paid = recorded.min(actual);
    if actual < recorded {
        events::short_vault(position_key, recorded, actual);
    }
    transfer_checked(token_program, vault, mint, dest, position, paid, decimals, signer)?;
    Ok((paid, actual - paid))
}

/// Closes a position vault when it is empty; the rent goes back to the user.
fn close_if_empty(
    token_program: &AccountInfo,
    vault: &AccountInfo,
    user: &AccountInfo,
    position: &AccountInfo,
    signer: &[Signer],
) -> Result<(), ProgramError> {
    if token_amount(vault, token_program.key())? == 0 {
        close_token_account(token_program, vault, user, position, signer)?;
    }
    Ok(())
}

// ---------------------------------------------------------------- fill

pub fn fill(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [
        user,
        config,
        market,
        mint,
        usdc_mint,
        position,
        pos_tok,
        pos_usdc,
        pool,
        pool_usdc,
        pool_tok,
        user_tok,
        user_usdc,
        t22,
        tok,
        ata,
        sys,
        ixs,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(user.is_signer(), errors::UNAUTHORIZED)?;
    check_programs(t22, tok, Some(ata), Some(sys))?;
    let cfg = Config::load(config)?;
    let q = load_quote(ixs, &cfg.quoter)?;
    require(q.version == QUOTE_VERSION && q.program == ID && q.action <= ACT_USER_BUYS_PUT, errors::BAD_QUOTE)?;
    require(&q.wallet == user.key(), errors::WRONG_WALLET)?;
    let ts = now()?;
    require(ts <= q.valid_until, errors::QUOTE_EXPIRED)?;
    require(!cfg.desk_paused, errors::DESK_PAUSED)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;

    let mut mk = Market::load(market)?;
    check_key(mint, &mk.mint)?;
    require(q.mint == mk.mint, errors::BAD_QUOTE)?;
    require(mk.enabled, errors::MARKET_DISABLED)?;
    require(q.size_raw >= mk.min_size_raw && q.size_raw <= mk.max_size_raw, errors::SIZE_OUT_OF_RANGE)?;

    let mut pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    check_key(pool_tok, &mk.pool_vault)?;
    require(q.epoch == pl.epoch && q.expiry_ts <= pl.epoch_end_ts, errors::WRONG_EPOCH)?;
    require(q.expiry_ts >= ts.saturating_add(cfg.min_tenor_s), errors::TOO_CLOSE_TO_EXPIRY)?;

    let mi = mint_info(mint, ts)?;
    require(!mi.paused, errors::MINT_PAUSED)?;
    require(!mi.hook_set, errors::TRANSFER_HOOK_SET)?;

    let is_call = q.action == ACT_USER_SELLS_CALL || q.action == ACT_USER_BUYS_CALL;
    let pool_is_writer = q.action >= ACT_USER_BUYS_CALL;
    let strike_usdc = mul_div(q.strike_per_token, q.size_raw, TOKEN_UNIT)?;
    require(strike_usdc > 0 && q.premium > 0, errors::BAD_QUOTE)?;
    let fee = if pool_is_writer { 0 } else { bps(q.premium, cfg.fee_bps) };
    let pay = q.premium - fee;

    // Pool limits, all measured against the NAV at the start of the epoch.
    let nav = pl.nav_start;
    require(strike_usdc <= cfg.strike_cap_min.max(bps(nav, cfg.strike_cap_bps)), errors::CAP_REACHED)?;
    let free = pl.free_usdc(token_amount(pool_usdc, &TOKEN_PROGRAM)?);
    if pool_is_writer {
        require(add(pl.locked_usdc, strike_usdc)? <= bps(nav, cfg.locked_bps), errors::CAP_REACHED)?;
        if is_call {
            require(token_amount(pool_tok, &TOKEN_2022_PROGRAM)? >= q.size_raw, errors::NO_INVENTORY)?;
        } else {
            require(free >= strike_usdc, errors::INSUFFICIENT_FUNDS)?;
        }
    } else {
        require(
            add(pl.premium_paid_epoch, pay)? <= bps(nav, cfg.premium_budget_bps),
            errors::POOL_BUDGET_REACHED,
        )?;
        require(free >= pay, errors::INSUFFICIENT_FUNDS)?;
    }

    // The position account is keyed by the quote id: a second fill of the
    // same quote fails here because the account already exists.
    let (pos_key, pos_bump) = find_program_address(&[POSITION_SEED, &q.quote_id], &ID);
    check_key(position, &pos_key)?;
    let b = [pos_bump];
    let s = seeds!(POSITION_SEED, &q.quote_id, &b);
    create_pda(user, position, Position::LEN, &ID, Signer::from(&s))?;
    create_ata(user, pos_tok, position, mint, sys, t22, ata)?;
    create_ata(user, pos_usdc, position, usdc_mint, sys, tok, ata)?;

    let pb = [pl.bump];
    let ps = seeds!(POOL_SEED, &pb);
    let pool_signer = [Signer::from(&ps)];
    let collateral = match q.action {
        ACT_USER_SELLS_CALL => {
            transfer_checked(t22, user_tok, mint, pos_tok, user, q.size_raw, mi.decimals, &[])?;
            create_ata(user, user_usdc, user, usdc_mint, sys, tok, ata)?;
            transfer_checked(tok, pool_usdc, usdc_mint, user_usdc, pool, pay, USDC_DECIMALS, &pool_signer)?;
            q.size_raw
        }
        ACT_USER_SELLS_PUT => {
            transfer_checked(tok, user_usdc, usdc_mint, pos_usdc, user, strike_usdc, USDC_DECIMALS, &[])?;
            transfer_checked(tok, pool_usdc, usdc_mint, user_usdc, pool, pay, USDC_DECIMALS, &pool_signer)?;
            strike_usdc
        }
        ACT_USER_BUYS_CALL => {
            transfer_checked(t22, pool_tok, mint, pos_tok, pool, q.size_raw, mi.decimals, &pool_signer)?;
            transfer_checked(tok, user_usdc, usdc_mint, pool_usdc, user, q.premium, USDC_DECIMALS, &[])?;
            q.size_raw
        }
        _ => {
            transfer_checked(tok, pool_usdc, usdc_mint, pos_usdc, pool, strike_usdc, USDC_DECIMALS, &pool_signer)?;
            transfer_checked(tok, user_usdc, usdc_mint, pool_usdc, user, q.premium, USDC_DECIMALS, &[])?;
            strike_usdc
        }
    };

    Position {
        bump: pos_bump,
        action: q.action,
        is_call,
        pool_is_writer,
        state: ST_OPEN,
        pause_seen: false,
        quote_id: q.quote_id,
        mint: mk.mint,
        user: *user.key(),
        token_vault: *pos_tok.key(),
        usdc_vault: *pos_usdc.key(),
        strike_per_token: q.strike_per_token,
        size_raw: q.size_raw,
        strike_usdc,
        expiry_ts: q.expiry_ts,
        premium: q.premium,
        fee,
        collateral_recorded: collateral,
        epoch: pl.epoch,
        opened_ts: ts,
        exercised_ts: 0,
        pause_ts: 0,
        resume_ts: 0,
        closed_ts: 0,
        mult_bits: mi.mult_bits,
    }
    .store(position)?;

    pl.open_positions += 1;
    pl.total_positions += 1;
    if pool_is_writer {
        pl.locked_usdc = add(pl.locked_usdc, strike_usdc)?;
        pl.premium_in_epoch = add(pl.premium_in_epoch, q.premium)?;
        if is_call {
            mk.written_calls_raw = add(mk.written_calls_raw, q.size_raw)?;
        }
    } else {
        pl.premium_paid_epoch = add(pl.premium_paid_epoch, pay)?;
    }
    mk.oi_raw = add(mk.oi_raw, q.size_raw)?;
    pl.store(pool)?;
    mk.store(market)?;

    events::log(|w| {
        w.u8(EV_FILL);
        w.put(position.key());
        w.put(user.key());
        w.put(mint.key());
        w.u8(q.action);
        w.u64(q.strike_per_token);
        w.u64(q.size_raw);
        w.i64(q.expiry_ts);
        w.u64(q.premium);
        w.u64(fee);
        w.u32(q.epoch);
        w.u64(mi.mult_bits);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- close

/// The pool buys back (user held) or sells back (user wrote) at a quoted premium.
pub fn close(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [
        user,
        config,
        market,
        mint,
        usdc_mint,
        position,
        pos_tok,
        pos_usdc,
        pool,
        pool_usdc,
        pool_tok,
        user_tok,
        user_usdc,
        t22,
        tok,
        ata,
        sys,
        ixs,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(user.is_signer(), errors::UNAUTHORIZED)?;
    check_programs(t22, tok, Some(ata), Some(sys))?;
    let cfg = Config::load(config)?;
    let q = load_quote(ixs, &cfg.quoter)?;
    require(q.version == QUOTE_VERSION && q.program == ID && q.action == ACT_CLOSE, errors::BAD_QUOTE)?;
    require(&q.wallet == user.key(), errors::WRONG_WALLET)?;
    let ts = now()?;
    require(ts <= q.valid_until, errors::QUOTE_EXPIRED)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;

    let mut pos = Position::load(position)?;
    require(pos.state == ST_OPEN, errors::BAD_STATE)?;
    require(&pos.user == user.key(), errors::UNAUTHORIZED)?;
    require(
        &q.position == position.key()
            && q.mint == pos.mint
            && q.size_raw == pos.size_raw
            && q.strike_per_token == pos.strike_per_token
            && q.expiry_ts == pos.expiry_ts
            && q.premium > 0,
        errors::BAD_QUOTE,
    )?;
    require(ts < pos.expiry_ts.saturating_sub(cfg.close_cutoff_s), errors::TOO_CLOSE_TO_EXPIRY)?;

    let mut mk = Market::load(market)?;
    check_key(mint, &mk.mint)?;
    check_key(mint, &pos.mint)?; // the market whose open interest changes is the position's own
    let mut pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    check_key(pool_tok, &mk.pool_vault)?;
    check_key(pos_tok, &pos.token_vault)?;
    check_key(pos_usdc, &pos.usdc_vault)?;
    let mi = mint_info(mint, ts)?;
    require(!mi.paused, errors::MINT_PAUSED)?;
    require(!mi.hook_set, errors::TRANSFER_HOOK_SET)?;

    let pb = [pl.bump];
    let ps = seeds!(POOL_SEED, &pb);
    let pool_signer = [Signer::from(&ps)];
    let qb = [pos.bump];
    let qs = seeds!(POSITION_SEED, &pos.quote_id, &qb);
    let pos_signer = [Signer::from(&qs)];

    let user_holds = pos.pool_is_writer;
    let fee = if user_holds { bps(q.premium, cfg.fee_bps) } else { 0 };
    let pay = q.premium - fee;
    if user_holds {
        // User sells the option back; collateral returns to the pool.
        let free = pl.free_usdc(token_amount(pool_usdc, &TOKEN_PROGRAM)?);
        require(free >= pay, errors::INSUFFICIENT_FUNDS)?;
        create_ata(user, user_usdc, user, usdc_mint, sys, tok, ata)?;
        transfer_checked(tok, pool_usdc, usdc_mint, user_usdc, pool, pay, USDC_DECIMALS, &pool_signer)?;
        pl.premium_paid_epoch = add(pl.premium_paid_epoch, pay)?;
        if pos.is_call {
            pay_out(position.key(), t22, pos_tok, mint, pool_tok, position, pos.collateral_recorded, mi.decimals, &pos_signer)?;
            mk.written_calls_raw = mk.written_calls_raw.saturating_sub(pos.size_raw);
        } else {
            pay_out(position.key(), tok, pos_usdc, usdc_mint, pool_usdc, position, pos.collateral_recorded, USDC_DECIMALS, &pos_signer)?;
        }
        pl.locked_usdc = pl.locked_usdc.saturating_sub(pos.strike_usdc);
    } else {
        // User buys the option back; collateral returns to the user.
        transfer_checked(tok, user_usdc, usdc_mint, pool_usdc, user, q.premium, USDC_DECIMALS, &[])?;
        pl.premium_in_epoch = add(pl.premium_in_epoch, q.premium)?;
        if pos.is_call {
            create_ata(user, user_tok, user, mint, sys, t22, ata)?;
            pay_out(position.key(), t22, pos_tok, mint, user_tok, position, pos.collateral_recorded, mi.decimals, &pos_signer)?;
        } else {
            pay_out(position.key(), tok, pos_usdc, usdc_mint, user_usdc, position, pos.collateral_recorded, USDC_DECIMALS, &pos_signer)?;
        }
    }
    close_if_empty(t22, pos_tok, user, position, &pos_signer)?;
    close_if_empty(tok, pos_usdc, user, position, &pos_signer)?;

    pl.open_positions = pl.open_positions.saturating_sub(1);
    mk.oi_raw = mk.oi_raw.saturating_sub(pos.size_raw);
    pos.state = ST_CLOSED;
    pos.closed_ts = ts;
    pos.store(position)?;
    pl.store(pool)?;
    mk.store(market)?;
    events::log(|w| {
        w.u8(EV_CLOSE);
        w.put(position.key());
        w.put(user.key());
        w.u64(q.premium);
        w.u64(fee);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- exercise

pub fn exercise(accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [
        signer,
        config,
        market,
        mint,
        usdc_mint,
        position,
        pos_tok,
        pos_usdc,
        pool,
        pool_usdc,
        pool_tok,
        user_tok,
        user_usdc,
        t22,
        tok,
        ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(signer.is_signer(), errors::UNAUTHORIZED)?;
    check_programs(t22, tok, None, None)?;
    let cfg = Config::load(config)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    let mut pos = Position::load(position)?;
    require(pos.state == ST_OPEN, errors::BAD_STATE)?;
    let ts = now()?;
    require(pos.in_window(&cfg, ts), errors::OUTSIDE_WINDOW)?;
    let mk = Market::load(market)?;
    check_key(mint, &mk.mint)?;
    check_key(mint, &pos.mint)?;
    let pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    check_key(pool_tok, &mk.pool_vault)?;
    check_key(pos_tok, &pos.token_vault)?;
    check_key(pos_usdc, &pos.usdc_vault)?;

    let pool_holds = !pos.pool_is_writer;
    if pool_holds {
        require(signer.key() == &cfg.operator, errors::UNAUTHORIZED)?;
    } else {
        require(signer.key() == &pos.user, errors::UNAUTHORIZED)?;
    }
    let mi = mint_info(mint, ts)?;
    let pb = [pl.bump];
    let ps = seeds!(POOL_SEED, &pb);
    let pool_signer = [Signer::from(&ps)];

    if pos.is_call {
        // Holder pays the strike in USDC into the position.
        if pool_holds {
            let free = pl.free_usdc(token_amount(pool_usdc, &TOKEN_PROGRAM)?);
            require(free >= pos.strike_usdc, errors::INSUFFICIENT_FUNDS)?;
            transfer_checked(tok, pool_usdc, usdc_mint, pos_usdc, pool, pos.strike_usdc, USDC_DECIMALS, &pool_signer)?;
        } else {
            transfer_checked(tok, user_usdc, usdc_mint, pos_usdc, signer, pos.strike_usdc, USDC_DECIMALS, &[])?;
        }
    } else {
        // Holder delivers the xStock into the position.
        require(!mi.paused, errors::MINT_PAUSED)?;
        if pool_holds {
            require(token_amount(pool_tok, &TOKEN_2022_PROGRAM)? >= pos.size_raw, errors::NO_INVENTORY)?;
            transfer_checked(t22, pool_tok, mint, pos_tok, pool, pos.size_raw, mi.decimals, &pool_signer)?;
        } else {
            transfer_checked(t22, user_tok, mint, pos_tok, signer, pos.size_raw, mi.decimals, &[])?;
        }
    }
    pos.state = ST_EXERCISED;
    pos.exercised_ts = ts;
    pos.store(position)?;
    events::log(|w| {
        w.u8(EV_EXERCISE);
        w.put(position.key());
        w.put(signer.key());
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- issuer pause

/// `paused = true`: record that the issuer paused the token during the
/// exercise window, which keeps the window open. `false`: record the resume.
pub fn note_pause(accounts: &[AccountInfo], paused: bool) -> Result<(), ProgramError> {
    let [position, mint, config, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let cfg = Config::load(config)?;
    let mut pos = Position::load(position)?;
    check_key(mint, &pos.mint)?;
    require(pos.state == ST_OPEN, errors::BAD_STATE)?;
    let ts = now()?;
    let mi = mint_info(mint, ts)?;
    if paused {
        require(mi.paused, errors::NOT_PAUSED)?;
        require(!pos.pause_seen, errors::BAD_STATE)?;
        require(
            ts >= pos.expiry_ts && ts <= pos.expiry_ts.saturating_add(cfg.exercise_window_s),
            errors::OUTSIDE_WINDOW,
        )?;
        pos.pause_seen = true;
        pos.pause_ts = ts;
    } else {
        require(!mi.paused, errors::STILL_PAUSED)?;
        require(pos.pause_seen && pos.resume_ts == 0, errors::BAD_STATE)?;
        pos.resume_ts = ts;
    }
    pos.store(position)?;
    events::log(|w| {
        w.u8(EV_PAUSE_NOTED);
        w.put(position.key());
        w.u8(paused as u8);
        w.i64(ts);
    });
    Ok(())
}

// ---------------------------------------------------------------- settle / collect

/// `settle = true`: swap the two legs of an exercised option.
/// `settle = false` (collect): return the collateral of an unexercised option
/// to the writer after the window. Anyone can call both.
pub fn finish(accounts: &[AccountInfo], settle: bool) -> Result<(), ProgramError> {
    let [
        caller,
        config,
        market,
        mint,
        usdc_mint,
        position,
        pos_tok,
        pos_usdc,
        pool,
        pool_usdc,
        pool_tok,
        user,
        user_tok,
        user_usdc,
        t22,
        tok,
        ata,
        sys,
        ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require(caller.is_signer(), errors::UNAUTHORIZED)?;
    check_programs(t22, tok, Some(ata), Some(sys))?;
    let cfg = Config::load(config)?;
    check_key(usdc_mint, &cfg.usdc_mint)?;
    let mut pos = Position::load(position)?;
    check_key(user, &pos.user)?;
    check_key(pos_tok, &pos.token_vault)?;
    check_key(pos_usdc, &pos.usdc_vault)?;
    let mut mk = Market::load(market)?;
    check_key(mint, &mk.mint)?;
    check_key(mint, &pos.mint)?;
    let mut pl = Pool::load(pool)?;
    check_key(pool_usdc, &pl.usdc_vault)?;
    check_key(pool_tok, &mk.pool_vault)?;
    let ts = now()?;
    if settle {
        require(pos.state == ST_EXERCISED, errors::BAD_STATE)?;
    } else {
        require(pos.state == ST_OPEN, errors::BAD_STATE)?;
        require(pos.window_passed(&cfg, ts), errors::OUTSIDE_WINDOW)?;
    }
    let mi = mint_info(mint, ts)?;
    require(!mi.paused, errors::MINT_PAUSED)?;

    let qb = [pos.bump];
    let qs = seeds!(POSITION_SEED, &pos.quote_id, &qb);
    let pos_signer = [Signer::from(&qs)];

    let holder_is_user = pos.pool_is_writer;
    let writer_is_user = !pos.pool_is_writer;
    // Where each vault goes, and how much was recorded into it.
    let (tok_to_user, tok_rec, usdc_to_user, usdc_rec) = if settle {
        if pos.is_call {
            (holder_is_user, pos.collateral_recorded, writer_is_user, pos.strike_usdc)
        } else {
            (writer_is_user, pos.size_raw, holder_is_user, pos.collateral_recorded)
        }
    } else if pos.is_call {
        (writer_is_user, pos.collateral_recorded, writer_is_user, 0)
    } else {
        (writer_is_user, 0, writer_is_user, pos.collateral_recorded)
    };

    let mut tok_paid = 0;
    if tok_rec > 0 {
        let dest = if tok_to_user {
            create_ata(caller, user_tok, user, mint, sys, t22, ata)?;
            user_tok
        } else {
            pool_tok
        };
        tok_paid = pay_out(position.key(), t22, pos_tok, mint, dest, position, tok_rec, mi.decimals, &pos_signer)?.0;
    }
    let mut usdc_paid = 0;
    if usdc_rec > 0 {
        let dest = if usdc_to_user {
            create_ata(caller, user_usdc, user, usdc_mint, sys, tok, ata)?;
            user_usdc
        } else {
            pool_usdc
        };
        usdc_paid =
            pay_out(position.key(), tok, pos_usdc, usdc_mint, dest, position, usdc_rec, USDC_DECIMALS, &pos_signer)?.0;
    }
    close_if_empty(t22, pos_tok, user, position, &pos_signer)?;
    close_if_empty(tok, pos_usdc, user, position, &pos_signer)?;

    pl.open_positions = pl.open_positions.saturating_sub(1);
    mk.oi_raw = mk.oi_raw.saturating_sub(pos.size_raw);
    if pos.pool_is_writer {
        pl.locked_usdc = pl.locked_usdc.saturating_sub(pos.strike_usdc);
        if pos.is_call {
            mk.written_calls_raw = mk.written_calls_raw.saturating_sub(pos.size_raw);
        }
    }
    pos.state = if settle { ST_SETTLED } else { ST_EXPIRED };
    pos.closed_ts = ts;
    pos.store(position)?;
    pl.store(pool)?;
    mk.store(market)?;
    events::log(|w| {
        if settle {
            w.u8(EV_SETTLE);
            w.put(position.key());
            w.u64(tok_paid);
            w.u64(usdc_paid);
        } else {
            w.u8(EV_COLLECT);
            w.put(position.key());
            w.u64(if pos.is_call { tok_paid } else { usdc_paid });
        }
        w.i64(ts);
    });
    Ok(())
}
