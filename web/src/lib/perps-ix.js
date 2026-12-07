// Request bodies for Phoenix's transaction builders, sent through the desk proxy
// (POST /api/perps/register | /order | /tpsl, server/src/phoenix.ts).
//
// Field names, units and the response shape follow Phoenix's own public SDK (github.com/ellipsis-labs/rise-public:
// ts/src/api/orders/types.ts, ts/src/api/exchange/types.ts, ts/src/conditionalOrders.ts) and were probed live on
// 2026-12-04 against perp-api.phoenix.trade: a missing `txFeePayer` on build-register-ixs answers 422, a first isolated
// order without `transferAmount` answers 400 "collateral transfer must be greater than 0". NOT run end to end: an order
// needs a Phoenix account, funds and the Perqon builder code, none of which a test can create.
//
// What the desk itself checks (server/src/phoenix.ts):
//   register build: body must be a JSON object with `traderAuthority` (a public key)
//   register send:  same, plus `transaction` (base64 string)
//   order:          kind is market | limit | limit-with-conditionals; the desk adds
//                   flightBuilderAuthority and flightFeeCollectorTrader itself
import { address, AccountRole, getTransactionDecoder, getCompiledTransactionMessageDecoder } from '@solana/kit';
import { b64ToBytes } from './rpc.js';
import { PHOENIX } from './perps-collateral.js';

const TRADER_PDA_INDEX = 0; // the desk's user routes default to 0 as well
const QUOTE_LOTS_PER_USD = 1_000_000; // Phoenix units.ts QUOTE_LOTS_PER_USD
/** Max slippage Phoenix's SDK allows on a stop (conditionalOrders.ts TP_SL_MAX_SLIPPAGE_BPS = 1000 = 10%). */
const STOP_SLIPPAGE = 0.1;

/** Size in base units (e.g. 0.659 NVDA) to Phoenix base lots. */
export function toBaseLots(size, baseLotsDecimals) {
  const k = 10 ** (baseLotsDecimals ?? 0);
  return Math.round(size * k);
}

/** USD to Phoenix quote lots, rounded up so the collateral is never short by a rounding step. */
export const usdToQuoteLots = (usd) => Math.ceil(usd * QUOTE_LOTS_PER_USD - 1e-6);

/** Registration is two calls: build the instructions, then send the wallet-signed transaction (Phoenix co-signs). */
export const registerBuildBody = ({ wallet }) => ({ traderAuthority: wallet, txFeePayer: wallet });
export const registerSendBody = ({ wallet, transaction }) => ({ traderAuthority: wallet, txFeePayer: wallet, transaction });

/**
 * Take profit and stop loss as Phoenix trigger orders (ConditionalTriggerRequest). The closing side is the
 * opposite of the position. A long's take profit fires when price rises (greaterTrigger) and its stop when price
 * falls (lessTrigger); a short is the mirror. Take profit rests as a limit at its own price; the stop is an IOC that
 * may execute up to STOP_SLIPPAGE worse than its trigger (the SDK's buildTakeProfitStopLossTriggerOrders).
 */
export function triggers({ side, tp, sl }) {
  const long = side === 'long';
  const close = long ? 'ask' : 'bid';
  const out = {};
  if (tp) out[long ? 'greaterTrigger' : 'lessTrigger'] = { side: close, orderKind: 'limit', triggerPrice: tp, executionPrice: tp };
  if (sl) {
    const exec = +(sl * (long ? 1 - STOP_SLIPPAGE : 1 + STOP_SLIPPAGE)).toFixed(6);
    out[long ? 'lessTrigger' : 'greaterTrigger'] = { side: close, orderKind: 'ioc', triggerPrice: sl, executionPrice: exec };
  }
  return out;
}

/**
 * Order body. kind: 'market' | 'limit' | 'limit-with-conditionals' (the desk's ORDER_ROUTES).
 * o: { wallet, symbol, side: 'long'|'short', size (base units), baseLotsDecimals, price?, margin (USD, fees included),
 *      tp?, sl? }
 * The position is isolated: `transferAmount` moves `margin` from the wallet's cross collateral into the position's
 * own subaccount, so the leverage is size x price / margin. A market order carries its take profit and stop as
 * full-size protection (sizePercent 100); a limit order's travel in the with-conditionals route.
 */
export function orderBody(kind, o) {
  const body = {
    authority: o.wallet,
    symbol: o.symbol,
    side: o.side === 'long' ? 'bid' : 'ask',
    numBaseLots: toBaseLots(o.size, o.baseLotsDecimals),
    transferAmount: usdToQuoteLots(o.margin),
    pdaIndex: TRADER_PDA_INDEX,
  };
  if (kind !== 'market') body.price = o.price;
  const t = triggers(o);
  if (kind === 'limit-with-conditionals') Object.assign(body, t);
  if (kind === 'market' && (t.greaterTrigger || t.lessTrigger)) Object.assign(body, t, { sizePercent: 100 });
  return body;
}

