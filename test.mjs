import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeTrade, parseOhlcv, benchmarkFor, slippage, analyzeTrades, summarize, isSolanaAddress,
  median, percentile, histogramBps, cumulativeCost, HISTOGRAM_EDGES } from "./lib.mjs";
import { buildSampleAnalysis, SAMPLE_LABEL } from "./sample.mjs";

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test("buy above benchmark is a positive cost in bps and USD", () => {
  const s = slippage({ kind: "buy", executedPriceUsd: 1.01, benchmarkPriceUsd: 1.0, volumeUsd: 1000 });
  assert.ok(close(s.slippageBps, 100));
  assert.ok(close(s.costUsd, 10));
});

test("buy below benchmark is price improvement (negative)", () => {
  const s = slippage({ kind: "buy", executedPriceUsd: 0.995, benchmarkPriceUsd: 1.0, volumeUsd: 2000 });
  assert.ok(close(s.slippageBps, -50));
  assert.ok(close(s.costUsd, -10));
});

test("sell below benchmark is a positive cost", () => {
  const s = slippage({ kind: "sell", executedPriceUsd: 0.98, benchmarkPriceUsd: 1.0, volumeUsd: 500 });
  assert.ok(close(s.slippageBps, 200));
  assert.ok(close(s.costUsd, 10));
});

test("sell above benchmark is price improvement (negative)", () => {
  const s = slippage({ kind: "sell", executedPriceUsd: 1.02, benchmarkPriceUsd: 1.0, volumeUsd: 500 });
  assert.ok(close(s.slippageBps, -200));
  assert.ok(close(s.costUsd, -10));
});

test("zero/missing prices are rejected, never fabricated", () => {
  assert.equal(slippage({ kind: "buy", executedPriceUsd: 0, benchmarkPriceUsd: 1, volumeUsd: 10 }), null);
  assert.equal(slippage({ kind: "buy", executedPriceUsd: 1, benchmarkPriceUsd: 0, volumeUsd: 10 }), null);
  assert.equal(slippage({ kind: "buy", executedPriceUsd: null, benchmarkPriceUsd: 1, volumeUsd: 10 }), null);
  assert.equal(slippage({ kind: "hold", executedPriceUsd: 1, benchmarkPriceUsd: 1, volumeUsd: 10 }), null);
  const noVol = slippage({ kind: "buy", executedPriceUsd: 1.01, benchmarkPriceUsd: 1, volumeUsd: null });
  assert.ok(close(noVol.slippageBps, 100));
  assert.equal(noVol.costUsd, null);
});

test("normalizeTrade picks asset side by kind (documented CoinGecko shape)", () => {
  const buy = normalizeTrade({ id: "x", attributes: {
    pool_address: "POOL", pool_dex: "raydium", block_timestamp: "2026-12-08T10:00:17Z",
    tx_hash: "TX", kind: "buy", from_token_address: "WSOL", to_token_address: "MEME",
    from_token_amount: "1", to_token_amount: "100",
    price_from_in_usd: "150", price_to_in_usd: "1.5", volume_in_usd: "150",
  }});
  assert.equal(buy.assetAddress, "MEME");
  assert.equal(buy.executedPriceUsd, 1.5);

  const sell = normalizeTrade({ attributes: {
    pool_address: "POOL", pool_dex: "orca", block_timestamp: "2026-12-08T10:01:00Z",
    tx_hash: "TX2", kind: "sell", from_token_address: "MEME", to_token_address: "WSOL",
    from_token_amount: "100", to_token_amount: "0.9",
    price_from_in_usd: "1.35", price_to_in_usd: "150", volume_in_usd: "135",
  }});
  assert.equal(sell.assetAddress, "MEME");
  assert.equal(sell.executedPriceUsd, 1.35);
  assert.equal(normalizeTrade({ attributes: { kind: "transfer" } }), null);
  assert.equal(normalizeTrade(null), null);
});

