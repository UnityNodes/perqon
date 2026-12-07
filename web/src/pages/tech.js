import '../tokens.css';
import '../components.css';
import '../app.css';
import '../video.css';
import { mountShell } from '../lib/shell.js';
import { mountVideoPage } from '../lib/video-page.js';
import { accountUrl, txUrl, API_URL, PROGRAM_ID } from '../lib/env.js';
import { esc, short } from '../lib/format.js';

mountShell();
mountVideoPage('tech');

const OPEN_TX = 'Cm1FH1sMUWKRNHcjpzrkTPheGsNEMwEYZtdJJNNz1eWZmtNV1hmJJCtiGveSqBJ8Hrt1gVUWxKJCFeo6USHNVJQ';
const SETTLE_TX = '3b7CmNs7VSZyrNvdxZLg3MTRNF9r5psoKELP7aJdPr22BqBCVqHR1GCNjW19K7h7pZpJgfjeCbqPZ3JG32SuGyy7';
const UPGRADE_TX = '67prNyfvkoTczxbEdwkg7mq1EhJVsxkdCmQqQZt6wPzYJmBqy9pL8k11n7sj1xgkPdestkECXwtcfcVgx5LuA8cS';
const BINARY_SHA = '890d1f4131a1bcd2911286a01ace04956127d3ab07cf474d4a497641727a6c84';

const addr = (a) => `<a class="addr" href="${accountUrl(a)}" target="_blank" rel="noopener noreferrer" title="${esc(a)}">${esc(short(a, 6))}</a>`;
const tx = (s) => `<a class="addr" href="${txUrl(s)}" target="_blank" rel="noopener noreferrer" title="${esc(s)}">${esc(short(s, 6))}</a>`;
const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;

document.getElementById('evidence').innerHTML = [
  row('Program', addr(PROGRAM_ID)),
  row('Deployed binary', `SBPF v3, 145,864 bytes, sha256 <span class="mono">${BINARY_SHA.slice(0, 16)}...${BINARY_SHA.slice(-8)}</span>`),
  row('Upgrade transaction', tx(UPGRADE_TX)),
  row('Real open on devnet', tx(OPEN_TX)),
  row('Real settle, 92 seconds later', `${tx(SETTLE_TX)} <span class="pill">funding 0.000001 USDC</span>`),
  row('Program tests', '34, native Rust, LiteSVM, mainnet Token-2022 fixtures'),
  row('Server and web tests', '134 and 101'),
].join('');

const usd = (n) => (Number(n) || 0).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
const when = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'open');

async function live() {
  const el = document.getElementById('live');
  el.innerHTML = '<div class="empty"><span class="skel" style="width:220px;height:14px"></span></div>';
  try {
    const r = await fetch(`${API_URL}/api/perp/positions`);
    if (!r.ok) throw new Error(String(r.status));
    const list = (await r.json()).positions || [];
    if (!list.length) {
      el.innerHTML = '<div class="empty">No perpetual positions yet.</div>';
      return;
    }
    el.innerHTML = `<table class="tech-tbl"><thead><tr><th>Position</th><th>State</th><th>Strike</th><th>Size</th><th class="num">Funding paid</th><th>Ended</th></tr></thead><tbody>${list
      .map(
        (p) =>
          `<tr><td>${addr(p.position)}</td><td>${esc(p.state)}</td><td class="mono">${esc(p.strike)}</td><td class="mono">${esc(p.size)}</td><td class="num mono">${usd(p.fundingPaid)} USDC</td><td class="mono">${when(p.closedTs)}</td></tr>`,
      )
      .join('')}</tbody></table>`;
  } catch {
    el.innerHTML = '<div class="empty">The desk is not answering right now. The positions are still on chain.</div>';
  }
}
live();
