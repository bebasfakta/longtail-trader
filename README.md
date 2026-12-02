# Longtail Paper Trader

**Check before you ape: due diligence + paper practice for Solana's long tail, powered by CoinGecko onchain data.**

Most long-tail tokens are gone before you finish reading the chart. Longtail Paper Trader is built for the moment before you risk real SOL: check a new token's real risk, then practise the trade with paper money and see the honest result.

1. **Find** a fresh or trending Solana pool in the discovery feed.
2. **Check** the risk panel before anything else: mint and freeze authority, top-10 holder share, developer holding, GT score, liquidity and pool age.
3. **Practise** the trade with a virtual 10 SOL bank — buys and sells at live CoinGecko prices, with an entry-liquidity guard and a 20% haircut on stale closes.

**Paper only.** No real trading, no wallet funds touched, no financial advice. Profit counts only when a paper position is closed, and every stat shows its sample size — this app never markets a winrate or promises returns.

## Status

- ✅ **F1 — Discovery feed**: Fresh launches + Trending Solana
  pools, filters, search, live CoinGecko onchain data.
- ✅ **F2 — Token detail**: OHLCV candlestick chart (1m/1h/1D),
  trades tape, risk panel (mint/freeze authority, GT score, top-holder
  concentration, liquidity/FDV, pool age, developer holding).
