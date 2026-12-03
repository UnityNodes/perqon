// Landing (docs/02_ДИЗАЙН.md §8, docs/01_ВКЛАДКИ.md §1). Every number on this page is
// live from the desk API or from Solana. When the desk is down the page says so and shows
// no premiums; nothing is made up.
import '../tokens.css';
import '../components.css';
import '../landing.css';
import { api } from '../lib/api.js';
import { paintSessionPill } from '../lib/shell.js';
import { loadCore, loadOpenPositions, loadMarkets } from '../lib/chain.js';
import { pdas, PROGRAMS } from '../lib/tx.js';
import { $, $$, loop, reducedMotion, rollText, fillWindow } from '../lib/ui.js';
import { usdc, price, strike as fmtStrike, pct, tokens, left, dateET, timeET, timeUTC, now, esc, fromRaw, short, setClockOffset } from '../lib/format.js';
import { accountUrl, txUrl } from '../lib/env.js';

const SYM = 'NVDAx';
const SIZE = 0.05;

// Referral links are /?r=CODE (server/src/indexer.ts referralView). Keep the code for /invite,
// which shows the exact text to sign before anything is bound.
{
  const ref = new URLSearchParams(location.search).get('r');
  if (ref && /^[1-9A-HJ-NP-Za-km-z]{4,12}$/.test(ref)) {
    try { localStorage.setItem('vita.ref.v1', ref); } catch {}
  }
}

const st = {
  session: null,
  markets: null,
  marketsErr: false,
  expiries: null,
  exp: null,
  chain: null,
  chainErr: false,
  sel: 1,
  kamino: null,
  kaminoErr: false,
  kSym: 'NVDAx',
  receipts: null,
  core: null,
  openPos: null,
  limits: null,
};

// on-chain fee; until Config loads, the desk's own fee from the chain answer
const fee = () => { const b = st.core?.config?.feeBps ?? st.chain?.feeBps; return b == null ? null : b / 1e4; };
const mkt = (s = SYM) => (st.markets || []).find((m) => m.symbol === s) || null;
/** What the seller keeps for `qty` tokens at the desk bid, after the fee, rounded down. */
/** The landing reads the chain with a few short names: spot = share price (strikes are per share),
 *  ts = when the desk's price was taken, full = the desk won't buy that call. Strings the server
 *  sends are kept as they are. */
const adapt = (c) =>
  c && {
    ...c,
    spot: c.sharePrice,
    ts: c.priceAgeS != null ? now() - c.priceAgeS : null,
    rows: c.rows.map((r) => ({ ...r, call: r.call && { ...r.call, full: !r.call.sell.ok }, put: r.put && { ...r.put, full: !r.put.sell.ok } })),
  };
const keep = (bid, qty) => (bid == null || fee() == null ? null : Math.floor(bid * qty * (1 - fee()) * 1e4 + 1e-9) / 1e4);
const otm = (K, spot) => `${((K / spot - 1) * 100).toFixed(1)}%`;

/** The three nearest out-of-the-money call strikes of the hero chain. */
function heroStrikes() {
  const c = st.chain;
  if (!c?.spot) return [];
  return c.rows.filter((r) => r.strike > c.spot && r.call).slice(0, 3);
}
/** The strike closest to 10% out of the money. */
function tenPct(c = st.chain) {
  if (!c?.spot) return null;
  const above = c.rows.filter((r) => r.strike > c.spot && r.call && r.call.bid != null);
  if (!above.length) return null;
  return above.reduce((b, r) => (Math.abs(r.strike / c.spot - 1.1) < Math.abs(b.strike / c.spot - 1.1) ? r : b));
}

/* ---------------- hero: the live Earn folder ---------------- */

function earnHref(K) {
  const q = new URLSearchParams({ market: SYM, kind: 'call', size: String(SIZE) });
  if (st.exp) q.set('expiry', String(st.exp));
  if (K != null) q.set('strike', String(K));
  return `/earn?${q}`;
}

