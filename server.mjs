// FillCheck server — zero-dependency Node (>=20, built/tested on Node 24).
// Serves the static frontend and proxies CoinGecko onchain API calls
// server-side so COINGECKO_API_KEY never reaches the browser or the repo.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeTrade, parseOhlcv, analyzeTrades, isSolanaAddress } from "./lib.mjs";
import { buildSampleAnalysis, SAMPLE_LABEL } from "./sample.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC = join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const CACHE_TTL_MS = 60_000;
const MAX_TRADES = 200;      // cap analysis size / upstream calls
const MAX_POOLS = 100;     // live wallets routinely span 30-60 pools in 100 trades
const MAX_OHLCV_PAGES = 5;   // 5 x 1000 one-minute candles per pool max

// Load .env (app dir first, then parent dir) without overriding real env vars.
for (const p of [join(ROOT, ".env"), join(ROOT, "..", ".env")]) {
  try { process.loadEnvFile(p); } catch { /* no .env there — fine */ }
}
const apiKey = () => process.env.COINGECKO_API_KEY?.trim() || null;

// ---------- tiny cache + rate limit ----------
const cache = new Map(); // url -> { at, status, body }
async function cgFetch(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;
  const key = apiKey();
  if (!key) {
    const err = new Error("COINGECKO_API_KEY is not set on the server. Copy .env.example to .env and add your key, or use demo mode.");
    err.code = "NO_API_KEY";
    throw err;
  }
  const res = await fetch(CG_BASE + path, {
    headers: { "x-cg-pro-api-key": key, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.text();
  const entry = { at: Date.now(), status: res.status, body };
  if (res.ok) cache.set(path, entry);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return entry;
}
async function cgJson(path) {
  const { status, body } = await cgFetch(path);
  let json = null;
  try { json = JSON.parse(body); } catch { /* handled below */ }
  if (status < 200 || status >= 300 || !json) {
    const err = new Error(`CoinGecko API error (HTTP ${status}) for ${path.split("?")[0]}`);
    err.code = "UPSTREAM";
    err.status = status;
    throw err;
  }
  return json;
}

const buckets = new Map(); // ip -> { tokens, at }
function rateLimited(ip) {
  const now = Date.now();
  const b = buckets.get(ip) ?? { tokens: 30, at: now };
  b.tokens = Math.min(30, b.tokens + ((now - b.at) / 60_000) * 30);
  b.at = now;
  if (b.tokens < 1) { buckets.set(ip, b); return true; }
  b.tokens -= 1;
  buckets.set(ip, b);
  return false;
}

// ---------- analysis orchestration ----------
async function fetchPoolCandles(poolAddress, minMs, maxMs) {
  // Page backwards with before_timestamp until candles cover minMs.
  const merged = { baseAddress: null, baseSymbol: null, baseName: null, quoteAddress: null, candles: [] };
  let before = Math.floor(maxMs / 1000) + 120;
  // Ask only for the candles the trade window can contain (+buffer). A
  // hyperactive wallet's whole window can be nine seconds; requesting the
  // 1000-candle maximum for each of its ~50 pools made judges wait ~20s
  // for data we then threw away. Paging below still covers sparse pools.
  const windowMinutes = Math.ceil((maxMs - minMs) / 60_000) + 12;
  const limit = Math.min(1000, Math.max(15, windowMinutes));
  for (let page = 0; page < MAX_OHLCV_PAGES; page++) {
    const path = `/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/minute?aggregate=1&limit=${limit}&currency=usd&before_timestamp=${before}`;
    const parsed = parseOhlcv(await cgJson(path));
    merged.baseAddress ??= parsed.baseAddress;
    merged.baseSymbol ??= parsed.baseSymbol;
    merged.baseName ??= parsed.baseName;
    merged.quoteAddress ??= parsed.quoteAddress;
    if (parsed.candles.length === 0) break;
    merged.candles.push(...parsed.candles);
    const oldest = parsed.candles[0].timestampSec;
    if (oldest * 1000 <= minMs) break;
    before = oldest - 1;
  }
  const seen = new Set();
  merged.candles = merged.candles
    .filter((c) => (seen.has(c.timestampSec) ? false : seen.add(c.timestampSec)))
    .sort((a, b) => a.timestampSec - b.timestampSec);
  return merged;
}

async function analyzeWallet(wallet) {
  const tradesPayload = await cgJson(`/onchain/networks/solana/wallets/${encodeURIComponent(wallet)}/trades`);
  const raw = Array.isArray(tradesPayload?.data) ? tradesPayload.data : [];
  const trades = raw.slice(0, MAX_TRADES).map(normalizeTrade).filter(Boolean);

  const byPool = new Map();
  for (const t of trades) {
    const g = byPool.get(t.poolAddress) ?? { min: Infinity, max: -Infinity };
    g.min = Math.min(g.min, t.timestampMs);
    g.max = Math.max(g.max, t.timestampMs);
    byPool.set(t.poolAddress, g);
  }
  const poolEntries = [...byPool.entries()].slice(0, MAX_POOLS);
  const pools = new Map();
  const poolErrors = [];
  // Bounded concurrency, as a work queue rather than fixed batches: with
  // batches, one slow pool stalls its whole batch, and a 60-pool wallet took
  // ~20s. 12 in flight stays far inside Analyst rate limits (the calls are
  // the same either way; only the waiting changes) and responses cache 60s.
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(12, poolEntries.length) }, async () => {
    while (next < poolEntries.length) {
      const [pool, g] = poolEntries[next++];
      try { pools.set(pool, await fetchPoolCandles(pool, g.min, g.max)); }
      catch (e) { poolErrors.push({ pool, error: e.message }); }
    }
  }));

  const { fills, skipped, summary } = analyzeTrades(trades, pools, new Set(poolEntries.map(([pool]) => pool)));
  return {
    mode: "live",
    wallet,
    generatedAt: new Date().toISOString(),
    tradesReturned: raw.length,
    tradesConsidered: trades.length,
    poolsQueried: poolEntries.length,
    poolErrors,
    fills, skipped, summary,
    attribution: "Data by CoinGecko",
  };
}

