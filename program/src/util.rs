//! Byte helpers, program ids, error codes and CPI wrappers.

use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::rent::Rent;

pub const SYSTEM_PROGRAM: Pubkey = [0u8; 32];
pub const TOKEN_PROGRAM: Pubkey = pinocchio_pubkey::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_PROGRAM: Pubkey =
    pinocchio_pubkey::pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const ATA_PROGRAM: Pubkey = pinocchio_pubkey::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
pub const ED25519_PROGRAM: Pubkey = pinocchio_pubkey::pubkey!("Ed25519SigVerify111111111111111111111111111");
pub const BPF_UPGRADEABLE_LOADER: Pubkey =
    pinocchio_pubkey::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

pub const USDC_DECIMALS: u8 = 6;
pub const TOKEN_UNIT: u128 = 100_000_000; // 10^8, xStocks decimals
pub const PRICE_ONE: u128 = 1_000_000_000_000; // share price scale 1e12

/// Custom error codes (`ProgramError::Custom`). Texts for the UI live in INTERFACE.md.
pub mod errors {
    pub const QUOTE_EXPIRED: u32 = 6000;
    pub const BAD_QUOTE_SIGNATURE: u32 = 6001;
    pub const WRONG_WALLET: u32 = 6002;
    pub const DESK_PAUSED: u32 = 6003;
    pub const MINT_PAUSED: u32 = 6004;
    pub const TRANSFER_HOOK_SET: u32 = 6005;
    pub const CAP_REACHED: u32 = 6006;
    pub const POOL_BUDGET_REACHED: u32 = 6007;
    pub const NO_INVENTORY: u32 = 6008;
    pub const OUTSIDE_WINDOW: u32 = 6009;
    pub const TOO_CLOSE_TO_EXPIRY: u32 = 6010;
    pub const ROLL_NOT_READY: u32 = 6011;
    pub const UNAUTHORIZED: u32 = 6012;
    pub const BAD_ACCOUNT: u32 = 6013;
    pub const BAD_STATE: u32 = 6014;
    pub const MARKET_DISABLED: u32 = 6015;
    pub const SIZE_OUT_OF_RANGE: u32 = 6016;
    pub const WRONG_EPOCH: u32 = 6017;
    pub const TRANCHE_LIMIT: u32 = 6018;
    pub const MATH_OVERFLOW: u32 = 6019;
    pub const BAD_PRICES: u32 = 6020;
    pub const INSUFFICIENT_SHARES: u32 = 6021;
    pub const NOTHING_TO_CLAIM: u32 = 6022;
    pub const BAD_QUOTE: u32 = 6023;
    pub const NOT_PAUSED: u32 = 6024;
    pub const STILL_PAUSED: u32 = 6025;
    pub const ROLL_TOO_EARLY: u32 = 6026;
    pub const INSUFFICIENT_FUNDS: u32 = 6027;
    pub const INSUFFICIENT_MARGIN: u32 = 6028;
}

#[inline(always)]
pub fn err(code: u32) -> ProgramError {
    ProgramError::Custom(code)
}

#[inline(always)]
pub fn require(cond: bool, code: u32) -> Result<(), ProgramError> {
    if cond { Ok(()) } else { Err(err(code)) }
}

// ---------------------------------------------------------------- bytes

/// Little-endian reader over a slice whose length the caller has checked.
pub struct Rd<'a> {
    d: &'a [u8],
    o: usize,
}

impl<'a> Rd<'a> {
    pub fn new(d: &'a [u8]) -> Self {
        Self { d, o: 0 }
    }
    pub fn at(d: &'a [u8], o: usize) -> Self {
        Self { d, o }
    }
    #[inline(always)]
    fn take<const N: usize>(&mut self) -> [u8; N] {
        let mut a = [0u8; N];
        a.copy_from_slice(&self.d[self.o..self.o + N]);
        self.o += N;
        a
    }
    pub fn u8(&mut self) -> u8 {
        self.take::<1>()[0]
    }
    pub fn u16(&mut self) -> u16 {
        u16::from_le_bytes(self.take())
    }
    pub fn u32(&mut self) -> u32 {
        u32::from_le_bytes(self.take())
    }
    pub fn u64(&mut self) -> u64 {
        u64::from_le_bytes(self.take())
    }
    pub fn i64(&mut self) -> i64 {
        i64::from_le_bytes(self.take())
    }
    pub fn key(&mut self) -> Pubkey {
        self.take()
    }
    pub fn arr<const N: usize>(&mut self) -> [u8; N] {
        self.take()
    }
    pub fn skip(&mut self, n: usize) {
        self.o += n;
    }
}

