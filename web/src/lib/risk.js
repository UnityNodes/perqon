// "Before your first trade": shown on the first action that moves money, once per wallet.
// Stored in localStorage by wallet address (no personal data).
import { modal } from './ui.js';
import { esc } from './format.js';

const ITEMS = [
  'The other side of every option is the Vita pool, run by our desk bot.',
  'Option prices come from our model (Black-Scholes), not an order book.',
  'The token issuer can pause NVDAx and other xStocks, or move them out of any account, including a position vault.',
  'Perps fill on Phoenix. Vita adds a 5 bps builder fee.',
  'Limits are small on purpose: this is a new, unaudited program.',
  'Weekends: stocks are closed, xStocks still trade, perps move only ±5%.',
];

const key = (addr) => `vita.risk.v1.${addr}`;

export function riskAccepted(addr) {
  try {
    return !!addr && localStorage.getItem(key(addr)) === '1';
  } catch {
    return false;
  }
}

/** Resolves true once the wallet has accepted the risks (immediately if it already has). */
export function ensureRisk(addr) {
  if (riskAccepted(addr)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let ok = false;
    modal({
      label: 'Before your first trade',
      onClose: () => resolve(ok),
      render(box, close) {
        box.innerHTML = `<h2>Before your first trade</h2>
          <ul class="kink-list risk-list">${ITEMS.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
          <div class="actions">
            <button type="button" class="btn btn-quiet" data-x>Not now</button>
            <button type="button" class="btn btn-primary" data-ok autofocus>I understand</button>
          </div>`;
        box.querySelector('[data-x]').onclick = () => close();
        box.querySelector('[data-ok]').onclick = () => {
          try { localStorage.setItem(key(addr), '1'); } catch {}
          ok = true;
          close();
        };
      },
    });
  });
}
