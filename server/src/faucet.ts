// Devnet faucet: mints the mock USDC and the mock xStocks to a wallet. Exists only when the desk runs on devnet
// (TOKENS_FILE says so) and FAUCET_SECRET_KEY is set: that key must be the mint authority of every mock mint, and it
// pays the rent of the wallet's token accounts. One claim per wallet per 24 h and a few per address, kept in SQLite so
// a restart does not reset them.
import {
  address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, pipe, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, type Blockhash, type Instruction,
} from '@solana/kit';
import { MARKETS, NETWORK, USDC_MINT, QuoteError, Unavailable, TOKEN_DECIMALS, RAW_PER_TOKEN } from './config.ts';
import type { Network } from './tokens.ts';
import type { DB } from './db.ts';
import { isPubkey, type Ed25519Key } from './keys.ts';
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM, findAta, createAtaIdempotentIx, mintToCheckedIx } from './program.ts';
import { signerFromKey, sendInstructions } from './tx.ts';

/** Whole units minted per claim. */
export const FAUCET_USDC = 5000;
export const FAUCET_MARKET_TOKENS = 2;
export const FAUCET_COOLDOWN_S = 24 * 3600;
/** Claims per network address per 24 h (distinct wallets; the wallet's own cooldown is separate). */
export const FAUCET_IP_CAP = 5;
const USDC_DECIMALS = 6;
/** A transaction is at most 1232 bytes; keep room for a priority-fee instruction. */
const MAX_TX_BYTES = 1232 - 64;
const KEEP_CLAIMS_S = 30 * 24 * 3600;

export type FaucetToken = { symbol: string; mint: string; tokenProgram: string; decimals: number; amount: bigint; whole: number };

/** What one claim mints: USDC (classic SPL token, 6 decimals) and each market (Token-2022, 8 decimals). */
export function faucetTokens(usdcMint: string, markets: { symbol: string; mint: string }[]): FaucetToken[] {
  return [
    { symbol: 'USDC', mint: usdcMint, tokenProgram: TOKEN_PROGRAM, decimals: USDC_DECIMALS, amount: BigInt(FAUCET_USDC) * 10n ** BigInt(USDC_DECIMALS), whole: FAUCET_USDC },
    ...markets.map((m) => ({
      symbol: m.symbol, mint: m.mint, tokenProgram: TOKEN_2022_PROGRAM, decimals: TOKEN_DECIMALS, amount: BigInt(FAUCET_MARKET_TOKENS) * RAW_PER_TOKEN, whole: FAUCET_MARKET_TOKENS,
    })),
  ];
}

/** Per token: create the wallet's token account if it is missing (the faucet pays), then mint to it. */
export async function buildFaucetGroups(wallet: string, authority: string, tokens: FaucetToken[]): Promise<Instruction[][]> {
  return Promise.all(tokens.map(async (t) => [
    await createAtaIdempotentIx(authority, wallet, t.mint, t.tokenProgram),
    mintToCheckedIx(t.mint, await findAta(wallet, t.mint, t.tokenProgram), authority, t.amount, t.decimals, t.tokenProgram),
  ]));
}

const ZERO_BLOCKHASH = '11111111111111111111111111111111' as Blockhash;
/** Size of the signed v0 transaction in bytes, from the compiled message (signatures counted as 64 bytes each). */
export function estimateTxBytes(feePayer: string, ixs: Instruction[]): number {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: ZERO_BLOCKHASH, lastValidBlockHeight: 0n }, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const tx = compileTransaction(msg);
  return 1 + 64 * Object.keys(tx.signatures).length + tx.messageBytes.length;
}

