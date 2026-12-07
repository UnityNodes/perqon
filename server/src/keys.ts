// Ed25519 keys from the environment (base58 or JSON array), base58/base64 helpers, sign/verify.
import * as ed from '@noble/ed25519';
import { getBase58Encoder, getBase58Decoder } from '@solana/kit';

const b58enc = getBase58Encoder(); // string -> bytes
const b58dec = getBase58Decoder(); // bytes -> string
export const b58decode = (s: string): Uint8Array => new Uint8Array(b58enc.encode(s));
export const b58encode = (b: Uint8Array): string => b58dec.decode(b);
export const b64encode = (b: Uint8Array) => Buffer.from(b).toString('base64');
export const b64decode = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** A 32-byte public key in base58, or false. */
export function isPubkey(s: unknown): s is string {
  if (typeof s !== 'string' || s.length < 32 || s.length > 44) return false;
  try {
    return b58decode(s).length === 32;
  } catch {
    return false;
  }
}

export type Ed25519Key = { seed: Uint8Array; publicKey: Uint8Array; address: string; secret64: Uint8Array };

/** Parses a Solana secret key: a JSON array of 64 (or 32) bytes, or a base58 string of 64 (or 32) bytes. */
export async function parseSecretKey(raw: string, name: string): Promise<Ed25519Key> {
  const t = raw.trim();
  let bytes: Uint8Array;
  try {
    bytes = t.startsWith('[') ? Uint8Array.from(JSON.parse(t) as number[]) : b58decode(t);
  } catch {
    throw new Error(`${name}: not a JSON byte array or base58 string`);
  }
  if (bytes.length !== 64 && bytes.length !== 32) throw new Error(`${name}: expected 64 or 32 bytes, got ${bytes.length}`);
  const seed = bytes.slice(0, 32);
  const publicKey = await ed.getPublicKeyAsync(seed);
  if (bytes.length === 64 && !bytes.slice(32).every((v, i) => v === publicKey[i])) {
    throw new Error(`${name}: the last 32 bytes are not the public key of the first 32`);
  }
  const secret64 = new Uint8Array(64);
  secret64.set(seed, 0);
  secret64.set(publicKey, 32);
  return { seed, publicKey, address: b58encode(publicKey), secret64 };
}

export const signBytes = (msg: Uint8Array, key: Ed25519Key) => ed.signAsync(msg, key.seed);
export async function verifyBytes(sig: Uint8Array, msg: Uint8Array, pubkey: Uint8Array) {
  try {
    // zip215:false = strict RFC 8032, the same rule the Solana Ed25519 precompile applies to canonical encodings
    return await ed.verifyAsync(sig, msg, pubkey, { zip215: false });
  } catch {
    return false;
  }
}

/** Decodes a 64-byte signature sent as base58 or base64. */
export function decodeSignature(s: unknown): Uint8Array | null {
  if (typeof s !== 'string') return null;
  try {
    const b = b58decode(s);
    if (b.length === 64) return b;
  } catch {}
  try {
    const b = b64decode(s);
    if (b.length === 64) return b;
  } catch {}
  return null;
}
