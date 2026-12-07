//! Vita program tests in LiteSVM against mainnet clones: the real NVDAx, AAPLx,
//! SPYx and USDC mint accounts and the mainnet Token-2022 and ATA binaries
//! (dumped by `scripts/fixtures.sh`). Token balances are written straight into
//! the token accounts because the mint authorities are not ours.
//!
//! Env: VITA_FIXTURES (dir with the dumps), VITA_SO (built program).

use std::str::FromStr;

use base64::Engine;
use litesvm::LiteSVM;
use litesvm::types::TransactionResult;
use solana_account::Account;
use solana_clock::Clock;
use solana_instruction::error::InstructionError;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

// ---------------------------------------------------------------- ids

fn pk(s: &str) -> Pubkey {
    Pubkey::from_str(s).unwrap()
}
fn program_id() -> Pubkey {
    Pubkey::new_from_array(vita::ID)
}
fn t22() -> Pubkey {
    pk("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")
}
fn token() -> Pubkey {
    pk("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
}
fn ata_program() -> Pubkey {
    pk("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
}
fn system() -> Pubkey {
    Pubkey::default()
}
fn ed25519() -> Pubkey {
    pk("Ed25519SigVerify111111111111111111111111111")
}
fn ix_sysvar() -> Pubkey {
    pk("Sysvar1nstructions1111111111111111111111111")
}
fn loader() -> Pubkey {
    pk("BPFLoaderUpgradeab1e11111111111111111111111")
}
const NVDAX: &str = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const AAPLX: &str = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
const SPYX: &str = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const USDC: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &program_id()).0
}
fn config_pda() -> Pubkey {
    pda(&[b"config"])
}
fn pool_pda() -> Pubkey {
    pda(&[b"pool"])
}
fn market_pda(mint: &Pubkey) -> Pubkey {
    pda(&[b"market", mint.as_ref()])
}
fn position_pda(id: &[u8; 16]) -> Pubkey {
    pda(&[b"pos", id])
}
fn member_pda(owner: &Pubkey) -> Pubkey {
    pda(&[b"member", owner.as_ref()])
}
fn epoch_pda(n: u32) -> Pubkey {
    pda(&[b"epoch", &n.to_le_bytes()])
}
fn ata(owner: &Pubkey, mint: &Pubkey, token_program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[owner.as_ref(), token_program.as_ref(), mint.as_ref()], &ata_program()).0
}

// ---------------------------------------------------------------- byte reads

fn u64_at(d: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}
fn u32_at(d: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(d[o..o + 4].try_into().unwrap())
}
fn i64_at(d: &[u8], o: usize) -> i64 {
    i64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}

const T0: i64 = 1_796_400_000; // Thu 2026-12-03 ~19:20 UTC
const USDC1: u64 = 1_000_000;
const TOK: u64 = 100_000_000; // 1.0 xStock in raw units

// ---------------------------------------------------------------- env

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    quoter: Keypair,
    operator: Keypair,
    alice: Keypair,
    bob: Keypair,
    usdc: Pubkey,
    nvdax: Pubkey,
    next_id: u64,
}

struct Q {
    mint: Pubkey,
    action: u8,
    strike: u64,
    size: u64,
    expiry: i64,
    premium: u64,
    wallet: Pubkey,
    epoch: u32,
    valid_until: i64,
    id: [u8; 16],
    position: Pubkey,
}

impl Q {
    fn encode(&self) -> Vec<u8> {
        let mut v = Vec::with_capacity(190);
        v.push(1);
        v.extend_from_slice(program_id().as_ref());
        v.extend_from_slice(self.mint.as_ref());
        v.push(self.action);
        v.extend_from_slice(&self.strike.to_le_bytes());
        v.extend_from_slice(&self.size.to_le_bytes());
        v.extend_from_slice(&self.expiry.to_le_bytes());
        v.extend_from_slice(&self.premium.to_le_bytes());
        v.extend_from_slice(self.wallet.as_ref());
        v.extend_from_slice(&self.epoch.to_le_bytes());
        v.extend_from_slice(&self.valid_until.to_le_bytes());
        v.extend_from_slice(&self.id);
        v.extend_from_slice(self.position.as_ref());
        assert_eq!(v.len(), 190);
        v
    }
}

fn ed25519_ix(signer: &Keypair, msg: &[u8]) -> Instruction {
    let sig = signer.sign_message(msg);
    let mut d = Vec::with_capacity(112 + msg.len());
    d.extend_from_slice(&[1, 0]);
    for v in [48u16, u16::MAX, 16, u16::MAX, 112, msg.len() as u16, u16::MAX] {
        d.extend_from_slice(&v.to_le_bytes());
    }
    d.extend_from_slice(signer.pubkey().as_ref());
    d.extend_from_slice(sig.as_ref());
    d.extend_from_slice(msg);
    Instruction { program_id: ed25519(), accounts: vec![], data: d }
}

fn code(r: &TransactionResult) -> Option<u32> {
    match r {
        Ok(_) => None,
        Err(f) => match &f.err {
            TransactionError::InstructionError(_, InstructionError::Custom(c)) => Some(*c),
            other => panic!("unexpected error {other:?}\n{:#?}", f.meta.logs),
        },
    }
}

fn expect_code(r: TransactionResult, c: u32) {
    match &r {
        Ok(m) => panic!("expected error {c}, got success\n{:#?}", m.logs),
        Err(f) => assert_eq!(code(&r), Some(c), "logs: {:#?}", f.meta.logs),
    }
}

fn ok(r: TransactionResult) -> litesvm::types::TransactionMetadata {
    match r {
        Ok(m) => m,
        Err(f) => panic!("tx failed: {:?}\n{:#?}", f.err, f.meta.logs),
    }
}

fn events(m: &litesvm::types::TransactionMetadata) -> Vec<Vec<u8>> {
    m.logs
        .iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .map(|b| base64::engine::general_purpose::STANDARD.decode(b).unwrap())
        .collect()
}

impl Env {
    fn new() -> Self {
        let fixtures = std::env::var("VITA_FIXTURES").expect("VITA_FIXTURES");
        let so = std::env::var("VITA_SO").expect("VITA_SO");
        let mut svm = LiteSVM::new();
        // Mainnet Token-2022 and ATA, so the real xStock extensions behave as on mainnet.
        svm.add_program(t22(), &std::fs::read(format!("{fixtures}/token2022.so")).unwrap()).unwrap();
        svm.add_program(ata_program(), &std::fs::read(format!("{fixtures}/ata.so")).unwrap()).unwrap();
        svm.add_program(program_id(), &std::fs::read(&so).unwrap()).unwrap();
        for m in [NVDAX, AAPLX, SPYX, USDC] {
            let v: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(format!("{fixtures}/{m}.json")).unwrap()).unwrap();
            let a = &v["account"];
            let data = base64::engine::general_purpose::STANDARD.decode(a["data"][0].as_str().unwrap()).unwrap();
            svm.set_account(
                pk(m),
                Account {
                    lamports: a["lamports"].as_u64().unwrap(),
                    data,
                    owner: pk(a["owner"].as_str().unwrap()),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
        }
        let mut env = Env {
            svm,
            admin: Keypair::new(),
            quoter: Keypair::new(),
            operator: Keypair::new(),
            alice: Keypair::new(),
            bob: Keypair::new(),
            usdc: pk(USDC),
            nvdax: pk(NVDAX),
            next_id: 1,
        };
        for k in [&env.admin, &env.operator, &env.alice, &env.bob] {
            env.svm.airdrop(&k.pubkey(), 100_000_000_000).unwrap();
        }
        env.set_time(T0);
        // The admin is the program's upgrade authority (init_config checks it).
        let (pd, _) = Pubkey::find_program_address(&[program_id().as_ref()], &loader());
        let mut acc = env.svm.get_account(&pd).unwrap();
        acc.data[12] = 1;
        acc.data[13..45].copy_from_slice(env.admin.pubkey().as_ref());
        env.svm.set_account(pd, acc).unwrap();
        env
    }

    fn set_time(&mut self, t: i64) {
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp = t;
        c.slot += 10;
        self.svm.set_sysvar(&c);
    }
    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    fn send(&mut self, ixs: &[Instruction], payer: &Keypair, extra: &[&Keypair]) -> TransactionResult {
        let mut signers: Vec<&Keypair> = vec![payer];
        signers.extend_from_slice(extra);
        let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &signers, self.svm.latest_blockhash());
        let r = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        r
    }

    fn data(&self, key: &Pubkey) -> Vec<u8> {
        self.svm.get_account(key).map(|a| a.data).unwrap_or_default()
    }
    fn exists(&self, key: &Pubkey) -> bool {
        self.svm.get_account(key).map(|a| a.lamports > 0).unwrap_or(false)
    }
    fn balance(&self, token_acc: &Pubkey) -> u64 {
        let d = self.data(token_acc);
        if d.len() < 72 { 0 } else { u64_at(&d, 64) }
    }

    /// Creates the owner's ATA (if needed) and writes `amount` into it.
    fn fund(&mut self, owner: &Pubkey, mint: &Pubkey, amount: u64) -> Pubkey {
        let tp = if *mint == self.usdc { token() } else { t22() };
        let a = ata(owner, mint, &tp);
        if !self.exists(&a) {
            let ix = Instruction {
                program_id: ata_program(),
                accounts: vec![
                    AccountMeta::new(self.admin.pubkey(), true),
                    AccountMeta::new(a, false),
                    AccountMeta::new_readonly(*owner, false),
                    AccountMeta::new_readonly(*mint, false),
                    AccountMeta::new_readonly(system(), false),
                    AccountMeta::new_readonly(tp, false),
                ],
                data: vec![1],
            };
            let admin = self.admin.insecure_clone();
            ok(self.send(&[ix], &admin, &[]));
        }
        let mut acc = self.svm.get_account(&a).unwrap();
        acc.data[64..72].copy_from_slice(&amount.to_le_bytes());
        self.svm.set_account(a, acc).unwrap();
        a
    }

