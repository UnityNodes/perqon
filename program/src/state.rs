//! Account layouts. Offsets are documented in INTERFACE.md and must not change.

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::ID;
use crate::util::{Rd, Wr, err, errors};

pub const TAG_CONFIG: u8 = 1;
pub const TAG_MARKET: u8 = 2;
pub const TAG_POSITION: u8 = 3;
pub const TAG_POOL: u8 = 4;
pub const TAG_MEMBER: u8 = 5;
pub const TAG_EPOCH: u8 = 6;
pub const TAG_PERP_BOOK: u8 = 7;
pub const TAG_PERP_POS: u8 = 8;

pub const CONFIG_SEED: &[u8] = b"config";
pub const POOL_SEED: &[u8] = b"pool";
pub const MARKET_SEED: &[u8] = b"market";
pub const POSITION_SEED: &[u8] = b"pos";
pub const MEMBER_SEED: &[u8] = b"member";
pub const EPOCH_SEED: &[u8] = b"epoch";
pub const PERP_BOOK_SEED: &[u8] = b"perpbook";
pub const PERP_POS_SEED: &[u8] = b"perp";

pub const ST_OPEN: u8 = 0;
pub const ST_EXERCISED: u8 = 1;
pub const ST_SETTLED: u8 = 2;
pub const ST_EXPIRED: u8 = 3;
pub const ST_CLOSED: u8 = 4;

// Perpetual-option position states (separate book, tags 7/8).
pub const PS_OPEN: u8 = 0;
pub const PS_CLOSED: u8 = 1; // settled by the holder
pub const PS_LIQUIDATED: u8 = 2; // margin ran out

fn load_data<'a>(ai: &'a AccountInfo, tag: u8, len: usize) -> Result<pinocchio::account_info::Ref<'a, [u8]>, ProgramError> {
    if !ai.is_owned_by(&ID) {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let d = ai.try_borrow_data()?;
    if d.len() != len || d[0] != tag {
        return Err(err(errors::BAD_ACCOUNT));
    }
    Ok(d)
}

fn store_data(ai: &AccountInfo, len: usize, f: impl FnOnce(&mut Wr)) -> Result<(), ProgramError> {
    let mut d = ai.try_borrow_mut_data()?;
    if d.len() != len {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let mut w = Wr::new(&mut d);
    f(&mut w);
    Ok(())
}

// ---------------------------------------------------------------- Config

#[derive(Clone)]
pub struct Config {
    pub bump: u8,
    pub desk_paused: bool,
    pub market_count: u8,
    pub fee_bps: u16,
    pub locked_bps: u16,
    pub premium_budget_bps: u16,
    pub strike_cap_bps: u16,
    pub senior_ratio: u16,
    pub admin: Pubkey,
    pub quoter: Pubkey,
    pub operator: Pubkey,
    pub usdc_mint: Pubkey,
    pub strike_cap_min: u64,
    pub senior_cap_total: u64,
    pub senior_cap_wallet: u64,
    pub rebalance_cap: u64,
    pub exercise_window_s: i64,
    pub min_tenor_s: i64,
    pub close_cutoff_s: i64,
    pub pause_grace_s: i64,
}

impl Config {
    pub const LEN: usize = 208;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_CONFIG, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: r.u8(),
            desk_paused: r.u8() != 0,
            market_count: r.u8(),
            fee_bps: r.u16(),
            locked_bps: r.u16(),
            premium_budget_bps: r.u16(),
            strike_cap_bps: r.u16(),
            senior_ratio: {
                let v = r.u16();
                r.skip(2);
                v
            },
            admin: r.key(),
            quoter: r.key(),
            operator: r.key(),
            usdc_mint: r.key(),
            strike_cap_min: r.u64(),
            senior_cap_total: r.u64(),
            senior_cap_wallet: r.u64(),
            rebalance_cap: r.u64(),
            exercise_window_s: r.i64(),
            min_tenor_s: r.i64(),
            close_cutoff_s: r.i64(),
            pause_grace_s: r.i64(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_CONFIG);
            w.u8(self.bump);
            w.u8(self.desk_paused as u8);
            w.u8(self.market_count);
            w.u16(self.fee_bps);
            w.u16(self.locked_bps);
            w.u16(self.premium_budget_bps);
            w.u16(self.strike_cap_bps);
            w.u16(self.senior_ratio);
            w.u16(0);
            w.put(&self.admin);
            w.put(&self.quoter);
            w.put(&self.operator);
            w.put(&self.usdc_mint);
            w.u64(self.strike_cap_min);
            w.u64(self.senior_cap_total);
            w.u64(self.senior_cap_wallet);
            w.u64(self.rebalance_cap);
            w.i64(self.exercise_window_s);
            w.i64(self.min_tenor_s);
            w.i64(self.close_cutoff_s);
            w.i64(self.pause_grace_s);
        })
    }
}

