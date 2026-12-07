// Keeper (operator key): every minute
//   - note_paused / note_resumed for positions in their exercise window when the issuer pauses / resumes a mint
//   - exercise options the pool holds when ≥ 0.5% in the money at the 3:00 PM ET price (in the window, until 3:55)
//   - settle exercised positions; collect open positions whose window has passed (pause extension respected)
//   - roll the pool at the epoch end (Friday 4:05 PM ET or later) with a Jupiter snapshot whose SHA-256 goes on chain
// Not automated (logged as "manual"): buying xStocks for a pool-held put without inventory, selling excess inventory
// before the roll, Monday builder-fee payouts.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { KeyPairSigner } from '@solana/kit';
import { DATA_DIR, MARKETS, PROGRAM_ID, EXERCISE_ITM_MIN, marketByMint } from './config.ts';
import { getProgramAccounts, getMultipleAccounts } from './rpc.ts';
import {
  decodePosition, decodeMarket, positionAccounts, exerciseIx, settleOrCollectIx, notePauseIx, poolRollIx, ACCOUNT_SIZES, f64FromBits,
  perpFundingIx, perpLiquidateIx,
  type PositionAcct, type MarketAcct,
} from './program.ts';
import { perpReady, listOpenPositions, perpFundingSigned } from './perpopt.ts';
import { chainState, refreshChain, positionsToServe } from './risk.ts';
import { mintState, usdPriceAt, jupPrice, pollMints } from './prices.ts';
import { effectiveMultiplier, parseMint } from './mint.ts';
import { fetchJupiterPrices } from './jupiter.ts';
import { nextEpochEnd } from './calendar.ts';
import { sendInstructions } from './tx.ts';
import type { DB } from './db.ts';

const nowS = () => Math.floor(Date.now() / 1000);
export const SNAPSHOT_DIR = join(DATA_DIR, 'roll-snapshots');
// How often the keeper charges funding on a perp position. The program computes dt from
// last_funding_ts, so a longer gap just charges more at once — this only bounds tx volume.
const PERP_FUNDING_MIN_S = 60;
export const keeperHealth = { enabled: false, operator: '' as string, lastTickAt: 0, lastError: '', operatorMatchesConfig: null as boolean | null, rollStatus: '' as string, manual: [] as string[], perpOpen: 0 };

/** End of the exercise window for a position, with the issuer-pause extension (INTERFACE.md "Exercise window").
 *  Infinity while paused and not resumed. resume_ts == 0 is read as "not resumed" (NOT VERIFIED against the program). */
export function windowEnd(p: PositionAcct, windowS: number, graceS: number): number {
  const base = Number(p.expiryTs) + windowS;
  if (!p.pauseSeen) return base;
  if (p.resumeTs === 0n) return Infinity;
  return Math.max(base, Number(p.resumeTs) + graceS);
}

/** In-the-money fraction for the holder at a raw-token price. */
export function itm(p: { isCall: number; strikePerToken: bigint }, tokenPrice: number) {
  const k = Number(p.strikePerToken) / 1e6;
  return p.isCall ? tokenPrice / k - 1 : k / tokenPrice - 1;
}

type Backoff = { n: number; next: number };
export class Keeper {
  private backoff = new Map<string, Backoff>();
  private running = false;
  constructor(private db: DB, private signer: KeyPairSigner) {
    keeperHealth.enabled = true;
    keeperHealth.operator = signer.address;
  }

  private log(action: string, target: string, signature: string | null, error: string | null) {
    this.db.prepare('INSERT INTO keeper_log (ts, action, target, signature, error) VALUES (?, ?, ?, ?, ?)').run(nowS(), action, target, signature, error);
  }
  private due(key: string) {
    const b = this.backoff.get(key);
    return !b || b.next <= nowS();
  }
  private async attempt(key: string, action: string, target: string, fn: () => Promise<string>) {
    if (!this.due(key)) return;
    try {
      const sig = await fn();
      this.backoff.delete(key);
      this.log(action, target, sig, null);
    } catch (e: any) {
      const b = this.backoff.get(key) || { n: 0, next: 0 };
      b.n++;
      b.next = nowS() + Math.min(3600, 60 * 2 ** Math.min(b.n, 6));
      this.backoff.set(key, b);
      this.log(action, target, null, e.message);
    }
  }