function renderEarn() {
  const el = $('#earnLive');
  const m = mkt();
  if (!st.chain) {
    if (st.chainErr === 'noexp') {
      el.innerHTML = `<p class="down"><b>No expiry is open right now.</b> The pool is between weeks; premiums show here once the next week opens. <a class="inline" href="/earn">Open Earn</a></p>`;
    } else if (st.chainErr) {
      el.innerHTML = `<p class="down"><b>Desk quotes unavailable.</b> Premiums show here when the desk is back. <a class="inline" href="/earn">Open Earn</a></p>`;
    }
    return;
  }
  const rows = heroStrikes();
  if (!rows.length) {
    el.innerHTML = `<p class="down">The desk has no out-of-the-money call strikes for ${SYM} on this expiry. <a class="inline" href="/earn">Open Earn</a></p>`;
    return;
  }
  const ok = (x) => !x.call.full && (keep(x.call.bid, SIZE) ?? 0) > 0;
  if (st.sel >= rows.length || !ok(rows[st.sel])) st.sel = Math.max(0, rows.findIndex(ok));
  const r = rows[st.sel];
  const prem = ok(r) ? keep(r.call.bid, SIZE) : null;
  const focusK = document.activeElement?.closest?.('#earnLive [data-k]')?.dataset.k;
  const winEnd = st.exp + (st.core?.config?.exerciseWindowS ?? st.session?.exerciseWindowS ?? 1800);
  if (!el.querySelector('#heroRecv')) {
    // built once, so the premium figure can roll between refreshes instead of being replaced
    el.innerHTML = `
      <div class="row1" id="hRow"></div>
      <div class="l-strikes" role="group" aria-label="Strike" id="hStrikes"></div>
      <div class="recv"><span id="hYes">You receive <b class="num" id="heroRecv"></b> USDC now</span><span id="hNo" hidden>The desk has no bid on these strikes right now.</span>
        <div class="lines" id="hLock"></div></div>
      <div class="cta-row"><a class="btn btn-ink" id="hCta" href="/earn">Open Earn</a><span class="ind" id="hInd"></span></div>`;
  }
  $('#hRow').innerHTML = `<div class="mk">${SYM}<span class="px num">${m?.tokenPrice != null ? price(m.tokenPrice) : ''}</span></div>
    <div class="exp"><b>${esc(dateET(st.exp))}</b><span class="num">${esc(left(st.exp - now()))}</span></div>`;
  $('#hStrikes').innerHTML = rows
    .map((x, i) => {
      const p = keep(x.call.bid, SIZE);
      const off = x.call.full || p == null || p <= 0;
      // the chip names the server's real reason: "Full" only when a pool limit is reached
      const why = x.call.sell?.reason || '';
      const short = /below 0\.01/i.test(why) ? 'Too small' : /limit|full|sold out|budget/i.test(why) ? 'Full' : 'Off';
      return `<button type="button" class="l-strike" data-k="${x.strike}" data-i="${i}" aria-pressed="${i === st.sel}" ${off ? 'disabled' : ''}${why ? ` title="${esc(why)}"` : ''}>
        <span class="top">${fmtStrike(x.strike)}<span>+${otm(x.strike, st.chain.spot)}</span></span>
        <span class="prem">${x.call.full ? short : p == null ? '—' : usdc(p, 'down')}</span></button>`;
    })
    .join('');
  $('#hYes').hidden = prem == null;
  $('#hNo').hidden = prem != null;
  if (prem != null) rollText($('#heroRecv'), usdc(prem, 'down'));
  $('#hLock').textContent = `Locked: ${tokens(SIZE)} ${SYM} until ${dateET(st.exp)}, ${timeET(winEnd)}`;
  const cta = $('#hCta');
  cta.href = earnHref(r.strike);
  cta.textContent = prem == null ? 'Open Earn' : `Sell for ${usdc(prem, 'down')} USDC`;
  $('#hInd').textContent = `Indicative bid from the desk at ${timeUTC(st.chain.ts)}. Earn asks for a firm 45 second price.`;
  if (focusK) el.querySelector(`[data-k="${focusK}"]`)?.focus();
  kinkTo(r.strike);
}

$('#earnLive').addEventListener('click', (e) => {
  const b = e.target.closest('[data-i]');
  if (!b) return;
  st.sel = Number(b.dataset.i);
  renderEarn();
});

/* ---------------- hero: the XL kink figure ---------------- */

const K = { w: 0, h: 0, base: 0, textRight: 0, kx: null, tx: null, dx: null, tdx: null, running: false, label: '', dot: '' };

