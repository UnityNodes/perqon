//! Reading xStock mints (Token-2022 with extensions).
//!
//! Layout checked on the mainnet NVDAx mint (2026-12-03): base mint 82 bytes,
//! account type byte at 165 (= 1 for a mint), TLV entries from 166, each
//! `u16 type, u16 len, value`. Types used here:
//! - 14 TransferHook: authority(32) + program_id(32)
//! - 25 ScaledUiAmountConfig: authority(32) + multiplier f64 + new_multiplier_effective_timestamp i64 + new_multiplier f64
//! - 26 PausableConfig: authority(32) + paused(1)

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::util::{Rd, TOKEN_2022_PROGRAM, err, errors};

pub const EXT_TRANSFER_HOOK: u16 = 14;
pub const EXT_SCALED_UI_AMOUNT: u16 = 25;
pub const EXT_PAUSABLE: u16 = 26;

pub const ONE_F64_BITS: u64 = 0x3FF0_0000_0000_0000;

pub struct MintInfo {
    pub decimals: u8,
    pub paused: bool,
    pub hook_set: bool,
    /// Effective UI multiplier now, as raw f64 bits (1.0 if the extension is absent).
    pub mult_bits: u64,
}

pub fn mint_info(mint: &AccountInfo, now: i64) -> Result<MintInfo, ProgramError> {
    if !mint.is_owned_by(&TOKEN_2022_PROGRAM) {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let d = mint.try_borrow_data()?;
    if d.len() < 82 || d[45] != 1 {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let mut info = MintInfo { decimals: d[44], paused: false, hook_set: false, mult_bits: ONE_F64_BITS };
    if d.len() <= 166 {
        return Ok(info);
    }
    if d[165] != 1 {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let mut i = 166usize;
    while i + 4 <= d.len() {
        let mut r = Rd::at(&d, i);
        let t = r.u16();
        let l = r.u16() as usize;
        if t == 0 {
            break;
        }
        let start = i + 4;
        let end = start + l;
        if end > d.len() {
            return Err(err(errors::BAD_ACCOUNT));
        }
        let v = &d[start..end];
        match t {
            EXT_PAUSABLE if l >= 33 => info.paused = v[32] != 0,
            EXT_TRANSFER_HOOK if l >= 64 => info.hook_set = v[32..64].iter().any(|b| *b != 0),
            EXT_SCALED_UI_AMOUNT if l >= 56 => {
                let mut r = Rd::at(v, 32);
                let mult = r.u64();
                let ts = r.i64();
                let new_mult = r.u64();
                info.mult_bits = if ts != 0 && now >= ts { new_mult } else { mult };
            }
            _ => {}
        }
        i = end;
    }
    Ok(info)
}
