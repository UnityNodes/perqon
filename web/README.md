# Perqon: site

Static multi-page site (Vite, vanilla JS, Wallet Standard). It reads the chain directly through `VITE_RPC_URL` and talks to the desk server (`../server`) for quotes, prices, the faucet and the indexer.

## Run

```sh
cd web
npm ci
cp .env.example .env    # see below
npm run dev             # http://localhost:5173, /api is forwarded to 127.0.0.1:8790 unless VITE_API_URL is set
npm test                # node --test, no network
npm run build           # web/dist
```

## Environment

`VITE_*` values are baked in at build time. See `.env.example` for every variable.

| Variable | Use |
|---|---|
| `VITE_API_URL` | Origin of the desk server. Empty = same origin (`/api`) |
| `VITE_RPC_URL` | Solana RPC with your own key. Empty = the public endpoint of the network, which is rate limited |
| `VITE_PROGRAM_ID` | Override the program id (default: `../program/INTERFACE.md`) |
| `VITE_NETWORK`, `VITE_CHAIN`, `VITE_USDC_MINT` | Devnet build with test tokens. Leave empty for mainnet |

A devnet build shows "Devnet · test tokens" in the header and hides Perps (Phoenix is mainnet only).

## Pages

`/` home, `/perpetual` perpetual options (flagship), `/options`, `/earn`, `/pool`, `/portfolio`, `/desk`, `/perps`, `/leaderboard`, `/invite`, `/docs`. Clean URLs: `/earn` is served from `earn.html` (Vite dev and preview do it in `vite.config.js`; static hosts use `vercel.json` or an nginx `try_files`).

Deploy: `../docs/05_ДЕПЛОЙ.md`.
