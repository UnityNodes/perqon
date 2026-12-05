// Runtime of the app shell: wallet button and picker, market picker with search, session
// pill with the bell countdown, desk state and pool NAV in the sidebar, the one state
// banner, the mobile "More" sheet and the favicon. Pages read shared data from `shell`.
import { api, onReachability, isReachable } from './api.js';
import '../wash.css';
import * as W from './wallet.js';
import { loadCore } from './chain.js';
import { $, $$, modal, dropdown, copy, toast } from './ui.js';
import { price, pct, usdc, short, left, now, esc, timeET, timeKyiv, timeUTC, etTs, fromRaw, setClockOffset } from './format.js';
import { accountUrl, API_URL, RPC_URL, NETWORK } from './env.js';
import { faucetOn, claimTestTokens } from './faucet.js';
import { flash } from './motion.js';
import { mountNav } from './nav.js';
import { tickerReps } from './ticker.js';
import '../motion.css';
import '../aster.css';
import { setFaviconSession, initFavicon } from './favicon.js';

const subs = { market: new Set(), data: new Set() };
const MKT_KEY = 'vita.market';

export const shell = {
  markets: [],
  market: null, // selected market object from /api/markets
  session: null,
  core: null, // { deployed, config, pool, ... } from chain
  deskReachable: null,
  faucet: false, // the desk hands out test tokens (devnet desks; /api/config.faucet)
  /** cb(market) when the selected market changes (and once markets first load). */
  onMarket(cb) {
    subs.market.add(cb);
    if (this.market) cb(this.market);
    return () => subs.market.delete(cb);
  },
  /** cb(shell) whenever session, markets, chain core or reachability refresh. */
  onData(cb) {
    subs.data.add(cb);
    return () => subs.data.delete(cb);
  },
  marketBySymbol: (s) => shell.markets.find((m) => m.symbol === s) || null,
  marketByMint: (mint) => shell.markets.find((m) => m.mint === mint) || null,
  setMarket(symbol) {
    const m = shell.marketBySymbol(symbol);
    if (!m || m === shell.market) return;
    shell.market = m;
    try { localStorage.setItem(MKT_KEY, m.symbol); } catch {}
    const u = new URL(location.href);
    u.searchParams.set('market', m.symbol);
    history.replaceState(null, '', u);
    renderMarket();
    subs.market.forEach((cb) => cb(m));
    renderBanner();
  },
  /** Context metric right of the session pill: label and value. */
  setMetric(label, value) {
    const el = $('#ctxMetric');
    if (!el) return;
    el.innerHTML = label ? `<span class="meta">${esc(label)}</span> <span class="num">${esc(value)}</span>` : '';
  },
  /** Shows the wallet picker. Resolves with the address or null. */
  connect: openConnect,
};

const emitData = () => subs.data.forEach((cb) => { try { cb(shell); } catch (e) { console.error(e); } });

/* ---------- wallet ---------- */

function openConnect() {
  return new Promise((resolve) => {
    let result = null;
    modal({
      label: 'Connect a wallet',
      onClose: () => resolve(result),
      render(box, close) {
        const draw = () => {
          const list = W.wallets();
          box.innerHTML = `<h2>Connect a wallet</h2>
            ${list.length
              ? `<div class="wallet-list">${list.map((w, i) => `<button type="button" data-i="${i}">${w.icon ? `<img src="${esc(w.icon)}" alt="" width="28" height="28">` : ''}<span>${esc(w.name)}</span><span class="sub">Detected</span></button>`).join('')}</div>`
              : `<p class="muted" style="margin-bottom:16px">No Solana wallet found in this browser.</p>
                 <div class="wallet-list">${W.GET_WALLETS.map((g) => `<a href="${g.url}" target="_blank" rel="noopener">Get ${esc(g.name)}<span class="sub">Opens ${esc(new URL(g.url).host)}</span></a>`).join('')}</div>`}
            <p class="field-error" id="connErr" hidden></p>
            <div class="actions"><button type="button" class="btn btn-quiet" data-x>Close</button></div>`;
          box.querySelector('[data-x]').onclick = () => close();
          $$('[data-i]', box).forEach((b) => {
            b.onclick = async () => {
              const w = list[+b.dataset.i];
              b.disabled = true;
              b.querySelector('.sub').textContent = 'Waiting for approval';
              try {
                result = await W.connect(w);
                close();
              } catch (e) {
                const er = $('#connErr', box);
                er.textContent = e.message;
                er.hidden = false;
                b.disabled = false;
                b.querySelector('.sub').textContent = 'Detected';
              }
            };
          });
        };
        draw();
        const off = W.onWalletsChanged(draw);
        setTimeout(off, 10000);
      },
    });
  });
}

