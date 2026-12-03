// Request bodies for Phoenix's transaction builders, sent through the desk proxy
// (POST /api/perps/register | /order | /tpsl, server/src/phoenix.ts).
//
// NOT VERIFIED. Phoenix's /v1/ix/* and /v1/exchange/*-register-ixs request and response
// schemas were not available to us (server/src/phoenix.ts says the same: "the local docs
// dump has no schemas"). Every body below is a best guess and this file is the only place
// that builds one, so fixing a field name means editing this file only.
//
// What the desk itself checks (verified by reading server/src/phoenix.ts):
//   register build: body must be a JSON object with `traderAuthority` (a public key)
//   register send:  same, plus `transaction` (base64 string)
//   order:          kind is market | limit | limit-with-conditionals; the desk adds
//                   flightBuilderAuthority and flightFeeCollectorTrader itself
//   tpsl:           kind is stop-loss | position-conditional | cancel-stop-loss | cancel-conditional
// Everything else (field names, units, side values, the response shape) is guessed and listed
// in GUESSED_FIELDS.
import { address, AccountRole } from '@solana/kit';
import { b64ToBytes } from './rpc.js';

export const NOT_VERIFIED = true;

/** Field names we guessed, per builder. Shown nowhere in the UI; kept for whoever verifies them. */
export const GUESSED_FIELDS = {
  register: ['traderAuthority (checked by the desk)', 'transaction (checked by the desk, send step)'],
  order: ['authority', 'symbol', 'side (bid | ask)', 'baseLots (size x 10^baseLotsDecimals)', 'price (USD, limit only)', 'leverage', 'traderPdaIndex'],
  conditionals: ['takeProfitPrice', 'stopLossPrice'],
  stopLoss: ['authority', 'symbol', 'triggerPrice', 'traderPdaIndex'],
  positionConditional: ['authority', 'symbol', 'takeProfitPrice', 'stopLossPrice', 'traderPdaIndex'],
  cancel: ['authority', 'symbol', 'orderId', 'traderPdaIndex'],
  response: ['transaction (base64 wire transaction)', 'or instructions[{ programId, keys[{ pubkey, isSigner, isWritable }], data (base64) }]'],
};

const TRADER_PDA_INDEX = 0; // the desk's user routes default to 0 as well

/** Size in base units (e.g. 0.659 NVDA) to Phoenix base lots. */
export function toBaseLots(size, baseLotsDecimals) {
  const k = 10 ** (baseLotsDecimals ?? 0);
  return Math.round(size * k);
}

export const registerBuildBody = ({ wallet }) => ({ traderAuthority: wallet });
export const registerSendBody = ({ wallet, transaction }) => ({ traderAuthority: wallet, transaction });

/**
 * Order body. kind: 'market' | 'limit' | 'limit-with-conditionals' (the desk's ORDER_ROUTES).
 * o: { wallet, symbol, side: 'long'|'short', size (base units), baseLotsDecimals, price?, leverage, tp?, sl? }
 */
export function orderBody(kind, o) {
  const body = {
    authority: o.wallet,
    symbol: o.symbol,
    side: o.side === 'long' ? 'bid' : 'ask',
    baseLots: toBaseLots(o.size, o.baseLotsDecimals),
    leverage: o.leverage,
    traderPdaIndex: TRADER_PDA_INDEX,
  };
  if (kind !== 'market') body.price = o.price;
  if (kind === 'limit-with-conditionals') {
    if (o.tp) body.takeProfitPrice = o.tp;
    if (o.sl) body.stopLossPrice = o.sl;
  }
  return body;
}

/** Which order route a ticket maps to: TP/SL on a limit order travel with it. */
export const orderKind = ({ type, tp, sl }) => (type === 'limit' ? (tp || sl ? 'limit-with-conditionals' : 'limit') : 'market');

/** TP/SL on an open position (market orders, or a line dragged later). */
export function tpslBody(kind, o) {
  const base = { authority: o.wallet, symbol: o.symbol, traderPdaIndex: TRADER_PDA_INDEX };
  if (kind === 'stop-loss') return { ...base, triggerPrice: o.sl };
  if (kind === 'position-conditional') return { ...base, ...(o.tp ? { takeProfitPrice: o.tp } : {}), ...(o.sl ? { stopLossPrice: o.sl } : {}) };
  if (kind === 'cancel-stop-loss' || kind === 'cancel-conditional') return { ...base, orderId: o.orderId };
  throw new Error(`Unknown TP/SL kind: ${kind}`);
}

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const roleOf = (k) =>
  k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY;

/**
 * Reads a builder response. Returns { tx: Uint8Array } for a serialized transaction, or
 * { instructions } (kit instructions, compute budget dropped because our sender adds its own).
 * Throws with a plain sentence when the shape is neither.
 */
export function readBuilt(j) {
  const t = j?.transaction ?? j?.tx ?? j?.serializedTransaction ?? (typeof j === 'string' ? j : null);
  if (typeof t === 'string' && t.length > 40) return { tx: b64ToBytes(t) };
  const list = Array.isArray(j?.instructions) ? j.instructions : Array.isArray(j?.ixs) ? j.ixs : Array.isArray(j) ? j : null;
  if (list && list.length) {
    const instructions = list
      .filter((ix) => (ix.programId || ix.programAddress) !== COMPUTE_BUDGET)
      .map((ix) => ({
        programAddress: address(String(ix.programId || ix.programAddress)),
        accounts: (ix.keys || ix.accounts || []).map((k) => ({ address: address(String(k.pubkey || k.address)), role: roleOf(k) })),
        data: typeof ix.data === 'string' ? b64ToBytes(ix.data) : Uint8Array.from(ix.data || []),
      }));
    return { instructions };
  }
  throw new Error("Phoenix answered in a shape this site doesn't read yet.");
}
