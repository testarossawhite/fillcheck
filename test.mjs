import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeTrade, parseOhlcv, benchmarkFor, slippage, analyzeTrades, summarize, isSolanaAddress } from "./lib.mjs";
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