/** Test tokens for `a`, with a toast for each outcome (the wallet menu and the top bar button both use it). */
function claimWithToast(a) {
  let t = null;
  claimTestTokens(a, {
    busy: (on) => { if (on) t = toast({ title: 'Getting test tokens' }); },
    say: (text, err) => t.update(err ? { title: text, kind: 'fail' } : { title: 'Test tokens added', body: text, kind: 'ok' }).autoClose(err ? 8000 : 6000),
  });
}

/** The top bar button (devnet builds): shown once the desk's faucet is on; without a wallet it opens the wallet list. */
function renderFaucetButton() {
  const b = $('#faucetBtn');
  if (!b) return;
  b.hidden = !shell.faucet;
  b.onclick = () => {
    const a = W.address();
    if (!a) return openConnect();
    claimWithToast(a);
  };
}

function renderWallet() {
  const b = $('#walletBtn');
  if (!b) return;
  const a = W.address();
  if (!a) {
    b.textContent = 'Connect wallet';
    b.onclick = () => openConnect();
    b.removeAttribute('aria-haspopup');
    return;
  }
  b.innerHTML = `<span>${esc(W.walletName())}</span><span class="mono">${esc(short(a))}</span><svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
  b.setAttribute('aria-haspopup', 'menu');
  b.onclick = () =>
    dropdown(
      b,
      (m, close) => {
        m.setAttribute('role', 'menu');
        m.innerHTML = `${shell.faucet ? '<button type="button" role="menuitem" data-a="faucet">Get test tokens</button>' : ''}<button type="button" role="menuitem" data-a="copy">Copy address</button>
          <a role="menuitem" href="${accountUrl(a)}" target="_blank" rel="noopener">View on Solscan</a>
          <button type="button" role="menuitem" data-a="off">Disconnect</button>`;
        const gift = m.querySelector('[data-a="faucet"]');
        if (gift) {
          gift.onclick = () => {
            close();
            claimWithToast(a);
          };
        }
        m.querySelector('[data-a="copy"]').onclick = async () => {
          close();
          toast({ title: (await copy(a)) ? 'Address copied' : "Couldn't copy the address", timeout: 2500 });
        };
        m.querySelector('[data-a="off"]').onclick = () => { close(); W.disconnect(); };
        m.querySelector('button,a').focus();
      },
      { align: 'right' },
    );
}

/* ---------- market picker ---------- */

/** Company logo of an xStock, served by the desk from Jupiter's token list (server/src/api.ts /api/icon). */
export const iconHTML = (symbol, size = 20) =>
  `<img class="tki" src="${API_URL}/api/icon/${encodeURIComponent(symbol)}" alt="" width="${size}" height="${size}" loading="lazy" onerror="this.remove()">`;

function renderMarket() {
  const m = shell.market;
  const sym = $('#mktSym');
  if (!sym) return;
  const ic = $('#mktIcon');
  if (ic && ic.dataset.s !== (m?.symbol || '')) {
    ic.dataset.s = m?.symbol || '';
    ic.innerHTML = m ? iconHTML(m.symbol, 22) : '';
  }
  sym.textContent = m ? m.symbol : shell.deskReachable === false ? 'Markets unavailable' : 'Market';
  const p = $('#mktPrice'), c = $('#mktChg');
  if (m) {
    const px = m.tokenPrice ?? m.price;
    const prev = Number(p.dataset.v);
    if (p.dataset.s === m.symbol && prev && px != null && px !== prev) flash(p, px > prev ? 1 : -1);
    p.dataset.v = String(px ?? '');
    p.dataset.s = m.symbol;
    p.textContent = price(px);
    c.textContent = m.change == null ? '' : pct(m.change);
    c.className = 'mkt-chg num ' + (m.change == null ? '' : m.change >= 0 ? 'pos' : 'neg');
  } else {
    p.textContent = '';
    c.textContent = '';
  }
  renderTicker();
  renderMbarStats();
}

/* ---------- market bar: facts about the chosen market, on the pages that have no stats of their own ---------- */

const MBAR_STATS = new Set(['options', 'earn']);
function renderMbarStats() {
  const page = document.querySelector('.shell')?.dataset.page;
  const bar = $('.mbar');
  if (!bar || !MBAR_STATS.has(page)) return;
  let dl = $('#mstats');
  if (!dl) {
    dl = document.createElement('dl');
    dl.id = 'mstats';
    dl.className = 'p1-stats';
    bar.append(dl);
  }
  const m = shell.market, s = shell.session;
  if (!m) {
    dl.innerHTML = '';
    return;
  }
  const opt = !m.opt?.listed ? 'Not listed' : m.opt.quoting ? 'Quoting' : 'Not quoting';
  const items = [
    ['Stock', m.stockPrice != null ? price(m.stockPrice) : '—'],
    ['xStock', m.price != null ? price(m.price) : '—'],
    ['US session', s ? (s.session === 'closed' ? 'Closed' : `${s.label}${s.closesAt ? `, until ${timeET(s.closesAt)}` : ''}`) : '—'],
    ['Options', opt],
  ];
  dl.innerHTML = items.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
}

/* ---------- ticker strip: every market with its price and day change, from the desk ---------- */

/** Two identical runs of the market list, each repeating the list `reps` times (copies after the first are hidden from screen readers). */
function buildTicker(track, list, reps) {
  const run = (hidden) =>
    `<div class="tk-run"${hidden ? ' aria-hidden="true"' : ''}>${Array.from({ length: reps }, (_, i) =>
      list.map((m) => `<a href="/options?market=${encodeURIComponent(m.symbol)}" data-s="${esc(m.symbol)}"${hidden || i > 0 ? ' tabindex="-1" aria-hidden="true"' : ''}><b>${esc(m.symbol)}</b><span class="num tk-p"></span><span class="num tk-c"></span></a>`).join('')).join('')}</div>`;
  track.innerHTML = list.length ? run(false) + run(true) : '';
  track.dataset.reps = String(reps);
  track.style.setProperty('--tk-n', String(list.length * reps)); // the scroll speed stays the same per market
}

/** A run narrower than the strip leaves an empty stretch at the right end: repeat the list until it is not. */
function fitTicker(track, list) {
  if (!list.length) return;
  const reps = Number(track.dataset.reps) || 1;
  const unit = track.firstElementChild ? track.firstElementChild.scrollWidth / reps : 0;
  const want = tickerReps(unit, track.clientWidth);
  if (want === reps) return;
  buildTicker(track, list, want);
  fillTickerPrices(track, list);
}

function fillTickerPrices(track, list) {
  for (const m of list) {
    const px = price(m.tokenPrice ?? m.price);
    const ch = m.change == null ? '' : pct(m.change);
    const cls = 'num tk-c ' + (m.change == null ? '' : m.change >= 0 ? 'pos' : 'neg');
    track.querySelectorAll(`[data-s="${CSS.escape(m.symbol)}"]`).forEach((a) => {
      a.querySelector('.tk-p').textContent = px;
      const c = a.querySelector('.tk-c');
      c.textContent = ch;
      c.className = cls;
    });
  }
}

function renderTicker() {
  const track = $('#tkTrack'), st = $('#tkState');
  if (!track || !st) return;
  const ok = shell.deskReachable;
  st.className = 'tk-state ' + (ok === true ? 'on' : ok === false ? 'off' : '');
  st.lastElementChild.textContent = ok === true ? 'Live' : ok === false ? 'Offline' : 'Checking';
  const list = shell.markets;
  const sig = list.map((m) => m.symbol).join(',');
  if (track.dataset.sig !== sig) {
    track.dataset.sig = sig;
    track.dataset.reps = '';
    buildTicker(track, list, 1);
  }
  fillTickerPrices(track, list);
  fitTicker(track, list); // measure one copy with its prices, then repeat the list until a run is as wide as the strip
}

function openMarketPicker() {
  const btn = $('#mktBtn');
  if (!shell.markets.length) return;
  dropdown(btn, (menu, close) => {
    menu.classList.add('mkt-menu');
    menu.innerHTML = `<div class="field mkt-search"><input type="search" placeholder="Search markets" aria-label="Search markets" autocomplete="off"></div>
      <div role="listbox" aria-label="Markets" class="mkt-list"></div>`;
    const input = menu.querySelector('input');
    const list = menu.querySelector('.mkt-list');
    let items = [];
    let active = 0;
    const draw = () => {
      const qy = input.value.trim().toLowerCase();
      items = shell.markets.filter((m) => !qy || m.symbol.toLowerCase().includes(qy) || m.name.toLowerCase().includes(qy) || m.ticker.toLowerCase().includes(qy));
      active = Math.min(active, Math.max(0, items.length - 1));
      list.innerHTML = items.length
        ? items.map((m, i) => `<button type="button" role="option" data-s="${esc(m.symbol)}" aria-selected="${i === active}"><span class="ms">${iconHTML(m.symbol, 18)}${esc(m.symbol)}</span><span class="mn">${esc(m.name)}</span><span class="mp num">${price(m.tokenPrice ?? m.price)}</span><span class="mc num ${m.change >= 0 ? 'pos' : 'neg'}">${m.change == null ? '' : pct(m.change)}</span></button>`).join('')
        : '<p class="meta" style="padding:12px">No market matches.</p>';
      $$('[data-s]', list).forEach((b) => (b.onclick = () => { close(); shell.setMarket(b.dataset.s); btn.focus(); }));
    };
    input.oninput = () => { active = 0; draw(); };
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); draw(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); draw(); e.preventDefault(); }
      if (e.key === 'Enter' && items[active]) { close(); shell.setMarket(items[active].symbol); btn.focus(); }
    };
    draw();
    input.focus();
  });
}

/* ---------- session pill ---------- */

/** Fills a session pill element from /api/session (also used by the landing header).
 *  The server has three sessions: open, extended (4:00 to 9:30 AM and 4:00 to 8:00 PM ET), closed. */
export function paintSessionPill(el, s) {
  if (!el) return;
  if (!s) {
    el.hidden = true;
    return;
  }
  const t = now();
  let label = s.label || 'Market closed';
  let sub = null;
  if (s.session === 'open' && s.closesAt) sub = `bell in ${left(s.closesAt - t)}`;
  if (s.session === 'closed') {
    if (s.day?.weekend) label = 'Weekend';
    else if (s.day?.holiday) label = 'Holiday';
    if (s.opensAt && s.opensAt > t) sub = `opens in ${left(s.opensAt - t)}`;
  }
  el.innerHTML = `<span class="dot${s.session === 'open' ? ' on' : ''}"></span><span>${esc(label)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}`;
  const exp = s.day?.trading && s.day.expiryTs ? s.day.expiryTs : null;
  const win = s.exerciseWindowS;
  el.title = exp
    ? `Today's expiry ${timeET(exp)} (${timeKyiv(exp)}).${win ? ` Exercise window to ${timeET(exp + win)}.` : ''}`
    : 'No expiry today: US markets are closed.';
  el.hidden = false;
}

