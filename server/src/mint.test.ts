// Parses a real NVDAx mint account (mainnet getAccountInfo, base64, slot 476737901, read 2026-12-02).
// Expected values are from the same call with jsonParsed encoding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMint, effectiveMultiplier, multiplierBlackout, EXT_SCALED_UI_AMOUNT, EXT_PAUSABLE, EXT_TRANSFER_HOOK, EXT_PERMANENT_DELEGATE } from './mint.ts';

const NVDAX_B64 =
  'AQAAAGVqQkIv6okUBqQZ0dHeCPQqhHlBtaGulevOYZrDFyk0YUfkBBswAAAIAQEAAAD/3+wbzSzTg5PITaoIyRzA041nf/jQq3tdAz8A9zLMMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARIAQABD+fHuLje4B+pFy3TmAJcivsAJKWAm5ORVi0NeJKXpxgfopQ4UD9pXkfRWapV/064/hz5qNGb/wT15EZ36mrUKDAAgAEP58e4uN7gH6kXLdOYAlyK+wAkpYCbk5FWLQ14kpenGBgABAAEZADgABm9ZIlHMR3R4JaWa0UIupDVz9SjaXe4q94ErMU+ZReOp/onV9wbwP5h0D2sAAAAAnnRdFY0L8D8aACEA/9/sG80s04OTyE2qCMkcwNONZ3/40Kt7XQM/APcyzDAABABBAEP58e4uN7gH6kXLdOYAlyK+wAkpYCbk5FWLQ14kpenGAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADgBAAEP58e4uN7gH6kXLdOYAlyK+wAkpYCbk5FWLQ14kpenGAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAATAKYAQ/nx7i43uAfqRct05gCXIr7ACSlgJuTkVYtDXiSl6cYH6KUOFA/aV5H0VmqVf9OuP4c+ajRm/8E9eRGd+pq1Cg0AAABOVklESUEgeFN0b2NrBQAAAE5WREF4RAAAAGh0dHBzOi8veHN0b2Nrcy1tZXRhZGF0YS5iYWNrZWQuZmkvdG9rZW5zL1NvbGFuYS9OVkRBeC9tZXRhZGF0YS5qc29uAAAAAA==';
const data = new Uint8Array(Buffer.from(NVDAX_B64, 'base64'));
const T_CHANGE = 1796175000;

test('NVDAx: base fields and extensions from a real mainnet account', () => {
  assert.equal(data.length, 679);
  const m = parseMint(data);
  assert.equal(m.decimals, 8);
  assert.equal(m.supply, 52892604319585n);
  for (const e of [EXT_SCALED_UI_AMOUNT, EXT_PAUSABLE, EXT_TRANSFER_HOOK, EXT_PERMANENT_DELEGATE]) assert.ok(m.extensions.includes(e), `extension ${e}`);
  assert.deepEqual(m.scaled, { multiplier: 1.001701196801074, newMultiplier: 1.0028200945446666, newMultiplierEffectiveTs: T_CHANGE });
  assert.equal(m.paused, false);
  assert.equal(m.hookProgram, null, 'hook extension present, program id unset');
  assert.equal(m.permanentDelegate, '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq');
});

test('NVDAx: multiplier in force switches at the effective time', () => {
  const m = parseMint(data);
  assert.equal(effectiveMultiplier(m, T_CHANGE - 1), 1.001701196801074);
  assert.equal(effectiveMultiplier(m, T_CHANGE), 1.0028200945446666);
});

test('NVDAx: no quotes within ±15 min of the change', () => {
  const m = parseMint(data);
  assert.equal(multiplierBlackout(m, T_CHANGE - 901).blackout, false);
  assert.equal(multiplierBlackout(m, T_CHANGE - 899).blackout, true);
  assert.equal(multiplierBlackout(m, T_CHANGE + 899).resumesAt, T_CHANGE + 900);
  assert.equal(multiplierBlackout(m, T_CHANGE + 900).blackout, false);
});

test('pause flag and hook program are read from their TLV entries', () => {
  const m0 = parseMint(data);
  // find the Pausable and TransferHook entries in the real buffer and flip them
  const d = data.slice();
  const dv = new DataView(d.buffer);
  let o = 166;
  while (o + 4 <= d.length) {
    const type = dv.getUint16(o, true), len = dv.getUint16(o + 2, true);
    if (type === 0 && len === 0) break;
    if (type === EXT_PAUSABLE) d[o + 4 + 32] = 1;
    if (type === EXT_TRANSFER_HOOK) d.fill(7, o + 4 + 32, o + 4 + 64);
    o += 4 + len;
  }
  const m = parseMint(d);
  assert.equal(m0.paused, false);
  assert.equal(m.paused, true);
  assert.ok(m.hookProgram && m.hookProgram.length >= 32);
});

test('a plain mint (no extensions) has multiplier 1 and no blackout', () => {
  const d = new Uint8Array(82);
  d[44] = 6;
  const m = parseMint(d);
  assert.equal(m.decimals, 6);
  assert.equal(effectiveMultiplier(m, 0), 1);
  assert.equal(multiplierBlackout(m, 0).blackout, false);
});

test('wrong account type byte is refused', () => {
  const d = data.slice();
  d[165] = 2;
  assert.throws(() => parseMint(d), /account type/);
});