test("parseOhlcv + benchmarkFor use the containing minute's open", () => {
  const t0 = Date.UTC(2026, 11, 8, 10, 0, 0) / 1000;
  const parsed = parseOhlcv({
    data: { attributes: { ohlcv_list: [
      [t0 + 60, 2, 2.1, 1.9, 2.05, 100],
      [t0, 1, 1.1, 0.9, 1.05, 100],
      ["bad", 1, 1, 1, 1, 1],
    ]}},
    meta: { base: { address: "MEME", symbol: "MEME" }, quote: { address: "WSOL" } },
  });
  assert.equal(parsed.baseAddress, "MEME");
  assert.equal(parsed.candles.length, 2);
  assert.equal(parsed.candles[0].timestampSec, t0); // sorted ascending
  const bench = benchmarkFor(parsed.candles, (t0 + 75) * 1000);
  assert.equal(bench.priceUsd, 2);
  assert.equal(bench.field, "open");
  assert.equal(benchmarkFor(parsed.candles, (t0 + 3600) * 1000), null); // no distant-candle guessing
});

test("analyzeTrades aggregates and counts skips with reasons", () => {
  const t0 = Date.UTC(2026, 11, 8, 10, 0, 0);
  const pool = parseOhlcv({
    data: { attributes: { ohlcv_list: [[t0 / 1000, 1, 1, 1, 1, 10]] } },
    meta: { base: { address: "MEME", symbol: "MEME" }, quote: { address: "WSOL" } },
  });
  const mk = (over) => normalizeTrade({ attributes: {
    pool_address: "POOL", pool_dex: "raydium", block_timestamp: new Date(t0 + 5000).toISOString(),
    tx_hash: "TX", kind: "buy", from_token_address: "WSOL", to_token_address: "MEME",
    price_from_in_usd: "150", price_to_in_usd: "1.01", volume_in_usd: "1000", ...over,
  }});
  const trades = [
    mk({}),                                                            // +100 bps, $10 cost
    mk({ kind: "sell", from_token_address: "MEME", to_token_address: "WSOL",
         price_from_in_usd: "0.99", price_to_in_usd: "150", volume_in_usd: "1000" }), // +100 bps, $10
    mk({ price_to_in_usd: null }),                                     // missing price -> skip
    mk({ to_token_address: "OTHER", price_to_in_usd: "2" }),           // not pool base -> skip
    mk({ is_anomalous: true }),                                        // anomalous -> skip
    null,                                                              // unusable -> skip
  ];
  const { fills, skipped, summary } = analyzeTrades(trades, new Map([["POOL", pool]]));
  assert.equal(fills.length, 2);
  assert.equal(skipped.total, 4);
  assert.equal(skipped.reasons.missing_executed_price, 1);
  assert.equal(skipped.reasons.asset_is_not_pool_base_token, 1);
  assert.ok(close(summary.netCostUsd, 20));
  assert.ok(close(summary.avgSlippageBps, 100));
  assert.equal(summary.byDex[0].key, "raydium");
  assert.equal(summary.byToken[0].symbol, "MEME");
  assert.equal(summary.worstFills.length, 2);
});

test("summarize separates gross cost from improvement", () => {
  const s = summarize([
    { kind: "buy", dex: "a", assetAddress: "T1", volumeUsd: 100, slippageBps: 100, costUsd: 1 },
    { kind: "sell", dex: "a", assetAddress: "T1", volumeUsd: 100, slippageBps: -50, costUsd: -0.5 },
  ]);
  assert.ok(close(s.netCostUsd, 0.5));
  assert.ok(close(s.grossCostUsd, 1));
  assert.ok(close(s.improvementUsd, 0.5));
  assert.equal(s.worseThanBenchmark, 1);
  assert.equal(s.betterThanBenchmark, 1);
});

test("sample data is deterministic and labeled illustrative", () => {
  const a = buildSampleAnalysis();
  const b = buildSampleAnalysis();
  assert.equal(a.label, SAMPLE_LABEL);
  assert.match(a.label, /not real trades/);
  assert.equal(a.summary.netCostUsd, b.summary.netCostUsd);
  assert.equal(a.fills.length, 27);
  assert.ok(a.fills.every((f) => f.txHash.startsWith("DEMO")));
});

test("isSolanaAddress sanity check", () => {
  assert.ok(isSolanaAddress("So11111111111111111111111111111111111111112"));
  assert.ok(!isSolanaAddress("0x1234"));
  assert.ok(!isSolanaAddress("not an address!"));
  assert.ok(!isSolanaAddress(""));
});