function measure() {
  const hero = $('.hero');
  const hb = hero.getBoundingClientRect();
  K.w = hero.clientWidth;
  K.h = hero.clientHeight;
  // the flat part of the figure runs just above the top folder tab
  K.base = Math.max(120, $('.stack').getBoundingClientRect().top - hb.top - 32);
  // the rising part must stay right of the headline and the sentence, or it would sit under the text
  K.textRight = Math.max(
    ...['.hero-word', '.hero-line'].map((s) => {
      const r = document.createRange();
      r.selectNodeContents($(s));
      return r.getBoundingClientRect().right - hb.left;
    }),
  );
  $('#kinkXl').setAttribute('viewBox', `0 0 ${K.w} ${K.h}`);
  aim();
  draw();
}

/**
 * Price to x. Prices up to spot spread over the flat part under the text; strikes above
 * spot (up to +25%) spread over the space right of the text, so the 45 degree rise never
 * runs under the headline. The figure is a picture of the payoff; the labels carry the numbers.
 */
function axis() {
  const x0 = K.w * 0.04, x2 = K.w * 0.97;
  const xs = Math.max(K.w * 0.12, Math.min(K.textRight - 48, K.w * 0.7));
  const x1 = Math.min(x2, Math.max(K.textRight + 24, xs + 48));
  return { x0, xs, x1, x2 };
}
function xOf(p) {
  const s = st.chain?.spot;
  if (!s) return null;
  const { x0, xs, x1, x2 } = axis();
  if (p <= s) return x0 + Math.max(0, (p - s * 0.8) / (s * 0.2)) * (xs - x0);
  return x1 + Math.min(1, (p - s) / (s * 0.25)) * (x2 - x1);
}

let targetK = null;
function kinkTo(k) {
  targetK = k;
  aim();
}
function aim() {
  if (!K.w) return;
  K.tx = targetK != null && xOf(targetK) != null ? xOf(targetK) : Math.max(K.w * 0.62, axis().x1);
  K.tdx = st.chain?.spot ? xOf(st.chain.spot) : null;
  if (K.kx == null || reducedMotion()) K.kx = K.tx;
  if (K.dx == null || reducedMotion()) K.dx = K.tdx;
  const m = mkt();
  K.label = targetK != null ? `Strike ${fmtStrike(targetK)}` : '';
  K.dot = st.chain?.spot ? `${m?.ticker || 'NVDA'} ${price(st.chain.spot)}` : '';
  run();
}
function run() {
  if (K.running) return;
  K.running = true;
  loop(() => {
    const k = 0.06;
    K.kx += (K.tx - K.kx) * k;
    if (K.tdx != null) K.dx = K.dx == null ? K.tdx : K.dx + (K.tdx - K.dx) * k;
    draw();
    const done = Math.abs(K.tx - K.kx) < 0.3 && (K.tdx == null || Math.abs(K.tdx - K.dx) < 0.3);
    if (done) {
      K.kx = K.tx;
      if (K.tdx != null) K.dx = K.tdx;
      draw();
      K.running = false;
      return false;
    }
    return true;
  });
}
function draw() {
  if (!K.w || K.kx == null) return;
  const { w, h, base, kx } = K;
  $('#kinkShape').setAttribute('d', `M0 ${h} L0 ${base} L${kx.toFixed(1)} ${base} L${w} ${(base - (w - kx)).toFixed(1)} L${w} ${h} Z`);
  const kl = $('#kinkLabel');
  kl.textContent = K.label;
  kl.setAttribute('x', Math.min(w - 40, kx).toFixed(1));
  kl.setAttribute('y', base + 21);
  kl.setAttribute('text-anchor', 'middle');
  const dot = $('#kinkDot'), dl = $('#dotLabel');
  if (K.dx == null) {
    dot.setAttribute('cx', -20);
    dl.textContent = '';
    return;
  }
  const y = K.dx <= kx ? base : base - (K.dx - kx);
  dot.setAttribute('cx', K.dx.toFixed(1));
  dot.setAttribute('cy', y.toFixed(1));
  dl.textContent = K.dot;
  dl.setAttribute('x', K.dx.toFixed(1));
  dl.setAttribute('y', (y - 16).toFixed(1));
  dl.setAttribute('text-anchor', 'middle');
}

/* ---------------- 2. holding pays nothing extra ---------------- */

