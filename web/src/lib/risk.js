// "Before your first trade": shown on the first action that moves money, once per wallet.
// The desk keeps the acknowledgement by wallet address (GET /api/ack/:wallet, POST /api/ack,
// no personal data); localStorage is the fallback when the desk can't be reached.
import { modal } from './ui.js';
import { esc } from './format.js';
import { api } from './api.js';

const ITEMS = [
  'The other side of every option is the Perqon pool, run by our desk bot.',
  'Option prices come from our model (Black-Scholes), not an order book.',
  'The token issuer can pause NVDAx and other xStocks, or move them out of any account, including a position vault.',
  'Perps fill on Phoenix. Once the Perqon builder code is registered there, Perqon adds a 5 bps fee to each perps trade.',
  'Limits are small on purpose: this is a new, unaudited program.',
  "Weekends: stocks are closed, xStocks still trade, perps stay inside a band around Friday's last price.",
];

const key = (addr) => `vita.risk.v1.${addr}`;

export function riskAccepted(addr) {
  try {
    return !!addr && localStorage.getItem(key(addr)) === '1';
  } catch {
    return false;
  }
}

const remember = (addr) => {
  try { localStorage.setItem(key(addr), '1'); } catch {}
};

/** Resolves true once the wallet has accepted the risks (immediately if it already has). */
export async function ensureRisk(addr) {
  if (!addr) return false;
  if (riskAccepted(addr)) return true;
  try {
    const a = await api.ack(addr);
    if (a?.acknowledged) {
      remember(addr);
      return true;
    }
  } catch {
    // desk unreachable: ask here and keep the answer locally
  }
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
          remember(addr);
          api.postAck(addr).catch(() => {}); // the local copy is enough when this fails
          ok = true;
          close();
        };
      },
    });
  });
}
