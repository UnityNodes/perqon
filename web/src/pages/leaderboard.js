// Leaderboard (docs/01_ВКЛАДКИ.md §8): GET /api/leaderboard?week&wallet and
// /api/leaderboard/hall-of-fame (server/src/indexer.ts leaderboard, hallOfFame).
// The server's `label` uses a middle dot, so the week label is composed here from start/end.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';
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
  if (!w) return `<p class="p1-you-row meta">Connect a wallet to see your progress toward a rank.</p>`;
  const y = j.you;
  if (!y) return '';
  const text = y.ranked
    ? `You are number ${y.rank} ${tab === 'last' ? 'for last week' : 'this week'}.`
    : `${y.trades} of ${y.needTrades} trades, ${y.markets} of ${y.needMarkets} markets. Not ranked yet.`;
  return `<p class="p1-you-row">You, ${esc(short(w))}: ${esc(text)}</p>`;
}

function weekView(j, tab) {
  const rows = Array.isArray(j.rows) ? j.rows : [];
  const me = W.address();
  const head = `<div class="p1-board-head">
      <h2>${esc(weekLabel(j))}</h2>
      <p class="num">Prize pool ${esc(usdc(Number(j.prizePool) || 0))} USDC <span class="meta">(20% of the week's Vita perps fees)</span></p>
    </div>
    <p class="p1-rules">${esc(j.rules || '')} The top 10 split the pool 40, 20, 10, 6, 5, 5, 4, 4, 3 and 3%.</p>`;
  if (!rows.length) {
    const empty = tab === 'last' ? 'No ranked traders last week.' : 'No ranked traders yet this week. The first trader with 10 qualifying trades shows up here.';
    return `${head}<p class="empty">${esc(empty)}</p>${youLine(j, tab)}`;
  }
  const body = rows
    .map(
      (r) => `<tr class="${r.wallet === me ? 'me' : ''}">
        <td class="num">${r.rank}</td>
        <td>${who(r.wallet)}</td>
        <td class="num ${r.ret >= 0 ? 'pos' : 'neg'}">${esc(pct(Number(r.ret) * 100, 2))}</td>
        <td class="num">${esc(signedUsdc(Number(r.pnl)))} USDC</td>
        <td class="num">${r.trades}</td>
        <td class="num">${r.markets}</td>
        <td class="num">${esc(usdc(Number(r.volume)))}</td>
        <td class="num">${r.prizeEst > 0 ? esc(usdc(Number(r.prizeEst), 'down')) : 'none'}</td>
      </tr>`,
    )
    .join('');
  return `${head}<div class="table-wrap"><table class="t">
      <thead><tr><th scope="col">#</th><th scope="col">Trader</th><th scope="col">Return on notional</th><th scope="col">PnL after fees</th><th scope="col">Trades</th><th scope="col">Markets</th><th scope="col">Volume, USDC</th><th scope="col">Prize, est. USDC</th></tr></thead>
      <tbody>${body}</tbody></table></div>${youLine(j, tab)}`;
}

function hallView(rows) {
  const head = `<div class="p1-board-head"><h2>Hall of fame</h2></div><p class="p1-rules">All-time perps volume through Vita. No prizes here.</p>`;
  if (!rows.length) return `${head}<p class="empty">No perps volume through Vita yet.</p>`;
  const body = rows
    .map((r, i) => `<tr><td class="num">${i + 1}</td><td>${who(r.wallet)}</td><td class="num">${esc(usdc(Number(r.volume)))}</td><td class="num">${r.trades}</td></tr>`)
    .join('');
  return `${head}<div class="table-wrap"><table class="t"><thead><tr><th scope="col">#</th><th scope="col">Trader</th><th scope="col">Volume, USDC</th><th scope="col">Trades</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

async function render(quiet = false) {
  const pane = $('#bpane');
  const seq = ++st.seq;
  pane.setAttribute('aria-labelledby', `bt-${st.tab}`);
  if (!quiet) pane.innerHTML = `<p class="meta">Loading</p>`;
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
