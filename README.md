# FillCheck — Solana Slippage Autopsy

Charts show the market price. FillCheck shows what a wallet **actually paid**.

**Live demo:** https://fillcheck-self.vercel.app
**Demo video (2:33):** https://youtu.be/H0Hi-Df98Jc
**Repo:** https://github.com/testarossawhite/fillcheck

Paste a Solana wallet address (or click one of three public example wallets —
very active, larger-volume, quiet — analyzed live). FillCheck pulls the
wallet's DEX trades from the CoinGecko onchain API, re-prices every fill
against the pool's market price at the start of that minute, and hands you the
receipt. This is an execution-cost autopsy, not another price screener: no
price lists, no signals, and no letter grade (grading a wallet would need a
cross-wallet population benchmark we do not have, so any "B+" would be
invented — everything here is arithmetic on the wallet's own fills).

What the receipt contains:

- **A verdict in plain sentences** — net hidden cost, dollars per $1,000
  traded, volume-weighted bps, share of fills worse than benchmark (worse +
  better + exactly-at-benchmark always adds up to the fills analyzed), cost
  concentration ("5 fills account for 84% of the gross cost"), the single
  worst fill with a Solscan link, the most expensive DEX by net dollars (with
  its per-fill bps next to it), and entries vs exits.
- **The window, printed honestly.** The API returns a wallet's most recent
  trades, so a hyperactive wallet's 100 trades can span *ten seconds* while a
  quiet wallet's five span a week. Every receipt states the exact span in UTC
  and calls a short one a snapshot, not a track record.
- **Robust statistics** the mean cannot bully: median fill, 90th percentile,
  fills over 100 bps, best/worst, distinct pools/DEXes/tokens.
- **Two hand-rolled SVG charts** (zero dependencies): a slippage histogram on
  the *same fixed bps bins for every wallet*, outliers kept in labeled
  ±500 bps overflow bins rather than clipped; and a cumulative cost curve that
  steps once per fill in chronological order (gross vs net), with an elapsed-
  time axis when the whole window is seconds long.
- **Evidence you can take away**: cost by DEX and token (duplicate memecoin
  symbols disambiguated by mint), worst fills ranked, every analyzed fill in a
  sortable/filterable table, CSV and JSON export of the full analysis, and a
  copyable `?wallet=` share link. Every fill links to its transaction on
  Solscan — we verified a worst-fill signature against Solana mainnet RPC
  (slot, block time, and wallet all matched the receipt).
- **Honest states**: a real elapsed-time clock while dozens of pools are
  queried (no fake progress bar), a proper empty state for zero-trade wallets
  instead of NaNs, and skipped trades counted with reasons.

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
   One-minute candles for each pool the wallet traded in, sized to the
   wallet's actual trade window (a nine-second window does not need 1,000
   candles per pool) and paged backwards (max 5 pages/pool) until they cover
   it. Pools are fetched through a bounded work queue (12 in flight), not
   fixed batches, so one slow pool cannot stall the rest. The candle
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
  in the UI. Caps: 200 trades, 100 pools per analysis.
- **Limitations**: this does not separate AMM price impact, LP/aggregator
  fees, MEV, or intra-minute market movement — "cost" means "worse than that
  minute's open", bundling all of those. The same methodology panel is shown
  in the app itself.

- **Receipt definitions**: "most expensive DEX" = largest *net* dollar cost
  in the window; "worst fill" = largest single USD cost (none is shown when no
  fill was costly); concentration = top fills' share of gross cost; median and
  90th percentile are per-fill and unweighted, so one whale trade cannot hide
  fifty bad small ones. Histogram bins are fixed at
  −500/−250/−100/−50/−25/0/+25/+50/+100/+250/+500 bps with labeled overflow
  bins beyond ±500.

The pure math lives in `lib.mjs` and is covered by `test.mjs` (`npm test`,
20 tests): buy/sell sign conventions, bps/USD conversion, aggregation per
DEX/token/side, benchmark candle selection, median/percentile, histogram
binning including boundaries and overflow, cumulative series, receipt math
(per-$1,000, concentration, defined most-expensive DEX), empty and
all-favorable wallets (nulls, never NaN), and the guarantee that worse +
better + exactly-at-benchmark equals the fills analyzed.

## Screenshots

Captured against live CoinGecko data for the example wallet below.

![Hero and the receipt: plain-sentence verdict, net hidden cost, dollars per $1,000, basis points, robust stats](docs/screenshot-1-kpis.png)

![Slippage histogram on fixed bps bins with labeled overflow, and the cumulative gross vs net cost curve](docs/screenshot-2-breakdown.png)

