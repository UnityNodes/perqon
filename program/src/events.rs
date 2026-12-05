//! Events for the indexer (`Program data:` log lines). Layouts: INTERFACE.md.

use pinocchio::pubkey::Pubkey;

use crate::util::{Wr, emit};

pub const EV_FILL: u8 = 1;
pub const EV_CLOSE: u8 = 2;
pub const EV_EXERCISE: u8 = 3;
pub const EV_SETTLE: u8 = 4;
pub const EV_COLLECT: u8 = 5;
pub const EV_SHORT_VAULT: u8 = 6;
pub const EV_PAUSE_NOTED: u8 = 7;
pub const EV_DEPOSIT: u8 = 8;
pub const EV_WITHDRAW_REQUEST: u8 = 9;
pub const EV_CLAIM: u8 = 10;
pub const EV_ROLL: u8 = 11;
pub const EV_FEE_SWEEP: u8 = 12;
pub const EV_CONFIG_CHANGED: u8 = 13;
pub const EV_REBALANCE: u8 = 14;
pub const EV_JUNIOR: u8 = 15;
pub const EV_PERP_SEED: u8 = 16;
pub const EV_PERP_OPEN: u8 = 17;
pub const EV_PERP_FUNDING: u8 = 18;
pub const EV_PERP_SETTLE: u8 = 19;
pub const EV_PERP_LIQUIDATE: u8 = 20;

/// Builds an event in a stack buffer and logs it.
pub fn log(f: impl FnOnce(&mut Wr)) {
    let mut buf = [0u8; 256];
    let n = {
        let mut w = Wr::new(&mut buf);
        f(&mut w);
        w.len()
    };
    emit(&buf[..n]);
}

pub fn short_vault(position: &Pubkey, recorded: u64, actual: u64) {
    log(|w| {
        w.u8(EV_SHORT_VAULT);
        w.put(position);
        w.u64(recorded);
        w.u64(actual);
    });
}