function renderHolding() {
  const list = Array.isArray(st.kamino?.markets) ? st.kamino.markets : [];
  const syms = list.length ? list.map((x) => x.symbol) : ['NVDAx', 'SPYx', 'QQQx'];
  if (!syms.includes(st.kSym)) st.kSym = syms[0];
  $('#holdTabs').innerHTML = syms.map((s) => `<button type="button" data-s="${esc(s)}" aria-pressed="${s === st.kSym}">${esc(s)}</button>`).join('');
  const row = list.find((x) => x.symbol === st.kSym);
  const plate = $('#plate');
  if (!row) {
    // GET /api/facts/kamino answers 503 while the desk has no verified Kamino feed: say so, claim nothing
    const why = st.kaminoErr === 'off' ? "Kamino's lending rates are not connected to this desk yet, so no rate is shown." : st.kaminoErr ? "Can't reach the desk, which would serve Kamino's rates." : 'Loading the rate from Kamino.';
    plate.innerHTML = `<p class="src">Kamino xStocks market</p><p class="what">${esc(st.kSym)} supply APY</p><p class="apy meta">${st.kaminoErr ? 'No rate' : '—'}</p><p class="src">${why}</p>`;
    $('#holdTitle').textContent = 'Your xStocks can earn a premium';
    $('#holdLine').textContent = 'Dividends already arrive through the token multiplier. Sell a covered call and the premium lands in your wallet now.';
    return;
  }
  const apy = Number(row.supplyApy);
  plate.innerHTML = `<p class="src">Kamino xStocks market</p><p class="what">${esc(row.symbol)} supply APY</p><p class="apy">${apy.toFixed(2)}%</p>
    <p class="src">From ${esc(st.kamino.source || 'api.kamino.finance')}, ${esc(dateET(Number(st.kamino.ts)))} ${esc(timeUTC(Number(st.kamino.ts)))}</p>`;
  $('#holdTitle').textContent = apy < 0.1 ? 'Holding pays nothing extra' : 'Holding pays little extra';
  $('#holdLine').textContent = `Dividends already arrive through the token multiplier. Lending ${row.symbol} on Kamino pays ${apy.toFixed(2)}% a year. Sell a covered call and the premium lands in your wallet now.`;
}
$('#holdTabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-s]');
  if (!b) return;
  st.kSym = b.dataset.s;
  renderHolding();
  $(`#holdTabs [data-s="${CSS.escape(st.kSym)}"]`)?.focus();
});

/* ---------------- 3. lifecycle fragments ---------------- */

function renderFrags() {
  const r = st.chain ? heroStrikes()[st.sel] : null;
  const p = r ? keep(r.call.bid, SIZE) : null;
  $('#fragSell').innerHTML = `<span class="fbtn"><span>Sell for ${p == null ? "the desk's price" : `${usdc(p, 'down')} USDC`}</span><span class="count">45s</span></span><span class="meta">${p == null ? '' : `${tokens(SIZE)} ${SYM}, ${fmtStrike(r.strike)} call`}</span>`;
  $('#fragVault').innerHTML = vaultLine(true);
}

function sampleVault() {
  return (st.openPos || []).find((p) => p.state === 0 && now() < p.expiryTs) || null;
}
function vaultLine(withLink) {
  const p = sampleVault();
  if (p) {
    const m = (st.markets || []).find((x) => x.mint === p.mint);
    const s = m?.symbol || short(p.mint);
    const v = p.isCall ? p.tokenVault : p.usdcVault;
    const what = p.isCall ? `${tokens(fromRaw(p.sizeRaw, 8))} ${s}` : `${usdc(fromRaw(p.strikeUsdc, 6))} USDC`;
    const end = p.expiryTs + (st.core?.config?.exerciseWindowS ?? st.session?.exerciseWindowS ?? 1800);
    const a = withLink ? `<a class="addr" href="${accountUrl(v)}" target="_blank" rel="noopener">${esc(short(v, 3))}</a>` : esc(short(v, 3));
    return `Vault ${a} holds ${esc(what)} until ${esc(dateET(end))}, ${esc(timeET(end))}.`;
  }
  if (st.core && !st.core.deployed) return "The program isn't live on mainnet yet. Each position will get its own vault account.";
  if (st.core) return 'No option is open right now. Each position gets a vault account you can open on Solscan.';
  return 'Each position gets a vault account you can open on Solscan.';
}

/* ---------------- 4. markets index with preview ---------------- */

