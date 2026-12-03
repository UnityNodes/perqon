// Static markup of the app shell (sidebar, top bar, mobile tab bar). vite.config.js injects
// it into every app page at build time, so the shell is in the HTML before any script runs.
// Plain ES module with no browser APIs: it runs inside the Vite config under Node.

export const LOGO = `<svg class="logo" viewBox="0 0 28 28" width="24" height="24" fill="none" aria-hidden="true"><rect x="2" y="2" width="24" height="24" rx="7" stroke="var(--ink)" stroke-width="2.2"/><path d="M7 18.5H13.5L21 9.5" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="13.5" cy="18.5" r="2.4" fill="var(--ground)" stroke="var(--accent)" stroke-width="2"/></svg>`;

export const NAV = [
  { group: 'Trade', items: [['options', 'Options'], ['perps', 'Perps'], ['spot', 'Spot']] },
  { group: 'Earn', items: [['earn', 'Covered calls and puts'], ['pool', 'Pool'], ['cash', 'Cash']] },
  { group: 'You', items: [['portfolio', 'Portfolio'], ['leaderboard', 'Leaderboard'], ['invite', 'Invite']] },
  { group: 'Desk', items: [['desk', 'Transparency'], ['docs', 'Docs']] },
];

const TABBAR = [['earn', 'Earn'], ['options', 'Options'], ['perps', 'Perps'], ['portfolio', 'Portfolio']];

const link = (page, id, label) =>
  `<a href="/${id}"${page === id ? ' aria-current="page"' : ''}>${label}</a>`;

export function shellStart(page) {
  const nav = NAV.map(
    (g) => `<div class="side-group"><p class="side-label">${g.group}</p>${g.items.map(([id, l]) => link(page, id, l)).join('')}</div>`,
  ).join('');
  return `<a class="skip" href="#main">Skip to content</a>
<div class="shell">
  <aside class="side" aria-label="Sections">
    <a class="brand" href="/" aria-label="Vita home">${LOGO}<span>Vita</span></a>
    <nav class="side-nav" aria-label="App">${nav}</nav>
    <div class="side-foot">
      <p id="deskState" class="desk-state">Desk: checking</p>
      <p class="side-label">Pool NAV</p>
      <p id="sideNav" class="side-nav-value num">&nbsp;</p>
    </div>
  </aside>
  <header class="topbar">
    <a class="brand brand-m" href="/" aria-label="Vita home">${LOGO}</a>
    <div class="mkt">
      <button id="mktBtn" class="mkt-btn" type="button" aria-haspopup="listbox" aria-expanded="false">
        <span id="mktSym" class="mkt-sym">Market</span>
        <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
      </button>
      <span id="mktPrice" class="mkt-price num"></span>
      <span id="mktChg" class="mkt-chg num"></span>
    </div>
    <span id="sessionPill" class="pill session-pill" hidden></span>
    <span id="ctxMetric" class="ctx-metric"></span>
    <div class="top-wallet">
      <button id="walletBtn" class="btn btn-secondary btn-sm wallet-btn" type="button">Connect wallet</button>
    </div>
  </header>
  <div class="content">
    <div id="banner" class="banner" role="status" hidden></div>`;
}

export function shellEnd(page) {
  const more = !TABBAR.some(([id]) => id === page);
  return `
  </div>
</div>
<nav class="tabbar" aria-label="App">
  ${TABBAR.map(([id, l]) => link(page, id, l)).join('')}
  <button id="moreBtn" type="button" class="tabbar-more"${more ? ' aria-current="page"' : ''} aria-expanded="false" aria-controls="moreSheet">More</button>
</nav>
<div id="moreSheet" class="more-sheet" hidden>
  <div class="more-inner">
    ${NAV.map((g) => `<div class="side-group"><p class="side-label">${g.group}</p>${g.items.map(([id, l]) => link(page, id, l)).join('')}</div>`).join('')}
    <button id="moreClose" type="button" class="btn btn-secondary btn-block">Close</button>
  </div>
</div>
<div id="toasts" class="toasts" aria-live="polite"></div>`;
}
