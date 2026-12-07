// Mainnet readiness rules, as a pure function over facts gathered by preflight.ts. No network, no keys.
import type { ConfigAcct, MarketAcct, PoolAcct } from './program.ts';

export const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
/** Fees for roll, exercise, settle and collect for a while; the runbook asks for ~0.1 SOL. */
export const OPERATOR_MIN_LAMPORTS = 50_000_000;

export type Facts = {
  genesisHash: string | null;
  rpcPublic: boolean;
  /** SBPF v3 programs can be deployed on this cluster (our binary is built with `--arch v3`); null = could not be read. */
  sbpfV3Enabled: boolean | null;
  /** null = the program id has no program-data account (not deployed). */
  program: { upgradeAuthority: string | null; hasData: boolean } | null;
  config: ConfigAcct | null;
  pool: PoolAcct | null;
  markets: { symbol: string; acct: MarketAcct | null }[];
  /** Addresses derived from QUOTER_SECRET_KEY / OPERATOR_SECRET_KEY; null = not set or not parseable. */
  quoter: string | null;
  operator: string | null;
  operatorLamports: number | null;
  corsOrigins: number;
  quoteAuth: 'required' | 'off';
  jupiterKeyed: boolean;
  builderConfigured: boolean;
  phoenixGated: boolean | null;
  now: number;
};

