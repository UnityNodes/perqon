//! Writes token accounts with balances for a local validator (`--account`).
//! xStock mint authorities are not ours, so balances cannot be minted on a
//! local chain; this builds the real Token-2022 ATAs in LiteSVM (mainnet
//! binaries, mainnet mint clones), writes the balance, and dumps them.
//!
//! Run: VITA_LOCAL_OWNERS=<pk,pk> VITA_LOCAL_OUT=<dir> cargo test --test localnet_fixtures -- --ignored

use std::str::FromStr;

use base64::Engine;
use litesvm::LiteSVM;
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use solana_transaction::Transaction;

const MINTS: [(&str, u64); 4] = [
    ("Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", 100_000_000),
    ("XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", 100_000_000),
    ("XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", 100_000_000),
    ("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 10_000_000_000),
];

#[test]
#[ignore]
fn dump_localnet_token_accounts() {
    let fixtures = std::env::var("VITA_FIXTURES").unwrap();
    let out = std::env::var("VITA_LOCAL_OUT").unwrap();
    let owners: Vec<Pubkey> = std::env::var("VITA_LOCAL_OWNERS")
        .unwrap()
        .split(',')
        .map(|s| Pubkey::from_str(s.trim()).unwrap())
        .collect();
    let t22 = Pubkey::from_str("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb").unwrap();
    let token = Pubkey::from_str("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").unwrap();
    let ata_program = Pubkey::from_str("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL").unwrap();
    let usdc = Pubkey::from_str(MINTS[3].0).unwrap();

    let mut svm = LiteSVM::new();
    svm.add_program(t22, &std::fs::read(format!("{fixtures}/token2022.so")).unwrap()).unwrap();
    svm.add_program(ata_program, &std::fs::read(format!("{fixtures}/ata.so")).unwrap()).unwrap();
    for (m, _) in MINTS {
        let v: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(format!("{fixtures}/{m}.json")).unwrap()).unwrap();
        let a = &v["account"];
        svm.set_account(
            Pubkey::from_str(m).unwrap(),
            Account {
                lamports: a["lamports"].as_u64().unwrap(),
                data: base64::engine::general_purpose::STANDARD.decode(a["data"][0].as_str().unwrap()).unwrap(),
                owner: Pubkey::from_str(a["owner"].as_str().unwrap()).unwrap(),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    }
    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();
    std::fs::create_dir_all(&out).unwrap();
    for owner in &owners {
        for (m, amount) in MINTS {
            let mint = Pubkey::from_str(m).unwrap();
            let tp = if mint == usdc { token } else { t22 };
            let ata = Pubkey::find_program_address(&[owner.as_ref(), tp.as_ref(), mint.as_ref()], &ata_program).0;
            let ix = Instruction {
                program_id: ata_program,
                accounts: vec![
                    AccountMeta::new(payer.pubkey(), true),
                    AccountMeta::new(ata, false),
                    AccountMeta::new_readonly(*owner, false),
                    AccountMeta::new_readonly(mint, false),
                    AccountMeta::new_readonly(Pubkey::default(), false),
                    AccountMeta::new_readonly(tp, false),
                ],
                data: vec![1],
            };
            let tx = Transaction::new_signed_with_payer(&[ix], Some(&payer.pubkey()), &[&payer], svm.latest_blockhash());
            svm.send_transaction(tx).unwrap();
            svm.expire_blockhash();
            let mut acc = svm.get_account(&ata).unwrap();
            acc.data[64..72].copy_from_slice(&amount.to_le_bytes());
            let json = serde_json::json!({
                "pubkey": ata.to_string(),
                "account": {
                    "lamports": acc.lamports,
                    "data": [base64::engine::general_purpose::STANDARD.encode(&acc.data), "base64"],
                    "owner": acc.owner.to_string(),
                    "executable": false,
                    "rentEpoch": 0,
                    "space": acc.data.len(),
                }
            });
            std::fs::write(format!("{out}/{ata}.json"), serde_json::to_string_pretty(&json).unwrap()).unwrap();
            println!("{owner} {m} -> {ata} ({amount})");
        }
    }
}
