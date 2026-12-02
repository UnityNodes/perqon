//! Desk quotes signed with ed25519 by `config.quoter`.
//!
//! The quote bytes travel once, inside the Ed25519 precompile instruction that
//! must sit right before `fill` / `close`. The precompile has already verified
//! the signature when this program runs; here we check that the instruction is
//! there, that it signs exactly one 190-byte message inside itself, and that
//! the signer is the quoter. Then we parse the message.

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::instructions::Instructions;

use crate::util::{ED25519_PROGRAM, Rd, err, errors};

pub const QUOTE_LEN: usize = 190;
pub const QUOTE_VERSION: u8 = 1;

pub const ACT_USER_SELLS_CALL: u8 = 0;
pub const ACT_USER_SELLS_PUT: u8 = 1;
pub const ACT_USER_BUYS_CALL: u8 = 2;
pub const ACT_USER_BUYS_PUT: u8 = 3;
pub const ACT_CLOSE: u8 = 4;

pub struct Quote {
    pub version: u8,
    pub program: Pubkey,
    pub mint: Pubkey,
    pub action: u8,
    pub strike_per_token: u64,
    pub size_raw: u64,
    pub expiry_ts: i64,
    pub premium: u64,
    pub wallet: Pubkey,
    pub epoch: u32,
    pub valid_until: i64,
    pub quote_id: [u8; 16],
    pub position: Pubkey,
}

impl Quote {
    pub fn parse(m: &[u8]) -> Result<Self, ProgramError> {
        if m.len() != QUOTE_LEN {
            return Err(err(errors::BAD_QUOTE));
        }
        let mut r = Rd::new(m);
        Ok(Self {
            version: r.u8(),
            program: r.key(),
            mint: r.key(),
            action: r.u8(),
            strike_per_token: r.u64(),
            size_raw: r.u64(),
            expiry_ts: r.i64(),
            premium: r.u64(),
            wallet: r.key(),
            epoch: r.u32(),
            valid_until: r.i64(),
            quote_id: r.arr(),
            position: r.key(),
        })
    }
}

/// Loads the quote from the Ed25519 instruction right before the current one.
pub fn load_quote(ix_sysvar: &AccountInfo, quoter: &Pubkey) -> Result<Quote, ProgramError> {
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
    if msg_len != QUOTE_LEN
        || sig_off + 64 > d.len()
        || pk_off + 32 > d.len()
        || msg_off + QUOTE_LEN > d.len()
    {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    if &d[pk_off..pk_off + 32] != quoter.as_slice() {
        return Err(err(errors::BAD_QUOTE_SIGNATURE));
    }
    Quote::parse(&d[msg_off..msg_off + QUOTE_LEN])
}