function renderSession() {
  const el = $('#sessionPill');
  if (!el) return;
  const s = shell.session;
  paintSessionPill(el, s);
  if (!s) return;
  setFaviconSession(s.session);
}

/* ---------- side foot ---------- */

function renderSide() {
  const ds = $('#deskState'), nav = $('#sideNav');
  if (!ds) return;
  const c = shell.core;
  if (c?.config?.deskPaused) ds.textContent = 'paused by our team';
  else if (shell.deskReachable === false) ds.textContent = 'offline';
  else if (shell.deskReachable === true) ds.innerHTML = '<span class="dot-on"></span>quoting';
  else ds.textContent = 'checking';
  if (!c) nav.innerHTML = '&nbsp;';
  else if (!c.deployed) nav.textContent = 'Not live yet';
  else nav.textContent = `${usdc(fromRaw(c.pool?.navStart ?? 0n, 6))} USDC`;
}

/* ---------- the one banner ---------- */

function bannerState() {
  const c = shell.core, m = shell.market, s = shell.session, t = now();
  if (W.connected() && W.wrongNetwork()) return { warn: true, text: `Switch your wallet to Solana ${NETWORK}.` };
  if (c?.config?.deskPaused) return { warn: true, text: 'Desk paused by our team. Exercise, close and collect still work.' };
  if (m?.paused) return { warn: true, text: `${m.symbol} transfers are paused by the issuer. New positions are off. Exercise windows extend until transfers resume.` };
  if (m?.blackout) return { text: `${m.symbol} dividend multiplier is changing. Quotes resume${m.blackoutResumesAt ? ` at ${timeUTC(m.blackoutResumesAt)}` : ' shortly'}.` };
  const nm = m?.nextMultiplier;
  if (nm?.effectiveAt && nm.value !== m.multiplier && t > nm.effectiveAt - 7200 && t < nm.effectiveAt)
    return { text: `${m.symbol} dividend multiplier changes at ${timeUTC(nm.effectiveAt)}. Quotes pause for 15 minutes around it.` };
  if (s?.day?.weekend) return { text: "Weekend. US markets are closed. Option quotes are priced off Friday's close with a wider spread." };
  if (s?.day?.holiday) return { text: 'US market holiday. No expiry today.' };
  return null;
}