  start() {
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.tick();
        keeperHealth.lastError = '';
      } catch (e: any) {
        keeperHealth.lastError = e.message;
      } finally {
        keeperHealth.lastTickAt = nowS();
        this.running = false;
      }
    };
    tick();
    setInterval(tick, 60_000).unref();
  }

  async tick() {
    await pollMints(); // pause flags fresh for this minute
    const st = (await refreshChain()) ?? chainState(120);
    if (!st) throw new Error('pool state not readable; keeper idle');
    keeperHealth.operatorMatchesConfig = st.config.operator === this.signer.address;
    if (!keeperHealth.operatorMatchesConfig) throw new Error(`operator key ${this.signer.address} is not config.operator ${st.config.operator}`);
    const t = nowS();
    const windowS = Number(st.config.exerciseWindowS), graceS = Number(st.config.pauseGraceS);
    // open (state 0) and exercised (state 1) positions, filtered on chain by the state byte at offset 5
    const [open, exercised] = positionsToServe(st)
      ? await Promise.all([0, 1].map((s) => getProgramAccounts(PROGRAM_ID, { dataSize: ACCOUNT_SIZES.position, memcmp: [{ offset: 5, bytes: new Uint8Array([s]) }] })))
      : [[], []]; // the pool counts no Open or Exercised position: nothing to do, and no RPC credits spent
    keeperHealth.manual = [];

    for (const { pubkey, data } of open) {
      const p = decodePosition(data);
      const ms = mintState(p.mint);
      const expiry = Number(p.expiryTs);
      const wEnd = windowEnd(p, windowS, graceS);
      const inWindow = t >= expiry && t <= wEnd;
      const acc = () => positionAccounts({ position: pubkey, mint: p.mint, user: p.user, tokenVault: p.tokenVault, usdcVault: p.usdcVault });

      // issuer pause during the window: record it so the window extends; record the resume
      if (ms && inWindow && ms.info.paused && !p.pauseSeen) {
        await this.attempt(`note7:${pubkey}`, 'note_paused', pubkey, async () => sendInstructions(this.signer, [await notePauseIx(7, pubkey, p.mint)]));
        continue;
      }
      if (ms && p.pauseSeen && p.resumeTs === 0n && !ms.info.paused) {
        await this.attempt(`note8:${pubkey}`, 'note_resumed', pubkey, async () => sendInstructions(this.signer, [await notePauseIx(8, pubkey, p.mint)]));
        continue;
      }

      // the pool holds when pool_is_writer == 0 (the user sold): exercise when worth it, 3:00–3:55 PM ET
      if (!p.poolIsWriter && inWindow && t <= expiry + windowS - 300 && ms && !ms.info.paused) {
        const at = usdPriceAt(p.mint, expiry);
        const now = jupPrice(p.mint);
        const mult = effectiveMultiplier(ms.info, t);
        const ref = at ? at.usd * mult : null;
        const cur = now ? now.p.usdPrice * mult : null;
        const def = marketByMint(p.mint);
        if (ref !== null && cur !== null && itm(p, ref) >= EXERCISE_ITM_MIN && itm(p, cur) > 0) {
          const mk = st.markets[p.mint];
          if (!p.isCall && (!mk || mk.inventory < p.sizeRaw)) {
            keeperHealth.manual.push(`put ${pubkey} (${def?.symbol}) is in the money but the pool has ${Number(mk?.inventory ?? 0n) / 1e8} tokens, needs ${Number(p.sizeRaw) / 1e8}: buy via operator_rebalance before ${new Date((expiry + windowS) * 1000).toISOString()}`);
          } else if (p.isCall && st.freeUsdc < p.strikeUsdc) {
            keeperHealth.manual.push(`call ${pubkey} is in the money but free pool USDC ${Number(st.freeUsdc) / 1e6} < strike ${Number(p.strikeUsdc) / 1e6}`);
          } else {
            await this.attempt(`ex:${pubkey}`, 'exercise', pubkey, async () => sendInstructions(this.signer, [exerciseIx(this.signer.address, await acc())]));
          }
        } else if (ref === null && t > expiry + 120) {
          keeperHealth.manual.push(`no 3:00 PM price sample for ${pubkey}; exercise skipped (server was not running at expiry)`);
        }
        continue;
      }

      if (t > wEnd) {
        await this.attempt(`col:${pubkey}`, 'collect', pubkey, async () => sendInstructions(this.signer, [settleOrCollectIx(10, this.signer.address, await acc())]));
      }
    }

    for (const { pubkey, data } of exercised) {
      const p = decodePosition(data);
      const ms = mintState(p.mint);
      if (ms?.info.paused) continue; // settle moves the token; it would fail while paused
      await this.attempt(`set:${pubkey}`, 'settle', pubkey, async () =>
        sendInstructions(this.signer, [settleOrCollectIx(9, this.signer.address, await positionAccounts({ position: pubkey, mint: p.mint, user: p.user, tokenVault: p.tokenVault, usdcVault: p.usdcVault }))]));
    }

    await this.perpSweep(t);
    await this.maybeRoll(open.length + exercised.length);
  }

  /** Perpetual options: charge funding on every open position and liquidate drained ones.
   *  The perp book is separate from the epoch pool, so this never affects the roll. */
  async perpSweep(t: number) {
    if (!perpReady()) return;
    let positions: Awaited<ReturnType<typeof listOpenPositions>>;
    try {
      positions = await listOpenPositions();
    } catch (e: any) {
      keeperHealth.manual.push(`perp sweep failed: ${e.message}`);
      return;
    }
    keeperHealth.perpOpen = positions.length;
    for (const p of positions) {
      if (p.margin === 0n) {
        // margin exhausted: close it (permissionless), freeing the book's reserve
        await this.attempt(`perpliq:${p.address}`, 'perp_liquidate', p.address, async () =>
          sendInstructions(this.signer, [await perpLiquidateIx({ caller: this.signer.address, position: p.address })]));
        continue;
      }
      if (t - p.lastFundingTs < PERP_FUNDING_MIN_S) continue;
      const signed = await perpFundingSigned(p);
      if (!signed) { keeperHealth.manual.push(`perp funding ${p.address}: no price sample`); continue; }
      if (signed.skip) continue;
      await this.attempt(`perpfund:${p.address}`, 'perp_funding', p.address, async () =>
        sendInstructions(this.signer, [signed.ed25519Ix, await perpFundingIx({ operator: this.signer.address, position: p.address })]));
    }
  }

  async maybeRoll(openOnChain: number) {
    const st = chainState(60);
    if (!st) return;
    const t = nowS();
    const end = Number(st.pool.epochEndTs);
    if (t < end + 300) {
      keeperHealth.rollStatus = `epoch ${st.pool.epoch} ends ${new Date(end * 1000).toISOString()}; roll from +5 min`;
      return;
    }
    if (st.pool.openPositions > 0 || openOnChain > 0) {
      const pausedMints = MARKETS.filter((m) => mintState(m.mint)?.info.paused).map((m) => m.symbol);
      keeperHealth.rollStatus = pausedMints.length
        ? `Roll waits for the issuer to resume ${pausedMints.join(', ')} transfers.`
        : `Roll waits: ${st.pool.openPositions} open positions (collect/settle pending)`;
      return;
    }
    await this.attempt(`roll:${st.pool.epoch}`, 'pool_roll', `epoch ${st.pool.epoch}`, () => this.roll(st.pool.epoch, st.config.marketCount));
  }

  /** Snapshot → file → SHA-256 → PoolRoll. The file is written before the transaction and served by the API. */
  async roll(epoch: number, marketCount: number): Promise<string> {
    // every market account in index order (the program needs all of them, including ones this server does not list)
    const all = await getProgramAccounts(PROGRAM_ID, { dataSize: ACCOUNT_SIZES.market });
    const markets: (MarketAcct & { address: string })[] = all.map((a) => ({ ...decodeMarket(a.data), address: a.pubkey })).sort((a, b) => a.index - b.index);
    if (markets.length !== marketCount || markets.some((m, i) => m.index !== i)) throw new Error(`market accounts ${markets.map((m) => m.index).join(',')} do not match market_count ${marketCount}`);
    const mints = markets.map((m) => m.mint);
    const { raw, data, url } = await fetchJupiterPrices(mints);
    const { slot, values } = await getMultipleAccounts(mints);
    const t = nowS();
    const prices = markets.map((m, i) => {
      const jp = data[m.mint];
      if (!jp || !(jp.usdPrice > 0)) throw new Error(`no Jupiter price for ${m.mint}`);
      if (!values[i]) throw new Error(`mint ${m.mint} not readable`);
      const mult = effectiveMultiplier(parseMint(values[i]!.data), t);
      // USDC (6 dp) per 1.00000000 raw token = usdPrice × multiplier. NOT VERIFIED that the program expects the
      // multiplier included (PoolRoll gets no mint accounts, so it cannot apply it itself).
      return { index: m.index, mint: m.mint, symbol: marketByMint(m.mint)?.symbol ?? null, usdPrice: jp.usdPrice, multiplier: mult, priceU64: BigInt(Math.round(jp.usdPrice * mult * 1e6)) };
    });
    const nextEnd = nextEpochEnd(Date.now() + 3600_000 + 1000);
    const snapshot = {
      kind: 'vita-roll-prices', programId: PROGRAM_ID, epoch, takenAt: t, mintSlot: slot, source: url, nextEpochEndTs: nextEnd,
      prices: prices.map((p) => ({ ...p, priceU64: p.priceU64.toString() })),
      jupiterResponse: JSON.parse(raw),
    };
    const bytes = Buffer.from(JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    const hash = createHash('sha256').update(bytes).digest();
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
    writeFileSync(join(SNAPSHOT_DIR, `epoch-${epoch}-${t}.json`), bytes);
    const ix = await poolRollIx({ operator: this.signer.address, poolEpoch: epoch, nextEpochEndTs: BigInt(nextEnd), pricesHash: new Uint8Array(hash), markets, prices: prices.map((p) => p.priceU64) });
    return sendInstructions(this.signer, [ix]);
  }
}

/** The snapshot file whose SHA-256 equals the on-chain prices_hash of `epoch` (hex). Exact bytes, or null. */
export function findSnapshot(epoch: number, hashHex: string | null): { file: string; bytes: Buffer; sha256: string } | null {
  if (!existsSync(SNAPSHOT_DIR)) return null;
  const files = readdirSync(SNAPSHOT_DIR).filter((f) => f.startsWith(`epoch-${epoch}-`) && f.endsWith('.json')).sort().reverse();
  for (const f of files) {
    const bytes = readFileSync(join(SNAPSHOT_DIR, f));
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (!hashHex || sha === hashHex) return { file: f, bytes, sha256: sha };
  }
  return null;
}
