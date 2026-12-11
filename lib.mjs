// FillCheck — pure slippage math. No I/O, no network, fully unit-testable.
//
// Sign convention (documented in README + UI methodology panel):
//   slippageBps > 0  => the fill was WORSE than the benchmark (a cost)
//   slippageBps < 0  => the fill was BETTER than the benchmark (price improvement)
//   buy : bps = (executed - benchmark) / benchmark * 10_000   (paid above market)
//   sell: bps = (benchmark - executed) / benchmark * 10_000   (received below market)
// USD cost = bps / 10_000 * volumeUsd  (signed the same way; approximation,
// because volume_in_usd is itself valued at executed prices).

export const BPS = 10_000;

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalize one CoinGecko wallet-trade record into FillCheck's shape.
 * Documented attributes (docs.coingecko.com/reference/wallet-trades):
 *   pool_address, pool_dex, block_timestamp, tx_hash, kind ("buy"|"sell"),
 *   from_token_address, to_token_address, from_token_amount, to_token_amount,
 *   price_from_in_usd, price_to_in_usd, volume_in_usd, is_anomalous
 * For a buy, the acquired asset is the to-token; for a sell, the disposed
 * asset is the from-token. The executed USD price is that asset's price field.
 * Returns null when the record is unusable (never fabricates values).
 */
export function normalizeTrade(raw) {
  const a = raw?.attributes ?? raw;
  if (!a || typeof a !== "object") return null;
  const kind = String(a.kind ?? "").toLowerCase();
  if (kind !== "buy" && kind !== "sell") return null;

  const assetAddress = kind === "buy" ? a.to_token_address : a.from_token_address;
  const counterAddress = kind === "buy" ? a.from_token_address : a.to_token_address;
  const executedPriceUsd = num(kind === "buy" ? a.price_to_in_usd : a.price_from_in_usd);
  const volumeUsd = num(a.volume_in_usd);
  const tsMs = a.block_timestamp ? Date.parse(a.block_timestamp) : NaN;

  if (!assetAddress || !a.pool_address) return null;
  if (!Number.isFinite(tsMs)) return null;

  return {
    id: raw?.id ?? a.tx_hash ?? null,
    kind,
    poolAddress: a.pool_address,
    dex: a.pool_dex ?? "unknown",
    timestampMs: tsMs,
    timestamp: new Date(tsMs).toISOString(),
    txHash: a.tx_hash ?? null,
    assetAddress,
    counterAddress: counterAddress ?? null,
    assetAmount: num(kind === "buy" ? a.to_token_amount : a.from_token_amount),
    executedPriceUsd, // may be null -> skipped later, not invented
    volumeUsd,
    isAnomalous: a.is_anomalous === true,
  };
}

/**
 * Parse a CoinGecko pool OHLCV payload.
 * Documented shape: { data: { attributes: { ohlcv_list:
 *   [[timestampSec, open, high, low, close, volume], ...] } },
 *   meta: { base: { address, symbol, name }, quote: {...} } }
 * With currency=usd the candle prices are the BASE token's USD price.
 * Returns { baseAddress, baseSymbol, quoteAddress, candles: [...] } with
 * candles sorted ascending by timestamp; malformed rows are dropped.
 */
export function parseOhlcv(payload) {
  const list = payload?.data?.attributes?.ohlcv_list;
  const meta = payload?.meta ?? {};
  const candles = [];
  if (Array.isArray(list)) {
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const [ts, open, high, low, close, volume] = row.map(num);
      if (ts === null || open === null || close === null) continue;
      candles.push({ timestampSec: ts, open, high, low, close, volume });
    }
  }
  candles.sort((x, y) => x.timestampSec - y.timestampSec);
  return {
    baseAddress: meta?.base?.address ?? null,
    baseSymbol: meta?.base?.symbol ?? null,
    baseName: meta?.base?.name ?? null,
    quoteAddress: meta?.quote?.address ?? null,
    candles,
  };
}

/**
 * Benchmark for a trade: the OPEN of the 1-minute candle containing the
 * trade timestamp (price at the start of that minute, before fills inside
 * the minute move it). Falls back to that candle's close only if open is
 * missing/non-positive. Returns null when no candle covers the minute —
 * the trade is then skipped, never estimated from a distant candle.
 */
