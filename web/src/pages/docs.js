// Docs (docs/01_ВКЛАДКИ.md §12): static text plus the live contract addresses.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../docs.css';
import { mountShell } from '../lib/shell.js';
import { loadCore } from '../lib/chain.js';
import { PROGRAMS, USDC_MINT, usdcAta } from '../lib/tx.js';
import { $, $$, fillWindow } from '../lib/ui.js';
import { esc, short } from '../lib/format.js';
import { accountUrl, NETWORK } from '../lib/env.js';

mountShell();

const link = (a) => `<a class="addr" href="${accountUrl(a)}" target="_blank" rel="noopener" title="${esc(a)}">${esc(short(a, 6))}</a>`;
const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;

async function contracts() {
  const el = $('#contractsList');
  const fixed = [row('Perqon program', link(PROGRAMS.vita)), row('USDC mint', link(USDC_MINT)), row('Token-2022 program', link(PROGRAMS.token2022))];
  el.innerHTML = fixed.join('') + row('Program accounts', '<span class="skel" style="width:180px;height:14px"></span>');
  try {
    const c = await loadCore();
    fillWindow(c.config);
    const vault = c.pool?.usdcVault || (await usdcAta(c.poolAddress));
    const rows = [...fixed, row('Config', link(c.configAddress)), row('Pool', link(c.poolAddress)), row('Pool USDC vault', link(vault))];
    if (c.config) rows.push(row('Quoter key', link(c.config.quoter)), row('Operator key', link(c.config.operator)), row('Admin key', link(c.config.admin)));
    else rows.push(row('Keys', `Set when the program is deployed on ${NETWORK}`));
    el.innerHTML = rows.join('');
  } catch {
    el.innerHTML = fixed.join('') + row('Program accounts', "Can't reach Solana right now.");
  }
}

/* The table of contents marks the section in view. */
function toc() {
  const links = new Map($$('.doc-toc a').map((a) => [a.getAttribute('href').slice(1), a]));
  if (!('IntersectionObserver' in window)) return;
  const seen = new Map();
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) seen.set(e.target.id, e.isIntersecting);
      const first = [...links.keys()].find((id) => seen.get(id));
      if (!first) return;
      links.forEach((a, id) => (id === first ? a.setAttribute('aria-current', 'location') : a.removeAttribute('aria-current')));
    },
    { rootMargin: '-80px 0px -55% 0px' },
  );
  for (const id of links.keys()) {
    const s = document.getElementById(id);
    if (s) io.observe(s);
  }
}

contracts();
toc();