/** ok = verified; todo = a step only the owner can do; warn = works but weak; fail = will not work as set. */
export type Check = { level: 'ok' | 'todo' | 'warn' | 'fail'; what: string; detail?: string };

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function evaluate(f: Facts): Check[] {
  const out: Check[] = [];
  const add = (level: Check['level'], what: string, detail?: string) => out.push({ level, what, detail });

  if (!f.genesisHash) add('fail', 'RPC answers', 'getGenesisHash failed: check SOLANA_RPC_URL');
  else if (f.genesisHash === MAINNET_GENESIS) add('ok', 'RPC is Solana mainnet-beta');
  else add('warn', 'RPC is not mainnet-beta', `genesis ${short(f.genesisHash)}; fine for a rehearsal, not for launch`);
  if (f.rpcPublic) add('todo', 'private RPC', 'SOLANA_RPC_URL is not set: the public endpoint refuses logsSubscribe and rate-limits the keeper');

  if (!f.program || !f.program.hasData) {
    // Our binary is SBPF v3 (scripts/build.sh: `cargo-build-sbf --arch v3`). A cluster without the v3 feature refuses it.
    if (f.sbpfV3Enabled === false) add('fail', 'SBPF v3 programs cannot be deployed on this cluster', 'the v3 feature is not active here: this binary would be refused by the loader');
    else if (f.sbpfV3Enabled === true) add('ok', 'SBPF v3 deploy allowed', 'the binary from scripts/build.sh is SBPF v3');
    add('todo', 'program deployed', 'docs/05_ДЕПЛОЙ.md §2: solana program deploy, then hand the upgrade authority to the admin wallet');
  } else {
    add('ok', 'program deployed');
    if (!f.program.upgradeAuthority) add('warn', 'upgrade authority', 'none: the program can never be upgraded or re-initialized by an admin');
    else add('ok', 'upgrade authority', short(f.program.upgradeAuthority));
  }

  if (!f.config) {
    add('todo', 'init_config', 'admin wallet signs it on /desk (runbook §3.1)');
  } else {
    const c = f.config;
    add('ok', 'config initialised', `admin ${short(c.admin)}, fee ${c.feeBps} bps, ${c.marketCount} market(s)`);
    if (f.program?.upgradeAuthority && f.program.upgradeAuthority !== c.admin) {
      add('warn', 'admin differs from the upgrade authority', 'allowed after init, but the two are normally the same wallet');
    }
    if (c.deskPaused) add('fail', 'desk is paused', 'config.deskPaused is set: quotes will be refused until the admin unpauses');
    if (!f.quoter) add('fail', 'QUOTER_SECRET_KEY', 'not set or unreadable: /api/quote answers 503');
    else if (f.quoter !== c.quoter) add('fail', 'quoter key matches config', `server key ${short(f.quoter)} but config.quoter is ${short(c.quoter)}: every fill would be rejected`);
    else add('ok', 'quoter key matches config', short(c.quoter));
    if (!f.operator) add('fail', 'OPERATOR_SECRET_KEY', 'not set or unreadable: keeper off, no roll, no settle');
    else if (f.operator !== c.operator) add('fail', 'operator key matches config', `server key ${short(f.operator)} but config.operator is ${short(c.operator)}: keeper transactions would fail`);
    else add('ok', 'operator key matches config', short(c.operator));
  }

  if (f.operatorLamports !== null) {
    if (f.operatorLamports < OPERATOR_MIN_LAMPORTS) add('todo', 'operator has SOL for fees', `${(f.operatorLamports / 1e9).toFixed(4)} SOL, want at least ${(OPERATOR_MIN_LAMPORTS / 1e9).toFixed(2)}`);
    else add('ok', 'operator has SOL for fees', `${(f.operatorLamports / 1e9).toFixed(4)} SOL`);
  }

  if (f.config) {
    const missing = f.markets.filter((m) => !m.acct).map((m) => m.symbol);
    const off = f.markets.filter((m) => m.acct && !m.acct.enabled).map((m) => m.symbol);
    if (missing.length) add('todo', 'set_market', `not set: ${missing.join(', ')} (runbook §3.2)`);
    else if (off.length) add('todo', 'markets enabled', `disabled: ${off.join(', ')}`);
    else add('ok', 'all option markets set and enabled', f.markets.map((m) => m.symbol).join(', '));
  }

  if (f.config) {
    if (!f.pool) add('todo', 'pool account', 'created by init_config; missing means init did not finish');
    else if (f.pool.juniorNav === 0n && f.pool.pendingUsdc === 0n && f.pool.juniorPending === 0n) add('todo', 'junior deposit', 'first-loss tranche is empty: nothing can be quoted (runbook §3.3)');
    else {
      add('ok', 'pool funded', `junior NAV ${(Number(f.pool.juniorNav) / 1e6).toFixed(2)} USDC, senior NAV ${(Number(f.pool.seniorNav) / 1e6).toFixed(2)} USDC, epoch ${f.pool.epoch}`);
      if (f.pool.epoch === 0) add('todo', 'first roll', 'epoch 0 must roll to 1 before the desk quotes (the keeper does it once the epoch end has passed)');
      else if (Number(f.pool.epochEndTs) < f.now - 3600) add('warn', 'epoch roll overdue', `epoch ${f.pool.epoch} ended ${Math.round((f.now - Number(f.pool.epochEndTs)) / 3600)} h ago: is the keeper running?`);
    }
  }

  if (f.quoteAuth === 'off') add('fail', 'QUOTE_AUTH', 'off: anyone could request quotes without signing in. Remove it (default is required)');
  else add('ok', 'QUOTE_AUTH required');
  if (!f.corsOrigins) add('warn', 'CORS_ORIGINS', 'not set: any website may call the API. Set it to the site origin');
  else add('ok', 'CORS_ORIGINS set', `${f.corsOrigins} origin(s)`);
  if (!f.jupiterKeyed) add('warn', 'JUPITER_API_KEY', 'not set: spot and cash run at the keyless rate (a few calls per 10 s)');
  if (!f.builderConfigured) add('todo', 'Phoenix builder code', 'register at flight.phoenix.trade, then set PHOENIX_BUILDER_AUTHORITY and PHOENIX_FEE_COLLECTOR_TRADER (runbook §5). Perps orders are off until then');
  else add('ok', 'Phoenix builder code configured');
  if (f.phoenixGated === true) add('warn', 'Phoenix perps are invite-only', 'a wallet without an invite cannot open a Phoenix account; the site says so');
  else if (f.phoenixGated === null) add('warn', 'Phoenix status', 'not reachable from here');

  return out;
}

/** 0 when nothing fails (todo and warn items do not stop a rehearsal, they are the owner's list). */
export const exitCode = (checks: Check[]) => (checks.some((c) => c.level === 'fail') ? 1 : 0);
