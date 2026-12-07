// Indexer: Vita program events (logsSubscribe + getSignaturesForAddress backfill) into SQLite; Phoenix perps
// attribution through Vita's Flight builder code (docs/03_ПУЛ.md §9); weekly leaderboard (docs/04_КОД.md §6);
// referrals bound with a wallet signature.
import { createHash } from 'node:crypto';
import {
  PROGRAM_ID, WS_URL, INDEXER_BACKFILL_MAX, FLIGHT_PROGRAM_ID, PHOENIX_BUILDER_AUTHORITY, FLIGHT_FEE_DECIMALS, QuoteError,
} from './config.ts';
import { getSignaturesForAddress, getTransaction, type SigInfo } from './rpc.ts';
import { parseEvents, f64FromBits, type VitaEvent } from './program.ts';
import { getMeta, setMeta, toJson, type DB } from './db.ts';
import { markUsed } from './risk.ts';
import { userTrades } from './phoenix.ts';
import { etParts, etToUtc } from './calendar.ts';
import { b58decode, b58encode, decodeSignature, isPubkey, verifyBytes } from './keys.ts';

const nowS = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How many backfills ask for a listed transaction before it is given up on (a node that lists it but never returns it). */
export const BACKFILL_TX_TRIES = 5;
/** Most signatures one backfill lists (metadata only, 1000 per call) before it refuses to guess where the gap ends. */
export const BACKFILL_LIST_MAX = 200_000;
export const indexerHealth = { subscribed: false, lastEventAt: 0, lastBackfillAt: 0, backfillError: '', wsError: '', txProcessed: 0, perpsTickAt: 0, perpsError: '' };

/* ======================== program events ======================== */
const WALLET_FIELD = ['user', 'owner', 'signer', 'payer', 'admin'];

/** Rebuilds one position row from all its stored events (order-independent and idempotent). */
export function recomputePosition(db: DB, position: string) {
  const evs = db.prepare('SELECT name, signature, data, ts FROM events WHERE position = ? ORDER BY slot, signature, idx').all(position) as { name: string; signature: string; data: string; ts: number }[];
  const fill = evs.find((e) => e.name === 'Fill');
  if (!fill) return;
  const f = JSON.parse(fill.data);
  const of = (n: string) => evs.find((e) => e.name === n);
  const close = of('Close'), ex = of('Exercise'), settle = of('Settle'), collect = of('Collect');
  const state = close ? 'Closed' : settle ? 'Settled' : collect ? 'Expired' : ex ? 'Exercised' : 'Open';
  const action = Number(f.action);
  const cd = close ? JSON.parse(close.data) : null, sd = settle ? JSON.parse(settle.data) : null, co = collect ? JSON.parse(collect.data) : null;
  db.prepare(`INSERT INTO positions (position, user, mint, action, is_call, pool_is_writer, strike_per_token, size_raw, expiry_ts, premium, fee, epoch, mult, opened_ts, state,
      fill_sig, close_sig, exercise_sig, settle_sig, collect_sig, short_vault, close_premium, settle_token, settle_usdc, collect_returned, updated_ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(position) DO UPDATE SET state = excluded.state, close_sig = excluded.close_sig, exercise_sig = excluded.exercise_sig, settle_sig = excluded.settle_sig,
      collect_sig = excluded.collect_sig, short_vault = excluded.short_vault, close_premium = excluded.close_premium, settle_token = excluded.settle_token,
      settle_usdc = excluded.settle_usdc, collect_returned = excluded.collect_returned, updated_ts = excluded.updated_ts`).run(
    position, f.user, f.mint, action, action === 0 || action === 2 ? 1 : 0, action >= 2 ? 1 : 0, Number(f.strikePerToken), Number(f.sizeRaw), Number(f.expiryTs),
    Number(f.premium), Number(f.fee), Number(f.epoch), f64FromBits(BigInt(f.multBits)), Number(f.ts), state,
    fill.signature, close?.signature ?? null, ex?.signature ?? null, settle?.signature ?? null, collect?.signature ?? null, of('ShortVault') ? 1 : 0,
    cd ? Number(cd.premium) : null, sd ? Number(sd.tokenAmount) : null, sd ? Number(sd.usdcAmount) : null, co ? Number(co.returned) : null, nowS());
}