/// Little-endian writer into a slice whose length the caller has checked.
pub struct Wr<'a> {
    d: &'a mut [u8],
    o: usize,
}

impl<'a> Wr<'a> {
    pub fn new(d: &'a mut [u8]) -> Self {
        Self { d, o: 0 }
    }
    #[inline(always)]
    pub fn put(&mut self, b: &[u8]) {
        self.d[self.o..self.o + b.len()].copy_from_slice(b);
        self.o += b.len();
    }
    pub fn u8(&mut self, v: u8) {
        self.put(&[v]);
    }
    pub fn u16(&mut self, v: u16) {
        self.put(&v.to_le_bytes());
    }
    pub fn u32(&mut self, v: u32) {
        self.put(&v.to_le_bytes());
    }
    pub fn u64(&mut self, v: u64) {
        self.put(&v.to_le_bytes());
    }
    pub fn i64(&mut self, v: i64) {
        self.put(&v.to_le_bytes());
    }
    pub fn zeros(&mut self, n: usize) {
        for _ in 0..n {
            self.u8(0);
        }
    }
    pub fn len(&self) -> usize {
        self.o
    }
}

// ---------------------------------------------------------------- math

pub fn mul_div(a: u64, b: u64, c: u128) -> Result<u64, ProgramError> {
    if c == 0 {
        return Err(err(errors::MATH_OVERFLOW));
    }
    let v = (a as u128) * (b as u128) / c;
    u64::try_from(v).map_err(|_| err(errors::MATH_OVERFLOW))
}

pub fn bps(amount: u64, bps: u16) -> u64 {
    ((amount as u128) * (bps as u128) / 10_000) as u64
}

pub fn add(a: u64, b: u64) -> Result<u64, ProgramError> {
    a.checked_add(b).ok_or(err(errors::MATH_OVERFLOW))
}

// ---------------------------------------------------------------- token accounts

/// The fields of an SPL Token / Token-2022 account the program uses.
pub struct TokenAccount {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
}