function renderBanner() {
  const el = $('#banner');
  if (!el) return;
  const b = bannerState();
  shell.banner = b;
  if (!b) {
    el.hidden = true;
    return;
  }
  el.innerHTML = `${b.warn ? '<span class="pill warn">Warning</span>' : ''}<span>${esc(b.text)}</span>`;
  el.hidden = false;
}

/* ---------- data refresh ---------- */

async function refreshSession() {
  try {
    shell.session = await api.session();
    if (shell.session.now) setClockOffset(shell.session.now - Math.floor(Date.now() / 1000));
  } catch {
    shell.session = null;
  }
  renderSession();
  renderMbarStats();
  renderBanner();
  emitData();
}

async function refreshMarkets() {
  try {
    const list = await api.markets();
    shell.markets = list;
    const want = new URLSearchParams(location.search).get('market') || (() => { try { return localStorage.getItem(MKT_KEY); } catch { return null; } })();
    const prev = shell.market;
    shell.market = list.find((m) => m.symbol === (prev?.symbol || want)) || list.find((m) => m.symbol === 'NVDAx') || list[0] || null;
    renderMarket();
    if (shell.market && (!prev || prev.symbol !== shell.market.symbol)) subs.market.forEach((cb) => cb(shell.market));
  } catch {
    renderMarket();
  }
  renderBanner();
  emitData();
}

