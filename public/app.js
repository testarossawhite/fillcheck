"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "—");
const usd = (n) => n === null || n === undefined ? "—" : `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const bps = (n) => n === null || n === undefined ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1)} bps`;
const price = (n) => n === null || n === undefined ? "—" : n >= 1 ? `$${n.toFixed(4)}` : `$${n.toPrecision(4)}`;
const cls = (n) => (n > 0 ? "pos" : n < 0 ? "neg" : "");
const isAddr = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());

let serverHasKey = false;

async function init() {
  try {
    const h = await (await fetch("/api/health")).json();
    serverHasKey = h.hasApiKey;
    const pill = $("modePill");
    pill.textContent = serverHasKey ? "● live mode (CoinGecko key configured)" : "● demo-only (no API key on server)";
    pill.className = `mode-pill ${serverHasKey ? "live" : "demo"}`;
    if (!serverHasKey) showInfo("No CoinGecko API key is configured on this server yet, so live analysis is unavailable. Load the demo to see the interface — it is clearly labeled illustrative data.");
  } catch {
    $("modePill").textContent = "server unreachable";
  }
}

function showError(msg) { const b = $("errorBanner"); b.textContent = msg; b.hidden = !msg; }
function showInfo(msg) { const b = $("infoBanner"); b.textContent = msg; b.hidden = !msg; }

async function loadJson(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  return data;
}

function kpi(label, value, note, valueClass = "") {
  return `<div class="kpi"><div class="label">${esc(label)}</div><div class="value ${valueClass}">${esc(value)}</div><div class="note">${esc(note)}</div></div>`;
}

function barRows(buckets, nameOf) {
  if (!buckets.length) return `<p class="empty">No data.</p>`;
  const max = Math.max(...buckets.map((b) => Math.abs(b.netCostUsd)), 0.0001);
  return buckets.map((b) => `
    <div class="bar-row">
      <div class="bar-name" title="${esc(b.key)}">${esc(nameOf(b))}<div class="bar-sub">${b.trades} trades · ${esc(usd(b.volumeUsd))} vol</div></div>
      <div class="bar-track"><div class="bar-fill ${b.netCostUsd < 0 ? "neg-fill" : ""}" style="width:${Math.max(2, (Math.abs(b.netCostUsd) / max) * 100)}%"></div></div>
      <div class="bar-val ${cls(b.netCostUsd)}">${esc(usd(b.netCostUsd))}<div class="bar-sub">${esc(bps(b.avgSlippageBps))} avg</div></div>
    </div>`).join("");
}

function fillRows(fills, demo) {
  return fills.map((f) => {
    const tx = demo || !f.txHash
      ? `<span title="Demo transaction — not real">${esc(short(f.txHash))}</span>`
      : `<a href="https://solscan.io/tx/${encodeURIComponent(f.txHash)}" target="_blank" rel="noopener">${esc(short(f.txHash))} ↗</a>`;
    return `<tr>
      <td>${esc(new Date(f.timestampMs).toLocaleString())}</td>
      <td class="kind-${esc(f.kind)}">${esc(f.kind.toUpperCase())}</td>
      <td title="${esc(f.assetAddress)}">${esc(f.assetSymbol || short(f.assetAddress))}</td>
      <td>${esc(f.dex)}</td>
      <td>${esc(price(f.executedPriceUsd))}</td>
      <td>${esc(price(f.benchmarkPriceUsd))}</td>
      <td class="${cls(f.slippageBps)}">${esc(bps(f.slippageBps))}</td>
      <td>${esc(usd(f.volumeUsd))}</td>
      <td class="${cls(f.costUsd ?? 0)}">${esc(usd(f.costUsd))}</td>
      <td>${tx}</td></tr>`;
  }).join("");
}

const TABLE_HEAD = `<thead><tr><th>Time</th><th>Side</th><th>Token</th><th>DEX</th><th>Executed</th><th>Benchmark (min open)</th><th>Slippage</th><th>Volume</th><th>Hidden cost</th><th>Tx</th></tr></thead>`;

