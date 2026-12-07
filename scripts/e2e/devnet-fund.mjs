// Gives the devnet test wallets what the keeper e2e needs: a little SOL for fees and rent (sent from the admin wallet)
// and test tokens (minted by the faucet key, which is the mint authority). Idempotent: it only tops up to the targets below.
//
//   TOKENS_FILE=tokens.devnet.json KEYS_DIR=<devnet keys> RPC_URL=https://api.devnet.solana.com node devnet-fund.mjs
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { conn, admin, faucet, operator, alice, bob, TOKENS, USDC, MINTS, SYMBOLS, TOKEN, T22, ATA, U, TOK, ata, send, bal } from './lib.mjs';

if (!TOKENS || !faucet) throw new Error('needs TOKENS_FILE and a faucet.json in KEYS_DIR');
if (!/devnet/.test(process.env.RPC_URL || '')) throw new Error('RPC_URL is not a devnet endpoint');

const sol = (n) => Math.round(n * 1e9);
// target SOL balances (lamports) and token amounts per wallet
const SOL_TARGET = { [operator.publicKey.toBase58()]: sol(0.3), [alice.publicKey.toBase58()]: sol(0.2), [bob.publicKey.toBase58()]: sol(0.2), [faucet.publicKey.toBase58()]: sol(Number(process.env.FAUCET_SOL ?? 0.5)) };
const TOKEN_TARGET = [
  { who: admin.publicKey, usdc: 5000n * U, mkt: 0n }, // junior deposit
  { who: operator.publicKey, usdc: 1000n * U, mkt: 0n }, // rebalance float
  { who: alice.publicKey, usdc: 1000n * U, mkt: 1n * TOK },
  { who: bob.publicKey, usdc: 1000n * U, mkt: 1n * TOK },
];

const createAta = (owner, mint, program) => new TransactionInstruction({
  programId: ATA, data: Buffer.from([1]), // CreateIdempotent
  keys: [
    { pubkey: faucet.publicKey, isSigner: true, isWritable: true }, { pubkey: ata(owner, mint, program), isSigner: false, isWritable: true },
    { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: program, isSigner: false, isWritable: false },
  ],
});
const mintToChecked = (mint, dest, amount, decimals, program) => {
  const d = Buffer.alloc(10); d[0] = 14; d.writeBigUInt64LE(amount, 1); d[9] = decimals;
  return new TransactionInstruction({ programId: program, data: d, keys: [{ pubkey: mint, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: faucet.publicKey, isSigner: true, isWritable: false }] });
};

// SOL first: the faucet key pays for the token accounts below
for (const [k, target] of Object.entries(SOL_TARGET)) {
  const have = await conn.getBalance(new PublicKey(k), 'confirmed');
  if (have >= target) { console.log(`  ${k.slice(0, 6)}… has ${have / 1e9} SOL, enough`); continue; }
  await send([SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: new PublicKey(k), lamports: target - have })], admin);
  console.log(`  sent ${(target - have) / 1e9} SOL to ${k.slice(0, 6)}…`);
}

for (const t of TOKEN_TARGET) {
  const ixs = [createAta(t.who, USDC, TOKEN)];
  const haveUsdc = await bal(ata(t.who, USDC, TOKEN));
  if (haveUsdc < t.usdc) ixs.push(mintToChecked(USDC, ata(t.who, USDC, TOKEN), t.usdc - haveUsdc, 6, TOKEN));
  await send(ixs, faucet);
  if (t.mkt > 0n) {
    // the first market (NVDAx) is the only one the e2e trades; the others get an account so the desk's faucet and indexer see them
    const m = MINTS[0];
    const mi = [createAta(t.who, m, T22)];
    const have = await bal(ata(t.who, m, T22));
    if (have < t.mkt) mi.push(mintToChecked(m, ata(t.who, m, T22), t.mkt - have, 8, T22));
    await send(mi, faucet);
  }
  console.log(`  ${t.who.toBase58().slice(0, 6)}…: USDC ${Number(await bal(ata(t.who, USDC, TOKEN))) / 1e6}${t.mkt > 0n ? `, ${SYMBOLS[0]} ${Number(await bal(ata(t.who, MINTS[0], T22))) / 1e8}` : ''}`);
}
console.log('admin SOL left:', (await conn.getBalance(admin.publicKey)) / 1e9);