async function refreshCore() {
  try {
    shell.core = await loadCore({ fresh: true });
  } catch {
    /* RPC unreachable: keep the last known state */
  }
  renderSide();
  renderBanner();
  emitData();
}

/** Mounts the shell runtime. Call once per app page. */
export function mountShell() {
  initFavicon();
  mountNav();
  renderWallet();
  renderFaucetButton();
  W.onWallet(() => { renderWallet(); renderBanner(); });
  W.autoConnect();
  $('#mktBtn')?.addEventListener('click', openMarketPicker);

  const sheet = $('#moreSheet'), more = $('#moreBtn');
  if (sheet && more) {
    const set = (open) => {
      sheet.hidden = !open;
      more.setAttribute('aria-expanded', String(open));
      if (open) sheet.querySelector('a')?.focus();
    };
    more.onclick = () => set(sheet.hidden);
    $('#moreClose').onclick = () => { set(false); more.focus(); };
    sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { set(false); more.focus(); } });
  }

  onReachability((ok) => {
    shell.deskReachable = ok;
    renderSide();
    renderMarket();
    renderBanner();
    emitData();
  });
  shell.deskReachable = isReachable();

  refreshSession();
  refreshMarkets();
  refreshCore();
  // test tokens exist on devnet builds only: a mainnet build never asks
  if (NETWORK === 'devnet') {
    faucetOn().then((on) => {
      if (on === shell.faucet) return;
      shell.faucet = on;
      renderFaucetButton();
      emitData();
    });
  }
  let fitT = 0;
  addEventListener('resize', () => {
    clearTimeout(fitT);
    fitT = setTimeout(() => { const t = $('#tkTrack'); if (t) fitTicker(t, shell.markets); }, 150);
  });
  setInterval(refreshSession, 30000);
  setInterval(refreshMarkets, 15000);
  setInterval(refreshCore, 60000);
  setInterval(renderSession, 1000);
  return shell;
}
