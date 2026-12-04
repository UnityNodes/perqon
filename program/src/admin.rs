//! Admin instructions: config, markets, desk pause.
//!
//! None of these moves USDC or tokens out of the pool or a position vault.

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::seeds;

use crate::events::{self, EV_CONFIG_CHANGED};
use crate::state::*;
use crate::util::*;
use crate::{ID, args_len, now};

const MAX_MARKETS: u8 = 16;

fn config_changed(admin: &[u8; 32], what: u8, ts: i64) {
    events::log(|w| {
        w.u8(EV_CONFIG_CHANGED);
        w.put(admin);
        w.u8(what);
        w.i64(ts);
    });
}

/// Only the program's upgrade authority can initialize, so nobody can
/// front-run the first `init_config` after deploy.
fn check_upgrade_authority(program_data: &AccountInfo, admin: &AccountInfo) -> Result<(), ProgramError> {
    let (expected, _) = find_program_address(&[&ID], &BPF_UPGRADEABLE_LOADER);
    check_key(program_data, &expected)?;
    require(program_data.is_owned_by(&BPF_UPGRADEABLE_LOADER), errors::BAD_ACCOUNT)?;
    let d = program_data.try_borrow_data()?;
    require(d.len() >= 45, errors::BAD_ACCOUNT)?;
    require(d[0..4] == 3u32.to_le_bytes(), errors::BAD_ACCOUNT)?;
    require(d[12] == 1 && &d[13..45] == admin.key().as_slice(), errors::UNAUTHORIZED)
}

pub fn init_config(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [admin, config, pool, usdc_mint, pool_usdc_vault, token_program, ata_program, system, program_data] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 74)?;
    require(admin.is_signer(), errors::UNAUTHORIZED)?;
    check_key(token_program, &TOKEN_PROGRAM)?;
    check_key(ata_program, &ATA_PROGRAM)?;
    check_key(system, &SYSTEM_PROGRAM)?;
    require(usdc_mint.is_owned_by(&TOKEN_PROGRAM), errors::BAD_ACCOUNT)?;
    check_upgrade_authority(program_data, admin)?;

    let mut r = Rd::new(args);
    let quoter = r.key();
    let operator = r.key();
    let fee_bps = r.u16();
    let epoch_end_ts = r.i64();
    let ts = now()?;
    require(fee_bps <= 1_000, errors::BAD_ACCOUNT)?;
    require(epoch_end_ts > ts, errors::BAD_PRICES)?;

    let (config_key, config_bump) = find_program_address(&[CONFIG_SEED], &ID);
    check_key(config, &config_key)?;
    let (pool_key, pool_bump) = find_program_address(&[POOL_SEED], &ID);
    check_key(pool, &pool_key)?;

    let b = [config_bump];
    let s = seeds!(CONFIG_SEED, &b);
    create_pda(admin, config, Config::LEN, &ID, Signer::from(&s))?;
    let b = [pool_bump];
    let s = seeds!(POOL_SEED, &b);
    create_pda(admin, pool, Pool::LEN, &ID, Signer::from(&s))?;
    create_ata(admin, pool_usdc_vault, pool, usdc_mint, system, token_program, ata_program)?;

    Config {
        bump: config_bump,
        desk_paused: false,
        market_count: 0,
        fee_bps,
        locked_bps: 6_000,
        premium_budget_bps: 500,
        strike_cap_bps: 1_000,
        senior_ratio: 5,
        admin: *admin.key(),
        quoter,
        operator,
        usdc_mint: *usdc_mint.key(),
        strike_cap_min: 100_000_000,
        senior_cap_total: 1_000_000_000,
        senior_cap_wallet: 100_000_000,
        rebalance_cap: 200_000_000,
        exercise_window_s: 3_600,
        min_tenor_s: 900,
        close_cutoff_s: 900,
        pause_grace_s: 86_400,
    }
    .store(config)?;

    Pool {
        bump: pool_bump,
        epoch: 0,
        epoch_start_ts: ts,
        epoch_end_ts,
        senior_shares: 0,
        senior_nav: 0,
        junior_nav: 0,
        nav_start: 0,
        pending_usdc: 0,
        withdraw_shares_pending: 0,
        claimable_usdc: 0,
        junior_pending: 0,
        junior_withdraw_pending: 0,
        junior_claimable: 0,
        locked_usdc: 0,
        premium_paid_epoch: 0,
        premium_in_epoch: 0,
        fees_in_epoch: 0,
        share_price_e12: PRICE_ONE as u64,
        open_positions: 0,
        total_positions: 0,
        usdc_vault: *pool_usdc_vault.key(),
    }
    .store(pool)?;

    config_changed(admin.key(), 0, ts);
    Ok(())
}

fn load_admin_config(admin: &AccountInfo, config: &AccountInfo) -> Result<Config, ProgramError> {
    let cfg = Config::load(config)?;
    require(admin.is_signer() && admin.key() == &cfg.admin, errors::UNAUTHORIZED)?;
    Ok(cfg)
}