// ---------- HTTP ----------
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

// Strict allowlist for the raw proxy: only the two endpoint families this
// app uses, Solana only. Everything else 404s — this is not an open proxy.
const PROXY_ALLOW = [
  /^\/onchain\/networks\/solana\/wallets\/[1-9A-HJ-NP-Za-km-z]{32,44}\/trades$/,
  /^\/onchain\/networks\/solana\/pools\/[1-9A-HJ-NP-Za-km-z]{32,44}\/ohlcv\/(minute|hour|day)$/,
];

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;
    if (req.method !== "GET") return sendJson(res, 405, { error: "GET only" });

    if (path.startsWith("/api/")) {
      // Behind a host proxy (e.g. Render) every visitor shares one socket
      // address, so key the bucket on the forwarded client IP when present.
      // Health checks are exempt so the host's own pings never eat the budget.
      const clientIp = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket.remoteAddress || "?";
      if (path !== "/api/health" && rateLimited(clientIp)) {
        return sendJson(res, 429, { error: "Rate limit: too many requests, wait a minute." });
      }
      if (path === "/api/health") {
        return sendJson(res, 200, { ok: true, hasApiKey: Boolean(apiKey()), mode: apiKey() ? "live" : "demo-only", sampleLabel: SAMPLE_LABEL });
      }
      if (path === "/api/sample") return sendJson(res, 200, buildSampleAnalysis());
      if (path === "/api/analyze") {
        const wallet = url.searchParams.get("wallet")?.trim() ?? "";
        if (!isSolanaAddress(wallet)) return sendJson(res, 400, { error: "Provide a valid Solana wallet address (base58, 32–44 chars)." });
        if (!apiKey()) return sendJson(res, 503, { error: "Server has no COINGECKO_API_KEY configured. Add it to .env (see .env.example) or explore demo mode.", code: "NO_API_KEY" });
        return sendJson(res, 200, await analyzeWallet(wallet));
      }
      if (path.startsWith("/api/cg/")) {
        const upstream = path.slice("/api/cg".length);
        if (!PROXY_ALLOW.some((re) => re.test(upstream))) return sendJson(res, 404, { error: "Endpoint not allowlisted." });
        const qs = url.searchParams.toString();
        const { status, body } = await cgFetch(upstream + (qs ? `?${qs}` : ""));
        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        return res.end(body);
      }
      return sendJson(res, 404, { error: "Unknown API route." });
    }

    // Static files (path-traversal safe).
    const rel = path === "/" ? "index.html" : normalize(path).replace(/^[/\\]+/, "");
    const file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC)) return sendJson(res, 403, { error: "Forbidden" });
    try {
      const data = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      sendJson(res, 404, { error: "Not found" });
    }
  } catch (e) {
    const status = e.code === "NO_API_KEY" ? 503 : e.code === "UPSTREAM" ? 502 : 500;
    sendJson(res, status, { error: e.message ?? "Internal error", code: e.code ?? null });
  }
});

server.listen(PORT, () => {
  console.log(`FillCheck listening on http://localhost:${PORT} (mode: ${apiKey() ? "live" : "demo-only, no COINGECKO_API_KEY"})`);
});