/** Stores the events of one successful transaction. Returns how many were new. */
export function applyTxEvents(db: DB, signature: string, slot: number, blockTime: number | null, events: VitaEvent[]): number {
  let added = 0;
  const touched = new Set<string>();
  events.forEach((ev, idx) => {
    const wallet = WALLET_FIELD.map((k) => ev[k]).find((v) => typeof v === 'string') ?? null;
    const ts = ev.ts !== undefined ? Number(ev.ts) : blockTime;
    const r = db.prepare('INSERT OR IGNORE INTO events (signature, idx, slot, block_time, tag, name, position, wallet, ts, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(signature, idx, slot, blockTime, ev.tag, ev.name, ev.position ?? null, wallet, ts, toJson(ev));
    if (!r.changes) return;
    added++;
    if (ev.position) touched.add(ev.position);
    if (ev.name === 'Fill' || ev.name === 'Close') markUsed(ev.position, slot);
    if (ev.name === 'Roll') {
      db.prepare(`INSERT OR REPLACE INTO epochs (epoch, nav_start, nav_end, result, junior_end, senior_end, share_price_e12, next_end_ts, prices_hash, ts, signature)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ev.epoch, Number(ev.navStart), Number(ev.navEnd), Number(ev.result), Number(ev.juniorEnd), Number(ev.seniorEnd),
        ev.sharePriceE12.toString(), Number(ev.nextEndTs), Buffer.from(ev.pricesHash).toString('hex'), Number(ev.ts), signature);
    }
  });
  for (const p of touched) recomputePosition(db, p);
  if (added) indexerHealth.lastEventAt = nowS();
  return added;
}

export class Indexer {
  private seen = new Set<string>();
  private ws: WebSocket | null = null;
  private stopped = false;
  private backfilling = false;
  private perpsTicking = false;
  /** Signatures an RPC listed but could not return, with how many backfills asked for them. */
  private missing = new Map<string, number>();
  /** `rpc` is replaceable so the backfill can be tested without a node. */
  constructor(
    private db: DB,
    private rpc: { getSignaturesForAddress: typeof getSignaturesForAddress; getTransaction: typeof getTransaction } = { getSignaturesForAddress, getTransaction },
    private maxPerRound = INDEXER_BACKFILL_MAX,
  ) {}

  handleLogs(signature: string, slot: number, blockTime: number | null, logs: string[] | null, err: unknown) {
    this.seen.add(signature);
    if (this.seen.size > 50_000) this.seen.clear();
    indexerHealth.txProcessed++;
    if (err || !logs) return 0; // a failed transaction changed nothing
    return applyTxEvents(this.db, signature, slot, blockTime, parseEvents(logs, PROGRAM_ID));
  }

  /** Every program signature newer than `until`, newest first. Throws instead of returning a partial list: a gap cannot be told from the end. */
  private async listSignatures(until: string | undefined) {
    const sigs: SigInfo[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await this.rpc.getSignaturesForAddress(PROGRAM_ID, { before, until, limit: 1000 });
      sigs.push(...page);
      if (page.length < 1000) return sigs;
      if (sigs.length >= BACKFILL_LIST_MAX) throw new Error(`more than ${BACKFILL_LIST_MAX} program signatures since the last indexed one; refusing to guess where the gap ends`);
      before = page[page.length - 1].signature;
    }
  }

  /**
   * Replays the logs of every program signature newer than the stored cursor, oldest first, at most `maxPerRound`
   * transactions per round; the cursor moves to the newest signature up to which everything is done, so a long gap is
   * worked off over several rounds and nothing in it is skipped. Two things must not wedge it for good: a cursor the node
   * no longer knows (a reset ledger, a different RPC), and a signature the node lists but never returns. Events are stored
   * by signature, so reading a range twice changes nothing.
   */
  async backfill() {
    if (this.backfilling) return;
    this.backfilling = true;
    try {
      let until = getMeta(this.db, 'last_sig') || undefined;
      let sigs: SigInfo[];
      try {
        sigs = await this.listSignatures(until);
      } catch (e: any) {
        if (!until || !/not found/i.test(String(e?.message))) throw e;
        until = undefined; // the node does not know the cursor: read the whole history it has
        sigs = await this.listSignatures(undefined);
      }
      let fetched = 0, waiting = 0, capped = false, blocked = false;
      let resolved: string | null = null; // newest signature with everything older than it done
      for (const s of sigs.slice().reverse()) {
        let done = true;
        if (!s.err && !this.seen.has(s.signature) && !this.db.prepare('SELECT 1 FROM events WHERE signature = ? LIMIT 1').get(s.signature)) {
          if (fetched >= this.maxPerRound) { capped = true; break; }
          fetched++;
          const tx = await this.rpc.getTransaction(s.signature);
          if (tx) {
            this.missing.delete(s.signature);
            this.handleLogs(s.signature, tx.slot, tx.blockTime ?? null, tx.meta?.logMessages ?? null, tx.meta?.err ?? null);
          } else {
            if (this.missing.size > 10_000) this.missing.clear();
            const asked = (this.missing.get(s.signature) ?? 0) + 1;
            this.missing.set(s.signature, asked);
            if (asked < BACKFILL_TX_TRIES) { waiting++; done = false; } // asked again next round: the cursor stays behind it
          }
        }
        if (done && !blocked) resolved = s.signature;
        else blocked = true;
      }
      if (resolved) setMeta(this.db, 'last_sig', resolved);
      else if (!sigs.length && !until) setMeta(this.db, 'last_sig', '');
      indexerHealth.lastBackfillAt = nowS();
      indexerHealth.backfillError = waiting ? `${waiting} transaction(s) listed but not returned by the node yet`
        : capped ? `catching up: ${this.maxPerRound} transactions per round, more to come` : '';
    } catch (e: any) {
      indexerHealth.backfillError = e.message;
    } finally {
      this.backfilling = false;
    }
  }

  private subscribe(attempt = 0) {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(WS_URL);
    } catch (e: any) {
      indexerHealth.wsError = e.message;
      setTimeout(() => this.subscribe(attempt + 1), Math.min(60_000, 2000 * 2 ** attempt)).unref();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [PROGRAM_ID] }, { commitment: 'confirmed' }] }));
    };
    ws.onmessage = (m: MessageEvent) => {
      try {
        const j = JSON.parse(String(m.data));
        if (j.id === 1 && j.result !== undefined) {
          indexerHealth.subscribed = true;
          indexerHealth.wsError = '';
          attempt = 0;
          this.backfill(); // close any gap from before the subscription
        } else if (j.id === 1 && j.error) {
          indexerHealth.wsError = j.error.message;
        } else if (j.method === 'logsNotification') {
          const v = j.params.result.value;
          this.handleLogs(v.signature, Number(j.params.result.context.slot), null, v.logs, v.err);
        }
      } catch (e: any) {
        indexerHealth.wsError = `bad message: ${e.message}`;
      }
    };
    ws.onerror = () => {
      indexerHealth.wsError = 'websocket error';
    };
    ws.onclose = () => {
      indexerHealth.subscribed = false;
      if (!this.stopped) setTimeout(() => this.subscribe(attempt + 1), Math.min(60_000, 2000 * 2 ** attempt)).unref();
    };
  }

  async start() {
    await this.backfill();
    this.subscribe();
    setInterval(() => this.backfill(), 60_000).unref();
    setInterval(() => this.perpsTick(), 60_000).unref();
  }
  stop() {
    this.stopped = true;
    this.ws?.close();
  }

  /* ---------------- perps attribution ---------------- */
  async perpsTick() {
    if (!isPubkey(PHOENIX_BUILDER_AUTHORITY)) return;
    if (this.perpsTicking) return; // never let two ticks overlap: a flood of junk wallets could pile them up
    this.perpsTicking = true;
    try {
      const wallets = this.db.prepare('SELECT DISTINCT wallet FROM perp_tx WHERE created_at > ?').all(nowS() - 7 * 86400) as { wallet: string }[];
      for (const { wallet } of wallets) {
        await attributeWallet(this.db, wallet);
        await sleep(1000);
      }
      indexerHealth.perpsTickAt = nowS();
      indexerHealth.perpsError = '';
    } catch (e: any) {
      indexerHealth.perpsError = e.message;
    } finally {
      this.perpsTicking = false;
    }
  }
}

/* ======================== perps attribution ======================== */
/** Flight instruction with our builder authority among its accounts, and the fee it logged.
 *  NOT VERIFIED: which account index holds the builder authority (any position is accepted), and the units of the
 *  logged fee (FLIGHT_FEE_DECIMALS, default 6 = USDC native units). */
export function verifyFlightTx(tx: any, builder = PHOENIX_BUILDER_AUTHORITY, flight = FLIGHT_PROGRAM_ID): { ok: boolean; builderIx: boolean; fee: number; amounts: number[] } {
  const res = { ok: false, builderIx: false, fee: 0, amounts: [] as number[] };
  if (!tx || tx.meta?.err) return res;
  const msg = tx.transaction?.message;
  const keys: string[] = [...(msg?.accountKeys ?? []), ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const flightIdx = keys.indexOf(flight), builderIdx = keys.indexOf(builder);
  if (flightIdx < 0 || builderIdx < 0) return res;
  const ixs: any[] = [...(msg?.instructions ?? []), ...((tx.meta?.innerInstructions ?? []).flatMap((x: any) => x.instructions))];
  res.builderIx = ixs.some((ix) => ix.programIdIndex === flightIdx && (ix.accounts ?? []).includes(builderIdx));
  // fee lines logged while Flight is the running program
  const stack: string[] = [];
  for (const line of tx.meta?.logMessages ?? []) {
    let m: RegExpExecArray | null;
    if ((m = /^Program (\S+) invoke \[\d+\]$/.exec(line))) stack.push(m[1]);
    else if ((m = /^Program (\S+) (success|failed)/.exec(line))) { if (stack[stack.length - 1] === m[1]) stack.pop(); }
    else if (stack[stack.length - 1] === flight && (m = /Found trade amount (\d+(?:\.\d+)?), collected fee: (\d+(?:\.\d+)?)/.exec(line))) {
      res.amounts.push(Number(m[1]));
      res.fee += Number(m[2]) / 10 ** FLIGHT_FEE_DECIMALS;
    }
  }
  res.ok = res.builderIx && res.amounts.length > 0;
  return res;
}

const n = (s: any) => (s === null || s === undefined || s === '' ? 0 : Number(s));
/** A fill that reduces or flips the position counts as a closed trade. */
export function isClosingFill(before: number, after: number) {
  if (before === 0) return false;
  return Math.abs(after) < Math.abs(before) || Math.sign(after) !== Math.sign(before);
}

export async function attributeWallet(db: DB, wallet: string) {
  const ours = new Map((db.prepare('SELECT signature, verified FROM perp_tx WHERE wallet = ?').all(wallet) as { signature: string; verified: number | null }[]).map((r) => [r.signature, r.verified]));
  if (!ours.size) return;
  const trades = await userTrades(wallet, 100);
  const bySig = new Map<string, any[]>();
  for (const t of trades) {
    if (!ours.has(t.signature)) continue;
    if (db.prepare('SELECT 1 FROM perp_fills WHERE signature = ? AND fill_id = ?').get(t.signature, String(t.fillId))) continue;
    if (!bySig.has(t.signature)) bySig.set(t.signature, []);
    bySig.get(t.signature)!.push(t);
  }
  for (const [sig, fills] of bySig) {
    const v = verifyFlightTx(await getTransaction(sig));
    db.prepare('UPDATE perp_tx SET verified = ?, checked_at = ? WHERE signature = ?').run(v.ok ? 1 : v.builderIx ? 2 : 0, nowS(), sig);
    if (!v.ok) continue; // not routed through our builder code, or no fee log (maker/pending fills): left out (docs/03_ПУЛ.md §9.4)
    const notionals = fills.map((f) => Math.abs(n(f.baseLotsDelta)) * n(f.price));
    const total = notionals.reduce((a, x) => a + x, 0) || 1;
    fills.forEach((f, i) => {
      db.prepare(`INSERT OR IGNORE INTO perp_fills (signature, fill_id, wallet, market, ts, notional, realized_pnl, phoenix_fee, vita_fee, closed, raw)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sig, String(f.fillId), wallet, String(f.marketSymbol), Math.floor(Date.parse(f.timestamp) / 1000),
        notionals[i], n(f.realizedPnl), n(f.fees), (v.fee * notionals[i]) / total, isClosingFill(n(f.baseLotsBefore), n(f.baseLotsAfter)) ? 1 : 0, JSON.stringify(f));
    });
  }
}

/** The site reports a perps transaction it sent through Vita. Only a candidate until attributeWallet verifies it. */
export function notePerpTx(db: DB, wallet: string, signature: string, kind = 'order') {
  if (!isPubkey(wallet)) throw new QuoteError('wallet is not a Solana address');
  const sig = (() => { try { return b58decode(signature); } catch { return null; } })();
  if (!sig || sig.length !== 64) throw new QuoteError('signature is not a transaction signature');
  db.prepare('INSERT OR IGNORE INTO perp_tx (signature, wallet, kind, created_at) VALUES (?, ?, ?, ?)').run(signature, wallet, kind.slice(0, 40), nowS());
}

/* ======================== leaderboard ======================== */
export const LEADERBOARD_SQL = `
SELECT wallet,
       SUM(realized_pnl - phoenix_fee - vita_fee) / SUM(notional) AS ret,
       SUM(realized_pnl - phoenix_fee - vita_fee) AS pnl,
       COUNT(*) AS trades, COUNT(DISTINCT market) AS markets, SUM(notional) AS volume
FROM perp_fills WHERE closed = 1 AND notional >= 25 AND ts BETWEEN :week_start AND :week_end
GROUP BY wallet HAVING trades >= 10 AND markets >= 3
ORDER BY ret DESC`;
export const PRIZE_SCALE = [0.4, 0.2, 0.1, 0.06, 0.05, 0.05, 0.04, 0.04, 0.03, 0.03];

/** ET week (Mon 00:00 to Sun 23:59:59) for `current`, `last` or an ISO week `YYYY-Www`. */
export function weekRange(week: string | undefined, nowMs = Date.now()): { start: number; end: number; label: string; iso: string } {
  const mondayOf = (y: number, m: number, d: number) => {
    const t = new Date(Date.UTC(y, m - 1, d));
    const back = (t.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(y, m - 1, d - back));
  };
  let mon: Date;
  if (!week || week === 'current' || week === 'last') {
    const p = etParts(nowMs);
    mon = mondayOf(p.y, p.m, p.d);
    if (week === 'last') mon = new Date(mon.getTime() - 7 * 86400_000);
  } else {
    const m = /^(\d{4})-W(\d{2})$/.exec(week);
    if (!m) throw new QuoteError('week must be current, last or YYYY-Www');
    const jan4 = mondayOf(Number(m[1]), 1, 4);
    mon = new Date(jan4.getTime() + (Number(m[2]) - 1) * 7 * 86400_000);
  }
  const next = new Date(mon.getTime() + 7 * 86400_000);
  const start = Math.floor(etToUtc(mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate(), 0) / 1000);
  const end = Math.floor(etToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0) / 1000) - 1;
  // ISO week number of that Monday
  const thu = new Date(mon.getTime() + 3 * 86400_000);
  const y = thu.getUTCFullYear();
  const wk = 1 + Math.round((thu.getTime() - mondayOf(y, 1, 4).getTime() - 3 * 86400_000) / (7 * 86400_000));
  const sun = new Date(next.getTime() - 86400_000);
  const f = (d: Date) => d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  return { start, end, label: `Week ${wk} · ${f(mon)} to ${f(sun)} ET`, iso: `${y}-W${String(wk).padStart(2, '0')}` };
}

