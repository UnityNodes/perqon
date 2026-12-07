// Port of Vita session.ts for Solana. A wallet signs this text once (Wallet Standard `solana:signMessage`, raw UTF-8
// bytes, ed25519). The desk signs quotes only for requests that carry it, so nobody can use up another wallet's
// quote slots or daily limit. The site must build the same text byte for byte.
import { createHash } from 'node:crypto';
import { PROGRAM_ID, QuoteError } from './config.ts';
import { b58decode, decodeSignature, isPubkey, verifyBytes } from './keys.ts';

export const SESSION_S = 7 * 86400;

export function sessionMessage(wallet: string, programId: string, expires: number) {
  return [
    'Perqon: sign in to request quotes',
    'No transaction, no fee.',
    '',
    `Wallet: ${wallet}`,
    `Program: ${programId}`,
    `Valid until: ${new Date(expires * 1000).toISOString()}`,
  ].join('\n');
}

export class AuthError extends QuoteError {
  constructor(m = 'Sign in with your wallet to get a quote') {
    super(m, 401);
  }
}

const verified = new Set<string>();
/** Throws AuthError unless `auth = {expires, signature}` is the wallet's valid signature of sessionMessage. */
export async function requireSession(wallet: string, auth: any): Promise<void> {
  if (!isPubkey(wallet)) throw new QuoteError('Connect a wallet first');
  const expires = Number(auth?.expires);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(expires) || expires <= now || expires > now + SESSION_S + 3600) throw new AuthError();
  const sig = decodeSignature(auth?.signature);
  if (!sig) throw new AuthError();
  const key = createHash('sha256').update(`${wallet}:${expires}:${Buffer.from(sig).toString('hex')}`).digest('hex');
  if (verified.has(key)) return;
  const msg = new TextEncoder().encode(sessionMessage(wallet, PROGRAM_ID, expires));
  if (!(await verifyBytes(sig, msg, b58decode(wallet)))) throw new AuthError();
  if (verified.size > 20_000) verified.clear();
  verified.add(key);
}
