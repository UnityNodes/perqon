// Static markup of the app shell (top bar with the navigation, market bar, mobile tab bar),
// in the layout of the first Vita. vite.config.js injects
// it into every app page at build time, so the shell is in the HTML before any script runs.
// Plain ES module with no browser APIs: it runs inside the Vite config under Node.

export const LOGO = `<img class="logo" src="/logo.png" width="26" height="26" alt="">`;

export const NAV = [
  { group: 'Trade', items: [['options', 'Options'], ['perps', 'Perps'], ['spot', 'Spot']] },
  { group: 'Earn', items: [['earn', 'Covered calls and puts'], ['pool', 'Pool'], ['cash', 'Cash']] },
  { group: 'You', items: [['portfolio', 'Portfolio'], ['leaderboard', 'Leaderboard'], ['invite', 'Invite']] },
  { group: 'Desk', items: [['desk', 'Transparency'], ['docs', 'Docs']] },
];

/** Top navigation: the pages people use most; the rest sit under More. */
const TOP = [["earn", "Earn"], ["options", "Options"], ["perps", "Perps"], ["spot", "Spot"], ["pool", "Pool"], ["portfolio", "Portfolio"], ["leaderboard", "Leaderboard"], ["docs", "Docs"]];
const MORE = [["cash", "Cash"], ["invite", "Invite"], ["desk", "Transparency"]];

const TABBAR = [['earn', 'Earn'], ['options', 'Options'], ['perps', 'Perps'], ['portfolio', 'Portfolio']];

const link = (page, id, label) =>
  `<a href="/${id}"${page === id ? ' aria-current="page"' : ''}>${label}</a>`;

export function shellStart(page) {
  const inMore = MORE.some(([id]) => id === page);
  return `<a class="skip" href="#main">Skip to content</a>
<div class="shell">
  <header class="topbar">
    <a class="brand" href="/" aria-label="Vita home">${LOGO}<span>Vita</span></a>
    <nav class="main-nav" aria-label="App">
      ${TOP.map(([id, l]) => link(page, id, l)).join("")}
      <div class="nav-more">
        <button id="navMoreBtn" type="button" aria-expanded="false" aria-controls="navMore"${inMore ? " aria-current=\"page\"" : ""}>More</button>
        <div id="navMore" class="menu nav-more-menu" hidden>${MORE.map(([id, l]) => link(page, id, l)).join("")}</div>
      </div>
    </nav>
    <span class="top-sp"></span>
    <span id="dnslot" class="dnslot"></span>
    <span id="netPill" class="pill net-pill">Solana</span>
    <div class="top-wallet">
      <button id="walletBtn" class="btn btn-secondary btn-sm wallet-btn" type="button">Connect wallet</button>
    </div>
  </header>
  <div class="mbar">
    <div class="mkt">
      <button id="mktBtn" class="mkt-btn" type="button" aria-haspopup="listbox" aria-expanded="false">
        <span id="mktIcon" class="tki-slot"></span>
        <span id="mktSym" class="mkt-sym">Market</span>
        <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
      </button>
      <span id="mktPrice" class="mkt-price num"></span>
      <span id="mktChg" class="mkt-chg num"></span>
    </div>
    <span id="sessionPill" class="pill session-pill" hidden></span>
    <span id="ctxMetric" class="ctx-metric"></span>
    <span class="top-sp"></span>
    <div class="mbar-kv"><span class="k">Desk</span><span id="deskState" class="v">checking</span></div>
    <div class="mbar-kv"><span class="k">Pool NAV</span><span id="sideNav" class="v num">&nbsp;</span></div>
  </div>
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