export function leaderboard(db: DB, week?: string, you?: string, nowMs = Date.now()) {
  const w = weekRange(week, nowMs);
  const rows = db.prepare(LEADERBOARD_SQL).all({ week_start: w.start, week_end: w.end }) as { wallet: string; ret: number; pnl: number; trades: number; markets: number; volume: number }[];
  const fees = (db.prepare('SELECT COALESCE(SUM(vita_fee), 0) AS f FROM perp_fills WHERE ts BETWEEN ? AND ?').get(w.start, w.end) as { f: number }).f;
  const prizePool = fees * 0.2;
  const ranked = rows.map((r, i) => ({ rank: i + 1, ...r, prizeEst: i < PRIZE_SCALE.length ? prizePool * PRIZE_SCALE[i] : 0 }));
  let me: any = null;
  if (you && isPubkey(you)) {
    const p = db.prepare('SELECT COUNT(*) AS trades, COUNT(DISTINCT market) AS markets FROM perp_fills WHERE wallet = ? AND closed = 1 AND notional >= 25 AND ts BETWEEN ? AND ?').get(you, w.start, w.end) as { trades: number; markets: number };
    const r = ranked.find((x) => x.wallet === you);
    me = { wallet: you, ranked: !!r, rank: r?.rank ?? null, trades: p.trades, markets: p.markets, needTrades: 10, needMarkets: 3 };
  }
  return { week: w.iso, label: w.label, start: w.start, end: w.end, prizePool, rules: 'Return on notional after fees. 10 closed trades on 3 markets, each at least 25 USDC.', rows: ranked, you: me };
}