pub fn token_account(ai: &AccountInfo, token_program: &Pubkey) -> Result<TokenAccount, ProgramError> {
    if !ai.is_owned_by(token_program) {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let d = ai.try_borrow_data()?;
    if d.len() < 165 || d[108] == 0 {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let mut r = Rd::new(&d);
    let mint = r.key();
    let owner = r.key();
    let amount = r.u64();
    Ok(TokenAccount { mint, owner, amount })
}

/// Token account that must belong to `owner` and hold `mint`.
pub fn token_account_of(
    ai: &AccountInfo,
    token_program: &Pubkey,
    mint: &Pubkey,
    owner: &Pubkey,
) -> Result<TokenAccount, ProgramError> {
    let t = token_account(ai, token_program)?;
    if &t.mint != mint || &t.owner != owner {
        return Err(err(errors::BAD_ACCOUNT));
    }
    Ok(t)
}

pub fn token_amount(ai: &AccountInfo, token_program: &Pubkey) -> Result<u64, ProgramError> {
    Ok(token_account(ai, token_program)?.amount)
}

pub fn check_key(ai: &AccountInfo, key: &Pubkey) -> Result<(), ProgramError> {
    require(ai.key() == key, errors::BAD_ACCOUNT)
}

// ---------------------------------------------------------------- CPI

pub fn transfer_checked(
    token_program: &AccountInfo,
    source: &AccountInfo,
    mint: &AccountInfo,
    dest: &AccountInfo,
    authority: &AccountInfo,
    amount: u64,
    decimals: u8,
    signers: &[Signer],
) -> Result<(), ProgramError> {
    if amount == 0 {
        return Ok(());
    }
    let mut data = [0u8; 10];
    data[0] = 12;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    data[9] = decimals;
    let metas = [
        AccountMeta::writable(source.key()),
        AccountMeta::readonly(mint.key()),
        AccountMeta::writable(dest.key()),
        AccountMeta::readonly_signer(authority.key()),
    ];
    let ix = Instruction { program_id: token_program.key(), accounts: &metas, data: &data };
    slice_invoke_signed(&ix, &[source, mint, dest, authority], signers)
}

pub fn close_token_account(
    token_program: &AccountInfo,
    account: &AccountInfo,
    dest: &AccountInfo,
    owner: &AccountInfo,
    signers: &[Signer],
) -> Result<(), ProgramError> {
    let data = [9u8];
    let metas = [
        AccountMeta::writable(account.key()),
        AccountMeta::writable(dest.key()),
        AccountMeta::readonly_signer(owner.key()),
    ];
    let ix = Instruction { program_id: token_program.key(), accounts: &metas, data: &data };
    slice_invoke_signed(&ix, &[account, dest, owner], signers)
}

/// Associated Token Account `CreateIdempotent`. The ATA program checks the address.
pub fn create_ata(
    payer: &AccountInfo,
    ata: &AccountInfo,
    owner: &AccountInfo,
    mint: &AccountInfo,
    system: &AccountInfo,
    token_program: &AccountInfo,
    ata_program: &AccountInfo,
) -> Result<(), ProgramError> {
    let data = [1u8];
    let metas = [
        AccountMeta::writable_signer(payer.key()),
        AccountMeta::writable(ata.key()),
        AccountMeta::readonly(owner.key()),
        AccountMeta::readonly(mint.key()),
        AccountMeta::readonly(system.key()),
        AccountMeta::readonly(token_program.key()),
    ];
    let ix = Instruction { program_id: ata_program.key(), accounts: &metas, data: &data };
    slice_invoke_signed(&ix, &[payer, ata, owner, mint, system, token_program], &[])
}

/// Creates a program-owned PDA. Works even if someone pre-funded the address.
pub fn create_pda(
    payer: &AccountInfo,
    pda: &AccountInfo,
    space: usize,
    owner: &Pubkey,
    signer: Signer,
) -> Result<(), ProgramError> {
    if pda.is_owned_by(owner) {
        return Err(err(errors::BAD_STATE));
    }
    let rent = Rent::get()?.minimum_balance(space);
    let signers = [signer];
    if pda.lamports() == 0 {
        let mut data = [0u8; 52];
        data[4..12].copy_from_slice(&rent.to_le_bytes());
        data[12..20].copy_from_slice(&(space as u64).to_le_bytes());
        data[20..52].copy_from_slice(owner);
        let metas = [AccountMeta::writable_signer(payer.key()), AccountMeta::writable_signer(pda.key())];
        let ix = Instruction { program_id: &SYSTEM_PROGRAM, accounts: &metas, data: &data };
        return slice_invoke_signed(&ix, &[payer, pda], &signers);
    }
    if !pda.is_owned_by(&SYSTEM_PROGRAM) || !pda.data_is_empty() {
        return Err(err(errors::BAD_ACCOUNT));
    }
    let have = pda.lamports();
    if have < rent {
        let mut data = [0u8; 12];
        data[0] = 2;
        data[4..12].copy_from_slice(&(rent - have).to_le_bytes());
        let metas = [AccountMeta::writable_signer(payer.key()), AccountMeta::writable(pda.key())];
        let ix = Instruction { program_id: &SYSTEM_PROGRAM, accounts: &metas, data: &data };
        slice_invoke_signed(&ix, &[payer, pda], &[])?;
    }
    let mut data = [0u8; 12];
    data[0] = 8;
    data[4..12].copy_from_slice(&(space as u64).to_le_bytes());
    let metas = [AccountMeta::writable_signer(pda.key())];
    let ix = Instruction { program_id: &SYSTEM_PROGRAM, accounts: &metas, data: &data };
    slice_invoke_signed(&ix, &[pda], &signers)?;
    let mut data = [0u8; 36];
    data[0] = 1;
    data[4..36].copy_from_slice(owner);
    let ix = Instruction { program_id: &SYSTEM_PROGRAM, accounts: &metas, data: &data };
    slice_invoke_signed(&ix, &[pda], &signers)
}

// ---------------------------------------------------------------- events

pub fn emit(buf: &[u8]) {
    pinocchio::log::sol_log_data(&[buf]);
}