const prevCache = new Map();
async function previewData(m) {
  const c = prevCache.get(m.symbol);
  if (c && Date.now() - c.t < 60000) return c.p;
  const p = (async () => {
    const to = now(), from = to - 120 * 86400;
    const [candles, exps] = await Promise.allSettled([api.candles({ symbol: m.perpSymbol, tf: '1d', from, to }), api.expiries(m.symbol)]);
    let row = null, chain = null, exp = null;
    if (exps.status === 'fulfilled' && exps.value.length) {
      exp = exps.value.map((e) => e.ts).filter((t) => t > now()).sort((a, b) => a - b)[0] || null;
      if (exp) {
        chain = adapt(await api.chain({ market: m.symbol, expiry: exp, size: SIZE.toFixed(2) }).catch(() => null));
        row = chain ? tenPct(chain) : null;
      }
    }
    return { candles: candles.status === 'fulfilled' ? candles.value : null, row, chain, exp };
  })();
  prevCache.set(m.symbol, { t: Date.now(), p });
  return p;
}

function closesSvg(candles) {
  const c = candles.slice(-90);
  const W = 400, H = 140;
  const lo = Math.min(...c.map((x) => x.close)), hi = Math.max(...c.map((x) => x.close));
  const y = (v) => H - 12 - ((v - lo) / (hi - lo || 1)) * (H - 24);
  const pts = c.map((x, i) => `${((i / Math.max(1, c.length - 1)) * W).toFixed(1)},${y(x.close).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily closes, last ${c.length} days, from ${price(c[0].close)} to ${price(c[c.length - 1].close)}"><line class="axis" x1="0" x2="${W}" y1="${H - 1}" y2="${H - 1}"/><polyline class="line" points="${pts}"/></svg>`;
}

function paySvg(row, spot) {
  const W = 400, H = 110, base = H - 24;
  const lo = spot * 0.85, hi = spot * 1.3;
  const x = (p) => ((p - lo) / (hi - lo)) * W;
  const kx = x(row.strike);
  const sx = x(spot);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Payoff of the ${fmtStrike(row.strike)} call at expiry"><line class="axis" x1="0" x2="${W}" y1="${base}" y2="${base}"/>
    <polyline class="pay" points="0,${base} ${kx.toFixed(1)},${base} ${W},${(base - (W - kx)).toFixed(1)}"/>
    <line class="axis" x1="${sx.toFixed(1)}" x2="${sx.toFixed(1)}" y1="${base - 40}" y2="${base}"/>
    <text class="lbl" x="${sx.toFixed(1)}" y="${H - 6}" text-anchor="middle">now</text>
    <text class="lbl" x="${kx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${fmtStrike(row.strike)}</text></svg>`;
}

async function fillPreview(el, m) {
  el.innerHTML = `<h3>${esc(m.symbol)} <span class="meta">${esc(m.name)}</span></h3><span class="skel" style="display:block;height:140px"></span>`;
  const d = await previewData(m);
  if (el.dataset.sym && el.dataset.sym !== m.symbol) return;
  const chart = d.candles && d.candles.length > 2 ? `${closesSvg(d.candles)}<p class="l-note">Daily closes of ${esc(m.perpSymbol || m.ticker)} perps on Phoenix.</p>` : `<p class="l-note">No daily chart from Phoenix for ${esc(m.ticker)} right now.</p>`;
  let pay = `<p class="l-note">Desk quotes unavailable for ${esc(m.symbol)}.</p>`;
  if (d.row && d.chain?.spot) {
    const p = keep(d.row.call.bid, SIZE);
    pay = `${paySvg(d.row, d.chain.spot)}<p>The ${fmtStrike(d.row.strike)} call, ${otm(d.row.strike, d.chain.spot)} out of the money, expiring ${esc(dateET(d.exp))}: ${p == null ? 'the desk has no bid right now.' : `you would receive <b class="num">${usdc(p, 'down')} USDC</b> for ${tokens(SIZE)} ${esc(m.symbol)}.`}</p>`;
  }
  el.innerHTML = `<h3>${esc(m.symbol)} <span class="meta">${esc(m.name)}</span></h3>${chart}${pay}`;
}

function renderMarkets() {
  const el = $('#mlist');
  const list = st.markets;
  if (!list) {
    if (st.marketsErr) el.innerHTML = '<p class="l-note">Desk quotes unavailable. The market list comes from the desk.</p>';
    return;
  }
  $('#mkTitle').textContent = list.length ? `${list.length} ${list.length === 1 ? 'market' : 'markets'}` : 'Markets';
  const openSym = el.querySelector('.mtoggle[aria-expanded="true"]')?.dataset.sym;
  el.innerHTML = list
    .map((m) => {
      const av = [m.options && 'Options', m.perps && 'Perps', m.spot && 'Spot'].filter(Boolean).map((t) => `<span>${t}</span>`).join('');
      return `<div class="mitem"><a class="mrow" href="/options?market=${encodeURIComponent(m.symbol)}" data-sym="${esc(m.symbol)}">
        <span class="sym">${esc(m.symbol)}</span><span class="nm"><span>${esc(m.name)}</span><span class="avail">${av}</span></span>
        <span class="px num">${price(m.tokenPrice ?? m.price)}</span><span class="ch num ${m.change == null ? '' : m.change >= 0 ? 'pos' : 'neg'}">${m.change == null ? '' : pct(m.change)}</span></a>
        <button type="button" class="mtoggle btn btn-quiet" data-sym="${esc(m.symbol)}" aria-expanded="false" aria-controls="pv-${esc(m.symbol)}">Chart and payoff</button>
        <div class="mrow-prev" id="pv-${esc(m.symbol)}" hidden></div></div>`;
    })
    .join('');
  if (openSym) el.querySelector(`.mtoggle[data-sym="${CSS.escape(openSym)}"]`)?.click();
}

const mlist = $('#mlist');
let hoverSym = null;
function hover(sym) {
  if (sym === hoverSym) return;
  hoverSym = sym;
  mlist.classList.toggle('dim', !!sym);
  $$('.mrow', mlist).forEach((r) => r.classList.toggle('on', r.dataset.sym === sym));
  if (!sym) return;
  const m = mkt(sym);
  const pv = $('#mprev');
  if (!m || getComputedStyle(pv).display === 'none') return;
  pv.dataset.sym = sym;
  fillPreview(pv, m);
}
mlist.addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  const r = e.target.closest('.mrow');
  if (r) hover(r.dataset.sym);
});
mlist.addEventListener('pointerleave', () => hover(null));
mlist.addEventListener('focusin', (e) => {
  const r = e.target.closest('.mrow');
  if (r) hover(r.dataset.sym);
});
mlist.addEventListener('focusout', (e) => {
  if (!mlist.contains(e.relatedTarget)) hover(null);
});
mlist.addEventListener('click', (e) => {
  const b = e.target.closest('.mtoggle');
  if (!b) return;
  const pv = document.getElementById(b.getAttribute('aria-controls'));
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open));
  pv.hidden = !open;
  if (open) {
    pv.dataset.sym = b.dataset.sym;
    fillPreview(pv, mkt(b.dataset.sym));
  }
});