export function hallOfFame(db: DB) {
  return db.prepare('SELECT wallet, SUM(notional) AS volume, COUNT(*) AS trades FROM perp_fills GROUP BY wallet ORDER BY volume DESC LIMIT 50').all();
}

/* ======================== referrals ======================== */
export const referralMessage = (code: string, wallet: string, nonce: string) => `Perqon referral. Invited by ${code}. Wallet ${wallet}. Nonce ${nonce}`;

/** First 4 base58 characters of SHA-256(pubkey); longer on a collision with another wallet. */
export function referralCode(db: DB, wallet: string): string {
  if (!isPubkey(wallet)) throw new QuoteError('not a Solana address');
  const have = db.prepare('SELECT code FROM referral_codes WHERE wallet = ?').get(wallet) as { code: string } | undefined;
  if (have) return have.code;
  const h = b58encode(new Uint8Array(createHash('sha256').update(b58decode(wallet)).digest()));
  for (let len = 4; len <= h.length; len++) {
    const code = h.slice(0, len);
    const taken = db.prepare('SELECT wallet FROM referral_codes WHERE code = ?').get(code) as { wallet: string } | undefined;
    if (!taken) {
      db.prepare('INSERT INTO referral_codes (code, wallet, created_at) VALUES (?, ?, ?)').run(code, wallet, nowS());
      return code;
    }
  }
  throw new Error('no free referral code');
}