export function benchmarkFor(candles, timestampMs) {
  if (!Array.isArray(candles) || candles.length === 0) return null;
  const minuteStartSec = Math.floor(timestampMs / 60_000) * 60;
  // Binary search for the candle starting at minuteStartSec.
  let lo = 0, hi = candles.length - 1, found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = candles[mid].timestampSec;
    if (t === minuteStartSec) { found = candles[mid]; break; }
    if (t < minuteStartSec) lo = mid + 1; else hi = mid - 1;
  }
  if (!found) return null;
  const price = found.open > 0 ? found.open : found.close > 0 ? found.close : null;
  if (price === null) return null;
  return { priceUsd: price, candleTimestampSec: found.timestampSec, field: found.open > 0 ? "open" : "close" };
}

/** Slippage for one fill. Returns null on zero/missing prices. */
export function slippage({ kind, executedPriceUsd, benchmarkPriceUsd, volumeUsd }) {
  const exec = num(executedPriceUsd);
  const bench = num(benchmarkPriceUsd);
  if (exec === null || bench === null || exec <= 0 || bench <= 0) return null;
  if (kind !== "buy" && kind !== "sell") return null;
  const diff = kind === "buy" ? exec - bench : bench - exec;
  const slippageBps = (diff / bench) * BPS;
  const vol = num(volumeUsd);
  const costUsd = vol !== null && vol >= 0 ? (slippageBps / BPS) * vol : null;
  return { slippageBps, costUsd };
}

/**
 * Analyze normalized trades against per-pool parsed OHLCV.
 * pools: Map<poolAddress, parseOhlcv(...) result>
 * Trades whose asset is not the pool's base token are skipped (the USD
 * candle prices the base token only) and counted with a reason.
 */
export function analyzeTrades(trades, pools, queriedPools = null) {
  const fills = [];
  const skipped = { total: 0, reasons: {} };
  const skip = (reason) => {
    skipped.total += 1;
    skipped.reasons[reason] = (skipped.reasons[reason] ?? 0) + 1;
  };

  for (const t of trades) {
    if (!t) { skip("unusable_trade_record"); continue; }
    if (t.isAnomalous) { skip("flagged_anomalous_by_coingecko"); continue; }
    if (t.executedPriceUsd === null || t.executedPriceUsd <= 0) { skip("missing_executed_price"); continue; }
    const pool = pools.get(t.poolAddress);
    if (!pool && queriedPools && !queriedPools.has(t.poolAddress)) { skip("pool_beyond_analysis_cap"); continue; }
    if (!pool || pool.candles.length === 0) { skip("no_pool_ohlcv"); continue; }
    if (pool.baseAddress && pool.baseAddress !== t.assetAddress) { skip("asset_is_not_pool_base_token"); continue; }
    const bench = benchmarkFor(pool.candles, t.timestampMs);
    if (!bench) { skip("no_candle_for_trade_minute"); continue; }
    const s = slippage({ kind: t.kind, executedPriceUsd: t.executedPriceUsd, benchmarkPriceUsd: bench.priceUsd, volumeUsd: t.volumeUsd });
    if (!s) { skip("missing_price"); continue; }
    fills.push({
      ...t,
      assetSymbol: pool.baseSymbol ?? null,
      benchmarkPriceUsd: bench.priceUsd,
      benchmarkCandleSec: bench.candleTimestampSec,
      slippageBps: s.slippageBps,
      costUsd: s.costUsd,
    });
  }

  fills.sort((a, b) => b.timestampMs - a.timestampMs);
  return { fills, skipped, summary: summarize(fills) };
}

function bucket(map, key, fill) {
  let b = map.get(key);
  if (!b) {
    b = { key, trades: 0, volumeUsd: 0, netCostUsd: 0, grossCostUsd: 0, bpsVolumeWeightedSum: 0 };
    map.set(key, b);
  }
  b.trades += 1;
  const vol = fill.volumeUsd ?? 0;
  b.volumeUsd += vol;
  b.bpsVolumeWeightedSum += fill.slippageBps * vol;
  if (fill.costUsd !== null) {
    b.netCostUsd += fill.costUsd;
    if (fill.costUsd > 0) b.grossCostUsd += fill.costUsd;
  }
  return b;
}

function finalizeBuckets(map) {
  return [...map.values()]
    .map((b) => ({
      ...b,
      avgSlippageBps: b.volumeUsd > 0 ? b.bpsVolumeWeightedSum / b.volumeUsd : null,
    }))
    .map(({ bpsVolumeWeightedSum, ...rest }) => rest)
    .sort((a, b) => b.netCostUsd - a.netCostUsd);
}