/* ---------------- 5. what your stock can pay ---------------- */

function renderYield() {
  const q = Number($('#qty').value);
  $('#qtyOut').textContent = `${tokens(q)} ${SYM}`;
  const r = tenPct();
  const giant = $('#giant');
  if (!r) {
    giant.innerHTML = `<span class="meta" style="font-size:0.35em">${st.chainErr === 'noexp' ? 'No expiry is open right now' : st.chainErr ? 'Desk quotes unavailable' : 'Loading the desk price'}</span>`;
    $('#formula').textContent = '';
  } else {
    const p = keep(r.call.bid, q);
    giant.innerHTML = `<span class="num">${usdc(p, 'down')}</span><span class="unit">USDC</span>`;
    $('#formula').textContent = `The desk's bid for the ${fmtStrike(r.strike)} call, ${otm(r.strike, st.chain.spot)} out of the money, expiring ${dateET(st.exp)}, ${st.chain.ts ? `from its price at ${timeUTC(st.chain.ts)}, ` : ''}times your amount, minus the ${fee() == null ? 'desk' : (fee() * 100).toFixed(0) + '%'} fee. This is indicative; Earn gets a firm price for the size you sell.`;
  }
  const L = st.limits;
  if (!L) {
    $('#sizeNote').textContent = 'Size limits per trade load from the program.';
    return;
  }
  const n = Math.ceil(q / L.max - 1e-9);
  $('#sizeNote').textContent =
    q > L.max
      ? `One trade is ${tokens(L.min)} to ${tokens(L.max)} ${SYM} while the program is unaudited, so ${tokens(q)} ${SYM} would take ${n} trades.`
      : `One trade is ${tokens(L.min)} to ${tokens(L.max)} ${SYM} while the program is unaudited.`;
}
$('#qty').addEventListener('input', renderYield);