![Cost by DEX and token, entries vs exits, and worst fills ranked, each linked to its Solscan transaction](docs/screenshot-3-worst-fills.png)

![Methodology and honest assumptions panel, with CoinGecko attribution](docs/screenshot-4-methodology.png)

## Example: a real public wallet

Wallet: `FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT`

Captured live on **11 Dec 2026 at 04:10 UTC** from the CoinGecko onchain API
(not demo data) — the run shown in the screenshots above: **100 DEX trades
returned, 100 fills analyzed, 0 skipped** (48 buys, 52 sells; 48 pools,
9 DEXes, 26 tokens), **$2,100.65 of volume**, **$12.37 of net hidden cost**
($5.89 per $1,000 traded; $98.12 gross on losing fills against $85.75 of
price improvement), **+58.9 bps** volume-weighted versus the 1-minute
candle-open benchmark. The typical fill was only **+1.2 bps** (median) —
the cost was concentrated, not spread out: **5 fills accounted for 84% of
the gross cost**, and the worst single fill, a TRUST sell on pump.fun at
**+5,737.1 bps**, cost **$39.94 on $69.61 of volume**. By net dollars,
pump.fun was the most expensive venue ($22.92 over 31 fills, +427.3 bps);
the major AMMs (Orca, Raydium, Meteora) came in near zero. 22 of the 100
fills sat in the histogram's labeled overflow bins beyond ±500 bps. These
are FillCheck calculations, not CoinGecko fields.

Expect the numbers to move if you run it again — a lot, and fast. This wallet
trades like a bot (its 100 most recent trades in this capture spanned exactly
**ten seconds**, 2026-12-11 04:09:12 → 04:09:22 UTC, so the receipt calls it
a snapshot, not a track record), the "recent trades" window rolls forward
almost immediately, and upstream data can be revised. For contrast, the
larger-volume example wallet (`DADDyLEuVJtPACD5LcVGY46BMUvTGVNAUoKHox7Je2Ev`)
run a minute later the same morning traded **$33,613.14 in 40 minutes** and
finished **$51.33 ahead** of benchmark (−15.3 bps), its costliest fill a
$6,018.71 buy just +20.2 bps off — same bins, same math, opposite execution.
The point is that every fill behind either total is listed with its
benchmark, its bps, and a Solscan link, so the arithmetic can be checked
trade by trade.

Try it directly with a shareable deep link — `/?wallet=<solana-address>`
pre-fills the input and runs the live analysis:

```
https://fillcheck-self.vercel.app/?wallet=FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT
```

## Deploying

The API key must stay server-side, so the app needs a host that runs Node —
pure static hosting (e.g. GitHub Pages) cannot work without exposing the key
in the browser. Every `/api/*` route lives in `api-core.mjs`, shared verbatim
by both entry points, so no host gets a lesser version of the analysis:

- **Vercel** (the live demo path): import this repo, framework preset
  "Other", no build command. `public/` is served statically and
  `api/[...path].js` runs the API as a Node function. Add
  `COINGECKO_API_KEY` under Project Settings → Environment Variables.
  A hyperactive wallet takes 18–24 seconds of live CoinGecko calls
  (45–63 upstream requests, 12 in flight), so `vercel.json` pins the
  function's `maxDuration` to 300 seconds — the Hobby ceiling on Fluid
  compute — instead of trusting a default.
- **Long-lived Node** (`npm start`): `server.mjs` serves the same frontend
  and API on `process.env.PORT`. `render.yaml` is a Render Blueprint
  (health check on `/api/health`, `COINGECKO_API_KEY` with `sync: false` so
  the dashboard prompts for it) and `Procfile` covers Procfile-based hosts.

Either way the key is only ever read from the server environment and is
never committed.

## Project layout

```
api-core.mjs      Every /api/* route: CoinGecko proxy, /api/analyze, cache, rate limit
server.mjs        Long-lived Node server: static files + api-core (local, Render, Procfile)
api/[...path].js  Vercel serverless entry point: the same api-core, public/ served statically
vercel.json       Function maxDuration 300s (live analysis takes 18-24s)
lib.mjs           Pure math (normalize, benchmark, bps/USD, receipt, robust stats, chart series)
sample.mjs        Deterministic, clearly-labeled illustrative demo data
test.mjs          node:test suite for lib.mjs + sample
public/           Vanilla HTML/CSS/JS frontend, hand-rolled SVG charts, zero deps
docs/             Screenshots captured against live CoinGecko data
render.yaml       Render Blueprint (free web service; API key via dashboard)
Procfile          Start command for Procfile-based hosts
.env.example      Configuration template (no real keys)
```

## License

MIT — see `LICENSE`.