function render(data) {
  const demo = data.mode === "demo";
  $("demoBanner").hidden = !demo;
  if (demo) showInfo("");
  const s = data.summary;
  $("results").hidden = false;
  $("kpis").innerHTML = [
    kpi(demo ? "Net hidden cost (demo)" : "Net hidden cost", usd(s.netCostUsd),
      `${s.tradesAnalyzed} fills analyzed · ${s.worseThanBenchmark} worse, ${s.betterThanBenchmark} better than benchmark`, cls(s.netCostUsd)),
    kpi("Gross cost (losing fills)", usd(s.grossCostUsd), `price improvement offset ${usd(s.improvementUsd)}`, cls(s.grossCostUsd)),
    kpi("Avg slippage (vol-weighted)", bps(s.avgSlippageBps), `net cost = ${bps(s.costShareOfVolumeBps)} of volume`, cls(s.avgSlippageBps ?? 0)),
    kpi("Volume analyzed", usd(s.volumeUsd), `${s.buys} buys · ${s.sells} sells · wallet ${demo ? "DEMO" : short(data.wallet)}`),
  ].join("");
  $("byDex").innerHTML = barRows(s.byDex, (b) => b.key);
  $("byToken").innerHTML = barRows(s.byToken, (b) => b.symbol || short(b.key));
  $("worstTable").innerHTML = TABLE_HEAD + `<tbody>${fillRows(s.worstFills, demo) || `<tr><td colspan="10" class="empty">No fills with a computable cost.</td></tr>`}</tbody>`;
  $("fillsTable").innerHTML = TABLE_HEAD + `<tbody>${fillRows(data.fills, demo)}</tbody>`;
  const reasons = Object.entries(data.skipped?.reasons ?? {}).map(([r, n]) => `${n} × ${r.replaceAll("_", " ")}`).join(", ");
  $("fillsMeta").textContent =
    `${data.tradesReturned} trades returned by CoinGecko · ${s.tradesAnalyzed} analyzed · ${data.skipped?.total ?? 0} skipped${reasons ? ` (${reasons})` : ""}.` +
    (demo ? " Illustrative demo data — not real trades." : " Benchmark = pool 1-minute candle open (USD). Data by CoinGecko.");
  $("results").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function run(fn, btn) {
  showError("");
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = "Working…";
  try { render(await fn()); }
  catch (e) { showError(e.message); }
  finally { btn.disabled = false; btn.textContent = old; }
}

$("analyzeForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const wallet = $("walletInput").value.trim();
  if (!isAddr(wallet)) { showError("That does not look like a Solana address (base58, 32–44 characters)."); return; }
  if (!serverHasKey) { showError("Live mode needs COINGECKO_API_KEY on the server (see README). Demo mode works without it."); return; }
  run(() => loadJson(`/api/analyze?wallet=${encodeURIComponent(wallet)}`), $("analyzeBtn"));
});

$("demoBtn").addEventListener("click", () => run(() => loadJson("/api/sample"), $("demoBtn")));

$("phantomBtn").addEventListener("click", async () => {
  const provider = window.solana;
  if (!provider?.isPhantom) {
    showError("Phantom extension not detected in this browser. You can paste any Solana wallet address instead — analysis is read-only.");
    return;
  }
  try {
    const resp = await provider.connect(); // read-only: public key only, no signing
    $("walletInput").value = resp.publicKey.toString();
    showInfo("Phantom connected (read-only). Press “Run autopsy” to analyze this wallet.");
  } catch {
    showError("Phantom connection was declined.");
  }
});

init().then(() => {
  // Shareable deep link: /?wallet=<solana address> pre-fills and runs live.
  const w = new URLSearchParams(location.search).get("wallet")?.trim();
  if (w && isAddr(w)) {
    $("walletInput").value = w;
    if (serverHasKey) run(() => loadJson(`/api/analyze?wallet=${encodeURIComponent(w)}`), $("analyzeBtn"));
  }
});