pub fn set_config(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [admin, config, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 96 + 10 + 32 + 32)?;
    let mut cfg = load_admin_config(admin, config)?;
    let mut r = Rd::new(args);
    let new_admin = r.key();
    let quoter = r.key();
    let operator = r.key();
    let fee_bps = r.u16();
    let locked_bps = r.u16();
    let premium_budget_bps = r.u16();
    let strike_cap_bps = r.u16();
    let senior_ratio = r.u16();
    let strike_cap_min = r.u64();
    let senior_cap_total = r.u64();
    let senior_cap_wallet = r.u64();
    let rebalance_cap = r.u64();
    let exercise_window_s = r.i64();
    let min_tenor_s = r.i64();
    let close_cutoff_s = r.i64();
    let pause_grace_s = r.i64();

    let zero = [0u8; 32];
    require(new_admin != zero && quoter != zero && operator != zero, errors::BAD_ACCOUNT)?;
    // Bounds keep an admin mistake (or a stolen admin key) from rewriting the
    // terms of open positions in a harmful way.
    require(
        fee_bps <= 1_000
            && locked_bps <= 10_000
            && premium_budget_bps <= 10_000
            && strike_cap_bps <= 10_000
            && (1..=20).contains(&senior_ratio)
            && (1_800..=7_200).contains(&exercise_window_s)
            && (300..=86_400).contains(&min_tenor_s)
            && (0..=86_400).contains(&close_cutoff_s)
            && (3_600..=604_800).contains(&pause_grace_s),
        errors::BAD_ACCOUNT,
    )?;

    cfg.admin = new_admin;
    cfg.quoter = quoter;
    cfg.operator = operator;
    cfg.fee_bps = fee_bps;
    cfg.locked_bps = locked_bps;
    cfg.premium_budget_bps = premium_budget_bps;
    cfg.strike_cap_bps = strike_cap_bps;
    cfg.senior_ratio = senior_ratio;
    cfg.strike_cap_min = strike_cap_min;
    cfg.senior_cap_total = senior_cap_total;
    cfg.senior_cap_wallet = senior_cap_wallet;
    cfg.rebalance_cap = rebalance_cap;
    cfg.exercise_window_s = exercise_window_s;
    cfg.min_tenor_s = min_tenor_s;
    cfg.close_cutoff_s = close_cutoff_s;
    cfg.pause_grace_s = pause_grace_s;
    cfg.store(config)?;
    config_changed(admin.key(), 1, now()?);
    Ok(())
}

pub fn set_market(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [admin, config, market, mint, pool, pool_token_vault, token_2022, ata_program, system] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 17)?;
    let mut cfg = load_admin_config(admin, config)?;
    check_key(token_2022, &TOKEN_2022_PROGRAM)?;
    check_key(ata_program, &ATA_PROGRAM)?;
    check_key(system, &SYSTEM_PROGRAM)?;
    let _ = Pool::load(pool)?;
    let mut r = Rd::new(args);
    let enabled = r.u8() != 0;
    let min_size_raw = r.u64();
    let max_size_raw = r.u64();
    require(min_size_raw > 0 && min_size_raw <= max_size_raw, errors::SIZE_OUT_OF_RANGE)?;

    let ts = now()?;
    let mut mk = if market.is_owned_by(&ID) {
        let mk = Market::load(market)?;
        check_key(mint, &mk.mint)?;
        mk
    } else {
        let info = crate::token22::mint_info(mint, ts)?;
        // Sizes, strikes, NAV and payouts count 10^8 raw units per token (TOKEN_UNIT); another scale would misprice every trade.
        require(info.decimals == 8, errors::BAD_ACCOUNT)?;
        require(cfg.market_count < MAX_MARKETS, errors::CAP_REACHED)?;
        let (key, bump) = find_program_address(&[MARKET_SEED, mint.key()], &ID);
        check_key(market, &key)?;
        let b = [bump];
        let s = seeds!(MARKET_SEED, mint.key(), &b);
        create_pda(admin, market, Market::LEN, &ID, Signer::from(&s))?;
        create_ata(admin, pool_token_vault, pool, mint, system, token_2022, ata_program)?;
        let mk = Market {
            bump,
            enabled,
            decimals: info.decimals,
            index: cfg.market_count,
            mint: *mint.key(),
            pool_vault: *pool_token_vault.key(),
            min_size_raw,
            max_size_raw,
            written_calls_raw: 0,
            oi_raw: 0,
            last_roll_price: 0,
        };
        cfg.market_count += 1;
        cfg.store(config)?;
        mk
    };
    mk.enabled = enabled;
    mk.min_size_raw = min_size_raw;
    mk.max_size_raw = max_size_raw;
    mk.store(market)?;
    config_changed(admin.key(), 2, ts);
    Ok(())
}

pub fn set_desk_paused(accounts: &[AccountInfo], args: &[u8]) -> Result<(), ProgramError> {
    let [admin, config, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    args_len(args, 1)?;
    let mut cfg = load_admin_config(admin, config)?;
    cfg.desk_paused = args[0] != 0;
    cfg.store(config)?;
    config_changed(admin.key(), 3, now()?);
    Ok(())
}