// ---------- robust statistics (all derived from the fills themselves) ----------
// Deliberately NO letter grade and NO population benchmark: we have no
// cross-wallet dataset to grade against, so any "B+" would be invented.
// Every figure below is arithmetic on this wallet's own analyzed fills.

/** Median of finite numbers, or null when there are none. */
export function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Nearest-rank percentile (p in 0..100) of finite numbers, or null. */
export function percentile(values, p) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const idx = Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1));
  return v[idx];
}

// Fixed bps bin edges — the SAME scale for every wallet, so two autopsies are
// directly comparable. Outliers are never clipped away silently: they land in
// explicitly labeled overflow bins ("< -500" / ">= +500"). Bins are [lo, hi).
export const HISTOGRAM_EDGES = [-500, -250, -100, -50, -25, 0, 25, 50, 100, 250, 500];

export function histogramBps(fills) {
  const bins = [];
  bins.push({ lo: null, hi: HISTOGRAM_EDGES[0], label: `< ${HISTOGRAM_EDGES[0]}`, overflow: true, count: 0 });
  for (let i = 0; i < HISTOGRAM_EDGES.length - 1; i++) {
    const lo = HISTOGRAM_EDGES[i], hi = HISTOGRAM_EDGES[i + 1];
    bins.push({ lo, hi, label: `${lo > 0 ? "+" : ""}${lo} to ${hi > 0 ? "+" : ""}${hi}`, overflow: false, count: 0 });
  }
  const last = HISTOGRAM_EDGES[HISTOGRAM_EDGES.length - 1];
  bins.push({ lo: last, hi: null, label: `>= +${last}`, overflow: true, count: 0 });

  let counted = 0;
  for (const f of fills) {
    const b = f?.slippageBps;
    if (!Number.isFinite(b)) continue;
    const bin = bins.find((x) => (x.lo === null || b >= x.lo) && (x.hi === null || b < x.hi));
    if (bin) { bin.count += 1; counted += 1; }
  }
  return { edges: [...HISTOGRAM_EDGES], bins, counted };
}

/**
 * Cumulative hidden cost over trade time: gross (losing fills only) and net
 * (after price improvement), one point per fill in chronological order.
 * Fills without a computable USD cost or timestamp are excluded and counted,
 * never plotted as zero.
 */
export function cumulativeCost(fills) {
  const usable = fills
    .filter((f) => Number.isFinite(f?.timestampMs) && Number.isFinite(f?.costUsd))
    .sort((a, b) => a.timestampMs - b.timestampMs);
  let net = 0, gross = 0, volume = 0;
  const points = usable.map((f, i) => {
    net += f.costUsd;
    if (f.costUsd > 0) gross += f.costUsd;
    volume += f.volumeUsd ?? 0;
    return {
      index: i + 1,
      timestampMs: f.timestampMs,
      cumulativeNetCostUsd: net,
      cumulativeGrossCostUsd: gross,
      cumulativeVolumeUsd: volume,
    };
  });
  return { points, excluded: fills.length - usable.length };
}