// ---------- robust stats / receipt / charts data ----------

const fill = (over = {}) => ({
  kind: "buy", dex: "raydium", assetAddress: "T1", poolAddress: "P1",
  volumeUsd: 1000, slippageBps: 0, costUsd: 0, timestampMs: 0, ...over,
});

test("median and nearest-rank percentile, including empty input", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([NaN, Infinity]), null);
  assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 90), 90);
  assert.equal(percentile([5], 90), 5);
  assert.equal(percentile([], 90), null);
});

test("histogram uses fixed bins, [lo,hi) boundaries, labeled overflow", () => {
  const h = histogramBps([
    fill({ slippageBps: -900 }),   // underflow
    fill({ slippageBps: -500 }),   // boundary: belongs to [-500,-250)
    fill({ slippageBps: -1 }),
    fill({ slippageBps: 0 }),      // boundary: belongs to [0,25), not negative side
    fill({ slippageBps: 24.999 }),
    fill({ slippageBps: 25 }),
    fill({ slippageBps: 499.9 }),
    fill({ slippageBps: 500 }),    // overflow
    fill({ slippageBps: 4200 }),   // overflow, never dropped
    fill({ slippageBps: NaN }),    // not counted
  ]);
  assert.equal(h.counted, 9);
  assert.equal(h.bins.length, HISTOGRAM_EDGES.length + 1);
  assert.equal(h.bins[0].count, 1);
  assert.equal(h.bins[0].overflow, true);
  assert.match(h.bins[0].label, /< -500/);
  assert.equal(h.bins[1].count, 1);                    // -500
  assert.equal(h.bins.find((b) => b.lo === -25).count, 1);
  assert.equal(h.bins.find((b) => b.lo === 0).count, 2);
  assert.equal(h.bins.find((b) => b.lo === 25).count, 1);
  assert.equal(h.bins.at(-1).count, 2);
  assert.match(h.bins.at(-1).label, />= \+500/);
  assert.equal(h.bins.reduce((s, b) => s + b.count, 0), 9);
});

test("cumulative cost is chronological, gross never decreases, exclusions counted", () => {
  const c = cumulativeCost([
    fill({ timestampMs: 3000, costUsd: -2, volumeUsd: 100 }),
    fill({ timestampMs: 1000, costUsd: 5, volumeUsd: 100 }),
    fill({ timestampMs: 2000, costUsd: 3, volumeUsd: 200 }),
    fill({ timestampMs: 4000, costUsd: null }),          // excluded, not zero-plotted
  ]);
  assert.equal(c.excluded, 1);
  assert.deepEqual(c.points.map((p) => p.timestampMs), [1000, 2000, 3000]);
  assert.deepEqual(c.points.map((p) => p.cumulativeNetCostUsd), [5, 8, 6]);
  assert.deepEqual(c.points.map((p) => p.cumulativeGrossCostUsd), [5, 8, 8]);
  assert.equal(c.points.at(-1).cumulativeVolumeUsd, 400);
});

test("receipt math: per-$1000, shares, concentration, defined most-expensive DEX", () => {
  const s = summarize([
    fill({ dex: "pump_fun", assetAddress: "A", poolAddress: "P1", volumeUsd: 1000, slippageBps: 300, costUsd: 30, timestampMs: 1000, txHash: "TXWORST" }),
    fill({ dex: "pump_fun", assetAddress: "A", poolAddress: "P1", volumeUsd: 1000, slippageBps: 100, costUsd: 10, timestampMs: 2000 }),
    fill({ dex: "orca", assetAddress: "B", poolAddress: "P2", kind: "sell", volumeUsd: 2000, slippageBps: -50, costUsd: -10, timestampMs: 61_000 }),
    fill({ dex: "orca", assetAddress: "B", poolAddress: "P2", volumeUsd: 1000, slippageBps: 20, costUsd: 2, timestampMs: 62_000 }),
  ]);
  assert.ok(close(s.netCostUsd, 32));
  assert.ok(close(s.costPer1000UsdVolume, 6.4));        // 32 / 5000 * 1000
  assert.ok(close(s.grossPer1000UsdVolume, 8.4));
  assert.ok(close(s.worseShare, 0.75));
  assert.equal(s.over100Bps.count, 1);                   // strictly > 100, the 100.0 fill excluded
  assert.ok(close(s.medianBps, 60));                     // (-50,20,100,300) -> 60
  assert.ok(close(s.concentration.top1ShareOfGross, 30 / 42));
  assert.ok(close(s.concentration.top5ShareOfGross, 1));
  assert.equal(s.concentration.top5Count, 3);
  assert.equal(s.receipt.worstFill.txHash, "TXWORST");
  assert.equal(s.receipt.mostExpensiveDex.key, "pump_fun"); // largest NET dollars, defined in UI
  assert.equal(s.receipt.cheapestDex.key, "orca");       // net -8: improvement beat its costs
});

