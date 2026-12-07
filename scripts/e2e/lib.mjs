// Shared helpers for the localnet end-to-end scripts (same code as localnet-smoke.mjs).
import fs from 'node:fs';
import crypto from 'node:crypto';
import nacl from 'tweetnacl';
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  Ed25519Program, ComputeBudgetProgram, sendAndConfirmTransaction,
} from '@solana/web3.js';

export const RPC = process.env.RPC_URL || 'http://127.0.0.1:8899';
export const KEYS = process.env.KEYS_DIR || '//wsl.localhost/Ubuntu-22.04/root/stoptest/localnet-keys';
export const conn = new Connection(RPC, 'confirmed');

export const PROGRAM = new PublicKey('CwufjafBinx28bbJ6L9MzwmKyyXZ96Fky8YafXuSb82M');
export const T22 = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const IXS = new PublicKey('Sysvar1nstructions1111111111111111111111111');
export const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
// Devnet has no USDC or xStocks: TOKENS_FILE (written by devnet-tokens.mjs, same file the desk reads) swaps in test mints.
export const TOKENS = process.env.TOKENS_FILE ? JSON.parse(fs.readFileSync(process.env.TOKENS_FILE, 'utf8')) : null;
export const USDC = new PublicKey(TOKENS?.usdc ?? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
export const SYMBOLS = ['NVDAx', 'AAPLx', 'TSLAx', 'SPYx', 'QQQx'];
export const MINTS = (TOKENS
  ? SYMBOLS.map((s) => TOKENS.markets[s])
  : ['Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W']
).map((s) => new PublicKey(s));
export const NVDAX = MINTS[0];
export const U = 1_000_000n;
export const TOK = 100_000_000n;

export const kp = (n) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${KEYS}/${n}.json`, 'utf8'))));
export const admin = kp('admin'), quoter = kp('quoter'), operator = kp('operator'), alice = kp('alice'), bob = kp('bob');
/** Only devnet has this key: it is the mint authority of the test mints and pays the faucet's account rent. */
export const faucet = fs.existsSync(`${KEYS}/faucet.json`) ? kp('faucet') : null;

export const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
export const configPda = pda(Buffer.from('config'));
export const poolPda = pda(Buffer.from('pool'));
export const marketPda = (m) => pda(Buffer.from('market'), m.toBuffer());
export const posPda = (id) => pda(Buffer.from('pos'), Buffer.from(id));
export const memberPda = (o) => pda(Buffer.from('member'), o.toBuffer());
export const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
export const epochPda = (n) => pda(Buffer.from('epoch'), u32le(n));
export const ata = (owner, mint, tp) => PublicKey.findProgramAddressSync([owner.toBuffer(), tp.toBuffer(), mint.toBuffer()], ATA)[0];
export const poolUsdc = ata(poolPda, USDC, TOKEN);
export const poolTok = (m) => ata(poolPda, m, T22);

export const w = (k, s = false) => ({ pubkey: k, isSigner: s, isWritable: true });
export const r = (k, s = false) => ({ pubkey: k, isSigner: s, isWritable: false });
export const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
export const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
export const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
export const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(data) });

export async function send(ixs, payer, ...signers) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  try {
    return await sendAndConfirmTransaction(conn, tx, [payer, ...signers], { commitment: 'confirmed' });
  } catch (e) {
    const logs = e.transactionLogs || (e.getLogs ? await e.getLogs(conn).catch(() => null) : null);
    console.error('TX FAILED', e.message, logs);
    throw e;
  }
}
export async function expectFail(code, ixs, payer) {
  try {
    await send(ixs, payer);
  } catch (e) {
    const hex = `0x${code.toString(16)}`;
    if (String(e.message).includes(hex) || JSON.stringify(e.transactionLogs || '').includes(hex)) { console.log(`  ok: failed with ${code}`); return; }
    throw new Error(`expected ${code}, got ${e.message}`);
  }
  throw new Error(`expected failure ${code}`);
}
export const now = async () => Number((await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000));
export const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
export const data = async (k) => (await conn.getAccountInfo(k, 'confirmed'))?.data;
export const bal = async (k) => { const d = await data(k); return d ? d.readBigUInt64LE(64) : 0n; };
export const check = (cond, msg) => { if (!cond) throw new Error(`CHECK FAILED: ${msg}`); console.log(`  ok: ${msg}`); };

// --------------------------------------------------------------- quotes
let qn = 0;
export async function quoteIxs(q) {
  const id = crypto.randomBytes(16);
  const pool = await data(poolPda);
  const t = await now();
  const msg = Buffer.concat([
    Buffer.from([1]), PROGRAM.toBuffer(), q.mint.toBuffer(), Buffer.from([q.action]),
    u64(q.strike), u64(q.size), i64(q.expiry), u64(q.premium), q.wallet.toBuffer(),
    u32le(pool.readUInt32LE(4)), i64(t + 45), id, (q.position || PublicKey.default).toBuffer(),
  ]);
  if (msg.length !== 190) throw new Error('quote length');
  const signature = nacl.sign.detached(msg, quoter.secretKey);
  const ed = Ed25519Program.createInstructionWithPublicKey({ publicKey: quoter.publicKey.toBytes(), message: msg, signature });
  const position = q.position || posPda(id);
  const keys = [
    w(q.wallet, true), r(configPda), w(marketPda(q.mint)), r(q.mint), r(USDC), w(position),
    w(ata(position, q.mint, T22)), w(ata(position, USDC, TOKEN)), w(poolPda), w(poolUsdc), w(poolTok(q.mint)),
    w(ata(q.wallet, q.mint, T22)), w(ata(q.wallet, USDC, TOKEN)), r(T22), r(TOKEN), r(ATA), r(SystemProgram.programId), r(IXS),
  ];
  qn++;
  return { ixs: [ed, ix(keys, [q.action === 4 ? 5 : 4])], position };
}
export async function positionKeys(position) {
  const d = await data(position);
  return { user: new PublicKey(d.subarray(56, 88)), mint: new PublicKey(d.subarray(24, 56)), state: d[5] };
}
export async function exerciseIx(signer, position) {
  const { user, mint } = await positionKeys(position);
  return ix([w(signer, true), r(configPda), w(marketPda(mint)), r(mint), r(USDC), w(position),
    w(ata(position, mint, T22)), w(ata(position, USDC, TOKEN)), w(poolPda), w(poolUsdc), w(poolTok(mint)),
    w(ata(user, mint, T22)), w(ata(user, USDC, TOKEN)), r(T22), r(TOKEN)], [6]);
}
export async function finishIx(caller, position, settle) {
  const { user, mint } = await positionKeys(position);
  return ix([w(caller, true), r(configPda), w(marketPda(mint)), r(mint), r(USDC), w(position),
    w(ata(position, mint, T22)), w(ata(position, USDC, TOKEN)), w(poolPda), w(poolUsdc), w(poolTok(mint)),
    w(user), w(ata(user, mint, T22)), w(ata(user, USDC, TOKEN)), r(T22), r(TOKEN), r(ATA), r(SystemProgram.programId)],
  [settle ? 9 : 10]);
}