/** Next Monday 12:00 ET after `ms` (weekly payout time). */
export function nextPayoutTs(ms = Date.now()) {
  for (let i = 0; i < 8; i++) {
    const p = etParts(ms + i * 86400_000);
    if (p.wd !== 1) continue;
    const t = etToUtc(p.y, p.m, p.d, 12);
    if (t > ms) return Math.floor(t / 1000);
  }
  return null;
}

/** Referral terms: the referrer gets `share` of the Vita fee on an invitee's fills for `days` days, once they have traded `unlockVolume` USDC themselves. */
export const REFERRAL = { share: 0.25, days: 90, unlockVolume: 500 } as const;

export const referralTerms = () => ({ ...REFERRAL, payout: 'weekly' });

export function referralView(db: DB, wallet: string) {
  const code = referralCode(db, wallet);
  const own = (db.prepare('SELECT COALESCE(SUM(notional), 0) AS v FROM perp_fills WHERE wallet = ?').get(wallet) as { v: number }).v;
  const invitees = db.prepare('SELECT invitee, bound_at FROM referrals WHERE referrer = ? ORDER BY bound_at').all(wallet) as { invitee: string; bound_at: number }[];
  const unlocked = own >= REFERRAL.unlockVolume;
  const friends = invitees.map((i) => {
    const volume = (db.prepare('SELECT COALESCE(SUM(notional), 0) AS v FROM perp_fills WHERE wallet = ?').get(i.invitee) as { v: number }).v;
    const fees = (db.prepare('SELECT COALESCE(SUM(vita_fee), 0) AS f FROM perp_fills WHERE wallet = ? AND ts BETWEEN ? AND ?').get(i.invitee, i.bound_at, i.bound_at + REFERRAL.days * 86400) as { f: number }).f;
    return { wallet: i.invitee, joinedAt: i.bound_at, volume, fees, reward: unlocked ? fees * REFERRAL.share : 0 };
  });
  const volume = friends.reduce((a, f) => a + f.volume, 0);
  const earned = friends.reduce((a, f) => a + f.reward, 0);
  const paid = (db.prepare("SELECT COALESCE(SUM(amount), 0) AS a FROM payouts WHERE wallet = ? AND kind = 'referral'").get(wallet) as { a: number }).a;
  const payouts = db.prepare("SELECT amount, signature, ts FROM payouts WHERE wallet = ? AND kind = 'referral' ORDER BY ts DESC").all(wallet);
  const boundTo = db.prepare('SELECT referrer, code, bound_at FROM referrals WHERE invitee = ?').get(wallet) ?? null;
  return {
    wallet, code, link: `/?r=${code}`, unlockVolume: REFERRAL.unlockVolume, ownVolume: own, unlocked, share: REFERRAL.share, days: REFERRAL.days,
    invitees: invitees.length, inviteeVolume: volume, earned, paid, payouts, friends, nextPayout: nextPayoutTs(), invitedBy: boundTo,
    note: 'Payouts are sent manually by the team; this server only computes amounts.',
  };
}