    fn pool_usdc(&self) -> Pubkey {
        ata(&pool_pda(), &self.usdc, &token())
    }
    fn pool_tok(&self, mint: &Pubkey) -> Pubkey {
        ata(&pool_pda(), mint, &t22())
    }
    fn pool(&self) -> Vec<u8> {
        self.data(&pool_pda())
    }
    fn epoch(&self) -> u32 {
        u32_at(&self.pool(), 4)
    }

    /// Writes a TLV extension field of a mint (to simulate issuer actions).
    fn patch_mint_ext(&mut self, mint: &Pubkey, ext: u16, off: usize, bytes: &[u8]) {
        let mut acc = self.svm.get_account(mint).unwrap();
        let mut i = 166;
        loop {
            let t = u16::from_le_bytes([acc.data[i], acc.data[i + 1]]);
            let l = u16::from_le_bytes([acc.data[i + 2], acc.data[i + 3]]) as usize;
            if t == ext {
                acc.data[i + 4 + off..i + 4 + off + bytes.len()].copy_from_slice(bytes);
                break;
            }
            assert!(t != 0, "extension {ext} not found");
            i += 4 + l;
        }
        self.svm.set_account(*mint, acc).unwrap();
    }

    // ------------------------------------------------------------ admin ixs

    fn init_ix(&self, admin: &Pubkey, epoch_end: i64) -> Instruction {
        let mut d = vec![0u8];
        d.extend_from_slice(self.quoter.pubkey().as_ref());
        d.extend_from_slice(self.operator.pubkey().as_ref());
        d.extend_from_slice(&500u16.to_le_bytes());
        d.extend_from_slice(&epoch_end.to_le_bytes());
        let (pd, _) = Pubkey::find_program_address(&[program_id().as_ref()], &loader());
        Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(*admin, true),
                AccountMeta::new(config_pda(), false),
                AccountMeta::new(pool_pda(), false),
                AccountMeta::new_readonly(self.usdc, false),
                AccountMeta::new(self.pool_usdc(), false),
                AccountMeta::new_readonly(token(), false),
                AccountMeta::new_readonly(ata_program(), false),
                AccountMeta::new_readonly(system(), false),
                AccountMeta::new_readonly(pd, false),
            ],
            data: d,
        }
    }

    fn set_market_ix(&self, mint: &Pubkey, enabled: bool, min: u64, max: u64) -> Instruction {
        let mut d = vec![2u8, enabled as u8];
        d.extend_from_slice(&min.to_le_bytes());
        d.extend_from_slice(&max.to_le_bytes());
        Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(self.admin.pubkey(), true),
                AccountMeta::new(config_pda(), false),
                AccountMeta::new(market_pda(mint), false),
                AccountMeta::new_readonly(*mint, false),
                AccountMeta::new_readonly(pool_pda(), false),
                AccountMeta::new(self.pool_tok(mint), false),
                AccountMeta::new_readonly(t22(), false),
                AccountMeta::new_readonly(ata_program(), false),
                AccountMeta::new_readonly(system(), false),
            ],
            data: d,
        }
    }

    fn admin_ix(&self, tag: u8, args: &[u8]) -> Instruction {
        let mut d = vec![tag];
        d.extend_from_slice(args);
        Instruction {
            program_id: program_id(),
            accounts: vec![AccountMeta::new(self.admin.pubkey(), true), AccountMeta::new(config_pda(), false)],
            data: d,
        }
    }

    fn junior_ix(&self, tag: u8, args: &[u8]) -> Instruction {
        let mut d = vec![tag];
        d.extend_from_slice(args);
        let admin = self.admin.pubkey();
        let mut accounts =
            vec![AccountMeta::new(admin, true), AccountMeta::new_readonly(config_pda(), false), AccountMeta::new(pool_pda(), false)];
        if tag != 15 {
            accounts.extend([
                AccountMeta::new(ata(&admin, &self.usdc, &token()), false),
                AccountMeta::new(self.pool_usdc(), false),
                AccountMeta::new_readonly(self.usdc, false),
                AccountMeta::new_readonly(token(), false),
            ]);
        }
        Instruction { program_id: program_id(), accounts, data: d }
    }

    fn markets(&self) -> Vec<Pubkey> {
        vec![pk(NVDAX), pk(AAPLX), pk(SPYX)]
    }

    fn roll_ix(&self, next_end: i64, prices: &[u64]) -> Instruction {
        let mut d = vec![17u8];
        d.extend_from_slice(&next_end.to_le_bytes());
        d.extend_from_slice(&[7u8; 32]);
        d.push(prices.len() as u8);
        for p in prices {
            d.extend_from_slice(&p.to_le_bytes());
        }
        let mut accounts = vec![
            AccountMeta::new(self.operator.pubkey(), true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool_pda(), false),
            AccountMeta::new(epoch_pda(self.epoch()), false),
            AccountMeta::new_readonly(self.pool_usdc(), false),
            AccountMeta::new_readonly(system(), false),
        ];
        for m in self.markets().iter().take(prices.len()) {
            accounts.push(AccountMeta::new(market_pda(m), false));
            accounts.push(AccountMeta::new_readonly(self.pool_tok(m), false));
        }
        Instruction { program_id: program_id(), accounts, data: d }
    }

    fn roll(&mut self) -> TransactionResult {
        let next_end = self.now() + 7 * 86_400;
        let ix = self.roll_ix(next_end, &[180 * USDC1, 230 * USDC1, 680 * USDC1]);
        let op = self.operator.insecure_clone();
        self.send(&[ix], &op, &[])
    }

    /// Init, three markets, 200 USDC junior, first roll. Pool is in epoch 1.
    fn ready() -> Self {
        let mut env = Env::new();
        let admin = env.admin.insecure_clone();
        let ix = env.init_ix(&admin.pubkey(), T0 + 600);
        ok(env.send(&[ix], &admin, &[]));
        for m in env.markets() {
            let ix = env.set_market_ix(&m, true, TOK / 100, TOK / 10);
            ok(env.send(&[ix], &admin, &[]));
        }
        env.fund(&admin.pubkey(), &pk(USDC), 10_000 * USDC1);
        let ix = env.junior_ix(14, &(200 * USDC1).to_le_bytes());
        ok(env.send(&[ix], &admin, &[]));
        env.set_time(T0 + 601);
        ok(env.roll());
        assert_eq!(env.epoch(), 1);
        let alice = env.alice.pubkey();
        let bob = env.bob.pubkey();
        env.fund(&alice, &pk(USDC), 1_000 * USDC1);
        env.fund(&alice, &pk(NVDAX), TOK);
        env.fund(&bob, &pk(USDC), 1_000 * USDC1);
        env
    }

    // ------------------------------------------------------------ trading ixs

    fn quote(&mut self, wallet: &Pubkey, action: u8, strike: u64, size: u64, premium: u64, expiry: i64) -> Q {
        let mut id = [0u8; 16];
        id[..8].copy_from_slice(&self.next_id.to_le_bytes());
        id[8..].copy_from_slice(&wallet.as_ref()[..8]);
        self.next_id += 1;
        Q {
            mint: self.nvdax,
            action,
            strike,
            size,
            expiry,
            premium,
            wallet: *wallet,
            epoch: self.epoch(),
            valid_until: self.now() + 45,
            id,
            position: Pubkey::default(),
        }
    }

    fn trade_accounts(&self, user: &Pubkey, position: &Pubkey, mint: &Pubkey) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new(*user, true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(market_pda(mint), false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new_readonly(self.usdc, false),
            AccountMeta::new(*position, false),
            AccountMeta::new(ata(position, mint, &t22()), false),
            AccountMeta::new(ata(position, &self.usdc, &token()), false),
            AccountMeta::new(pool_pda(), false),
            AccountMeta::new(self.pool_usdc(), false),
            AccountMeta::new(self.pool_tok(mint), false),
            AccountMeta::new(ata(user, mint, &t22()), false),
            AccountMeta::new(ata(user, &self.usdc, &token()), false),
            AccountMeta::new_readonly(t22(), false),
            AccountMeta::new_readonly(token(), false),
            AccountMeta::new_readonly(ata_program(), false),
            AccountMeta::new_readonly(system(), false),
            AccountMeta::new_readonly(ix_sysvar(), false),
        ]
    }

    fn fill_ixs(&self, q: &Q, signer: &Keypair) -> Vec<Instruction> {
        let pos = if q.action == 4 { q.position } else { position_pda(&q.id) };
        let tag = if q.action == 4 { 5 } else { 4 };
        vec![
            ed25519_ix(signer, &q.encode()),
            Instruction { program_id: program_id(), accounts: self.trade_accounts(&q.wallet, &pos, &q.mint), data: vec![tag] },
        ]
    }

    fn fill_as(&mut self, q: &Q, user: &Keypair) -> TransactionResult {
        let quoter = self.quoter.insecure_clone();
        let ixs = self.fill_ixs(q, &quoter);
        self.send(&ixs, user, &[])
    }

    fn exercise_ix(&self, signer: &Pubkey, position: &Pubkey) -> Instruction {
        let p = self.data(position);
        let user = Pubkey::try_from(&p[56..88]).unwrap();
        let mint = Pubkey::try_from(&p[24..56]).unwrap();
        let mut a = self.trade_accounts(&user, position, &mint);
        a[0] = AccountMeta::new(*signer, true);
        a.truncate(15);
        Instruction { program_id: program_id(), accounts: a, data: vec![6] }
    }

    fn finish_ix(&self, caller: &Pubkey, position: &Pubkey, settle: bool) -> Instruction {
        let p = self.data(position);
        let user = Pubkey::try_from(&p[56..88]).unwrap();
        let mint = Pubkey::try_from(&p[24..56]).unwrap();
        let t = self.trade_accounts(&user, position, &mint);
        let mut a = vec![AccountMeta::new(*caller, true)];
        a.extend_from_slice(&t[1..11]);
        a.push(AccountMeta::new(user, false));
        a.extend_from_slice(&t[11..17]);
        Instruction { program_id: program_id(), accounts: a, data: vec![if settle { 9 } else { 10 }] }
    }

    fn note_ix(&self, position: &Pubkey, paused: bool) -> Instruction {
        let p = self.data(position);
        let mint = Pubkey::try_from(&p[24..56]).unwrap();
        Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(*position, false),
                AccountMeta::new_readonly(mint, false),
                AccountMeta::new_readonly(config_pda(), false),
            ],
            data: vec![if paused { 7 } else { 8 }],
        }
    }

    fn member_ix(&self, tag: u8, owner: &Pubkey, args: &[u8], epoch_record: Option<Pubkey>) -> Instruction {
        let mut d = vec![tag];
        d.extend_from_slice(args);
        let er = epoch_record.unwrap_or(pool_pda());
        let mut accounts = vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool_pda(), false),
            AccountMeta::new(member_pda(owner), false),
            AccountMeta::new_readonly(er, false),
        ];
        if tag != 12 {
            accounts.extend([
                AccountMeta::new(ata(owner, &self.usdc, &token()), false),
                AccountMeta::new(self.pool_usdc(), false),
                AccountMeta::new_readonly(self.usdc, false),
                AccountMeta::new_readonly(token(), false),
            ]);
        }
        if tag == 11 {
            accounts.push(AccountMeta::new_readonly(system(), false));
        }
        Instruction { program_id: program_id(), accounts, data: d }
    }

    fn rebalance_ix(&self, side: u8, tokens: u64, usdc: u64) -> Instruction {
        let op = self.operator.pubkey();
        let mut d = vec![18u8, side];
        d.extend_from_slice(&tokens.to_le_bytes());
        d.extend_from_slice(&usdc.to_le_bytes());
        d.extend_from_slice(&[9u8; 64]);
        Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(op, true),
                AccountMeta::new_readonly(config_pda(), false),
                AccountMeta::new_readonly(market_pda(&self.nvdax), false),
                AccountMeta::new_readonly(self.nvdax, false),
                AccountMeta::new_readonly(self.usdc, false),
                AccountMeta::new(pool_pda(), false),
                AccountMeta::new(self.pool_usdc(), false),
                AccountMeta::new(self.pool_tok(&self.nvdax), false),
                AccountMeta::new(ata(&op, &self.usdc, &token()), false),
                AccountMeta::new(ata(&op, &self.nvdax, &t22()), false),
                AccountMeta::new_readonly(t22(), false),
                AccountMeta::new_readonly(token(), false),
            ],
            data: d,
        }
    }

    fn state(&self, position: &Pubkey) -> u8 {
        self.data(position)[5]
    }
}

