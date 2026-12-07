// Token-2022 mint extension parsing (TLV after the 165-byte base + 1 account-type byte).
// Layouts checked by the caller against NVDAx on mainnet; the test parses a real NVDAx account dump.
import { b58encode } from './keys.ts';
import { MULT_BLACKOUT_S } from './config.ts';

export const EXT_PERMANENT_DELEGATE = 12;
export const EXT_TRANSFER_HOOK = 14;
export const EXT_SCALED_UI_AMOUNT = 25;
export const EXT_PAUSABLE = 26;

export type MintInfo = {
  decimals: number;
  supply: bigint;
  extensions: number[];
  /** ScaledUiAmountConfig; null when the mint has no such extension. */
  scaled: { multiplier: number; newMultiplier: number; newMultiplierEffectiveTs: number } | null;
  paused: boolean;
  /** Transfer hook program id, null when unset (zero key) or no extension. */
  hookProgram: string | null;
  permanentDelegate: string | null;
};

const isZero = (b: Uint8Array) => b.every((x) => x === 0);

export function parseMint(data: Uint8Array): MintInfo {
  if (data.length < 82) throw new Error('not a mint account');
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const info: MintInfo = {
    supply: dv.getBigUint64(36, true),
    decimals: data[44],
    extensions: [],
    scaled: null,
    paused: false,
    hookProgram: null,
    permanentDelegate: null,
  };
  if (data.length <= 166) return info;
  if (data[165] !== 1) throw new Error(`account type byte is ${data[165]}, expected 1 (Mint)`);
  let o = 166;
  while (o + 4 <= data.length) {
    const type = dv.getUint16(o, true);
    const len = dv.getUint16(o + 2, true);
    if (type === 0 && len === 0) break;
    const v = data.subarray(o + 4, o + 4 + len);
    if (v.length < len) break;
    info.extensions.push(type);
    const vd = new DataView(v.buffer, v.byteOffset, v.byteLength);
    if (type === EXT_SCALED_UI_AMOUNT && len >= 56) {
      info.scaled = {
        multiplier: vd.getFloat64(32, true),
        newMultiplierEffectiveTs: Number(vd.getBigInt64(40, true)),
        newMultiplier: vd.getFloat64(48, true),
      };
    } else if (type === EXT_PAUSABLE && len >= 33) {
      info.paused = v[32] !== 0;
    } else if (type === EXT_TRANSFER_HOOK && len >= 64) {
      const prog = v.slice(32, 64);
      info.hookProgram = isZero(prog) ? null : b58encode(prog);
    } else if (type === EXT_PERMANENT_DELEGATE && len >= 32) {
      const d = v.slice(0, 32);
      info.permanentDelegate = isZero(d) ? null : b58encode(d);
    }
    o += 4 + len;
  }
  return info;
}

/** Multiplier in force at `nowS` (the new one once its effective time has passed). 1 when the mint has no scaling. */
export function effectiveMultiplier(info: MintInfo, nowS: number): number {
  if (!info.scaled) return 1;
  return nowS >= info.scaled.newMultiplierEffectiveTs ? info.scaled.newMultiplier : info.scaled.multiplier;
}

/** The desk does not quote within ±15 min of a multiplier change (docs/04_КОД.md §3.1). */
export function multiplierBlackout(info: MintInfo, nowS: number): { blackout: boolean; changeAt: number | null; resumesAt: number | null } {
  if (!info.scaled) return { blackout: false, changeAt: null, resumesAt: null };
  const t = info.scaled.newMultiplierEffectiveTs;
  const blackout = Math.abs(nowS - t) < MULT_BLACKOUT_S;
  return { blackout, changeAt: t, resumesAt: blackout ? t + MULT_BLACKOUT_S : null };
}
