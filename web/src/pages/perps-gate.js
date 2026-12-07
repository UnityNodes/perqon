// Entry of the Perps page. The style sheets are imported here, in the same order perps.js has them, so the
// page is styled before the script chunk arrives. Phoenix trades on mainnet only: a devnet build loads the same
// page in read-only mode (live Phoenix markets, no orders), see ordersOffReason in lib/perps.js.
import '../tokens.css';
import '../components.css';
import '../app.css';
import '../p1.css';

await import('./perps.js');
