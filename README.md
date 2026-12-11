# FillCheck — Solana Slippage Autopsy

Paste a Solana wallet address. FillCheck pulls the wallet's DEX trades from the
CoinGecko onchain API, compares each fill's executed price against the pool's
market price at that minute, and totals the **hidden slippage cost** — in basis
points and USD, broken down per DEX and per token, with the worst fills ranked
and every fill linked to its transaction on Solscan.

Built during the **CoinGecko × Superteam Long Tail hackathon** (build window
from 1 Dec 2026), Trading & Financial Markets track. All code in this repo was
written for the hackathon; it is an original build, not a reskin of any Builder
Kit recipe.

> Data by [CoinGecko](https://www.coingecko.com). Slippage figures are
> FillCheck's own calculations from CoinGecko data, not CoinGecko fields.

## Setup

Requirements: Node.js ≥ 20 (developed on Node 24). Zero npm dependencies.

```bash
git clone https://github.com/testarossawhite/fillcheck.git
cd fillcheck
cp .env.example .env   # then put your CoinGecko API key in .env
npm start              # http://localhost:3000
npm test               # unit tests for the slippage math
```

Environment variables (see `.env.example`):

| Variable | Required | Purpose |
| --- | --- | --- |
| `COINGECKO_API_KEY` | For live mode | CoinGecko Pro/Analyst key. Read server-side only; never sent to the browser. |
| `PORT` | No (default 3000) | HTTP port. |

Without a key the server still runs in **demo-only mode**: the UI loads and the
"Load demo" button shows deterministic illustrative data that is labeled
"Illustrative demo data — not real trades" everywhere it appears. Live wallet
analysis returns a clear 503 explaining the missing key instead of failing
silently.

## How CoinGecko API is used

Base URL `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`,
injected by the server-side proxy (`server.mjs`) from the `COINGECKO_API_KEY`
environment variable. The key never appears in frontend code or this repo.

Endpoints used:

1. **Wallet trades** — `GET /onchain/networks/solana/wallets/{address}/trades`
   (Analyst plan and above). Source of each fill: pool, DEX, timestamp, tx
   hash, buy/sell kind, token addresses/amounts, executed USD prices, and
   volume in USD.
2. **Pool OHLCV** — `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd&before_timestamp=…`
   One-minute candles for each pool the wallet traded in, paged backwards
   (max 5 pages/pool) until they cover the wallet's trade window. The candle
   `open` is the benchmark market price; `meta.base` identifies which token
   the USD candle prices.

Server behavior: responses cached in memory for 60 s, per-IP rate limiting
(30 req/min), bounded upstream concurrency, strict allowlist on the raw
`/api/cg/*` proxy (only the two Solana endpoint families above), graceful
errors when no key is configured. CoinGecko attribution ("Data by CoinGecko",
linking to coingecko.com) is shown in the footer wherever data is displayed.

## How Solana is used

- **Onchain wallet data**: the product analyzes real Solana DEX activity —
  trades, pools, and DEXes on Solana mainnet via the endpoints above.
- **Wallet connect**: optional Phantom connect (`window.solana`) reads only the
  public address to prefill the input. No signing, no transactions, no custody.
  Pasting any public address works without connecting anything.
- **Transaction traceability**: every analyzed fill links to its transaction on
  [Solscan](https://solscan.io) so any number can be verified on-chain.

## Methodology

- **Executed price**: for a buy, the acquired (to-)token's USD price; for a
  sell, the disposed (from-)token's USD price — as reported by CoinGecko.
- **Benchmark**: the open of the pool's 1-minute USD candle containing the
  trade (market price at the start of that minute, before fills inside the
  minute move it). An approximation of arrival price, not a shown quote.
- **Sign convention**: positive bps = fill worse than benchmark (a cost).
  Buy: `(executed − benchmark) / benchmark × 10,000`.
  Sell: `(benchmark − executed) / benchmark × 10,000`.
  Negative = price improvement.
- **USD hidden cost** = `bps / 10,000 × volume_in_usd` (volume is valued at
  executed prices, so this is a close approximation).
- **Skipped, never invented**: trades with missing/zero prices, no candle for
  their minute, an anomalous flag, or whose asset is not the pool's base token
  (USD candles price the base token only) are excluded and counted with reasons
  in the UI. Caps: 200 trades, 25 pools per analysis.
- **Limitations**: this does not separate AMM price impact, LP/aggregator
  fees, MEV, or intra-minute market movement — "cost" means "worse than that
  minute's open", bundling all of those. The same methodology panel is shown
  in the app itself.

The pure math lives in `lib.mjs` and is covered by `test.mjs` (`npm test`):
buy/sell sign conventions, bps/USD conversion, aggregation per DEX/token,
benchmark candle selection, and edge cases (zero/missing prices skipped).

## Screenshots

Captured against live CoinGecko data for the example wallet below.

![FillCheck headline KPIs: hidden cost, basis points, volume, fills analyzed](docs/screenshot-1-kpis.png)

![Hidden cost broken down per DEX and per token](docs/screenshot-2-breakdown.png)

![Worst fills ranked, each linked to its Solscan transaction](docs/screenshot-3-worst-fills.png)

![Methodology and honest assumptions panel](docs/screenshot-4-methodology.png)

## Example: a real public wallet

Wallet: `FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT`

Captured live on **11 Dec 2026** from the CoinGecko onchain API (not demo
data) — the run shown in the screenshots above: **100 DEX trades returned,
100 fills analyzed, 0 skipped** (71 buys, 29 sells), **$2,619.44 of volume**,
**$24.01 of net hidden cost** ($68.74 gross on losing fills, partly offset by
price improvement), **+91.6 bps** volume-weighted versus the 1-minute
candle-open benchmark. Pump.fun fills accounted for most of the cost; the
major AMMs (Orca, Raydium, Meteora) came in near zero. These are FillCheck
calculations, not CoinGecko fields.

Expect the numbers to move if you run it again — a lot, and fast. This wallet
trades like a bot (its 100 most recent trades spanned about nine seconds in
the capture above), so the "recent trades" window rolls forward almost
immediately, and upstream data can be revised. The
point is that every fill behind the total is listed with its benchmark, its
bps, and a Solscan link, so the arithmetic can be checked trade by trade.

Try it directly with a shareable deep link — `/?wallet=<solana-address>`
pre-fills the input and runs the live analysis:

```
http://localhost:3000/?wallet=FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT
```

## Deploying

The app is a single zero-dependency Node server that must hold the API key
server-side, so it needs a host that runs Node — static hosting (e.g. GitHub
Pages) cannot work without exposing the key in the browser.

`render.yaml` in this repo is a Render Blueprint: free web service,
`npm start`, health check on `/api/health`, and `COINGECKO_API_KEY` declared
with `sync: false` so Render prompts for the value in its dashboard and the
key is never committed. `Procfile` covers Procfile-based hosts the same way;
set `COINGECKO_API_KEY` in the host's environment settings either way. The
server binds `process.env.PORT` when the host provides one.

## Project layout

```
server.mjs        Zero-dependency Node server: static files + CoinGecko proxy + /api/analyze
lib.mjs           Pure slippage math (normalize, benchmark, bps/USD, aggregation)
sample.mjs        Deterministic, clearly-labeled illustrative demo data
test.mjs          node:test suite for lib.mjs + sample
public/           Vanilla HTML/CSS/JS frontend (dark trading-terminal UI)
docs/             Screenshots captured against live CoinGecko data
render.yaml       Render Blueprint (free web service; API key via dashboard)
Procfile          Start command for Procfile-based hosts
.env.example      Configuration template (no real keys)
```

## License

MIT — see `LICENSE`.