export async function bindReferral(db: DB, b: { wallet?: string; code?: string; nonce?: string; signature?: string }) {
  const { wallet, code, nonce } = b;
  if (!isPubkey(wallet)) throw new QuoteError('wallet is not a Solana address');
  if (typeof code !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{4,12}$/.test(code)) throw new QuoteError('bad referral code');
  if (typeof nonce !== 'string' || !/^[A-Za-z0-9]{8,64}$/.test(nonce)) throw new QuoteError('nonce must be 8-64 letters or digits');
  const sig = decodeSignature(b.signature);
  if (!sig) throw new QuoteError('signature must be 64 bytes, base58 or base64');
  const ref = db.prepare('SELECT wallet FROM referral_codes WHERE code = ?').get(code) as { wallet: string } | undefined;
  if (!ref) throw new QuoteError('Unknown referral code');
  if (ref.wallet === wallet) throw new QuoteError("You can't invite yourself");
  if (db.prepare('SELECT 1 FROM referrals WHERE invitee = ?').get(wallet)) throw new QuoteError('This wallet is already bound to a referrer');
  if (db.prepare('SELECT 1 FROM perp_tx WHERE wallet = ? LIMIT 1').get(wallet)) throw new QuoteError('Referrals bind on the first visit, before any perps trade through Vita');
  const message = referralMessage(code, wallet, nonce);
  if (!(await verifyBytes(sig, new TextEncoder().encode(message), b58decode(wallet)))) throw new QuoteError('Signature does not match this wallet and message', 401);
  db.prepare('INSERT INTO referrals (invitee, referrer, code, message, sig, bound_at) VALUES (?, ?, ?, ?, ?, ?)').run(wallet, ref.wallet, code, message, b58encode(sig), nowS());
  return { ok: true, invitee: wallet, referrer: ref.wallet, code };
}
