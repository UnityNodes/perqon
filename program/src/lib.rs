//! Vita: options on tokenized stocks (xStocks, Token-2022) with a USDC pool on
//! the other side of every option.
//!
//! - Every position has its own vaults (ATAs owned by the position PDA), so
//!   collateral never mixes between positions.
//! - Prices come from the desk bot as ed25519-signed quotes valid for 45 s; the
//!   program checks the signature, the wallet, the timing and the pool limits.
//! - Options settle physically: the holder pays the strike in USDC (call) or
//!   delivers the xStock (put) inside the exercise window after expiry (set in Config).
//! - The pool is split into a junior tranche (team, takes losses first) and a
//!   senior tranche (depositors). Deposits and withdrawals move only at the
//!   weekly roll, when no option is open.
//!
//! Binary interface: INTERFACE.md. Hackathon build, not audited.

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, entrypoint};

pub mod admin;
pub mod events;
pub mod perp;
pub mod pool;
pub mod quote;
pub mod state;
pub mod token22;
pub mod trade;
pub mod util;

pinocchio_pubkey::declare_id!("CwufjafBinx28bbJ6L9MzwmKyyXZ96Fky8YafXuSb82M");

entrypoint!(process_instruction);

pub mod tag {
    pub const INIT_CONFIG: u8 = 0;
    pub const SET_CONFIG: u8 = 1;
    pub const SET_MARKET: u8 = 2;
    pub const SET_DESK_PAUSED: u8 = 3;
    pub const FILL: u8 = 4;
    pub const CLOSE: u8 = 5;
    pub const EXERCISE: u8 = 6;
    pub const NOTE_PAUSED: u8 = 7;
    pub const NOTE_RESUMED: u8 = 8;
    pub const SETTLE: u8 = 9;
    pub const COLLECT: u8 = 10;
    pub const POOL_DEPOSIT: u8 = 11;
    pub const POOL_REQUEST_WITHDRAW: u8 = 12;
    pub const POOL_CLAIM: u8 = 13;
    pub const JUNIOR_DEPOSIT: u8 = 14;
    pub const JUNIOR_WITHDRAW_REQUEST: u8 = 15;
    pub const JUNIOR_CLAIM: u8 = 16;
    pub const POOL_ROLL: u8 = 17;
    pub const OPERATOR_REBALANCE: u8 = 18;
    pub const FEE_SWEEP: u8 = 19;
    pub const PERP_SEED: u8 = 20;
    pub const PERP_OPEN: u8 = 21;
    pub const PERP_FUNDING: u8 = 22;
    pub const PERP_SETTLE: u8 = 23;
    pub const PERP_LIQUIDATE: u8 = 24;
}

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    let (t, args) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    match *t {
        tag::INIT_CONFIG => admin::init_config(accounts, args),
        tag::SET_CONFIG => admin::set_config(accounts, args),
        tag::SET_MARKET => admin::set_market(accounts, args),
        tag::SET_DESK_PAUSED => admin::set_desk_paused(accounts, args),
        tag::FILL => trade::fill(accounts),
        tag::CLOSE => trade::close(accounts),
        tag::EXERCISE => trade::exercise(accounts),
        tag::NOTE_PAUSED => trade::note_pause(accounts, true),
        tag::NOTE_RESUMED => trade::note_pause(accounts, false),
        tag::SETTLE => trade::finish(accounts, true),
        tag::COLLECT => trade::finish(accounts, false),
        tag::POOL_DEPOSIT => pool::deposit(accounts, args),
        tag::POOL_REQUEST_WITHDRAW => pool::request_withdraw(accounts, args),
        tag::POOL_CLAIM => pool::claim(accounts),
        tag::JUNIOR_DEPOSIT => pool::junior_deposit(accounts, args),
        tag::JUNIOR_WITHDRAW_REQUEST => pool::junior_withdraw_request(accounts, args),
        tag::JUNIOR_CLAIM => pool::junior_claim(accounts),
        tag::POOL_ROLL => pool::roll(accounts, args),
        tag::OPERATOR_REBALANCE => pool::rebalance(accounts, args),
        tag::FEE_SWEEP => pool::fee_sweep(accounts, args),
        tag::PERP_SEED => perp::seed(accounts, args),
        tag::PERP_OPEN => perp::open(accounts, args),
        tag::PERP_FUNDING => perp::funding(accounts),
        tag::PERP_SETTLE => perp::settle(accounts),
        tag::PERP_LIQUIDATE => perp::liquidate(accounts),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

pub(crate) fn now() -> Result<i64, ProgramError> {
    use pinocchio::sysvars::Sysvar;
    Ok(pinocchio::sysvars::clock::Clock::get()?.unix_timestamp)
}

/// Reads `N` bytes of instruction args or fails with InvalidInstructionData.
pub(crate) fn args_len(args: &[u8], n: usize) -> Result<(), ProgramError> {
    if args.len() != n { Err(ProgramError::InvalidInstructionData) } else { Ok(()) }
}
