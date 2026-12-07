// Devnet has no USDC and no xStocks (both exist only on mainnet), so a devnet deployment trades TEST mints.
// This creates them once: one classic SPL mint (6 decimals, stands in for USDC) and five Token-2022 mints
// (8 decimals, stand in for NVDAx AAPLx TSLAx SPYx QQQx). The mint authority of all of them is the faucet key,
// so the desk's /api/faucet can hand test tokens to any wallet. Prices still come from the real mainnet mints (desk TOKENS_FILE).
//
//   KEYS_DIR=<dir with admin.json and faucet.json> RPC_URL=https://api.devnet.solana.com node devnet-tokens.mjs
//
// Writes tokens.devnet.json next to this file (public mint addresses only). Re-running prints the existing file and changes nothing.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Keypair, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { conn, admin, faucet, TOKEN, T22, SYMBOLS, send } from './lib.mjs';

const OUT = process.env.TOKENS_OUT || fileURLToPath(new URL('./tokens.devnet.json', import.meta.url));
if (fs.existsSync(OUT)) {
  console.log(`${OUT} exists, nothing to do:\n${fs.readFileSync(OUT, 'utf8')}`);
  process.exit(0);
}
if (!faucet) throw new Error('KEYS_DIR has no faucet.json');
if (!/devnet/.test(process.env.RPC_URL || '')) throw new Error('RPC_URL is not a devnet endpoint: refusing to create test mints');

const MINT_SPACE = 82;
const rent = await conn.getMinimumBalanceForRentExemption(MINT_SPACE);

/** InitializeMint2 (tag 20): decimals, mint authority, no freeze authority. Valid in both the classic and the Token-2022 program. */
const initMint2 = (program, mint, decimals, authority) =>
  new TransactionInstruction({ programId: program, keys: [{ pubkey: mint, isSigner: false, isWritable: true }], data: Buffer.concat([Buffer.from([20, decimals]), authority.toBuffer(), Buffer.from([0])]) });

async function createMint(program, decimals) {
  const mint = Keypair.generate();
  await send([
    SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: mint.publicKey, lamports: rent, space: MINT_SPACE, programId: program }),
    initMint2(program, mint.publicKey, decimals, faucet.publicKey),
  ], admin, mint);
  return mint.publicKey.toBase58();
}

const usdc = await createMint(TOKEN, 6);
console.log('test USDC (classic, 6 decimals)', usdc);
const markets = {};
for (const s of SYMBOLS) {
  markets[s] = await createMint(T22, 8);
  console.log(`test ${s} (Token-2022, 8 decimals)`, markets[s]);
}
const file = { network: 'devnet', usdc, markets };
fs.writeFileSync(OUT, JSON.stringify(file, null, 2) + '\n');
console.log(`wrote ${OUT}; mint authority of every mint = ${faucet.publicKey.toBase58()}`);