/* ---------------- 6. what runs where ---------------- */

function renderWhere() {
  $('#w3').innerHTML = vaultLine(true);
  const p = st.core?.pool;
  $('#w4').textContent = p
    ? `NAV ${usdc(fromRaw(p.navStart, 6))} USDC at the last roll. The team's first-loss tranche is ${usdc(fromRaw(p.juniorNav, 6))} USDC.`
    : st.core
      ? 'The pool opens when the program is deployed on mainnet.'
      : 'Reading the pool from Solana.';
}
$('#whereList').addEventListener('click', (e) => {
  const b = e.target.closest('button[aria-controls]');
  if (!b) return;
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open));
  document.getElementById(b.getAttribute('aria-controls')).hidden = !open;
});

/* ---------------- 7. receipts ---------------- */

// GET /api/receipts rows: { position, market, action, strike, size, expiry, premium, fee, state, tx: { fill, close, exercise, settle, collect } }
const RC_OUT = { Settled: 'Exercised and settled', Expired: 'Expired, collateral returned', Closed: 'Closed early' };
const RC_STEPS = [['fill', 'Fill'], ['close', 'Close'], ['exercise', 'Exercise'], ['settle', 'Settle'], ['collect', 'Collect']];
function renderReceipts() {
  const list = st.receipts || [];
  $('#receipts').hidden = !list.length;
  if (!list.length) return;
  $('#tiles').innerHTML =
    `<div class="tile lead"><h3 id="rcTitle">Receipts on mainnet</h3></div>` +
    list
      .slice(0, 6)
      .map(
        (r) => `<article class="tile"><h3>${esc(r.market)} ${fmtStrike(Number(r.strike))} ${/Call$/.test(r.action) ? 'call' : 'put'}</h3><p class="muted">${esc(RC_OUT[r.state] || r.state)}, expiry ${esc(dateET(Number(r.expiry)))}</p>
        <ol>${RC_STEPS.filter(([k]) => r.tx?.[k]).map(([k, label]) => `<li><a class="link" href="${txUrl(r.tx[k])}" target="_blank" rel="noopener">${label}</a></li>`).join('')}</ol></article>`,
      )
      .join('') +
    `<div class="tile"><p class="meta">Built with</p><p class="names"><span>Solana</span><span>Token-2022</span><span>xStocks</span><span>Jupiter</span><span>Phoenix</span><span>Solflare</span></p></div>`;
}

/* ---------------- 9. first step ---------------- */

function renderStart() {
  const el = $('#startExp');
  const ex = (st.expiries || []).slice(0, 2);
  if (!ex.length) {
    el.innerHTML = `<span class="meta" style="padding:6px 10px">${st.expiries ? 'No expiries open right now.' : 'Expiries load from the desk.'}</span>`;
    return;
  }
  const cur = el.querySelector('input:checked')?.value;
  el.innerHTML = ex
    .map((ts, i) => `<label><input type="radio" name="expiry" value="${ts}" ${String(ts) === cur || (!cur && i === 0) ? 'checked' : ''}><span>${esc(dateET(ts))}</span></label>`)
    .join('');
}
const sizeIn = $('#startSize');
sizeIn.required = true;
sizeIn.pattern = '[0-9]*[.]?[0-9]+';
sizeIn.title = 'A size like 0.05';

/* ---------------- 10. footer ---------------- */

function renderBlocks() {
  const el = $('#blocks');
  const n = el.clientWidth < 600 ? 18 : 32;
  const gap = n === 18 ? 2 : 4;
  const pitch = (el.clientWidth + gap) / n;
  const H = el.clientHeight;
  const k = Math.round(n * 0.58);
  const flat = Math.max(12, H * 0.14);
  if (el.children.length !== n) el.innerHTML = '<i></i>'.repeat(n);
  [...el.children].forEach((b, i) => {
    b.style.height = `${Math.min(H, i < k ? flat : flat + (i - k + 1) * pitch).toFixed(1)}px`;
  });
}