fn usdc_of(env: &Env, k: &Keypair) -> u64 {
    env.balance(&ata(&k.pubkey(), &env.usdc, &token()))
}
fn nvdax_of(env: &Env, k: &Keypair) -> u64 {
    env.balance(&ata(&k.pubkey(), &env.nvdax, &t22()))
}

// ================================================================ tests

#[test]
fn init_only_by_upgrade_authority_and_once() {
    let mut env = Env::new();
    let alice = env.alice.insecure_clone();
    let ix = env.init_ix(&alice.pubkey(), T0 + 600);
    expect_code(env.send(&[ix], &alice, &[]), 6012);
    let admin = env.admin.insecure_clone();
    let ix = env.init_ix(&admin.pubkey(), T0 + 600);
    ok(env.send(&[ix], &admin, &[]));
    let ix = env.init_ix(&admin.pubkey(), T0 + 900);
    expect_code(env.send(&[ix], &admin, &[]), 6014);
}

#[test]
fn covered_call_exercised_by_pool_then_settled() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let bob = env.bob.insecure_clone();
    let expiry = env.now() + 2 * 3_600;
    // Alice writes 0.05 NVDAx call at 200 USDC/token for 0.40 USDC premium.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let pos = position_pda(&q.id);
    let (a_usdc, a_tok, p_usdc) = (usdc_of(&env, &alice), nvdax_of(&env, &alice), env.balance(&env.pool_usdc()));

    // The whole fill transaction must fit a legacy packet (1232 bytes).
    let quoter = env.quoter.insecure_clone();
    let ixs = env.fill_ixs(&q, &quoter);
    let tx = Transaction::new_signed_with_payer(&ixs, Some(&alice.pubkey()), &[&alice], env.svm.latest_blockhash());
    let size = tx.message.serialize().len() + 1 + 64;
    println!("fill tx size: {size} bytes");
    assert!(size <= 1232, "fill tx is {size} bytes");

    let m = ok(env.fill_as(&q, &alice));
    println!("fill CU: {}", m.compute_units_consumed);
    let ev = events(&m);
    assert!(ev.iter().any(|e| e[0] == 1 && e.len() == 1 + 96 + 1 + 8 * 6 + 4 + 8), "Fill event");

    let fee = 400_000 * 500 / 10_000;
    assert_eq!(usdc_of(&env, &alice), a_usdc + 400_000 - fee);
    assert_eq!(nvdax_of(&env, &alice), a_tok - 5_000_000);
    assert_eq!(env.balance(&env.pool_usdc()), p_usdc - (400_000 - fee));
    assert_eq!(env.balance(&ata(&pos, &env.nvdax, &t22())), 5_000_000);
    let p = env.data(&pos);
    assert_eq!(p[5], 0);
    assert_eq!(u64_at(&p, 168), 10 * USDC1, "strike_usdc = 200 x 0.05");
    assert_eq!(u32_at(&env.pool(), 144), 1, "open positions");

    // Exercise before expiry: outside the window.
    let op = env.operator.insecure_clone();
    let ix = env.exercise_ix(&op.pubkey(), &pos);
    expect_code(env.send(&[ix], &op, &[]), 6009);
    // Only the operator exercises for the pool.
    env.set_time(expiry + 600);
    let ix = env.exercise_ix(&bob.pubkey(), &pos);
    expect_code(env.send(&[ix], &bob, &[]), 6012);
    let ix = env.exercise_ix(&op.pubkey(), &pos);
    ok(env.send(&[ix], &op, &[]));
    assert_eq!(env.state(&pos), 1);
    assert_eq!(env.balance(&ata(&pos, &env.usdc, &token())), 10 * USDC1);

    // Anyone settles.
    let a_lamports = env.svm.get_balance(&alice.pubkey()).unwrap();
    let ix = env.finish_ix(&bob.pubkey(), &pos, true);
    let m = ok(env.send(&[ix], &bob, &[]));
    println!("settle CU: {}", m.compute_units_consumed);
    assert_eq!(env.state(&pos), 2);
    assert_eq!(env.balance(&env.pool_tok(&env.nvdax)), 5_000_000, "pool got the tokens");
    assert_eq!(usdc_of(&env, &alice), a_usdc + 400_000 - fee + 10 * USDC1, "alice got the strike");
    assert!(!env.exists(&ata(&pos, &env.nvdax, &t22())), "token vault closed");
    assert!(!env.exists(&ata(&pos, &env.usdc, &token())), "usdc vault closed");
    assert!(env.svm.get_balance(&alice.pubkey()).unwrap() > a_lamports, "vault rent back to alice");
    assert_eq!(u32_at(&env.pool(), 144), 0);
}

#[test]
fn cash_secured_put_collects_after_window() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let bob = env.bob.insecure_clone();
    let expiry = env.now() + 3 * 3_600;
    let q = env.quote(&alice.pubkey(), 1, 180 * USDC1, 5_000_000, 300_000, expiry);
    let pos = position_pda(&q.id);
    let a0 = usdc_of(&env, &alice);
    ok(env.fill_as(&q, &alice));
    let fee = 300_000 * 500 / 10_000;
    assert_eq!(usdc_of(&env, &alice), a0 - 9 * USDC1 + 300_000 - fee);
    assert_eq!(env.balance(&ata(&pos, &env.usdc, &token())), 9 * USDC1);

    env.set_time(expiry + 1_800);
    let ix = env.finish_ix(&bob.pubkey(), &pos, false);
    expect_code(env.send(&[ix], &bob, &[]), 6009);
    env.set_time(expiry + 3_601);
    let ix = env.finish_ix(&bob.pubkey(), &pos, false);
    ok(env.send(&[ix], &bob, &[]));
    assert_eq!(env.state(&pos), 3);
    assert_eq!(usdc_of(&env, &alice), a0 + 300_000 - fee);
}