- ✅ **F3 — Paper trading engine**: virtual 10 SOL bank (resettable, resets
  logged), buy/sell at live CoinGecko prices, entry-liquidity guard (last
  minute's volume must cover 2× the order), 20% flatten haircut on stale
  closes, positions, trade journal, honest stats (realised PnL only, win
  rate with n + Wilson 95% CI, avg win/loss, max drawdown).
- ✅ **Wallet connect + Sign-In with Solana**: Phantom / Solflare, free
  activation message signature — no transaction, no SOL spent. Portfolio
  keyed to the wallet address (localStorage today; Supabase later without
  UI changes — see `lib/paper-store.ts`).

## Prerequisites

- **Node.js 18.18 or newer** (verified with Node v24.22.1 / npm v10.9.4).
- No other accounts, services, or paid plans are needed to run it locally:
  without an API key the app uses the keyless tier (see
  [Environment](#environment)).

## Getting started

```bash
git clone https://github.com/bebasfakta/longtail-trader
cd longtail-trader
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000.

> **Dependency note:** `@solana/wallet-adapter-*@0.9.x` declares a peer
> dependency on `@solana/web3.js@^1.99.0`, and no wallet-adapter release
> supports web3.js v3 yet, so the project pins `@solana/web3.js` to
> `^1.99.0`. The app only uses `clusterApiUrl` from `@solana/web3.js`,
> which is unchanged between v1 and v3, so nothing is lost by staying
> on v1. A plain `npm install` (no flags) installs clean. Every
> command in this README was verified against the current code with
> Node v24.22.1 / npm v10.9.4.

### Production build

```bash
npm run build   # production build (verified: compiles clean)
npm run start   # serve the production build on http://localhost:3000
```

## Environment

Copy `.env.example` to `.env.local`. The API key is **optional**:

```bash
cp .env.example .env.local
# COINGECKO_API_KEY=   # leave empty for the keyless tier
```

| Mode | How it works |
| --- | --- |
| **Without a key** | The app uses the keyless GeckoTerminal mirror (`api.geckoterminal.com/api/v2`), which serves the same onchain endpoints at a lower rate limit. The server-side cache (see below) keeps usage inside it. |
| **With a key** | Set `COINGECKO_API_KEY` to a CoinGecko Pro/Analyst key (e.g. the free hackathon Analyst key) and the proxy switches to `pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header. |

**Never commit a real key.** `.env*` is gitignored (see `.gitignore`),
and the key is only ever read on the server (`lib/coingecko.ts`) — it
never reaches the client bundle or the repo. A repo scan confirms no
key is present in any committed file.

## How CoinGecko API is used

Every price, pool, chart, trade and risk figure in the app comes from
CoinGecko onchain endpoints — the app cannot function without them.
CoinGecko API data is the core of the product, not an add-on.

### Architecture: server-side proxy, never the browser

All calls go through Next.js Route Handlers under `/api/cg/*`, backed by
`lib/coingecko.ts`. The proxy:

- holds the API key server-side and sends it only from the server;
- enforces a short in-memory TTL cache per endpoint and de-duplicates
  in-flight requests, so a crowd of users cannot burn the upstream quota;
- serves a stale cached value instead of failing the page when the
  upstream hiccups;
- maps paths per provider: the CoinGecko Pro API prefixes onchain paths
  with `/onchain`, while the keyless GeckoTerminal mirror does not
  (its paths are `/networks/...`).

### Routes and the endpoints behind them

| App route | CoinGecko endpoint(s) called | Powers in the UI |
| --- | --- | --- |
| `GET /api/cg/pools?feed=fresh\|trending&page=` | `GET /onchain/networks/solana/new_pools` (fresh) · `GET /onchain/networks/solana/trending_pools` (trending) | Discovery feed (F1): fresh launches and trending Solana pools, 30 s cache |
| `GET /api/cg/search?q=` | `GET /onchain/search/pools?query=` (Pro) / `GET /search/pools?query=` (keyless mirror) | Search by token name, symbol, or mint address |
| `GET /api/cg/detail?pool=&mint=` | `GET /onchain/networks/solana/pools/{address}` · `GET /onchain/networks/solana/tokens/{address}/info` · `GET /onchain/networks/solana/tokens/{address}/top_holders` · `GET /onchain/networks/solana/pools/{address}/trades` (fetched in parallel) | Token detail header, risk panel, and trades tape (F2) |
| `GET /api/cg/ohlcv?pool=&timeframe=minute\|hour\|day` | `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}?aggregate=1&limit=120` | Price chart (F2), 60 s cache |
| `GET /api/cg/prices?mints=` | `GET /onchain/simple/networks/solana/token_price/{addresses}` (batched, max 20 mints per call) | Live price refresh for open paper positions (F3), 20 s cache |

Cache TTLs: feeds / search / pool / trades 30 s, OHLCV 60 s,
top holders 60 s, token info 5 min, batch prices 20 s.

### Keyless tier vs Pro/Analyst key

- `/top_holders` is a Pro/Analyst-only endpoint: on the keyless tier it
  answers 401, and the risk panel shows it as unavailable instead of
  failing the page.
- Everything else in the table above works on the keyless tier, so the
  app is fully usable — and demoable — without a key, at a slower
  effective rate. The hackathon Analyst key mainly raises the rate
  limit and unlocks the top-holder data.

### Attribution

Data is attributed on every screen that shows it: “Powered by
CoinGecko” (with a link to coingecko.com) in the footer of the
discovery and portfolio pages, and a data-source badge on the token
detail page showing whether the keyless demo tier or a CoinGecko Pro
key is in use.

## How Solana is used

1. **Solana onchain data (core):** every pool, token, price and trade
   shown is Solana mainnet data via the CoinGecko onchain endpoints
   (`network=solana`). This is the primary Solana usage.
2. **Wallet connect:** Phantom / Solflare via
   `@solana/wallet-adapter-react` (`components/SolanaWalletProviders.tsx`).
   Connecting a wallet creates that wallet's paper-trading profile
   (virtual 10 SOL bank, positions, journal), persisted in localStorage
   and keyed to the wallet address (`lib/paper-store.ts`). The adapter's
   connection endpoint is Solana mainnet-beta, used only for adapter
   plumbing.
3. **Signed message — Sign-In with Solana:** on first use, the wallet
   signs a free message to activate the paper account
   (`components/PaperTrading.tsx`, message defined in `lib/paper.ts`):
   > “Activate my Longtail Paper Trader paper account — no funds move”
   
   The signed message proves the connected wallet approved the
   activation (the wallet only returns a signature if it signed), and
   the signature is recorded in the paper ledger as the activation
   receipt. No transaction is sent, no fee is paid, no SOL moves, and
   nothing is verified onchain.

**What is explicitly not done:** no real swaps, no real SOL spent, no
programs deployed, no token launched.

## Scripts

All verified against the current code (Node v24.22.1 / npm v10.9.4):

| Command | What it does | Verified |
| --- | --- | --- |
| `npm install` | Install dependencies (see the peer-dependency note above) | ✅ installs clean |
| `npm run dev` | Dev server with Turbopack on http://localhost:3000 | ✅ homepage + `/api/cg/pools` return 200 with live data |
| `npm run build` | Production build | ✅ compiles clean |
| `npm run start` | Serve the production build | ✅ homepage + `/api/cg/pools` return 200 with live data |
| `npm run lint` | ESLint | ✅ no errors or warnings |

## Deploy

Vercel Hobby (free) is the target host. Set `COINGECKO_API_KEY` in the
project's environment variables in the Vercel dashboard — never commit
it. Without a key the deployed app still works on the keyless tier.

## Screenshots

> Screenshots and GIFs of the deployed app will be added here before
> submission (2–4 images: discovery feed, token detail + risk panel,
> paper-trading portfolio). None are included yet — this section is a
> placeholder, not a substitute.

## What this app is not

- Not a trading bot and not a signal service: it makes no calls about
  which tokens will go up, and it never shows a winrate without its
  sample size and confidence interval.
- Not financial advice, and not a way to trade with real money: every
  order is paper, every balance is virtual, and profit is only counted
  when a paper position is closed.
