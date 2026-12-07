// Payoff diagrams drawn from the formulas, as SVG strings. All money is in USDC for the
// whole position; S is the share price at expiry; m is the token multiplier (1 token =
// m shares of exposure), so one token at expiry is worth S * m.
import { price as fmtPrice, usdc, MINUS } from './format.js';

/** P&L at expiry for one leg set. */
export function payoffAt(S, o) {
  const { kind, side, K, size, m = 1, premium = 0, spot } = o;
  const intrinsic = (kind === 'call' ? Math.max(S - K, 0) : Math.max(K - S, 0)) * size * m;
  if (side === 'buy') return intrinsic - premium;
  if (o.covered && kind === 'call') return (S - spot) * size * m + premium - intrinsic; // tokens held + short call
  return premium - intrinsic; // cash-secured put, or a short leg on its own
}

/** Breakeven share price. */
export function breakeven(o) {
  const per = o.premium / (o.size * (o.m || 1));
  if (o.side === 'buy') return o.kind === 'call' ? o.K + per : o.K - per;
  if (o.covered && o.kind === 'call') return o.spot - per;
  return o.kind === 'call' ? o.K + per : o.K - per;
}

const f1 = (x) => x.toFixed(1);

/**
 * SVG payoff chart. o: { kind, side, K, size, m, premium, spot, covered, compareHold }
 * opts: { width, height, labels: true }
 */
export function payoffSvg(o, { width = 420, height = 200, labels = true, title = 'Payoff at expiry' } = {}) {
  const W = width, H = height, pl = labels ? 8 : 0, pr = labels ? 8 : 0, pt = 18, pb = labels ? 26 : 6;
  const be = breakeven(o);
  let lo = Math.min(o.spot, o.K, be) * 0.9;
  let hi = Math.max(o.spot, o.K, be) * 1.1;
  if (hi - lo < o.spot * 0.2) { lo = o.spot * 0.88; hi = o.spot * 1.14; }
  const N = 120;
  const xs = (S) => pl + ((S - lo) / (hi - lo)) * (W - pl - pr);
  const pts = [];
  for (let i = 0; i <= N; i++) {
    const S = lo + ((hi - lo) * i) / N;
    pts.push([S, payoffAt(S, o)]);
  }
  // the kink must be a sharp corner: insert the strike itself
  pts.push([o.K, payoffAt(o.K, o)]);
  pts.sort((a, b) => a[0] - b[0]);
  const hold = o.compareHold ? pts.map(([S]) => [S, o.kind === 'call' ? (S - o.spot) * o.size * (o.m || 1) : 0]) : null;
  const ys0 = pts.map((p) => p[1]).concat(hold ? hold.map((p) => p[1]) : []).concat([0]);
  let ymin = Math.min(...ys0), ymax = Math.max(...ys0);
  const pad = (ymax - ymin) * 0.12 || 0.05;
  ymin -= pad;
  ymax += pad;
  const ys = (v) => pt + ((ymax - v) / (ymax - ymin)) * (H - pt - pb);
  const path = (arr) => arr.map(([S, v], i) => `${i ? 'L' : 'M'}${f1(xs(S))} ${f1(ys(v))}`).join('');
  const z = ys(0);
  // side: the label of the left line of the pair reads leftwards, the right one rightwards, so they never cross
  const vline = (S, cls, text, row, side) => {
    if (S < lo || S > hi) return '';
    const x = xs(S);
    const anchor = side === 'left' ? (x < 110 ? 'start' : 'end') : x > W - 110 ? 'end' : 'start';
    const tx = anchor === 'end' ? x - 5 : x + 5;
    return `<line x1="${f1(x)}" x2="${f1(x)}" y1="${pt - 6}" y2="${H - pb}" class="${cls}"/>${labels ? `<text x="${f1(tx)}" y="${pt - 6 + row * 13 + 4}" text-anchor="${anchor}" class="pl-label">${text}</text>` : ''}`;
  };
  const xt = labels
    ? [0.15, 0.5, 0.85].map((k) => lo + (hi - lo) * k).map((S) => `<text x="${f1(xs(S))}" y="${H - 8}" text-anchor="middle" class="pl-tick">${fmtPrice(S)}</text>`).join('')
    : '';
  const yLab = (v) => (v >= 0 ? '+' : MINUS) + usdc(Math.abs(v));
  const yt = labels
    ? `<text x="${W - pr}" y="${f1(ys(ymax - pad) + 4)}" text-anchor="end" class="pl-tick">${yLab(ymax - pad)}</text><text x="${W - pr}" y="${f1(z - 4)}" text-anchor="end" class="pl-tick">0</text>`
    : '';
  return `<svg class="payoff" viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}: strike ${fmtPrice(o.K)}, breakeven ${fmtPrice(be)}, price now ${fmtPrice(o.spot)}">
    <line x1="${pl}" x2="${W - pr}" y1="${f1(z)}" y2="${f1(z)}" class="pl-zero"/>
    ${vline(o.K, 'pl-strike', `Strike ${fmtPrice(o.K)}`, 0, o.K >= be ? 'right' : 'left')}
    ${vline(be, 'pl-be', `Breakeven ${fmtPrice(be)}`, 1, o.K >= be ? 'left' : 'right')}
    ${hold ? `<path d="${path(hold)}" class="pl-hold"/>` : ''}
    <path d="${path(pts)}" class="pl-line"/>
    <circle cx="${f1(xs(o.spot))}" cy="${f1(ys(payoffAt(o.spot, o)))}" r="4" class="pl-now"/>
    ${labels ? `<text x="${f1(xs(o.spot))}" y="${f1(ys(payoffAt(o.spot, o)) + 18)}" text-anchor="middle" class="pl-tick">Now ${fmtPrice(o.spot)}</text>` : ''}
    ${xt}${yt}
  </svg>`;
}