#[test]
fn a_position_only_settles_against_its_own_market() {
    // Collect and close are open to anyone holding a consistent set of accounts for *some* market. Without a
    // position-to-mint check a put on NVDAx could be closed or collected with AAPLx's market accounts, which
    // decrements AAPLx's open interest and leaves NVDAx's inflated.
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let bob = env.bob.insecure_clone();
    let (nvda, aapl) = (pk(NVDAX), pk(AAPLX));
    let oi = |env: &Env, m: &Pubkey| u64_at(&env.data(&market_pda(m)), 96);
    let expiry = env.now() + 3 * 3_600;
    let q = env.quote(&alice.pubkey(), 1, 180 * USDC1, 5_000_000, 300_000, expiry);
    let pos = position_pda(&q.id);
    ok(env.fill_as(&q, &alice));
    assert_eq!(oi(&env, &nvda), 5_000_000);
    let other_market = |env: &Env, mut ix: Instruction| {
        ix.accounts[2] = AccountMeta::new(market_pda(&aapl), false);
        ix.accounts[3] = AccountMeta::new_readonly(aapl, false);
        ix.accounts[10] = AccountMeta::new(env.pool_tok(&aapl), false);
        ix
    };

    let mut c = env.quote(&alice.pubkey(), 4, 180 * USDC1, 5_000_000, 100_000, expiry);
    c.position = pos;
    let ixs = env.fill_ixs(&c, &env.quoter.insecure_clone());
    let wrong = vec![ixs[0].clone(), other_market(&env, ixs[1].clone())];
    expect_code(env.send(&wrong, &alice, &[]), 6013);
    assert_eq!(env.state(&pos), 0, "still open");

    env.set_time(expiry + 3_601);
    let ix = other_market(&env, env.finish_ix(&bob.pubkey(), &pos, false));
    expect_code(env.send(&[ix], &bob, &[]), 6013);
    assert_eq!(oi(&env, &nvda), 5_000_000);
    assert_eq!(oi(&env, &aapl), 0);

    let ix = env.finish_ix(&bob.pubkey(), &pos, false);
    ok(env.send(&[ix], &bob, &[]));
    assert_eq!(oi(&env, &nvda), 0);
}

#[test]
fn bought_put_exercised_by_user() {
    let mut env = Env::ready();
    let bob = env.bob.insecure_clone();
    env.fund(&bob.pubkey(), &pk(NVDAX), 5_000_000);
    let expiry = env.now() + 3_600;
    let q = env.quote(&bob.pubkey(), 3, 180 * USDC1, 5_000_000, 250_000, expiry);
    let pos = position_pda(&q.id);
    let (b0, p0) = (usdc_of(&env, &bob), env.balance(&env.pool_usdc()));
    ok(env.fill_as(&q, &bob));
    assert_eq!(usdc_of(&env, &bob), b0 - 250_000);
    assert_eq!(env.balance(&env.pool_usdc()), p0 + 250_000 - 9 * USDC1);
    assert_eq!(u64_at(&env.pool(), 104), 9 * USDC1, "locked");

    env.set_time(expiry + 60);
    let ix = env.exercise_ix(&bob.pubkey(), &pos);
    ok(env.send(&[ix], &bob, &[]));
    assert_eq!(nvdax_of(&env, &bob), 0);
    let alice = env.alice.insecure_clone();
    let ix = env.finish_ix(&alice.pubkey(), &pos, true);
    ok(env.send(&[ix], &alice, &[]));
    assert_eq!(usdc_of(&env, &bob), b0 - 250_000 + 9 * USDC1);
    assert_eq!(env.balance(&env.pool_tok(&env.nvdax)), 5_000_000);
    assert_eq!(u64_at(&env.pool(), 104), 0, "unlocked");
}

#[test]
fn bought_call_needs_pool_inventory() {
    let mut env = Env::ready();
    let bob = env.bob.insecure_clone();
    let expiry = env.now() + 3_600;
    let q = env.quote(&bob.pubkey(), 2, 200 * USDC1, 5_000_000, 200_000, expiry);
    expect_code(env.fill_as(&q, &bob), 6008);

    // The operator sells the pool 0.1 NVDAx for 18 USDC (fallback rebalance).
    let op = env.operator.insecure_clone();
    env.fund(&op.pubkey(), &pk(NVDAX), TOK / 10);
    env.fund(&op.pubkey(), &pk(USDC), 0);
    let ix = env.rebalance_ix(0, TOK / 10, 18 * USDC1);
    ok(env.send(&[ix], &op, &[]));
    assert_eq!(env.balance(&env.pool_tok(&env.nvdax)), TOK / 10);
    let ix = env.rebalance_ix(0, TOK / 10, 201 * USDC1);
    expect_code(env.send(&[ix], &op, &[]), 6006);

    let q = env.quote(&bob.pubkey(), 2, 200 * USDC1, 5_000_000, 200_000, expiry);
    let pos = position_pda(&q.id);
    ok(env.fill_as(&q, &bob));
    assert_eq!(env.balance(&env.pool_tok(&env.nvdax)), TOK / 10 - 5_000_000);
    // Not exercised: tokens go back to the pool after the window.
    env.set_time(expiry + 3_601);
    let ix = env.finish_ix(&bob.pubkey(), &pos, false);
    ok(env.send(&[ix], &bob, &[]));
    assert_eq!(env.balance(&env.pool_tok(&env.nvdax)), TOK / 10);
}

#[test]
fn close_before_cutoff() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let expiry = env.now() + 4 * 3_600;
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let pos = position_pda(&q.id);
    ok(env.fill_as(&q, &alice));
    let (a_usdc, a_tok) = (usdc_of(&env, &alice), nvdax_of(&env, &alice));

    // Close quote for another position id fails.
    let mut c = env.quote(&alice.pubkey(), 4, 200 * USDC1, 5_000_000, 150_000, expiry);
    c.position = Pubkey::new_unique();
    let bad = env.fill_ixs(&c, &env.quoter.insecure_clone());
    let mut accounts = bad[1].accounts.clone();
    accounts[5] = AccountMeta::new(pos, false);
    let ixs = vec![bad[0].clone(), Instruction { program_id: program_id(), accounts, data: vec![5] }];
    expect_code(env.send(&ixs, &alice, &[]), 6023);

    let mut c = env.quote(&alice.pubkey(), 4, 200 * USDC1, 5_000_000, 150_000, expiry);
    c.position = pos;
    ok(env.fill_as(&c, &alice));
    assert_eq!(env.state(&pos), 4);
    assert_eq!(usdc_of(&env, &alice), a_usdc - 150_000);
    assert_eq!(nvdax_of(&env, &alice), a_tok + 5_000_000);
    assert!(!env.exists(&ata(&pos, &env.nvdax, &t22())));

    // A second position closed too late.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let pos2 = position_pda(&q.id);
    ok(env.fill_as(&q, &alice));
    env.set_time(expiry - 600);
    let mut c = env.quote(&alice.pubkey(), 4, 200 * USDC1, 5_000_000, 150_000, expiry);
    c.position = pos2;
    expect_code(env.fill_as(&c, &alice), 6010);
}

#[test]
fn quote_checks() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let bob = env.bob.insecure_clone();
    let expiry = env.now() + 3_600;

    // Expired.
    let mut q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    q.valid_until = env.now() - 1;
    expect_code(env.fill_as(&q, &alice), 6000);
    // Made for another wallet: bob submits alice's quote.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let quoter = env.quoter.insecure_clone();
    let mut ixs = env.fill_ixs(&q, &quoter);
    ixs[1].accounts = env.trade_accounts(&bob.pubkey(), &position_pda(&q.id), &env.nvdax);
    expect_code(env.send(&ixs, &bob, &[]), 6002);
    // Signed by someone else.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let ixs = env.fill_ixs(&q, &bob);
    expect_code(env.send(&ixs, &alice, &[]), 6001);
    // No Ed25519 instruction at all.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let ixs = env.fill_ixs(&q, &quoter);
    expect_code(env.send(&ixs[1..], &alice, &[]), 6001);
    // Size out of range.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 20_000_000, 400_000, expiry);
    expect_code(env.fill_as(&q, &alice), 6016);
    // Expiry after the epoch ends.
    let end = i64_at(&env.pool(), 16);
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, end + 60);
    expect_code(env.fill_as(&q, &alice), 6017);
    // Too close to expiry.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, env.now() + 300);
    expect_code(env.fill_as(&q, &alice), 6010);
    // Replay of a filled quote.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    ok(env.fill_as(&q, &alice));
    expect_code(env.fill_as(&q, &alice), 6014);
    // Desk paused stops fills, not exercise/collect.
    let admin = env.admin.insecure_clone();
    let ix = env.admin_ix(3, &[1]);
    ok(env.send(&[ix], &admin, &[]));
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    expect_code(env.fill_as(&q, &alice), 6003);
    let ix = env.admin_ix(3, &[0]);
    ok(env.send(&[ix], &admin, &[]));
    // Only the admin pauses.
    let mut ix = env.admin_ix(3, &[1]);
    ix.accounts[0] = AccountMeta::new(bob.pubkey(), true);
    expect_code(env.send(&[ix], &bob, &[]), 6012);
}

#[test]
fn pool_limits() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let expiry = env.now() + 3_600;
    // NAV 200: premium budget 5% = 10 USDC.
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 11 * USDC1, expiry);
    expect_code(env.fill_as(&q, &alice), 6007);
    // Strike cap max(100, 10% NAV) = 100 USDC per position: 0.1 x 1010 = 101.
    let q = env.quote(&alice.pubkey(), 0, 1_010 * USDC1, TOK / 10, 400_000, expiry);
    expect_code(env.fill_as(&q, &alice), 6006);
    // Pool-written collateral <= 60% NAV = 120 USDC.
    let bob = env.bob.insecure_clone();
    for _ in 0..12 {
        let q = env.quote(&bob.pubkey(), 3, 990 * USDC1, TOK / 10, 100_000, expiry);
        let r = env.fill_as(&q, &bob);
        if code(&r).is_some() {
            expect_code(r, 6006);
            return;
        }
    }
    panic!("locked cap never hit");
}

