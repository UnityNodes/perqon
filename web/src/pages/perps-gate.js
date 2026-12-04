// Entry of the Perps page. Phoenix runs on mainnet only, so a devnet build answers in one sentence.
// A mainnet build loads pages/perps.js exactly as before. The style sheets are imported here, in
// the same order perps.js has them, so the page is styled before the script chunk arrives.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';
import { mountShell } from '../lib/shell.js';
import { NETWORK } from '../lib/env.js';

if (NETWORK === 'devnet') {
  mountShell();
  document.querySelector('#main').innerHTML = `<div class="page-head"><div><h1 class="page-title">Perps</h1></div></div>
  <p class="state-note">Perps are on mainnet only.</p>`;
} else {
  await import('./perps.js');
}
