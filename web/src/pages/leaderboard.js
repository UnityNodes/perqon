// Leaderboard (docs/01_ВКЛАДКИ.md §8): GET /api/leaderboard?week&wallet and
// /api/leaderboard/hall-of-fame (server/src/indexer.ts leaderboard, hallOfFame).
// The server's `label` uses a middle dot, so the week label is composed here from start/end.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';
import '../leaderboard.css';
import { mountShell } from '../lib/shell.js';
import { api } from '../lib/api.js';
import * as W from '../lib/wallet.js';
import { $, $$ } from '../lib/ui.js';
import { usdc, signedUsdc, pct, dateET, short, esc } from '../lib/format.js';
import { accountUrl } from '../lib/env.js';

mountShell();

const qs = new URLSearchParams(location.search);
const askedWeek = /^\d{4}-W\d{2}$/.test(qs.get('week') || '') ? qs.get('week') : null;
const st = { tab: 'current', seq: 0 };
if (askedWeek) $('#bt-current').textContent = `Week ${Number(askedWeek.slice(-2))}`;

const weekLabel = (j) => {
  const n = /W(\d{2})$/.exec(j.week || '');
  const range = `${dateET(j.start)} to ${dateET(j.end)}, ET`;
  return n ? `Week ${Number(n[1])}: ${range}` : range;
};
const who = (w) => `<a class="link addr" href="${esc(accountUrl(w))}" target="_blank" rel="noopener" title="${esc(w)}">${esc(short(w))}</a>`;

function youLine(j, tab) {
  const w = W.address();
  if (!w) return `<p class="lb-you meta">Connect a wallet.</p>`;
  const y = j.you;
  if (!y) return '';
  const text = y.ranked
    ? `You are number ${y.rank} ${tab === 'last' ? 'for last week' : 'this week'}.`
    : `${y.trades} of ${y.needTrades} trades, ${y.markets} of ${y.needMarkets} markets. Not ranked yet.`;
  return `<p class="lb-you">You, ${esc(short(w))}: ${esc(text)}</p>`;
}

/* ---------- podium and list ---------- */

const MEDAL = ['gold', 'silver', 'bronze'];
const cup = (place) => {
  const id = `cup${place}`;
  return `<svg class="cup" viewBox="0 0 64 64" width="84" height="84" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0.9" y2="1"><stop offset="0" style="stop-color:var(--m-hi)"/><stop offset="0.5" style="stop-color:var(--m-mid)"/><stop offset="1" style="stop-color:var(--m-lo)"/></linearGradient></defs>
    <path d="M17 14H9.5v5.5c0 5.2 3.6 8.4 8.8 9.4" fill="none" stroke="url(#${id})" stroke-width="3.2" stroke-linecap="round"/>
    <path d="M47 14h7.5v5.5c0 5.2-3.6 8.4-8.8 9.4" fill="none" stroke="url(#${id})" stroke-width="3.2" stroke-linecap="round"/>
    <path d="M16 8h32v17c0 9.6-7 15.5-16 15.5S16 34.6 16 25z" fill="url(#${id})"/>
    <path d="M21 12h4.5v13.5c0 5.6 2.6 9.2 6.5 10.6C25 35 21 31 21 25z" fill="#fff" opacity="0.32"/>
    <path d="M32 15.2l2.4 4.9 5.4.8-3.9 3.8.9 5.3-4.8-2.5-4.8 2.5.9-5.3-3.9-3.8 5.4-.8z" fill="var(--m-lo)" opacity="0.55"/>
    <rect x="28.6" y="40" width="6.8" height="8" rx="1.5" fill="url(#${id})"/>
    <path d="M21 48.5h22l2.2 8.5H18.8z" fill="url(#${id})"/>
  </svg>`;
};

/** items: [{ wallet, big, bigCls, small, extra }] for places 1 to 3, in rank order. */
function podium(items, ghost = false) {
  const n = ghost ? 3 : items.length;
  const cells = Array.from({ length: n }, (_, i) => {
    const it = items[i];
    const place = i + 1;
    return `<li class="pod ${MEDAL[i]} p${place}${ghost ? ' ghost' : ''}">
      ${cup(place)}
      <div class="plate">
        <span class="rk num">${place}</span>
        ${ghost ? '<span class="meta">Open</span>' : `<span class="who">${who(it.wallet)}</span>
        <span class="big num ${it.bigCls || ''}">${esc(it.big)}</span>
        <span class="small">${esc(it.small)}</span>
        ${it.extra ? `<span class="extra num">${esc(it.extra)}</span>` : ''}`}
      </div>
    </li>`;
  }).join('');
  return `<ol class="lb-podium n${n}" aria-label="Top ${n}">${cells}</ol>`;
}