#[test]
fn issuer_pause_extends_window() {
    let mut env = Env::ready();
    let bob = env.bob.insecure_clone();
    env.fund(&bob.pubkey(), &pk(NVDAX), 5_000_000);
    let expiry = env.now() + 3_600;
    let q = env.quote(&bob.pubkey(), 3, 180 * USDC1, 5_000_000, 250_000, expiry);
    let pos = position_pda(&q.id);
    ok(env.fill_as(&q, &bob));

    env.set_time(expiry + 300);
    let nvdax = env.nvdax;
    env.patch_mint_ext(&nvdax, 26, 32, &[1]);
    // New positions and put exercise both stop.
    let alice = env.alice.insecure_clone();
    let q2 = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry + 3_600);
    let _ = q2;
    let ix = env.exercise_ix(&bob.pubkey(), &pos);
    expect_code(env.send(&[ix], &bob, &[]), 6004);
    // Anyone notes the pause; the window stays open past its end.
    let ix = env.note_ix(&pos, true);
    ok(env.send(&[ix], &alice, &[]));
    env.set_time(expiry + 5 * 3_600);
    let ix = env.finish_ix(&alice.pubkey(), &pos, false);
    expect_code(env.send(&[ix], &alice, &[]), 6009);
    let ix = env.note_ix(&pos, false);
    expect_code(env.send(&[ix], &alice, &[]), 6025);
    // Issuer resumes: 24 h grace from now.
    env.patch_mint_ext(&nvdax, 26, 32, &[0]);
    let ix = env.note_ix(&pos, false);
    ok(env.send(&[ix], &alice, &[]));
    env.set_time(expiry + 20 * 3_600);
    let ix = env.exercise_ix(&bob.pubkey(), &pos);
    ok(env.send(&[ix], &bob, &[]));
    let ix = env.finish_ix(&alice.pubkey(), &pos, true);
    ok(env.send(&[ix], &alice, &[]));
    assert_eq!(env.state(&pos), 2);
}

#[test]
fn paused_mint_and_transfer_hook_block_fills() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let expiry = env.now() + 3_600;
    let nvdax = env.nvdax;
    env.patch_mint_ext(&nvdax, 26, 32, &[1]);
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    expect_code(env.fill_as(&q, &alice), 6004);
    env.patch_mint_ext(&nvdax, 26, 32, &[0]);
    env.patch_mint_ext(&nvdax, 14, 32, &[5u8; 32]);
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    expect_code(env.fill_as(&q, &alice), 6005);
}

#[test]
fn permanent_delegate_short_vault_pays_actual() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let expiry = env.now() + 3_600;
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let pos = position_pda(&q.id);
    ok(env.fill_as(&q, &alice));
    // The issuer's permanent delegate takes 0.02 out of the vault.
    let vault = ata(&pos, &env.nvdax, &t22());
    let mut acc = env.svm.get_account(&vault).unwrap();
    acc.data[64..72].copy_from_slice(&3_000_000u64.to_le_bytes());
    env.svm.set_account(vault, acc).unwrap();
    let a0 = nvdax_of(&env, &alice);
    env.set_time(expiry + 3_601);
    let bob = env.bob.insecure_clone();
    let ix = env.finish_ix(&bob.pubkey(), &pos, false);
    let m = ok(env.send(&[ix], &bob, &[]));
    assert!(events(&m).iter().any(|e| e[0] == 6 && u64_at(e, 33) == 5_000_000 && u64_at(e, 41) == 3_000_000));
    assert_eq!(nvdax_of(&env, &alice), a0 + 3_000_000);
    assert_eq!(env.state(&pos), 3);
}

#[test]
fn roll_waits_for_open_positions() {
    let mut env = Env::ready();
    expect_code(env.roll(), 6026);
    let alice = env.alice.insecure_clone();
    let expiry = env.now() + 3_600;
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 400_000, expiry);
    let pos = position_pda(&q.id);
    ok(env.fill_as(&q, &alice));
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    expect_code(env.roll(), 6011);
    let bob = env.bob.insecure_clone();
    let ix = env.finish_ix(&bob.pubkey(), &pos, false);
    ok(env.send(&[ix], &bob, &[]));
    ok(env.roll());
}

#[test]
fn deposit_roll_withdraw_claim() {
    let mut env = Env::ready();
    let bob = env.bob.insecure_clone();
    // Wallet cap 100 USDC.
    let ix = env.member_ix(11, &bob.pubkey(), &(101 * USDC1).to_le_bytes(), None);
    expect_code(env.send(&[ix], &bob, &[]), 6018);
    let ix = env.member_ix(11, &bob.pubkey(), &(50 * USDC1).to_le_bytes(), None);
    ok(env.send(&[ix], &bob, &[]));
    assert_eq!(u64_at(&env.pool(), 56), 50 * USDC1, "pending");
    let m = env.data(&member_pda(&bob.pubkey()));
    assert_eq!(u64_at(&m, 48), 50 * USDC1);
    let e1 = env.epoch();

    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll());
    let pool = env.pool();
    assert_eq!(u64_at(&pool, 24), 50 * USDC1, "senior shares");
    assert_eq!(u64_at(&pool, 32), 50 * USDC1, "senior nav");
    assert_eq!(u64_at(&pool, 40), 200 * USDC1, "junior nav");

    // Withdrawing needs the epoch record that converts the deposit.
    let ix = env.member_ix(12, &bob.pubkey(), &(20 * USDC1).to_le_bytes(), None);
    expect_code(env.send(&[ix], &bob, &[]), 6013);
    let ix = env.member_ix(12, &bob.pubkey(), &(20 * USDC1).to_le_bytes(), Some(epoch_pda(e1)));
    ok(env.send(&[ix], &bob, &[]));
    let m = env.data(&member_pda(&bob.pubkey()));
    assert_eq!(u64_at(&m, 40), 30 * USDC1);
    assert_eq!(u64_at(&m, 56), 20 * USDC1);
    let e2 = env.epoch();
    let ix = env.member_ix(13, &bob.pubkey(), &[], None);
    expect_code(env.send(&[ix], &bob, &[]), 6022);

    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll());
    let b0 = usdc_of(&env, &bob);
    let ix = env.member_ix(13, &bob.pubkey(), &[], Some(epoch_pda(e2)));
    ok(env.send(&[ix], &bob, &[]));
    assert_eq!(usdc_of(&env, &bob), b0 + 20 * USDC1);
    let pool = env.pool();
    assert_eq!(u64_at(&pool, 24), 30 * USDC1);
    assert_eq!(u64_at(&pool, 72), 0, "claimable drained");
}

#[test]
fn two_seniors_withdrawing_together_share_only_the_reserved_usdc() {
    // Each member converts their withdrawal lazily in sync_member, but the roll reserves a
    // single capped total (withdraw_usdc) for the whole senior withdrawal. The members' claims
    // must sum to no more than that reserve; otherwise the first claimers would take USDC that
    // backs the pending/junior buckets. Guards the pro-rata conversion across more than one member.
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let bob = env.bob.insecure_clone();

    ok(env.send(&[env.member_ix(11, &alice.pubkey(), &(60 * USDC1).to_le_bytes(), None)], &alice, &[]));
    ok(env.send(&[env.member_ix(11, &bob.pubkey(), &(40 * USDC1).to_le_bytes(), None)], &bob, &[]));
    let e1 = env.epoch();
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll()); // epoch 2: senior shares 100, nav 100, price 1.0

    // Both ask to withdraw everything in the same epoch (sync converts the deposit using e1).
    ok(env.send(&[env.member_ix(12, &alice.pubkey(), &(60 * USDC1).to_le_bytes(), Some(epoch_pda(e1)))], &alice, &[]));
    ok(env.send(&[env.member_ix(12, &bob.pubkey(), &(40 * USDC1).to_le_bytes(), Some(epoch_pda(e1)))], &bob, &[]));
    let e2 = env.epoch();
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll()); // epoch 3: the roll sets aside withdraw_usdc for the 100 shares

    let reserved = u64_at(&env.pool(), 72); // claimable_usdc the roll set aside
    let a0 = usdc_of(&env, &alice);
    let b0 = usdc_of(&env, &bob);
    ok(env.send(&[env.member_ix(13, &alice.pubkey(), &[], Some(epoch_pda(e2)))], &alice, &[]));
    ok(env.send(&[env.member_ix(13, &bob.pubkey(), &[], Some(epoch_pda(e2)))], &bob, &[]));
    let got_a = usdc_of(&env, &alice) - a0;
    let got_b = usdc_of(&env, &bob) - b0;

    assert_eq!(got_a, 60 * USDC1, "alice gets her pro-rata share");
    assert_eq!(got_b, 40 * USDC1, "bob gets his pro-rata share");
    assert!(got_a + got_b <= reserved, "members never claim more than the roll reserved");
    assert_eq!(u64_at(&env.pool(), 72), 0, "claimable fully drained, nothing stuck or overdrawn");
}