// ---------------------------------------------------------------- Market

#[derive(Clone)]
pub struct Market {
    pub bump: u8,
    pub enabled: bool,
    pub decimals: u8,
    pub index: u8,
    pub mint: Pubkey,
    pub pool_vault: Pubkey,
    pub min_size_raw: u64,
    pub max_size_raw: u64,
    pub written_calls_raw: u64,
    pub oi_raw: u64,
    pub last_roll_price: u64,
}

impl Market {
    pub const LEN: usize = 112;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_MARKET, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: r.u8(),
            enabled: r.u8() != 0,
            decimals: r.u8(),
            index: {
                let v = r.u8();
                r.skip(3);
                v
            },
            mint: r.key(),
            pool_vault: r.key(),
            min_size_raw: r.u64(),
            max_size_raw: r.u64(),
            written_calls_raw: r.u64(),
            oi_raw: r.u64(),
            last_roll_price: r.u64(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_MARKET);
            w.u8(self.bump);
            w.u8(self.enabled as u8);
            w.u8(self.decimals);
            w.u8(self.index);
            w.zeros(3);
            w.put(&self.mint);
            w.put(&self.pool_vault);
            w.u64(self.min_size_raw);
            w.u64(self.max_size_raw);
            w.u64(self.written_calls_raw);
            w.u64(self.oi_raw);
            w.u64(self.last_roll_price);
        })
    }
}

// ---------------------------------------------------------------- Position

#[derive(Clone)]
pub struct Position {
    pub bump: u8,
    pub action: u8,
    pub is_call: bool,
    pub pool_is_writer: bool,
    pub state: u8,
    pub pause_seen: bool,
    pub quote_id: [u8; 16],
    pub mint: Pubkey,
    pub user: Pubkey,
    pub token_vault: Pubkey,
    pub usdc_vault: Pubkey,
    pub strike_per_token: u64,
    pub size_raw: u64,
    pub strike_usdc: u64,
    pub expiry_ts: i64,
    pub premium: u64,
    pub fee: u64,
    pub collateral_recorded: u64,
    pub epoch: u32,
    pub opened_ts: i64,
    pub exercised_ts: i64,
    pub pause_ts: i64,
    pub resume_ts: i64,
    pub closed_ts: i64,
    pub mult_bits: u64,
}