test("window and distinct counts describe the analyzed fills honestly", () => {
  const s = summarize([
    fill({ timestampMs: 10_000, poolAddress: "P1", dex: "a", assetAddress: "T1" }),
    fill({ timestampMs: 19_000, poolAddress: "P2", dex: "b", assetAddress: "T1" }),
    fill({ timestampMs: 15_000, poolAddress: "P2", dex: "b", assetAddress: "T2" }),
  ]);
  assert.deepEqual(s.window, { startMs: 10_000, endMs: 19_000, durationMs: 9_000 });
  assert.deepEqual(s.counts, { pools: 2, dexes: 2, tokens: 2 });
});

test("empty summary has nulls and empty series, never NaN", () => {
  const s = summarize([]);
  assert.equal(s.tradesAnalyzed, 0);
  assert.equal(s.medianBps, null);
  assert.equal(s.p90Bps, null);
  assert.equal(s.worseShare, null);
  assert.equal(s.costPer1000UsdVolume, null);
  assert.equal(s.window, null);
  assert.equal(s.receipt.worstFill, null);
  assert.equal(s.receipt.mostExpensiveDex, null);
  assert.equal(s.concentration.top5ShareOfGross, null);
  assert.equal(s.histogram.counted, 0);
  assert.deepEqual(s.cumulative.points, []);
  assert.ok(!JSON.stringify(s).includes("NaN"));
});

test("all-favorable wallet: no invented worst fill or expensive DEX", () => {
  const s = summarize([
    fill({ slippageBps: -40, costUsd: -4, timestampMs: 1 }),
    fill({ slippageBps: -10, costUsd: -1, timestampMs: 2 }),
  ]);
  assert.equal(s.receipt.worstFill, null);
  assert.equal(s.receipt.mostExpensiveDex, null);
  assert.ok(s.costPer1000UsdVolume < 0);
  assert.equal(s.concentration.costlyFills, 0);
});

test("bySide splits buy/sell cost and median", () => {
  const s = summarize([
    fill({ kind: "buy", slippageBps: 100, costUsd: 10, volumeUsd: 1000, timestampMs: 1 }),
    fill({ kind: "sell", slippageBps: 200, costUsd: 20, volumeUsd: 1000, timestampMs: 2 }),
    fill({ kind: "sell", slippageBps: 0, costUsd: 0, volumeUsd: 1000, timestampMs: 3 }),
  ]);
  const [buy, sell] = s.bySide;
  assert.equal(buy.trades, 1); assert.ok(close(buy.netCostUsd, 10));
  assert.equal(sell.trades, 2); assert.ok(close(sell.netCostUsd, 20));
  assert.ok(close(sell.medianBps, 100));
  assert.ok(close(sell.avgSlippageBps, 100));
});

test("worse + better + exactly-at-benchmark always adds up to fills analyzed", () => {
  const s = summarize([
    fill({ slippageBps: 50, costUsd: 5, timestampMs: 1 }),
    fill({ slippageBps: -50, costUsd: -5, timestampMs: 2 }),
    fill({ slippageBps: 0, costUsd: 0, timestampMs: 3 }),
    fill({ slippageBps: 0, costUsd: 0, timestampMs: 4 }),
  ]);
  assert.equal(s.atBenchmark, 2);
  assert.equal(s.worseThanBenchmark + s.betterThanBenchmark + s.atBenchmark, s.tradesAnalyzed);
});