export function summarize(fills) {
  const byDex = new Map();
  const byToken = new Map();
  let volumeUsd = 0, netCostUsd = 0, grossCostUsd = 0, improvementUsd = 0, bpsWeighted = 0;
  let buys = 0, sells = 0, worse = 0, better = 0, atBenchmark = 0;

  for (const f of fills) {
    const vol = f.volumeUsd ?? 0;
    volumeUsd += vol;
    bpsWeighted += f.slippageBps * vol;
    if (f.kind === "buy") buys += 1; else sells += 1;
    if (f.slippageBps > 0) worse += 1; else if (f.slippageBps < 0) better += 1; else atBenchmark += 1;
    if (f.costUsd !== null) {
      netCostUsd += f.costUsd;
      if (f.costUsd > 0) grossCostUsd += f.costUsd; else improvementUsd += -f.costUsd;
    }
    bucket(byDex, f.dex, f);
    const tok = bucket(byToken, f.assetAddress, f);
    if (f.assetSymbol && !tok.symbol) tok.symbol = f.assetSymbol;
  }

  const worstFills = [...fills]
    .filter((f) => f.costUsd !== null)
    .sort((a, b) => b.costUsd - a.costUsd)
    .slice(0, 10);

  const byDexList = finalizeBuckets(byDex);
  const byTokenList = finalizeBuckets(byToken);
  const bpsValues = fills.map((f) => f.slippageBps).filter(Number.isFinite);
  const times = fills.map((f) => f.timestampMs).filter(Number.isFinite);
  const over100 = fills.filter((f) => f.slippageBps > 100).length;
  // Cost concentration: how much of the gross cost came from a handful of
  // fills. This is usually the actionable headline — fix five fills, not fifty.
  const positiveCosts = fills.map((f) => f.costUsd).filter((c) => c !== null && c > 0).sort((a, b) => b - a);
  const topShare = (n) => (grossCostUsd > 0
    ? positiveCosts.slice(0, n).reduce((s, c) => s + c, 0) / grossCostUsd : null);
  const side = (kind) => {
    const fs = fills.filter((f) => f.kind === kind);
    const vol = fs.reduce((s, f) => s + (f.volumeUsd ?? 0), 0);
    return {
      kind, trades: fs.length, volumeUsd: vol,
      netCostUsd: fs.reduce((s, f) => s + (f.costUsd ?? 0), 0),
      avgSlippageBps: vol > 0 ? fs.reduce((s, f) => s + f.slippageBps * (f.volumeUsd ?? 0), 0) / vol : null,
      medianBps: median(fs.map((f) => f.slippageBps)),
    };
  };

  return {
    tradesAnalyzed: fills.length,
    buys, sells, worseThanBenchmark: worse, betterThanBenchmark: better, atBenchmark, // worse+better+atBenchmark === tradesAnalyzed, always
    volumeUsd,
    netCostUsd,          // signed: positive = net hidden cost
    grossCostUsd,        // sum of losing fills only
    improvementUsd,      // sum of favorable fills (as positive number)
    avgSlippageBps: volumeUsd > 0 ? bpsWeighted / volumeUsd : null, // volume-weighted
    costShareOfVolumeBps: volumeUsd > 0 ? (netCostUsd / volumeUsd) * BPS : null,
    byDex: byDexList,
    byToken: byTokenList,
    worstFills,
    // --- robust stats: the mean is hostage to one memecoin wick, these aren't
    medianBps: median(bpsValues),
    p90Bps: percentile(bpsValues, 90),   // 9 of 10 fills were at or below this
    worstBps: bpsValues.length ? Math.max(...bpsValues) : null,
    bestBps: bpsValues.length ? Math.min(...bpsValues) : null,
    worseShare: fills.length ? worse / fills.length : null,
    over100Bps: { count: over100, share: fills.length ? over100 / fills.length : null },
    costPer1000UsdVolume: volumeUsd > 0 ? (netCostUsd / volumeUsd) * 1000 : null, // signed
    grossPer1000UsdVolume: volumeUsd > 0 ? (grossCostUsd / volumeUsd) * 1000 : null,
    counts: {
      pools: new Set(fills.map((f) => f.poolAddress).filter(Boolean)).size,
      dexes: byDexList.length,
      tokens: byTokenList.length,
    },
    // The window the analyzed fills actually span. Shown honestly in the UI:
    // 100 trades of a hyperactive wallet can cover seconds, not months, and
    // a reader deserves to know which one they are looking at.
    window: times.length ? {
      startMs: Math.min(...times),
      endMs: Math.max(...times),
      durationMs: Math.max(...times) - Math.min(...times),
    } : null,
    concentration: {
      costlyFills: positiveCosts.length,
      top1ShareOfGross: topShare(1),
      top5ShareOfGross: topShare(5),
      top5Count: Math.min(5, positiveCosts.length),
    },
    bySide: [side("buy"), side("sell")],
    // Receipt anchors. "Most expensive DEX" is defined, not vibes: the DEX
    // with the largest NET dollar cost (null when no DEX cost anything net).
    receipt: {
      worstFill: worstFills[0] && worstFills[0].costUsd > 0 ? worstFills[0] : null,
      mostExpensiveDex: byDexList.find((b) => b.netCostUsd > 0) ?? null,
      cheapestDex: [...byDexList].reverse().find((b) => b.netCostUsd < 0) ?? null,
    },
    histogram: histogramBps(fills),
    cumulative: cumulativeCost(fills),
  };
}

/** Solana address sanity check (base58, 32–44 chars). Not a checksum. */
export function isSolanaAddress(s) {
  return typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());
}