/** Packs the groups, in order and whole, into as few transactions as fit `maxBytes`: one when it fits, else more. */
export function fitBatches(feePayer: string, groups: Instruction[][], maxBytes = MAX_TX_BYTES): Instruction[][] {
  const batches: Instruction[][] = [];
  let cur: Instruction[] = [];
  for (const g of groups) {
    if (estimateTxBytes(feePayer, g) > maxBytes) throw new Error(`a token group does not fit a transaction of ${maxBytes} bytes`);
    if (cur.length && estimateTxBytes(feePayer, [...cur, ...g]) > maxBytes) {
      batches.push(cur);
      cur = [];
    }
    cur.push(...g);
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/** "23 h 41 min", "2 min": rounded up to the minute, so it never promises less than it is. */
export function plainDuration(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds / 60));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export type FaucetDeps = {
  db: DB;
  /** The mint authority and rent payer (FAUCET_SECRET_KEY). null = faucet off. */
  key: Ed25519Key | null;
  network?: Network;
  usdcMint?: string;
  markets?: { symbol: string; mint: string }[];
  /** Sends each batch as its own transaction, in order, and returns the signatures. Default: sign with `key` and send. */
  send?: (batches: Instruction[][]) => Promise<string[]>;
  now?: () => number;
  maxTxBytes?: number;
};
export type ClaimResult = { status: number; body: Record<string, any> };
export type Faucet = {
  status(): { usable: boolean; reason: string | null };
  claim(wallet: unknown, ip: string): Promise<ClaimResult>;
};

export function createFaucet(deps: FaucetDeps): Faucet {
  const { db, key } = deps;
  const network = deps.network ?? NETWORK;
  const tokens = faucetTokens(deps.usdcMint ?? USDC_MINT, deps.markets ?? MARKETS);
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const send = deps.send ?? (async (batches: Instruction[][]) => {
    const signer = await signerFromKey(key!);
    const sigs: string[] = [];
    for (const b of batches) sigs.push(await sendInstructions(signer, b));
    return sigs;
  });

  const status = () => {
    if (network !== 'devnet') return { usable: false, reason: `The faucet only exists on devnet: this desk runs on ${network}.` };
    if (!key) return { usable: false, reason: 'FAUCET_SECRET_KEY is not set on this desk: the faucet is off.' };
    return { usable: true, reason: null };
  };

  async function claim(wallet: unknown, ip: string): Promise<ClaimResult> {
    const st = status();
    if (!st.usable) throw new Unavailable(st.reason!);
    if (!isPubkey(wallet)) throw new QuoteError('wallet is not a Solana address');

    // Check and reserve with no await in between: a second request for the same wallet sees the reservation.
    const t = now();
    const since = t - FAUCET_COOLDOWN_S;
    db.prepare('DELETE FROM faucet_claims WHERE ts < ?').run(t - KEEP_CLAIMS_S);
    const last = db.prepare('SELECT MAX(ts) AS ts FROM faucet_claims WHERE wallet = ? AND ts > ?').get(wallet, since) as { ts: number | null };
    if (last.ts !== null) {
      const nextAt = last.ts + FAUCET_COOLDOWN_S;
      return { status: 429, body: { error: `This wallet already got test tokens. You can ask again in ${plainDuration(nextAt - t)}.`, nextAt } };
    }
    const fromIp = db.prepare('SELECT ts FROM faucet_claims WHERE ip = ? AND ts > ? ORDER BY ts').all(ip, since) as { ts: number }[];
    if (fromIp.length >= FAUCET_IP_CAP) {
      const nextAt = fromIp[fromIp.length - FAUCET_IP_CAP].ts + FAUCET_COOLDOWN_S;
      return { status: 429, body: { error: `Too many wallets have claimed from this network address today. Try again in ${plainDuration(nextAt - t)}.`, nextAt } };
    }
    const id = db.prepare('INSERT INTO faucet_claims (wallet, ip, ts, signatures) VALUES (?, ?, ?, ?)').run(wallet, ip, t, '').lastInsertRowid;

    try {
      const groups = await buildFaucetGroups(wallet, key!.address, tokens);
      const signatures = await send(fitBatches(key!.address, groups, deps.maxTxBytes));
      db.prepare('UPDATE faucet_claims SET signatures = ? WHERE id = ?').run(signatures.join(','), id);
      return {
        status: 200,
        body: {
          ok: true, signature: signatures[0], signatures,
          minted: Object.fromEntries(tokens.map((x) => [x.symbol, x.whole])), nextAt: t + FAUCET_COOLDOWN_S,
        },
      };
    } catch (e: any) {
      db.prepare('DELETE FROM faucet_claims WHERE id = ?').run(id); // a failed send does not use up the wallet's turn
      console.error('[faucet]', wallet, e.message);
      throw new QuoteError(`The faucet could not send the tokens: ${e.message}. Nothing was counted against you; try again.`, 502);
    }
  }

  return { status, claim };
}