impl Position {
    pub const LEN: usize = 264;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_POSITION, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: r.u8(),
            action: r.u8(),
            is_call: r.u8() != 0,
            pool_is_writer: r.u8() != 0,
            state: r.u8(),
            pause_seen: {
                let v = r.u8() != 0;
                r.skip(1);
                v
            },
            quote_id: r.arr(),
            mint: r.key(),
            user: r.key(),
            token_vault: r.key(),
            usdc_vault: r.key(),
            strike_per_token: r.u64(),
            size_raw: r.u64(),
            strike_usdc: r.u64(),
            expiry_ts: r.i64(),
            premium: r.u64(),
            fee: r.u64(),
            collateral_recorded: r.u64(),
            epoch: {
                let v = r.u32();
                r.skip(4);
                v
            },
            opened_ts: r.i64(),
            exercised_ts: r.i64(),
            pause_ts: r.i64(),
            resume_ts: r.i64(),
            closed_ts: r.i64(),
            mult_bits: r.u64(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_POSITION);
            w.u8(self.bump);
            w.u8(self.action);
            w.u8(self.is_call as u8);
            w.u8(self.pool_is_writer as u8);
            w.u8(self.state);
            w.u8(self.pause_seen as u8);
            w.u8(0);
            w.put(&self.quote_id);
            w.put(&self.mint);
            w.put(&self.user);
            w.put(&self.token_vault);
            w.put(&self.usdc_vault);
            w.u64(self.strike_per_token);
            w.u64(self.size_raw);
            w.u64(self.strike_usdc);
            w.i64(self.expiry_ts);
            w.u64(self.premium);
            w.u64(self.fee);
            w.u64(self.collateral_recorded);
            w.u32(self.epoch);
            w.u32(0);
            w.i64(self.opened_ts);
            w.i64(self.exercised_ts);
            w.i64(self.pause_ts);
            w.i64(self.resume_ts);
            w.i64(self.closed_ts);
            w.u64(self.mult_bits);
        })
    }

    /// End of the exercise window; `None` while an issuer pause is noted and not yet resumed.
    pub fn window_end(&self, cfg: &Config) -> Option<i64> {
        let base = self.expiry_ts.saturating_add(cfg.exercise_window_s);
        if self.pause_seen {
            if self.resume_ts == 0 {
                None
            } else {
                Some(base.max(self.resume_ts.saturating_add(cfg.pause_grace_s)))
            }
        } else {
            Some(base)
        }
    }

    pub fn in_window(&self, cfg: &Config, now: i64) -> bool {
        now >= self.expiry_ts && self.window_end(cfg).map_or(true, |e| now <= e)
    }

    pub fn window_passed(&self, cfg: &Config, now: i64) -> bool {
        self.window_end(cfg).map_or(false, |e| now > e)
    }
}

// ---------------------------------------------------------------- Pool

#[derive(Clone)]
pub struct Pool {
    pub bump: u8,
    pub epoch: u32,
    pub epoch_start_ts: i64,
    pub epoch_end_ts: i64,
    pub senior_shares: u64,
    pub senior_nav: u64,
    pub junior_nav: u64,
    pub nav_start: u64,
    pub pending_usdc: u64,
    pub withdraw_shares_pending: u64,
    pub claimable_usdc: u64,
    pub junior_pending: u64,
    pub junior_withdraw_pending: u64,
    pub junior_claimable: u64,
    pub locked_usdc: u64,
    pub premium_paid_epoch: u64,
    pub premium_in_epoch: u64,
    pub fees_in_epoch: u64,
    pub share_price_e12: u64,
    pub open_positions: u32,
    pub total_positions: u64,
    pub usdc_vault: Pubkey,
}

impl Pool {
    pub const LEN: usize = 192;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_POOL, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: {
                let v = r.u8();
                r.skip(2);
                v
            },
            epoch: r.u32(),
            epoch_start_ts: r.i64(),
            epoch_end_ts: r.i64(),
            senior_shares: r.u64(),
            senior_nav: r.u64(),
            junior_nav: r.u64(),
            nav_start: r.u64(),
            pending_usdc: r.u64(),
            withdraw_shares_pending: r.u64(),
            claimable_usdc: r.u64(),
            junior_pending: r.u64(),
            junior_withdraw_pending: r.u64(),
            junior_claimable: r.u64(),
            locked_usdc: r.u64(),
            premium_paid_epoch: r.u64(),
            premium_in_epoch: r.u64(),
            fees_in_epoch: r.u64(),
            share_price_e12: r.u64(),
            open_positions: {
                let v = r.u32();
                r.skip(4);
                v
            },
            total_positions: r.u64(),
            usdc_vault: r.key(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_POOL);
            w.u8(self.bump);
            w.zeros(2);
            w.u32(self.epoch);
            w.i64(self.epoch_start_ts);
            w.i64(self.epoch_end_ts);
            w.u64(self.senior_shares);
            w.u64(self.senior_nav);
            w.u64(self.junior_nav);
            w.u64(self.nav_start);
            w.u64(self.pending_usdc);
            w.u64(self.withdraw_shares_pending);
            w.u64(self.claimable_usdc);
            w.u64(self.junior_pending);
            w.u64(self.junior_withdraw_pending);
            w.u64(self.junior_claimable);
            w.u64(self.locked_usdc);
            w.u64(self.premium_paid_epoch);
            w.u64(self.premium_in_epoch);
            w.u64(self.fees_in_epoch);
            w.u64(self.share_price_e12);
            w.u32(self.open_positions);
            w.u32(0);
            w.u64(self.total_positions);
            w.put(&self.usdc_vault);
        })
    }

    /// USDC in the vault that is not owed to anyone waiting for a roll or a claim.
    pub fn free_usdc(&self, vault_amount: u64) -> u64 {
        let reserved = (self.pending_usdc as u128)
            + (self.claimable_usdc as u128)
            + (self.junior_pending as u128)
            + (self.junior_claimable as u128);
        (vault_amount as u128).saturating_sub(reserved) as u64
    }
}