/** Which order route a ticket maps to: TP/SL on a limit order travel with it. */
export const orderKind = ({ type, tp, sl }) => (type === 'limit' ? (tp || sl ? 'limit-with-conditionals' : 'limit') : 'market');

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
/**
 * What a Phoenix builder answer may ask the wallet to sign. This is a screen on the program level plus two hard limits, not
 * a proof that the accounts and data are the ones the user asked for: the order service is a trusted party, and the wallet's
 * own simulation is the other check. It stops a wrong answer from calling a program Perqon never uses (System or Token
 * transfers, an unknown program), from setting a priority fee that would drain the wallet, and from creating many token
 * accounts (each costs rent from the payer).
 */
export const ALLOWED_PROGRAMS = new Set([String(PHOENIX), COMPUTE_BUDGET, ATA_PROGRAM]);
const MAX_BUDGET_PRICE = 1_000_000; // micro-lamports per CU, the same ceiling the site's own sender uses (tx.js MAX_PRICE)
const MAX_BUDGET_UNITS = 1_400_000; // runtime maximum
const MAX_ATA_INSTRUCTIONS = 3;

const short = (id) => `${String(id).slice(0, 4)}...${String(id).slice(-4)}`;
const refuse = (what) => new Error(`The order service returned a step this site does not allow (${what}). Nothing was signed.`);

function checkBudget(data) {
  const d = Uint8Array.from(data || []);
  const v = new DataView(d.buffer);
  if (d[0] === 2 && d.length === 5 && v.getUint32(1, true) <= MAX_BUDGET_UNITS) return;
  if (d[0] === 3 && d.length === 9 && v.getBigUint64(1, true) <= BigInt(MAX_BUDGET_PRICE)) return;
  throw refuse('compute budget');
}

/** steps: [{ id, data }] for every instruction of an answer, in order. Throws before anything reaches the wallet. */
export function assertSafeSteps(steps) {
  let atas = 0;
  for (const { id, data } of steps) {
    const p = String(id);
    if (!ALLOWED_PROGRAMS.has(p)) throw refuse(`program ${short(p)}`);
    if (p === COMPUTE_BUDGET) checkBudget(data);
    if (p === ATA_PROGRAM && ++atas > MAX_ATA_INSTRUCTIONS) throw refuse('too many token accounts');
  }
}

function stepsOfWire(bytes) {
  try {
    const tx = getTransactionDecoder().decode(bytes);
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    const steps = msg.instructions.map((ix) => ({ id: msg.staticAccounts[ix.programAddressIndex], data: ix.data }));
    if (!steps.length || steps.some((x) => !x.id)) throw new Error('empty');
    return steps;
  } catch {
    throw new Error("The order service returned a transaction this site could not read. Nothing was signed.");
  }
}
const dataOf = (d) => (typeof d === 'string' ? b64ToBytes(d) : Uint8Array.from(d || []));
const roleOf = (k) =>
  k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY;

/**
 * Reads a builder response. Phoenix answers the order routes with an array of instructions and the register build with
 * { instructions, traderPda, traderOnboarder, ... }, each instruction { programId, keys[{ pubkey, isSigner, isWritable }],
 * data: number[] }. Returns { tx: Uint8Array } for a serialized transaction, or { instructions } (kit instructions;
 * compute budget dropped because our sender adds its own, unless keepBudget is set).
 * Throws with a plain sentence when the shape is neither.
 */
export function readBuilt(j, { keepBudget = false } = {}) {
  const t = j?.transaction ?? j?.tx ?? j?.serializedTransaction ?? (typeof j === 'string' ? j : null);
  if (typeof t === 'string' && t.length > 40) {
    const tx = b64ToBytes(t);
    assertSafeSteps(stepsOfWire(tx));
    return { tx };
  }
  const list = Array.isArray(j?.instructions) ? j.instructions : Array.isArray(j?.ixs) ? j.ixs : Array.isArray(j) ? j : null;
  if (list && list.length) {
    assertSafeSteps(list.map((ix) => ({ id: ix.programId || ix.programAddress, data: dataOf(ix.data) })));
    const instructions = list
      .filter((ix) => keepBudget || (ix.programId || ix.programAddress) !== COMPUTE_BUDGET)
      .map((ix) => ({
        programAddress: address(String(ix.programId || ix.programAddress)),
        accounts: (ix.keys || ix.accounts || []).map((k) => ({ address: address(String(k.pubkey || k.address)), role: roleOf(k) })),
        data: typeof ix.data === 'string' ? b64ToBytes(ix.data) : Uint8Array.from(ix.data || []),
      }));
    return { instructions };
  }
  throw new Error("Phoenix answered in a shape this site doesn't read yet.");
}