/** items: [{ rank, wallet, big, bigCls, small }] for place 4 and below. */
function list(items, me) {
  if (!items.length) return '';
  return `<ol class="lb-list" start="${items[0].rank}">${items
    .map((r) => `<li class="lb-row${r.wallet === me ? ' me' : ''}"><span class="rk num">${r.rank}</span><span class="who">${who(r.wallet)}</span><span class="val num ${r.bigCls || ''}">${esc(r.big)}</span><span class="sub num">${esc(r.small)}</span></li>`)
    .join('')}</ol>`;
}

function weekView(j, tab) {
  const rows = Array.isArray(j.rows) ? j.rows : [];
  const me = W.address();
  const head = `<div class="lb-head">
      <h2>${esc(weekLabel(j))}</h2>
      <p class="lb-pool num">Prize pool ${esc(usdc(Number(j.prizePool) || 0))} USDC</p>
    </div>`;
  if (!rows.length) {
    const empty = tab === 'last' ? 'No ranked traders last week.' : 'No ranked traders yet.';
    return `${head}${podium([], true)}<p class="lb-empty">${esc(empty)}</p>${youLine(j, tab)}`;
  }
  const map = (r) => ({
    rank: r.rank,
    wallet: r.wallet,
    big: pct(Number(r.ret) * 100, 2),
    bigCls: r.ret >= 0 ? 'pos' : 'neg',
    small: `${usdc(Number(r.volume))} USDC volume`,
    extra: r.prizeEst > 0 ? `Prize ${usdc(Number(r.prizeEst), 'down')} USDC` : '',
  });
  const all = rows.map(map);
  return `${head}${podium(all.slice(0, 3))}${list(all.slice(3).map((x) => ({ ...x, small: x.extra ? `${x.extra}` : x.small })), me)}${youLine(j, tab)}`;
}

function hallView(rows) {
  const head = `<div class="lb-head"><h2>Hall of fame</h2></div>`;
  if (!rows.length) return `${head}${podium([], true)}<p class="lb-empty">No perps volume through Perqon yet.</p>`;
  const all = rows.map((r, i) => ({ rank: i + 1, wallet: r.wallet, big: `${usdc(Number(r.volume))} USDC`, small: `${r.trades} trades` }));
  return `${head}${podium(all.slice(0, 3))}${list(all.slice(3), W.address())}`;
}

async function render(quiet = false) {
  const pane = $('#bpane');
  const seq = ++st.seq;
  pane.setAttribute('aria-labelledby', `bt-${st.tab}`);
  if (!quiet) pane.innerHTML = `<p class="meta">Loading</p>`;
  pane.classList.toggle('lb-anim', !quiet);
  try {
    let html;
    if (st.tab === 'hall') html = hallView(await api.hallOfFame());
    else {
      const week = st.tab === 'last' ? 'last' : askedWeek || 'current';
      html = weekView(await api.leaderboard({ week, wallet: W.address() || undefined }), st.tab);
    }
    if (seq === st.seq) pane.innerHTML = html;
  } catch (e) {
    if (seq === st.seq) pane.innerHTML = `<p class="empty">Leaderboard unavailable: ${esc(e.message || "can't reach the desk right now.")}</p>`;
  }
}

const tabs = $$('#btabs [data-tab]');
function select(b, focus) {
  st.tab = b.dataset.tab;
  tabs.forEach((x) => {
    const on = x === b;
    x.setAttribute('aria-selected', String(on));
    x.tabIndex = on ? 0 : -1;
  });
  if (focus) b.focus();
  render();
}
$('#btabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (b) select(b);
});
$('#btabs').addEventListener('keydown', (e) => {
  const i = tabs.findIndex((x) => x.getAttribute('aria-selected') === 'true');
  const k = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (k == null) return;
  e.preventDefault();
  select(tabs[(k + tabs.length) % tabs.length], true);
});

W.onWallet(() => render());
render();
setInterval(() => {
  if (!document.hidden && st.tab !== 'hall') render(true);
}, 60000);