// ---------------------------------------------------------------- Member

#[derive(Clone)]
pub struct Member {
    pub bump: u8,
    pub pending_epoch: u32,
    pub owner: Pubkey,
    pub shares: u64,
    pub pending_deposit: u64,
    pub pending_withdraw_shares: u64,
    pub claimable: u64,
    pub deposited_total: u64,
    pub withdrawn_total: u64,
}

impl Member {
    pub const LEN: usize = 88;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_MEMBER, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: {
                let v = r.u8();
                r.skip(2);
                v
            },
            pending_epoch: r.u32(),
            owner: r.key(),
            shares: r.u64(),
            pending_deposit: r.u64(),
            pending_withdraw_shares: r.u64(),
            claimable: r.u64(),
            deposited_total: r.u64(),
            withdrawn_total: r.u64(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_MEMBER);
            w.u8(self.bump);
            w.zeros(2);
            w.u32(self.pending_epoch);
            w.put(&self.owner);
            w.u64(self.shares);
            w.u64(self.pending_deposit);
            w.u64(self.pending_withdraw_shares);
            w.u64(self.claimable);
            w.u64(self.deposited_total);
            w.u64(self.withdrawn_total);
        })
    }
}

// ---------------------------------------------------------------- Epoch record

#[derive(Clone, Default)]
pub struct EpochRecord {
    pub bump: u8,
    pub epoch: u32,
    pub start_ts: i64,
    pub end_ts: i64,
    pub rolled_ts: i64,
    pub nav_start: u64,
    pub nav_end: u64,
    pub junior_start: u64,
    pub senior_start: u64,
    pub junior_end: u64,
    pub senior_end: u64,
    pub result: i64,
    pub share_price_e12: u64,
    pub deposits_converted: u64,
    pub shares_minted: u64,
    pub withdraw_shares: u64,
    pub withdraw_usdc: u64,
    pub premium_in: u64,
    pub premium_paid: u64,
    pub fees_in: u64,
    pub prices_hash: [u8; 32],
}

// ---------------------------------------------------------------- Perp book

/// The counterparty to every perpetual option. Seeded by the operator, kept
/// apart from the senior/junior epoch pool so perpetual positions never block a roll.
#[derive(Clone)]
pub struct PerpBook {
    pub bump: u8,
    pub open_count: u32,
    pub total_count: u64,
    pub collateral_reserved: u64, // sum of cap*size held under open positions
    pub margin_held: u64,         // sum of holders' prepaid funding margin
    pub usdc_vault: Pubkey,
}

impl PerpBook {
    pub const LEN: usize = 64;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_PERP_BOOK, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: {
                let v = r.u8();
                r.skip(2);
                v
            },
            open_count: r.u32(),
            total_count: r.u64(),
            collateral_reserved: r.u64(),
            margin_held: r.u64(),
            usdc_vault: r.key(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_PERP_BOOK);
            w.u8(self.bump);
            w.zeros(2);
            w.u32(self.open_count);
            w.u64(self.total_count);
            w.u64(self.collateral_reserved);
            w.u64(self.margin_held);
            w.put(&self.usdc_vault);
        })
    }

    /// Book USDC that backs nothing: `vault − reserved − margin`. Funding income lands here.
    pub fn free_usdc(&self, vault_amount: u64) -> u64 {
        (vault_amount as u128)
            .saturating_sub(self.collateral_reserved as u128)
            .saturating_sub(self.margin_held as u128) as u64
    }
}