#[test]
fn a_roll_cannot_hand_out_more_usdc_than_the_vault_holds() {
    // NAV counts xStock inventory at the operator's price, but a claim is paid in USDC. With most of the pool's USDC
    // swapped for tokens, redeeming everyone at NAV would promise USDC the vault does not hold: the first claimants
    // would take what backs the rest. The roll waits until the operator has sold the inventory.
    let mut env = Env::ready();
    let (bob, admin, op) = (env.bob.insecure_clone(), env.admin.insecure_clone(), env.operator.insecure_clone());
    let ix = env.member_ix(11, &bob.pubkey(), &(50 * USDC1).to_le_bytes(), None);
    ok(env.send(&[ix], &bob, &[]));
    let e1 = env.epoch();
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll()); // senior 50, junior 200, vault 250 USDC

    // The pool buys 1 NVDAx from the operator for 150 USDC: 100 USDC in the vault plus a token the roll prices at 180.
    env.fund(&op.pubkey(), &pk(NVDAX), TOK);
    env.fund(&op.pubkey(), &pk(USDC), 0);
    let ix = env.rebalance_ix(0, TOK, 150 * USDC1);
    ok(env.send(&[ix], &op, &[]));
    // The senior leaves, and the admin asks for the whole junior tranche.
    let ix = env.member_ix(12, &bob.pubkey(), &(50 * USDC1).to_le_bytes(), Some(epoch_pda(e1)));
    ok(env.send(&[ix], &bob, &[]));
    let ix = env.junior_ix(15, &(1_000 * USDC1).to_le_bytes());
    ok(env.send(&[ix], &admin, &[]));
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    expect_code(env.roll(), 6027);

    // The operator sells the token back to itself for 180 USDC; now the vault covers every claim and the roll goes through.
    env.fund(&op.pubkey(), &pk(USDC), 180 * USDC1);
    let ix = env.rebalance_ix(1, TOK, 180 * USDC1);
    ok(env.send(&[ix], &op, &[]));
    ok(env.roll());
    assert_eq!(u64_at(&env.pool(), 72) + u64_at(&env.pool(), 96), 280 * USDC1, "claimable senior + junior");
}

#[test]
fn a_market_needs_an_eight_decimal_mint() {
    // Sizes, strikes, NAV and payouts all count 10^8 raw units per token. A mint with other decimals would misprice
    // every trade on that market, so the admin cannot list one.
    let mut env = Env::ready();
    let admin = env.admin.insecure_clone();
    let mut acc = env.svm.get_account(&env.nvdax).unwrap();
    acc.data[44] = 6;
    let odd = Pubkey::new_unique();
    env.svm.set_account(odd, acc).unwrap();
    let ix = env.set_market_ix(&odd, true, TOK / 100, TOK / 10);
    expect_code(env.send(&[ix], &admin, &[]), 6013);
    assert!(!env.exists(&market_pda(&odd)), "no market account was created");
}

#[test]
fn loss_hits_junior_first() {
    let mut env = Env::ready();
    let bob = env.bob.insecure_clone();
    let alice = env.alice.insecure_clone();
    let ix = env.member_ix(11, &bob.pubkey(), &(100 * USDC1).to_le_bytes(), None);
    ok(env.send(&[ix], &bob, &[]));
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll());
    // NAV 300. The pool buys a call from alice for 9.50 and it expires worthless.
    let expiry = env.now() + 3_600;
    let q = env.quote(&alice.pubkey(), 0, 200 * USDC1, 5_000_000, 9_500_000, expiry);
    let pos = position_pda(&q.id);
    ok(env.fill_as(&q, &alice));
    env.set_time(expiry + 3_601);
    let ix = env.finish_ix(&bob.pubkey(), &pos, false);
    ok(env.send(&[ix], &bob, &[]));
    let paid = 9_500_000 - 9_500_000 * 500 / 10_000;
    let e = env.epoch();
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll());
    let rec = env.data(&epoch_pda(e));
    assert_eq!(i64_at(&rec, 80), -(paid as i64), "result");
    assert_eq!(u64_at(&rec, 64), 200 * USDC1 - paid, "junior took the loss");
    assert_eq!(u64_at(&rec, 72), 100 * USDC1, "senior untouched");
    assert_eq!(u64_at(&rec, 88), 1_000_000_000_000, "share price 1.0");
}

#[test]
fn gains_split_pro_rata_and_junior_withdraw_respects_ratio() {
    let mut env = Env::ready();
    let bob = env.bob.insecure_clone();
    let admin = env.admin.insecure_clone();
    let ix = env.member_ix(11, &bob.pubkey(), &(100 * USDC1).to_le_bytes(), None);
    ok(env.send(&[ix], &bob, &[]));
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll());
    // 3 USDC of builder-fee share swept in: J 200 -> 202, S 100 -> 101.
    let mut d = vec![19u8];
    d.extend_from_slice(&(3 * USDC1).to_le_bytes());
    d.push(0);
    let ix = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(admin.pubkey(), true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool_pda(), false),
            AccountMeta::new(ata(&admin.pubkey(), &env.usdc, &token()), false),
            AccountMeta::new(env.pool_usdc(), false),
            AccountMeta::new_readonly(env.usdc, false),
            AccountMeta::new_readonly(token(), false),
        ],
        data: d,
    };
    ok(env.send(&[ix], &admin, &[]));
    // Junior asks for everything back: only down to S/5 is paid.
    let ix = env.junior_ix(15, &(1_000 * USDC1).to_le_bytes());
    ok(env.send(&[ix], &admin, &[]));
    let e = env.epoch();
    let end = i64_at(&env.pool(), 16);
    env.set_time(end + 1);
    ok(env.roll());
    let rec = env.data(&epoch_pda(e));
    assert_eq!(u64_at(&rec, 64), 202 * USDC1);
    assert_eq!(u64_at(&rec, 72), 101 * USDC1);
    assert_eq!(u64_at(&rec, 88), 1_010_000_000_000);
    let pool = env.pool();
    assert_eq!(u64_at(&pool, 40), 20_200_000, "junior floor = 101 / 5 = 20.2");
    let a0 = usdc_of(&env, &admin);
    let ix = env.junior_ix(16, &[]);
    ok(env.send(&[ix], &admin, &[]));
    assert_eq!(usdc_of(&env, &admin), a0 + 202 * USDC1 - 20_200_000);
}

#[test]
fn admin_paths_move_no_pool_money_to_admin() {
    let mut env = Env::ready();
    let admin = env.admin.insecure_clone();
    let bob = env.bob.insecure_clone();
    let ix = env.member_ix(11, &bob.pubkey(), &(100 * USDC1).to_le_bytes(), None);
    ok(env.send(&[ix], &bob, &[]));
    let (p0, a0) = (env.balance(&env.pool_usdc()), usdc_of(&env, &admin));
    // Every admin-only instruction except junior deposit/claim.
    let ix = env.admin_ix(3, &[1]);
    ok(env.send(&[ix], &admin, &[]));
    let ix = env.admin_ix(3, &[0]);
    ok(env.send(&[ix], &admin, &[]));
    let mut a = Vec::new();
    for k in [admin.pubkey(), env.quoter.pubkey(), env.operator.pubkey()] {
        a.extend_from_slice(k.as_ref());
    }
    for v in [500u16, 6_000, 500, 1_000, 5] {
        a.extend_from_slice(&v.to_le_bytes());
    }
    for v in [100 * USDC1, 1_000 * USDC1, 100 * USDC1, 200 * USDC1] {
        a.extend_from_slice(&v.to_le_bytes());
    }
    for v in [3_600i64, 900, 900, 86_400] {
        a.extend_from_slice(&v.to_le_bytes());
    }
    let ix = env.admin_ix(1, &a);
    ok(env.send(&[ix], &admin, &[]));
    let nvdax = env.nvdax;
    let ix = env.set_market_ix(&nvdax, false, TOK / 100, TOK / 10);
    ok(env.send(&[ix], &admin, &[]));
    let ix = env.junior_ix(15, &(1_000 * USDC1).to_le_bytes());
    ok(env.send(&[ix], &admin, &[]));
    let ix = env.junior_ix(16, &[]);
    expect_code(env.send(&[ix], &admin, &[]), 6022);
    // The admin is not a member and cannot claim senior money.
    let ix = env.member_ix(13, &admin.pubkey(), &[], None);
    assert!(env.send(&[ix], &admin, &[]).is_err());
    assert_eq!(env.balance(&env.pool_usdc()), p0);
    assert_eq!(usdc_of(&env, &admin), a0);
    // A bad set_config (window outside 30..120 min) is refused.
    let mut bad = a.clone();
    let off = 96 + 10 + 32;
    bad[off..off + 8].copy_from_slice(&60i64.to_le_bytes());
    let ix = env.admin_ix(1, &bad);
    expect_code(env.send(&[ix], &admin, &[]), 6013);
}

// ================================================================ perpetual options

const PERP_QUOTE_LEN: usize = 194;

fn perp_book_pda() -> Pubkey {
    pda(&[b"perpbook"])
}
fn perp_pos_pda(id: &[u8; 16]) -> Pubkey {
    pda(&[b"perp", id])
}
fn perp_book_usdc() -> Pubkey {
    ata(&perp_book_pda(), &pk(USDC), &token())
}

struct PQ {
    mint: Pubkey,
    kind: u8,
    strike: u64,
    cap: u64,
    size: u64,
    mark: u64,
    spot: u64,
    wallet: Pubkey,
    valid_until: i64,
    id: [u8; 16],
    position: Pubkey,
}

impl PQ {
    fn encode(&self) -> Vec<u8> {
        let mut v = Vec::with_capacity(PERP_QUOTE_LEN);
        v.push(1);
        v.extend_from_slice(program_id().as_ref());
        v.extend_from_slice(self.mint.as_ref());
        v.push(self.kind);
        v.extend_from_slice(&self.strike.to_le_bytes());
        v.extend_from_slice(&self.cap.to_le_bytes());
        v.extend_from_slice(&self.size.to_le_bytes());
        v.extend_from_slice(&self.mark.to_le_bytes());
        v.extend_from_slice(&self.spot.to_le_bytes());
        v.extend_from_slice(self.wallet.as_ref());
        v.extend_from_slice(&self.valid_until.to_le_bytes());
        v.extend_from_slice(&self.id);
        v.extend_from_slice(self.position.as_ref());
        assert_eq!(v.len(), PERP_QUOTE_LEN);
        v
    }
}

