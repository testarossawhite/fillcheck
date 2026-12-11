// Deterministic ILLUSTRATIVE demo data. These are invented numbers for
// showing the UI/math pipeline only — NOT real trades, NOT a real wallet,
// NOT results. The UI and API label this loudly wherever it appears.
// Tx hashes are obviously fake ("DEMO…") and are never linked to Solscan.
import { normalizeTrade, parseOhlcv, analyzeTrades } from "./lib.mjs";

export const SAMPLE_LABEL = "Illustrative demo data — not real trades";

const POOLS = [
  { pool: "DEMOPool1111111111111111111111111111111111", dex: "demo_dex_a", base: "DEMOtokenA11111111111111111111111111111111", symbol: "DEMO-A", start: 0.5 },
  { pool: "DEMOPool2222222222222222222222222222222222", dex: "demo_dex_b", base: "DEMOtokenB22222222222222222222222222222222", symbol: "DEMO-B", start: 12 },
  { pool: "DEMOPool3333333333333333333333333333333333", dex: "demo_dex_a", base: "DEMOtokenC33333333333333333333333333333333", symbol: "DEMO-C", start: 0.02 },
];
const QUOTE = "So11111111111111111111111111111111111111112"; // wrapped SOL (public mint)
const T0 = Date.UTC(2026, 11, 8, 10, 0, 0); // fixed: 2026-12-08T10:00Z

// Small deterministic PRNG (mulberry32) so the demo is identical every run.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildSampleAnalysis() {
  const rand = rng(20261209);
  const pools = new Map();
  const rawTrades = [];

  for (const [pi, p] of POOLS.entries()) {
    // 240 one-minute candles, gentle random walk.
    let price = p.start;
    const ohlcvList = [];
    const opens = [];
    for (let m = 0; m < 240; m++) {
      const open = price;
      price = Math.max(price * (1 + (rand() - 0.495) * 0.01), p.start * 0.2);
      opens.push(open);
      ohlcvList.push([T0 / 1000 + m * 60, open, Math.max(open, price), Math.min(open, price), price, 1000 + rand() * 9000]);
    }
    pools.set(p.pool, parseOhlcv({
      data: { attributes: { ohlcv_list: ohlcvList } },
      meta: { base: { address: p.base, symbol: p.symbol }, quote: { address: QUOTE } },
    }));

    // 9 demo fills per pool at fixed minute offsets, executed price offset
    // from that minute's open by a deterministic slippage draw.
    for (let i = 0; i < 9; i++) {
      const minute = 10 + i * 25 + pi * 3;
      const kind = i % 3 === 2 ? "sell" : "buy";
      const slipBps = (rand() - 0.3) * 220; // mostly costly, sometimes favorable
      const bench = opens[minute];
      const exec = kind === "buy" ? bench * (1 + slipBps / 10_000) : bench * (1 - slipBps / 10_000);
      const volumeUsd = Math.round((80 + rand() * 2400) * 100) / 100;
      const amount = volumeUsd / exec;
      rawTrades.push({
        id: `demo-${pi}-${i}`,
        type: "trade",
        attributes: {
          pool_address: p.pool,
          pool_dex: p.dex,
          block_timestamp: new Date(T0 + minute * 60_000 + 17_000).toISOString(),
          tx_hash: `DEMOtx${pi}${i}NotARealTransaction`,
          kind,
          from_token_address: kind === "buy" ? QUOTE : p.base,
          to_token_address: kind === "buy" ? p.base : QUOTE,
          from_token_amount: String(kind === "buy" ? volumeUsd / 150 : amount),
          to_token_amount: String(kind === "buy" ? amount : volumeUsd / 150),
          price_from_in_usd: String(kind === "buy" ? 150 : exec),
          price_to_in_usd: String(kind === "buy" ? exec : 150),
          volume_in_usd: String(volumeUsd),
          is_anomalous: false,
        },
      });
    }
  }

  const trades = rawTrades.map(normalizeTrade);
  const { fills, skipped, summary } = analyzeTrades(trades, pools);
  return {
    mode: "demo",
    label: SAMPLE_LABEL,
    wallet: "DEMO wallet (illustrative)",
    generatedAt: new Date(T0).toISOString(),
    tradesReturned: rawTrades.length,
    fills, skipped, summary,
  };
}