async function renderAddrs() {
  const [c, p] = await Promise.all([pdas.config(), pdas.pool()]);
  const a = (label, addr) => `<span>${label} <a class="addr" href="${accountUrl(addr)}" target="_blank" rel="noopener" title="${esc(addr)}">${esc(short(addr, 4))}</a></span>`;
  $('#footAddr').innerHTML = a('Program', PROGRAMS.vita) + a('Config', c.address) + a('Pool', p.address);
}

/* ---------------- data ---------------- */

async function loadSession() {
  try {
    st.session = await api.session();
    if (st.session.now) setClockOffset(st.session.now - Math.floor(Date.now() / 1000));
  } catch {
    st.session = null;
  }
  paintSessionPill($('#sessionPill'), st.session);
}

async function loadMkts() {
  try {
    st.markets = await api.markets();
    st.marketsErr = false;
  } catch {
    st.marketsErr = true;
  }
  renderMarkets();
  aim();
  renderEarn();
}

async function loadExpiries() {
  try {
    const list = await api.expiries(SYM);
    st.expiries = list.map((e) => e.ts).filter((t) => t > now()).sort((a, b) => a - b);
    if (!st.exp || !st.expiries.includes(st.exp)) st.exp = st.expiries[0] || null;
  } catch {
    st.expiries = null;
  }
  renderStart();
}

async function loadHeroChain() {
  if (!st.exp) await loadExpiries();
  if (!st.exp) {
    // expiries loaded but empty: the pool's week ended and the roll has not opened the next one
    st.chainErr = st.expiries ? 'noexp' : true;
    st.chain = null;
  } else {
    try {
      st.chain = adapt(await api.chain({ market: SYM, expiry: st.exp, size: SIZE.toFixed(2) }));
      st.chainErr = false;
    } catch {
      st.chainErr = true;
      st.chain = null;
    }
  }
  renderEarn();
  renderFrags();
  renderYield();
  aim();
}

async function loadKamino() {
  try {
    st.kamino = await api.kamino();
    st.kaminoErr = false;
  } catch (e) {
    st.kaminoErr = e.status === 503 ? 'off' : true;
  }
  renderHolding();
}

async function loadReceipts() {
  st.receipts = await api.receipts().catch(() => []);
  renderReceipts();
}

async function loadChainState() {
  try {
    st.core = await loadCore();
    fillWindow(st.core?.config);
  } catch {
    /* Solana unreachable: the sections say "reading" until it answers */
  }
  if (st.core?.deployed) {
    st.openPos = await loadOpenPositions().catch(() => st.openPos);
    const m = mkt();
    if (m?.mint) {
      const mm = await loadMarkets([m.mint]).catch(() => null);
      const acc = mm?.get(m.mint);
      if (acc) st.limits = { min: fromRaw(acc.minSizeRaw, 8), max: fromRaw(acc.maxSizeRaw, 8) };
    }
  }
  if (!st.limits) {
    const l = (await api.limits(SYM).catch(() => null))?.market;
    if (l?.minSize != null && l?.maxSize != null) st.limits = { min: l.minSize, max: l.maxSize };
  }
  renderWhere();
  renderFrags();
  renderYield();
}

const visible = () => document.visibilityState === 'visible';

renderHolding();
renderWhere();
renderFrags();
renderYield();
renderAddrs();
renderBlocks();
measure();
new ResizeObserver(() => {
  measure();
  renderBlocks();
}).observe(document.body);

loadSession();
loadMkts().then(loadChainState);
loadExpiries().then(loadHeroChain);
loadKamino();
loadReceipts();

setInterval(() => visible() && loadSession(), 30000);
setInterval(() => visible() && loadMkts(), 10000);
setInterval(() => visible() && loadHeroChain(), 15000);
setInterval(() => visible() && loadExpiries(), 300000);
setInterval(() => visible() && loadChainState(), 60000);
setInterval(() => visible() && loadReceipts(), 300000);
setInterval(() => visible() && loadKamino(), 3600000);
// the bell countdown in the session pill and the expiry countdown in the folder
setInterval(() => {
  if (!visible()) return;
  paintSessionPill($('#sessionPill'), st.session);
  const exp = $('#earnLive .exp .num');
  if (exp && st.exp) exp.textContent = left(st.exp - now());
}, 1000);