impl Env {
    fn perp_quote(&mut self, kind: u8, wallet: &Pubkey, strike: u64, cap: u64, size: u64, mark: u64, spot: u64, position: Pubkey) -> PQ {
        let mut id = [0u8; 16];
        id[..8].copy_from_slice(&self.next_id.to_le_bytes());
        id[8..].copy_from_slice(&wallet.as_ref()[..8]);
        self.next_id += 1;
        PQ { mint: self.nvdax, kind, strike, cap, size, mark, spot, wallet: *wallet, valid_until: self.now() + 45, id, position }
    }

    fn perp_seed_ix(&self, amount: u64) -> Instruction {
        let op = self.operator.pubkey();
        Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(op, true),
                AccountMeta::new_readonly(config_pda(), false),
                AccountMeta::new(perp_book_pda(), false),
                AccountMeta::new(perp_book_usdc(), false),
                AccountMeta::new(ata(&op, &self.usdc, &token()), false),
                AccountMeta::new_readonly(self.usdc, false),
                AccountMeta::new_readonly(token(), false),
                AccountMeta::new_readonly(ata_program(), false),
                AccountMeta::new_readonly(system(), false),
            ],
            data: {
                let mut d = vec![20u8];
                d.extend_from_slice(&amount.to_le_bytes());
                d
            },
        }
    }

    fn perp_open_ixs(&self, q: &PQ, margin: u64, signer: &Keypair) -> Vec<Instruction> {
        let pos = perp_pos_pda(&q.id);
        vec![
            ed25519_ix(signer, &q.encode()),
            Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new(q.wallet, true),
                    AccountMeta::new_readonly(config_pda(), false),
                    AccountMeta::new(perp_book_pda(), false),
                    AccountMeta::new(pos, false),
                    AccountMeta::new(perp_book_usdc(), false),
                    AccountMeta::new(ata(&q.wallet, &self.usdc, &token()), false),
                    AccountMeta::new_readonly(self.usdc, false),
                    AccountMeta::new_readonly(token(), false),
                    AccountMeta::new_readonly(system(), false),
                    AccountMeta::new_readonly(ix_sysvar(), false),
                ],
                data: {
                    let mut d = vec![21u8];
                    d.extend_from_slice(&margin.to_le_bytes());
                    d
                },
            },
        ]
    }

    fn perp_funding_ixs(&self, q: &PQ, position: &Pubkey, caller: &Pubkey, signer: &Keypair) -> Vec<Instruction> {
        vec![
            ed25519_ix(signer, &q.encode()),
            Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new_readonly(*caller, true),
                    AccountMeta::new_readonly(config_pda(), false),
                    AccountMeta::new(perp_book_pda(), false),
                    AccountMeta::new(*position, false),
                    AccountMeta::new_readonly(ix_sysvar(), false),
                ],
                data: vec![22u8],
            },
        ]
    }

    fn perp_settle_ixs(&self, q: &PQ, position: &Pubkey, owner: &Pubkey, signer: &Keypair) -> Vec<Instruction> {
        vec![
            ed25519_ix(signer, &q.encode()),
            Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new(*owner, true),
                    AccountMeta::new_readonly(config_pda(), false),
                    AccountMeta::new(perp_book_pda(), false),
                    AccountMeta::new(*position, false),
                    AccountMeta::new(perp_book_usdc(), false),
                    AccountMeta::new(ata(owner, &self.usdc, &token()), false),
                    AccountMeta::new_readonly(self.usdc, false),
                    AccountMeta::new_readonly(token(), false),
                    AccountMeta::new_readonly(ix_sysvar(), false),
                ],
                data: vec![23u8],
            },
        ]
    }

    fn perp_liquidate_ix(&self, caller: &Pubkey, position: &Pubkey) -> Instruction {
        Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new_readonly(*caller, true),
                AccountMeta::new_readonly(config_pda(), false),
                AccountMeta::new(perp_book_pda(), false),
                AccountMeta::new(*position, false),
            ],
            data: vec![24u8],
        }
    }

    fn seed_perp_book(&mut self, amount: u64) {
        self.fund(&self.operator.pubkey(), &pk(USDC), amount);
        let ix = self.perp_seed_ix(amount);
        let op = self.operator.insecure_clone();
        ok(self.send(&[ix], &op, &[]));
    }
}

fn book_u64(env: &Env, off: usize) -> u64 {
    u64_at(&env.data(&perp_book_pda()), off)
}
fn ppos_u64(env: &Env, pos: &Pubkey, off: usize) -> u64 {
    u64_at(&env.data(pos), off)
}

#[test]
fn perp_open_fund_settle() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);
    assert_eq!(env.balance(&perp_book_usdc()), 500 * USDC1);

    // Alice opens a perpetual call: strike 150, cap 50 USDC/token, size 0.05, margin 10 USDC.
    let (strike, cap, size, margin) = (150 * USDC1, 50 * USDC1, 5_000_000u64, 10 * USDC1);
    let q = env.perp_quote(0, &alice.pubkey(), strike, cap, size, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    let a0 = usdc_of(&env, &alice);
    let ixs = env.perp_open_ixs(&q, margin, &quoter);
    let m = ok(env.send(&ixs, &alice, &[]));
    println!("perp open CU: {}", m.compute_units_consumed);

    assert_eq!(env.data(&pos)[2], 0, "state open");
    assert_eq!(ppos_u64(&env, &pos, 108), margin, "margin");
    assert_eq!(ppos_u64(&env, &pos, 116), 2_500_000, "reserved = cap*size = 2.5 USDC");
    assert_eq!(u32_at(&env.data(&perp_book_pda()), 4), 1, "open_count");
    assert_eq!(book_u64(&env, 16), 2_500_000, "book reserved");
    assert_eq!(book_u64(&env, 24), margin, "book margin_held");
    assert_eq!(usdc_of(&env, &alice), a0 - margin);
    assert_eq!(env.balance(&perp_book_usdc()), 500 * USDC1 + margin);

    // One day of funding. spot 160 (intrinsic 10), mark 12 -> extrinsic 2 USDC/token.
    env.set_time(env.now() + 86_400);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, 12 * USDC1, 160 * USDC1, pos);
    let op = env.operator.insecure_clone();
    let ixs = env.perp_funding_ixs(&q, &pos, &op.pubkey(), &quoter);
    ok(env.send(&ixs, &op, &[]));
    assert_eq!(ppos_u64(&env, &pos, 124), 100_000, "funding_paid = 0.1 USDC");
    assert_eq!(ppos_u64(&env, &pos, 108), margin - 100_000, "margin down by funding");
    assert_eq!(book_u64(&env, 24), margin - 100_000, "book margin_held down");

    // Alice settles at spot 170: intrinsic 20 USDC/token -> payout 1.0 USDC, plus 9.9 margin.
    let q = env.perp_quote(2, &alice.pubkey(), 0, 0, 0, 0, 170 * USDC1, pos);
    let ixs = env.perp_settle_ixs(&q, &pos, &alice.pubkey(), &quoter);
    ok(env.send(&ixs, &alice, &[]));
    assert_eq!(env.data(&pos)[2], 1, "state closed");
    assert_eq!(usdc_of(&env, &alice), a0 - margin + 1_000_000 + (margin - 100_000), "payout + leftover margin");
    assert_eq!(env.balance(&perp_book_usdc()), 500 * USDC1 + margin - 1_000_000 - (margin - 100_000));
    assert_eq!(book_u64(&env, 16), 0, "reserved released");
    assert_eq!(book_u64(&env, 24), 0, "margin cleared");
    assert_eq!(u32_at(&env.data(&perp_book_pda()), 4), 0, "open_count 0");
}

#[test]
fn perp_settle_charges_funding_accrued_since_last_charge() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let (strike, cap, size, margin) = (150 * USDC1, 50 * USDC1, 5_000_000u64, 10 * USDC1);
    let q = env.perp_quote(0, &alice.pubkey(), strike, cap, size, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    let a0 = usdc_of(&env, &alice);
    ok(env.send(&env.perp_open_ixs(&q, margin, &quoter), &alice, &[]));

    env.set_time(env.now() + 86_400);
    let q = env.perp_quote(2, &alice.pubkey(), 0, 0, 0, 25 * USDC1, 170 * USDC1, pos);
    ok(env.send(&env.perp_settle_ixs(&q, &pos, &alice.pubkey(), &quoter), &alice, &[]));

    let funding = 250_000;
    assert_eq!(ppos_u64(&env, &pos, 124), funding, "one day at extrinsic 5 USDC/token x 0.05");
    assert_eq!(usdc_of(&env, &alice), a0 - margin + 1_000_000 + (margin - funding), "payout plus margin minus accrued funding");
    assert_eq!(env.balance(&perp_book_usdc()), 500 * USDC1 + margin - 1_000_000 - (margin - funding));
    assert_eq!(book_u64(&env, 24), 0, "margin cleared");
}