// ---------------------------------------------------------------- Perp position

/// One perpetual capped call, cash-settled against the perp book. No vaults of
/// its own: margin and reserved collateral are tracked as numbers; the USDC lives
/// in the book vault. PDA `["perp", quote_id]`.
#[derive(Clone)]
pub struct PerpPosition {
    pub bump: u8,
    pub state: u8,
    pub quote_id: [u8; 16],
    pub owner: Pubkey,
    pub mint: Pubkey,
    pub strike_per_token: u64,
    pub cap_per_token: u64,
    pub size_raw: u64,
    pub margin: u64,
    pub reserved: u64,
    pub funding_paid: u64,
    pub last_funding_ts: i64,
    pub opened_ts: i64,
    pub closed_ts: i64,
}

impl PerpPosition {
    pub const LEN: usize = 156;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_PERP_POS, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: r.u8(),
            state: {
                let v = r.u8();
                r.skip(1);
                v
            },
            quote_id: r.arr(),
            owner: r.key(),
            mint: r.key(),
            strike_per_token: r.u64(),
            cap_per_token: r.u64(),
            size_raw: r.u64(),
            margin: r.u64(),
            reserved: r.u64(),
            funding_paid: r.u64(),
            last_funding_ts: r.i64(),
            opened_ts: r.i64(),
            closed_ts: r.i64(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_PERP_POS);
            w.u8(self.bump);
            w.u8(self.state);
            w.u8(0);
            w.put(&self.quote_id);
            w.put(&self.owner);
            w.put(&self.mint);
            w.u64(self.strike_per_token);
            w.u64(self.cap_per_token);
            w.u64(self.size_raw);
            w.u64(self.margin);
            w.u64(self.reserved);
            w.u64(self.funding_paid);
            w.i64(self.last_funding_ts);
            w.i64(self.opened_ts);
            w.i64(self.closed_ts);
        })
    }
}

impl EpochRecord {
    pub const LEN: usize = 184;

    pub fn load(ai: &AccountInfo) -> Result<Self, ProgramError> {
        let d = load_data(ai, TAG_EPOCH, Self::LEN)?;
        let mut r = Rd::at(&d, 1);
        Ok(Self {
            bump: {
                let v = r.u8();
                r.skip(2);
                v
            },
            epoch: r.u32(),
            start_ts: r.i64(),
            end_ts: r.i64(),
            rolled_ts: r.i64(),
            nav_start: r.u64(),
            nav_end: r.u64(),
            junior_start: r.u64(),
            senior_start: r.u64(),
            junior_end: r.u64(),
            senior_end: r.u64(),
            result: r.i64(),
            share_price_e12: r.u64(),
            deposits_converted: r.u64(),
            shares_minted: r.u64(),
            withdraw_shares: r.u64(),
            withdraw_usdc: r.u64(),
            premium_in: r.u64(),
            premium_paid: r.u64(),
            fees_in: r.u64(),
            prices_hash: r.arr(),
        })
    }

    pub fn store(&self, ai: &AccountInfo) -> Result<(), ProgramError> {
        store_data(ai, Self::LEN, |w| {
            w.u8(TAG_EPOCH);
            w.u8(self.bump);
            w.zeros(2);
            w.u32(self.epoch);
            w.i64(self.start_ts);
            w.i64(self.end_ts);
            w.i64(self.rolled_ts);
            w.u64(self.nav_start);
            w.u64(self.nav_end);
            w.u64(self.junior_start);
            w.u64(self.senior_start);
            w.u64(self.junior_end);
            w.u64(self.senior_end);
            w.i64(self.result);
            w.u64(self.share_price_e12);
            w.u64(self.deposits_converted);
            w.u64(self.shares_minted);
            w.u64(self.withdraw_shares);
            w.u64(self.withdraw_usdc);
            w.u64(self.premium_in);
            w.u64(self.premium_paid);
            w.u64(self.fees_in);
            w.put(&self.prices_hash);
        })
    }
}
