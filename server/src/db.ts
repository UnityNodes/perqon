// SQLite through the built-in node:sqlite (no native build). One file in DATA_DIR.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './config.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- every decoded program event; amounts as integers (raw units), u64 that may exceed 2^53 as TEXT
CREATE TABLE IF NOT EXISTS events (
  signature TEXT NOT NULL, idx INTEGER NOT NULL, slot INTEGER, block_time INTEGER,
  tag INTEGER NOT NULL, name TEXT NOT NULL, position TEXT, wallet TEXT, ts INTEGER, data TEXT NOT NULL,
  PRIMARY KEY (signature, idx)
);
CREATE INDEX IF NOT EXISTS events_position ON events(position);
CREATE INDEX IF NOT EXISTS events_wallet ON events(wallet, name, ts);
CREATE INDEX IF NOT EXISTS events_name_ts ON events(name, ts);

-- positions as known from Fill and later events
CREATE TABLE IF NOT EXISTS positions (
  position TEXT PRIMARY KEY, user TEXT NOT NULL, mint TEXT NOT NULL, action INTEGER NOT NULL, is_call INTEGER NOT NULL,
  pool_is_writer INTEGER NOT NULL, strike_per_token INTEGER NOT NULL, size_raw INTEGER NOT NULL, expiry_ts INTEGER NOT NULL,
  premium INTEGER NOT NULL, fee INTEGER NOT NULL, epoch INTEGER NOT NULL, mult REAL, opened_ts INTEGER, state TEXT NOT NULL,
  fill_sig TEXT, close_sig TEXT, exercise_sig TEXT, settle_sig TEXT, collect_sig TEXT, short_vault INTEGER DEFAULT 0,
  close_premium INTEGER, settle_token INTEGER, settle_usdc INTEGER, collect_returned INTEGER, updated_ts INTEGER
);
CREATE INDEX IF NOT EXISTS positions_user ON positions(user);
CREATE INDEX IF NOT EXISTS positions_series ON positions(mint, expiry_ts, state);

CREATE TABLE IF NOT EXISTS epochs (
  epoch INTEGER PRIMARY KEY, nav_start INTEGER, nav_end INTEGER, result INTEGER, junior_end INTEGER, senior_end INTEGER,
  share_price_e12 TEXT, next_end_ts INTEGER, prices_hash TEXT, ts INTEGER, signature TEXT
);

-- perps transactions the site reported as sent through Vita (candidates; perp_fills holds the verified ones)
CREATE TABLE IF NOT EXISTS perp_tx (signature TEXT PRIMARY KEY, wallet TEXT NOT NULL, kind TEXT, created_at INTEGER NOT NULL, checked_at INTEGER, verified INTEGER);
CREATE INDEX IF NOT EXISTS perp_tx_wallet ON perp_tx(wallet, created_at);

CREATE TABLE IF NOT EXISTS perp_fills (
  signature TEXT NOT NULL, fill_id TEXT NOT NULL, wallet TEXT NOT NULL, market TEXT NOT NULL, ts INTEGER NOT NULL,
  notional REAL NOT NULL, realized_pnl REAL NOT NULL, phoenix_fee REAL NOT NULL, vita_fee REAL NOT NULL, closed INTEGER NOT NULL,
  raw TEXT, PRIMARY KEY (signature, fill_id)
);
CREATE INDEX IF NOT EXISTS perp_fills_wallet ON perp_fills(wallet, ts);
CREATE INDEX IF NOT EXISTS perp_fills_ts ON perp_fills(ts);

CREATE TABLE IF NOT EXISTS referral_codes (code TEXT PRIMARY KEY, wallet TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS referrals (invitee TEXT PRIMARY KEY, referrer TEXT NOT NULL, code TEXT NOT NULL, message TEXT NOT NULL, sig TEXT NOT NULL, bound_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payouts (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, signature TEXT, ts INTEGER NOT NULL, note TEXT);

CREATE TABLE IF NOT EXISTS quotes_audit (
  quote_id TEXT PRIMARY KEY, wallet TEXT NOT NULL, mint TEXT NOT NULL, action INTEGER NOT NULL, strike_per_token INTEGER NOT NULL,
  size_raw INTEGER NOT NULL, expiry_ts INTEGER NOT NULL, premium INTEGER NOT NULL, fee INTEGER NOT NULL, epoch INTEGER NOT NULL,
  valid_until INTEGER NOT NULL, position TEXT NOT NULL, ip TEXT, iv REAL, token_price REAL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS quotes_audit_created ON quotes_audit(created_at);

CREATE TABLE IF NOT EXISTS keeper_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, action TEXT NOT NULL, target TEXT, signature TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS heartbeat (minute INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS acks (wallet TEXT PRIMARY KEY, ts INTEGER NOT NULL);

-- devnet faucet: one row per claim (written before the send, removed if the send fails); drives the 24 h wallet cooldown and the per-address cap
CREATE TABLE IF NOT EXISTS faucet_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet TEXT NOT NULL, ip TEXT NOT NULL, ts INTEGER NOT NULL, signatures TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS faucet_claims_wallet ON faucet_claims(wallet, ts);
CREATE INDEX IF NOT EXISTS faucet_claims_ip ON faucet_claims(ip, ts);
`;

export type DB = DatabaseSync;

export function openDb(file = join(DATA_DIR, 'vita.sqlite')): DB {
  if (file !== ':memory:') mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  return db;
}

export function getMeta(db: DB, key: string): string | null {
  const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value ?? null;
}
export function setMeta(db: DB, key: string, value: string) {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** JSON with bigint → string and Uint8Array → hex. */
export const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? Buffer.from(x).toString('hex') : x));