#[test]
fn perp_settle_funding_is_capped_at_margin() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    let a0 = usdc_of(&env, &alice);
    ok(env.send(&env.perp_open_ixs(&q, 50_000, &quoter), &alice, &[]));

    env.set_time(env.now() + 86_400);
    let q = env.perp_quote(2, &alice.pubkey(), 0, 0, 0, 25 * USDC1, 170 * USDC1, pos);
    ok(env.send(&env.perp_settle_ixs(&q, &pos, &alice.pubkey(), &quoter), &alice, &[]));

    assert_eq!(ppos_u64(&env, &pos, 124), 50_000, "funding_paid is the whole margin");
    assert_eq!(usdc_of(&env, &alice), a0 - 50_000 + 1_000_000, "payout only, no margin back");
    assert_eq!(env.balance(&perp_book_usdc()), 500 * USDC1 + 50_000 - 1_000_000);
}

#[test]
fn perp_open_needs_an_hour_of_funding_as_margin() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let (strike, cap, size) = (150 * USDC1, 50 * USDC1, 5_000_000u64);
    let q = env.perp_quote(0, &alice.pubkey(), strike, cap, size, 12 * USDC1, 160 * USDC1, Pubkey::default());
    expect_code(env.send(&env.perp_open_ixs(&q, 4_166, &quoter), &alice, &[]), 6028);
    let q = env.perp_quote(0, &alice.pubkey(), strike, cap, size, 12 * USDC1, 160 * USDC1, Pubkey::default());
    ok(env.send(&env.perp_open_ixs(&q, 4_167, &quoter), &alice, &[]));
}

#[test]
fn perp_liquidation_when_margin_runs_out() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let bob = env.bob.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    // Tiny margin 0.05 USDC.
    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    let ixs = env.perp_open_ixs(&q, 50_000, &quoter);
    ok(env.send(&ixs, &alice, &[]));

    // Liquidating an in-margin position fails.
    expect_code(env.send(&[env.perp_liquidate_ix(&bob.pubkey(), &pos)], &bob, &[]), 6014);

    // Funding at the money (spot 150, mark 12) drains the margin.
    env.set_time(env.now() + 86_400);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, 12 * USDC1, 150 * USDC1, pos);
    let op = env.operator.insecure_clone();
    let ixs = env.perp_funding_ixs(&q, &pos, &op.pubkey(), &quoter);
    ok(env.send(&ixs, &op, &[]));
    assert_eq!(ppos_u64(&env, &pos, 108), 0, "margin exhausted");

    // Anyone can liquidate now; the book reclaims the reserve.
    ok(env.send(&[env.perp_liquidate_ix(&bob.pubkey(), &pos)], &bob, &[]));
    assert_eq!(env.data(&pos)[2], 2, "state liquidated");
    assert_eq!(book_u64(&env, 16), 0, "reserved released");
    assert_eq!(u32_at(&env.data(&perp_book_pda()), 4), 0, "open_count 0");
}

#[test]
fn perp_open_needs_book_collateral() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(1 * USDC1); // only 1 USDC of free collateral

    // reserved = cap*size = 2.5 USDC > 1 USDC free -> INSUFFICIENT_FUNDS (6027).
    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let ixs = env.perp_open_ixs(&q, 10 * USDC1, &quoter);
    expect_code(env.send(&ixs, &alice, &[]), 6027);
}

#[test]
fn perp_funding_only_by_operator() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);
    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    ok(env.send(&env.perp_open_ixs(&q, 10 * USDC1, &quoter), &alice, &[]));

    // Alice (not the operator) tries to run funding.
    env.set_time(env.now() + 86_400);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, 12 * USDC1, 150 * USDC1, pos);
    let ixs = env.perp_funding_ixs(&q, &pos, &alice.pubkey(), &quoter);
    expect_code(env.send(&ixs, &alice, &[]), 6012);
}

#[test]
fn perp_settle_rounds_funding_up_for_the_book() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    ok(env.send(&env.perp_open_ixs(&q, 10 * USDC1, &quoter), &alice, &[]));

    env.set_time(env.now() + 1);
    let q = env.perp_quote(2, &alice.pubkey(), 0, 0, 0, 12 * USDC1, 160 * USDC1, pos);
    ok(env.send(&env.perp_settle_ixs(&q, &pos, &alice.pubkey(), &quoter), &alice, &[]));

    assert_eq!(ppos_u64(&env, &pos, 124), 2, "100000 per day over one second is 1.157, charged as 2");
}

#[test]
fn perp_open_minimum_margin_rounds_up() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let (strike, cap) = (150 * USDC1, 50 * USDC1);
    let mark = 10 * USDC1 + 481;
    let q = env.perp_quote(0, &alice.pubkey(), strike, cap, 5_000_000, mark, 160 * USDC1, Pubkey::default());
    expect_code(env.send(&env.perp_open_ixs(&q, 1, &quoter), &alice, &[]), 6028);
    let q = env.perp_quote(0, &alice.pubkey(), strike, cap, 5_000_000, mark, 160 * USDC1, Pubkey::default());
    ok(env.send(&env.perp_open_ixs(&q, 2, &quoter), &alice, &[]));
}

#[test]
fn perp_funding_that_rounds_to_zero_does_not_move_the_clock() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    let op = env.operator.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    ok(env.send(&env.perp_open_ixs(&q, 10 * USDC1, &quoter), &alice, &[]));
    let opened = ppos_u64(&env, &pos, 132);

    env.set_time(env.now() + 60);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, 10 * USDC1 + 1, 160 * USDC1, pos);
    ok(env.send(&env.perp_funding_ixs(&q, &pos, &op.pubkey(), &quoter), &op, &[]));
    assert_eq!(ppos_u64(&env, &pos, 124), 0, "nothing is due yet");
    assert_eq!(ppos_u64(&env, &pos, 132), opened, "the clock stays so the fraction keeps accruing");
}

#[test]
fn perp_funding_with_no_time_value_moves_the_clock() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    let op = env.operator.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    ok(env.send(&env.perp_open_ixs(&q, 10 * USDC1, &quoter), &alice, &[]));
    let opened = ppos_u64(&env, &pos, 132);

    env.set_time(env.now() + 60);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, 10 * USDC1, 160 * USDC1, pos);
    ok(env.send(&env.perp_funding_ixs(&q, &pos, &op.pubkey(), &quoter), &op, &[]));
    assert_eq!(ppos_u64(&env, &pos, 132), opened + 60, "mark equals intrinsic: no time value to carry, the clock moves");
}

#[test]
fn perp_keeper_charge_then_settle_does_not_charge_twice() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    let op = env.operator.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let margin = 10 * USDC1;
    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    let a0 = usdc_of(&env, &alice);
    ok(env.send(&env.perp_open_ixs(&q, margin, &quoter), &alice, &[]));

    env.set_time(env.now() + 86_400);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, 12 * USDC1, 160 * USDC1, pos);
    ok(env.send(&env.perp_funding_ixs(&q, &pos, &op.pubkey(), &quoter), &op, &[]));
    assert_eq!(ppos_u64(&env, &pos, 124), 100_000);

    let q = env.perp_quote(2, &alice.pubkey(), 0, 0, 0, 12 * USDC1, 160 * USDC1, pos);
    ok(env.send(&env.perp_settle_ixs(&q, &pos, &alice.pubkey(), &quoter), &alice, &[]));
    assert_eq!(ppos_u64(&env, &pos, 124), 100_000, "settle in the same second as the charge adds nothing");
    assert_eq!(usdc_of(&env, &alice), a0 + 400_000, "payout 0.5 USDC plus the margin less one day of funding");
    assert_eq!(book_u64(&env, 24), 0, "margin_held cleared");
}

#[test]
fn perp_settle_with_a_zero_mark_charges_nothing() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    ok(env.send(&env.perp_open_ixs(&q, 10 * USDC1, &quoter), &alice, &[]));
    env.set_time(env.now() + 86_400);
    let q = env.perp_quote(2, &alice.pubkey(), 0, 0, 0, 0, 160 * USDC1, pos);
    ok(env.send(&env.perp_settle_ixs(&q, &pos, &alice.pubkey(), &quoter), &alice, &[]));
    assert_eq!(ppos_u64(&env, &pos, 124), 0, "a signed mark of 0 is the desk's call; the desk refuses to sign it without a volatility estimate");
}

#[test]
fn perp_funding_clock_advances_only_by_the_time_the_charge_covers() {
    let mut env = Env::ready();
    let alice = env.alice.insecure_clone();
    let quoter = env.quoter.insecure_clone();
    let op = env.operator.insecure_clone();
    env.seed_perp_book(500 * USDC1);

    let q = env.perp_quote(0, &alice.pubkey(), 150 * USDC1, 50 * USDC1, 5_000_000, 0, 0, Pubkey::default());
    let pos = perp_pos_pda(&q.id);
    ok(env.send(&env.perp_open_ixs(&q, 10 * USDC1, &quoter), &alice, &[]));
    let opened = ppos_u64(&env, &pos, 132);

    let mark = 10 * USDC1 + 54_720;
    env.set_time(env.now() + 60);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, mark, 160 * USDC1, pos);
    ok(env.send(&env.perp_funding_ixs(&q, &pos, &op.pubkey(), &quoter), &op, &[]));
    assert_eq!(ppos_u64(&env, &pos, 124), 1, "1.9 units accrued in 60 s, 1 charged");
    assert_eq!(ppos_u64(&env, &pos, 132), opened + 31, "the clock moves 31 s, the time that one unit covers, not 60");

    env.set_time(env.now() + 60);
    let q = env.perp_quote(1, &alice.pubkey(), 0, 0, 0, mark, 160 * USDC1, pos);
    ok(env.send(&env.perp_funding_ixs(&q, &pos, &op.pubkey(), &quoter), &op, &[]));
    assert_eq!(ppos_u64(&env, &pos, 124), 3, "89 s since the clock: 2.8 units, 2 charged");
    assert_eq!(ppos_u64(&env, &pos, 132), opened + 94, "31 + 63");
}
