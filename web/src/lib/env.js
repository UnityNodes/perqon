// Build-time configuration. Vite replaces import.meta.env at build time; under plain Node
// (unit tests) it is undefined, so every value falls back to a default.
const E = import.meta.env || {};

/** Origin of the desk server (scheme and host, no path). Paths below start with /api. */
export const API_URL = String(E.VITE_API_URL || '').replace(/\/+$/, '');

/** Solana mainnet RPC. The public endpoint is rate limited; set VITE_RPC_URL to your own key. */
export const RPC_URL = E.VITE_RPC_URL || 'https://api.mainnet-beta.solana.com';

/** Vita program. Overridable so a local validator deployment can be pointed at. */
export const PROGRAM_ID = E.VITE_PROGRAM_ID || 'CwufjafBinx28bbJ6L9MzwmKyyXZ96Fky8YafXuSb82M';

export const CHAIN = 'solana:mainnet';
export const SOLSCAN = 'https://solscan.io';
export const txUrl = (sig) => `${SOLSCAN}/tx/${sig}`;
export const accountUrl = (addr) => `${SOLSCAN}/account/${addr}`;
