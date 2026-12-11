"use strict";
// FillCheck frontend — vanilla JS, hand-rolled SVG charts, zero dependencies.
// All statistics arrive pre-computed from lib.mjs (unit-tested); this file
// only formats and draws. Nothing here invents a number.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "—");
const finite = (n) => typeof n === "number" && Number.isFinite(n);
const usd = (n) => !finite(n) ? "—" : `${n <= -0.005 ? "−" : ""}$${(Math.abs(n) < 0.005 ? 0 : Math.abs(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; // never −$0.00
const bps = (n) => !finite(n) ? "—" : Math.abs(n) < 0.05 ? "0.0 bps" : `${n > 0 ? "+" : "−"}${Math.abs(n).toFixed(1)} bps`;
const pct = (n) => !finite(n) ? "—" : `${(n * 100).toFixed(n * 100 >= 10 || n === 0 ? 0 : 1)}%`;
const price = (n) => { // memecoin prices: plain decimal, never $1.997e-7
  if (!finite(n)) return "—";
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.000001) return `$${n.toPrecision(4)}`;
  return `$${n.toFixed(12).replace(/0+$/, "").replace(/\.$/, "")}`;
};
const cls = (n) => (n > 0 ? "pos" : n < 0 ? "neg" : "");
const isAddr = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function fmtUtc(ms) {
  if (!finite(ms)) return "—";
  return `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}
function fmtDuration(ms) {
  if (!finite(ms)) return "—";
  const s = ms / 1000;
  if (s < 1) return "under a second";
  if (s < 90) return `${Math.round(s)} seconds`;
  if (s < 5400) return `${(s / 60).toFixed(s < 600 ? 1 : 0)} minutes`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} hours`;
  return `${(s / 86400).toFixed(1)} days`;
}

let serverHasKey = false;
let current = null;          // last analysis payload (for export / table controls)
let showAllFills = false;
const PAGE = 15;

async function init() {
  try {
    const h = await (await fetch("/api/health")).json();
    serverHasKey = h.hasApiKey;
    const pill = $("modePill");
    pill.textContent = serverHasKey ? "● live mode (CoinGecko key configured)" : "● demo-only (no API key on server)";
    pill.className = `mode-pill ${serverHasKey ? "live" : "demo"}`;
    if (!serverHasKey) {
      showInfo("No CoinGecko API key is configured on this server yet, so live analysis is unavailable. Load the demo to see the interface — it is clearly labeled illustrative data.");
      document.querySelectorAll(".example").forEach((b) => { b.disabled = true; });
    }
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

/* ---------------- receipt / verdict ---------------- */

function txLink(f, demo, label) {
  if (!f?.txHash) return "—";
  if (demo) return `<span title="Demo transaction — not real">${esc(label ?? short(f.txHash))}</span>`;
  return `<a href="https://solscan.io/tx/${encodeURIComponent(f.txHash)}" target="_blank" rel="noopener">${esc(label ?? `${short(f.txHash)} ↗`)}</a>`;
}

function verdictSentences(data, demo) {
  const s = data.summary, r = s.receipt, out = [];
  const who = demo ? "This demo wallet" : "This wallet";
  if (Math.abs(s.netCostUsd) < 0.005) {
    out.push(`${who} landed <strong>essentially on the benchmark</strong> across ${plural(s.tradesAnalyzed, "analyzed fill", "analyzed fills")} (${esc(usd(s.volumeUsd))} of volume) — ${esc(usd(s.grossCostUsd))} of gross cost on losing fills, cancelled by ${esc(usd(s.improvementUsd))} of price improvement.`);
  } else if (s.netCostUsd > 0) {
    out.push(`${who} paid <strong class="pos">${esc(usd(s.netCostUsd))} more</strong> than the 1-minute candle-open benchmark across ${plural(s.tradesAnalyzed, "analyzed fill", "analyzed fills")} (${esc(usd(s.volumeUsd))} of volume) — <strong>${esc(usd(s.costPer1000UsdVolume))} per $1,000 traded</strong>, ${esc(bps(s.avgSlippageBps))} volume-weighted.`);
  } else {
    out.push(`${who} came out <strong class="neg">${esc(usd(-s.netCostUsd))} ahead</strong> of the 1-minute candle-open benchmark across ${plural(s.tradesAnalyzed, "analyzed fill", "analyzed fills")} (${esc(usd(s.volumeUsd))} of volume) — ${esc(usd(-(s.costPer1000UsdVolume ?? 0)))} per $1,000 traded in its favor, ${esc(bps(s.avgSlippageBps))} volume-weighted. That is not skill proven; favorable intra-minute moves count too (see methodology).`);
  }
  out.push(`${esc(pct(s.worseShare))} of fills landed worse than benchmark (${s.worseThanBenchmark} worse, ${s.betterThanBenchmark} better${s.atBenchmark ? `, ${s.atBenchmark} exactly at benchmark` : ""} — that is all ${s.tradesAnalyzed}); the typical fill was ${esc(bps(s.medianBps))} (median), and ${plural(s.over100Bps.count, "fill", "fills")} (${esc(pct(s.over100Bps.share))}) slipped more than 100 bps.`);

  const c = s.concentration;
  if (s.grossCostUsd > 0 && c.costlyFills > 0) {
    out.push(c.costlyFills <= 5
      ? `All ${esc(usd(s.grossCostUsd))} of gross cost came from just ${plural(c.costlyFills, "costly fill", "costly fills")} — the single worst was ${esc(pct(c.top1ShareOfGross))} of it.`
      : `The cost is concentrated, not spread out: <strong>5 fills account for ${esc(pct(c.top5ShareOfGross))}</strong> of the ${esc(usd(s.grossCostUsd))} gross cost. Fixing a handful of entries matters more than shaving every trade.`);
  }
  if (r.worstFill) {
    const f = r.worstFill;
    out.push(`Worst single fill: a ${esc(f.kind)} of <strong>${esc(f.assetSymbol || short(f.assetAddress))}</strong> on ${esc(f.dex)} at ${esc(bps(f.slippageBps))} — <strong class="pos">${esc(usd(f.costUsd))}</strong> on ${esc(usd(f.volumeUsd))} of volume, ${esc(fmtUtc(f.timestampMs))} (${txLink(f, demo, demo ? "demo tx" : "verify on Solscan ↗")}).`);
  } else {
    out.push(`No analyzed fill was worse than its benchmark in dollar terms — there is no worst fill to show.`);
  }
  if (r.mostExpensiveDex) {
    const d = r.mostExpensiveDex;
    const positiveDexes = s.byDex.filter((b) => b.netCostUsd > 0).length;
    let line = positiveDexes === 1 && s.byDex.length > 1
      ? `Only one venue ended net costly at all: <strong>${esc(d.key)}</strong>, ${esc(usd(d.netCostUsd))} net over ${plural(d.trades, "fill", "fills")} (${esc(bps(d.avgSlippageBps))} volume-weighted on ${esc(usd(d.volumeUsd))}).`
      : `By net dollars, <strong>${esc(d.key)}</strong> was the most expensive venue: ${esc(usd(d.netCostUsd))} net over ${plural(d.trades, "fill", "fills")} (${esc(bps(d.avgSlippageBps))} volume-weighted on ${esc(usd(d.volumeUsd))}).`;
    if (r.cheapestDex) line += ` ${esc(r.cheapestDex.key)} went the other way, netting ${esc(usd(-r.cheapestDex.netCostUsd))} of improvement.`;
    out.push(line);
  }
  const [buy, sell] = s.bySide;
  if (buy.trades && sell.trades) {
    const sideText = (d) => d.netCostUsd >= 0
      ? `cost ${usd(d.netCostUsd)} net (${bps(d.avgSlippageBps)})`
      : `netted ${usd(-d.netCostUsd)} of improvement (${bps(d.avgSlippageBps)})`;
    out.push(`Entries vs exits: buys ${esc(sideText(buy))}, sells ${esc(sideText(sell))}.`);
  }
  return out;
}

function renderReceipt(data, demo) {
  const s = data.summary, w = s.window;
  const windowLine = w
    ? `Analyzed fills span <strong>${esc(fmtDuration(w.durationMs))}</strong> — ${esc(fmtUtc(w.startMs))} → ${esc(fmtUtc(w.endMs))}` +
      (w.durationMs < 86400000 ? `. That is a snapshot of very recent activity, not a long-term track record.` : `.`)
    : "No timestamped fills.";
  const fact = (label, value, note, c = "") =>
    `<div class="fact"><div class="label">${esc(label)}</div><div class="value ${c}">${esc(value)}</div><div class="note">${esc(note)}</div></div>`;
  $("receipt").innerHTML = `
    <div class="receipt-head">
      <div>
        <p class="eyebrow">${demo ? "The receipt · illustrative demo" : "The receipt"}</p>
        <h3 class="receipt-title">${demo ? "DEMO wallet" : `<span class="mono" title="${esc(data.wallet)}">${esc(short(data.wallet))}</span>`}
          <span class="sub">${s.tradesAnalyzed} fills · ${plural(s.counts.pools, "pool", "pools")} · ${plural(s.counts.dexes, "DEX", "DEXes")} · ${plural(s.counts.tokens, "token", "tokens")} · ${plural(s.buys, "buy", "buys")} / ${plural(s.sells, "sell", "sells")}</span></h3>
      </div>
      <div class="receipt-actions">
        <button type="button" id="csvBtn" class="small">Export CSV</button>
        <button type="button" id="jsonBtn" class="small">Export JSON</button>
        ${demo ? "" : `<button type="button" id="shareBtn" class="small">Copy share link</button>`}
        <span id="actionStatus" class="action-status" role="status"></span>
      </div>
    </div>
    <p class="verdict">${verdictSentences(data, demo).join(" ")}</p>
    <p class="window-line">${windowLine} CoinGecko returned ${plural(data.tradesReturned, "trade", "trades")}${data.skipped?.total ? `; ${data.skipped.total} skipped with reasons below` : "; none skipped"}. Data by CoinGecko; calculations are FillCheck's.</p>
    <div class="facts">
      ${fact(demo ? "Net hidden cost (demo)" : "Net hidden cost", usd(s.netCostUsd), "signed: negative = ahead of benchmark", cls(s.netCostUsd))}
      ${fact("Per $1,000 traded", usd(s.costPer1000UsdVolume), `gross ${usd(s.grossPer1000UsdVolume)} before improvement`, cls(s.costPer1000UsdVolume ?? 0))}
      ${fact("Volume-weighted slippage", bps(s.avgSlippageBps), `on ${usd(s.volumeUsd)} analyzed`, cls(s.avgSlippageBps ?? 0))}
      ${fact("Gross cost / improvement", `${usd(s.grossCostUsd)} / ${usd(s.improvementUsd)}`, "losing fills vs favorable fills")}
    </div>`;
  $("csvBtn").addEventListener("click", () => exportCsv(data, demo));
  $("jsonBtn").addEventListener("click", () => exportJson(data, demo));
  $("shareBtn")?.addEventListener("click", copyShareLink);
}

function renderKpis(data) {
  const s = data.summary;
  const kpi = (label, value, note, c = "") =>
    `<div class="kpi"><div class="label">${esc(label)}</div><div class="value ${c}">${esc(value)}</div><div class="note">${esc(note)}</div></div>`;
  $("kpis").innerHTML = [
    kpi("Typical fill (median)", bps(s.medianBps), "per-fill, unweighted — one whale trade can't hide the rest", cls(s.medianBps ?? 0)),
    kpi("90th percentile", bps(s.p90Bps), "9 of 10 fills were at or below this", cls(s.p90Bps ?? 0)),
    kpi("Fills over 100 bps", `${s.over100Bps.count} · ${pct(s.over100Bps.share)}`, `worst fill ${bps(s.worstBps)} · best ${bps(s.bestBps)}`, s.over100Bps.count ? "pos" : "neg"),
    kpi("Window covered", s.window ? fmtDuration(s.window.durationMs) : "—",
      s.window ? `${fmtUtc(s.window.startMs)} → ${fmtUtc(s.window.endMs)}` : "no timestamped fills"),
  ].join("");
}

/* ---------------- hand-rolled SVG charts ---------------- */

const SVG_W = 520, SVG_H = 272;
function svgOpen(label) {
  return `<svg viewBox="0 0 ${SVG_W} ${SVG_H}" class="chart" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>`;
}
function niceTicks(min, max, n = 5) {
  if (!(max > min)) { max = min + 1; }
  const raw = (max - min) / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw) ?? 10 * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 1e6; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks };
}
const tickUsd = (n) => Math.abs(n) >= 1000 ? `${n < 0 ? "−" : ""}$${(Math.abs(n) / 1000).toFixed(Math.abs(n) % 1000 ? 1 : 0)}k`
  : `${n < 0 ? "−" : ""}$${Math.abs(n) % 1 ? Math.abs(n).toFixed(2) : Math.abs(n)}`;

function renderHistogram(data) {
  const h = data.summary.histogram, bins = h.bins;
  const L = 38, R = 8, T = 20, B = 74, W = SVG_W - L - R, H = SVG_H - T - B;
  const max = Math.max(1, ...bins.map((b) => b.count));
  const { hi, ticks } = niceTicks(0, max);
  const y = (v) => T + H - (v / hi) * H;
  const bw = W / bins.length;
  let g = "";
  for (const t of ticks) {
    if (!Number.isInteger(t)) continue;
    g += `<line x1="${L}" x2="${L + W}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${L - 6}" y="${y(t) + 4}" class="axis" text-anchor="end">${t}</text>`;
  }
  bins.forEach((b, i) => {
    const x = L + i * bw, costSide = (b.lo ?? -Infinity) >= 0;
    const label = b.lo === null ? `<−500` : b.hi === null ? `≥+500` : `${b.lo > 0 ? "+" : b.lo < 0 ? "−" : ""}${Math.abs(b.lo)}`;
    if (b.count > 0) {
      g += `<rect x="${(x + 2).toFixed(1)}" y="${y(b.count).toFixed(1)}" width="${(bw - 4).toFixed(1)}" height="${(T + H - y(b.count)).toFixed(1)}" rx="3"
        class="bar ${costSide ? "bar-cost" : "bar-good"}${b.overflow ? " bar-overflow" : ""}"><title>${esc(b.label.replaceAll("-", "−"))} bps: ${plural(b.count, "fill", "fills")}${b.overflow ? " (overflow bin — outliers kept, not clipped)" : ""}</title></rect>
        <text x="${(x + bw / 2).toFixed(1)}" y="${(y(b.count) - 5).toFixed(1)}" class="bar-count" text-anchor="middle">${b.count}</text>`;
    }
    g += `<text x="${(x + bw / 2).toFixed(1)}" y="${T + H + 14}" class="axis" text-anchor="end" transform="rotate(-38 ${(x + bw / 2).toFixed(1)} ${T + H + 14})">${esc(label)}</text>`;
  });
  const zeroIdx = bins.findIndex((b) => b.lo === 0), zx = L + zeroIdx * bw;
  g += `<line x1="${zx}" x2="${zx}" y1="${T - 6}" y2="${T + H}" class="zero"/>
        <text x="${zx - 5}" y="${T - 9}" class="axis good-text" text-anchor="end">← better</text>
        <text x="${zx + 5}" y="${T - 9}" class="axis bad-text">worse →</text>
        <text x="${L + W / 2}" y="${SVG_H - 4}" class="axis-title" text-anchor="middle">slippage vs 1-minute candle open (bps, bin start)</text>
        <text x="12" y="${T + H / 2}" class="axis-title" text-anchor="middle" transform="rotate(-90 12 ${T + H / 2})">fills</text>`;
  $("histogram").innerHTML = `${svgOpen(`Histogram of ${h.counted} fills by slippage in basis points, fixed bins with labeled overflow bins beyond 500 bps`)}${g}</svg>`;
  const over = bins.filter((b) => b.overflow).reduce((n, b) => n + b.count, 0);
  $("histogramNote").textContent =
    `Same bins for every wallet, so autopsies compare directly. ` +
    (over ? `${plural(over, "fill sits", "fills sit")} in the dashed overflow bins beyond ±500 bps — kept and labeled, never clipped away.` : `No fill reached the ±500 bps overflow bins.`);
}

function renderCumulative(data) {
  const { points, excluded } = data.summary.cumulative;
  const el = $("cumulative");
  if (!points.length) { el.innerHTML = `<p class="empty">No fills with a computable USD cost to plot.</p>`; $("cumulativeNote").textContent = ""; return; }
  const L = 52, R = 108, T = 18, B = 52, W = SVG_W - L - R, H = SVG_H - T - B;
  const t0 = points[0].timestampMs, t1 = points.at(-1).timestampMs;
  const byTime = t1 > t0;
  const x = (p, i) => L + (byTime ? (p.timestampMs - t0) / (t1 - t0) : points.length > 1 ? i / (points.length - 1) : 0.5) * W;
  const vals = [0, ...points.flatMap((p) => [p.cumulativeNetCostUsd, p.cumulativeGrossCostUsd])];
  const { lo, hi, ticks } = niceTicks(Math.min(...vals), Math.max(...vals));
  const y = (v) => T + H - ((v - lo) / (hi - lo)) * H;
  let g = "";
  for (const t of ticks) {
    g += `<line x1="${L}" x2="${L + W}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" class="${t === 0 ? "zero-h" : "grid"}"/>
          <text x="${L - 6}" y="${(y(t) + 4).toFixed(1)}" class="axis" text-anchor="end">${esc(tickUsd(t))}</text>`;
  }
  // Step paths: cumulative cost only moves when a fill lands.
  const stepPath = (key) => {
    let d = `M ${L} ${y(0).toFixed(1)}`;
    points.forEach((p, i) => { d += ` H ${x(p, i).toFixed(1)} V ${y(p[key]).toFixed(1)}`; });
    return `${d} H ${L + W}`;
  };
  g += `<path d="${stepPath("cumulativeGrossCostUsd")}" class="line line-gross"/>
        <path d="${stepPath("cumulativeNetCostUsd")}" class="line line-net"/>`;
  points.forEach((p, i) => {
    g += `<circle cx="${x(p, i).toFixed(1)}" cy="${y(p.cumulativeNetCostUsd).toFixed(1)}" r="${points.length > 60 ? 1.6 : 2.6}" class="dot-net"><title>Fill ${p.index} · ${esc(fmtUtc(p.timestampMs))} · net ${esc(usd(p.cumulativeNetCostUsd))} · gross ${esc(usd(p.cumulativeGrossCostUsd))} · volume so far ${esc(usd(p.cumulativeVolumeUsd))}</title></circle>`;
  });
  const last = points.at(-1);
  const endLabel = (v, text, c, dy) =>
    `<text x="${L + W + 7}" y="${(y(v) + dy).toFixed(1)}" class="end-label ${c}">${esc(text)}</text>`;
  const collide = Math.abs(y(last.cumulativeGrossCostUsd) - y(last.cumulativeNetCostUsd)) < 26;
  g += endLabel(last.cumulativeGrossCostUsd, `gross ${usd(last.cumulativeGrossCostUsd)}`, "bad-text", collide ? -4 : 4);
  g += endLabel(last.cumulativeNetCostUsd, `net ${usd(last.cumulativeNetCostUsd)}`, "net-text", collide ? 14 : 4);
  // X ticks: 4 real timestamps (or fill numbers when every fill shares a timestamp).
  for (let i = 0; i <= 3; i++) {
    const px = L + (W * i) / 3;
    let label;
    if (byTime && t1 - t0 < 3600000) {
      // Seconds-to-minutes window (hyperactive wallet): clock labels would
      // repeat or crowd, so the axis is elapsed time from the first fill.
      const sec = ((t1 - t0) * i) / 3000;
      label = i === 0 ? "first fill" : t1 - t0 < 120000 ? `+${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s` : `+${(sec / 60).toFixed(sec < 600 ? 1 : 0)}m`;
    } else if (byTime) {
      const t = t0 + ((t1 - t0) * i) / 3, iso = new Date(t).toISOString();
      label = t1 - t0 < 86400000 ? iso.slice(11, 16) : t1 - t0 < 7 * 86400000 ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
    } else label = `fill ${Math.round(1 + ((points.length - 1) * i) / 3)}`;
    g += `<text x="${px.toFixed(1)}" y="${T + H + 18}" class="axis" text-anchor="${i === 0 ? "start" : i === 3 ? "end" : "middle"}">${esc(label)}</text>`;
  }
  g += `<text x="${L + W / 2}" y="${SVG_H - 6}" class="axis-title" text-anchor="middle">${byTime && t1 - t0 < 3600000 ? `elapsed from first fill (${fmtUtc(t0)}) — each step is one fill` : byTime ? "trade time (UTC) — each step is one fill" : "fills in chronological order (identical timestamps)"}</text>`;
  el.innerHTML = `${svgOpen(`Cumulative hidden cost over ${points.length} fills: gross ${usd(last.cumulativeGrossCostUsd)}, net ${usd(last.cumulativeNetCostUsd)}`)}${g}</svg>
    <div class="legend"><span><i class="swatch sw-gross"></i>gross (losing fills only)</span><span><i class="swatch sw-net"></i>net (after price improvement)</span></div>`;
  $("cumulativeNote").textContent =
    `A cliff is one bad fill; a steady slope is a habit. Hover any point for its fill.` +
    (excluded ? ` ${plural(excluded, "fill", "fills")} without a computable USD cost ${excluded === 1 ? "is" : "are"} not plotted.` : "");
}

/* ---------------- tables / breakdowns ---------------- */

function barRows(buckets, nameOf) {
  if (!buckets.length) return `<p class="empty">No data.</p>`;
  const max = Math.max(...buckets.map((b) => Math.abs(b.netCostUsd)), 0.0001);
  return buckets.map((b) => `
    <div class="bar-row">
      <div class="bar-name" title="${esc(b.key)}"><span class="bar-title">${esc(nameOf(b))}</span><div class="bar-sub">${plural(b.trades, "trade", "trades")} · ${esc(usd(b.volumeUsd))} vol</div></div>
      <div class="bar-track"><div class="bar-fill ${b.netCostUsd < 0 ? "neg-fill" : ""}" style="width:${Math.max(2, (Math.abs(b.netCostUsd) / max) * 100)}%"></div></div>
      <div class="bar-val ${cls(b.netCostUsd)}">${esc(usd(b.netCostUsd))}<div class="bar-sub">${esc(bps(b.avgSlippageBps))} avg</div></div>
    </div>`).join("");
}

function fillRows(fills, demo) {
  return fills.map((f) => `<tr>
      <td title="${esc(fmtUtc(f.timestampMs))}">${esc(new Date(f.timestampMs).toISOString().slice(0, 19).replace("T", " "))}</td>
      <td class="kind-${esc(f.kind)}">${esc(f.kind.toUpperCase())}</td>
      <td class="cell-token" title="${esc(f.assetAddress)}">${esc(f.assetSymbol || short(f.assetAddress))}</td>
      <td class="cell-dex" title="${esc(f.dex)}">${esc(f.dex)}</td>
      <td>${esc(price(f.executedPriceUsd))}</td>
      <td>${esc(price(f.benchmarkPriceUsd))}</td>
      <td class="${cls(f.slippageBps)}">${esc(bps(f.slippageBps))}</td>
      <td>${esc(usd(f.volumeUsd))}</td>
      <td class="${cls(f.costUsd ?? 0)}">${esc(usd(f.costUsd))}</td>
      <td class="cell-tx">${txLink(f, demo)}</td></tr>`).join("");
}

const TABLE_HEAD = `<thead><tr><th scope="col">Time (UTC)</th><th scope="col">Side</th><th scope="col">Token</th><th scope="col">DEX</th><th scope="col">Executed</th><th scope="col">Benchmark<br>(1-min open)</th><th scope="col">Slippage</th><th scope="col">Volume</th><th scope="col">Hidden<br>cost</th><th scope="col">Tx (Solscan)</th></tr></thead>`;

function renderFillsTable() {
  if (!current) return;
  const demo = current.mode === "demo";
  const side = $("sideFilter").value, sort = $("sortSelect").value, costly = $("costlyOnly").checked;
  let fills = current.fills.filter((f) =>
    (side === "all" || f.kind === side) && (!costly || f.slippageBps > 0));
  const key = {
    "time-desc": (a, b) => b.timestampMs - a.timestampMs,
    "time-asc": (a, b) => a.timestampMs - b.timestampMs,
    "cost-desc": (a, b) => (b.costUsd ?? -Infinity) - (a.costUsd ?? -Infinity),
    "bps-desc": (a, b) => b.slippageBps - a.slippageBps,
    "volume-desc": (a, b) => (b.volumeUsd ?? 0) - (a.volumeUsd ?? 0),
  }[sort];
  fills = [...fills].sort(key);
  const shown = showAllFills ? fills : fills.slice(0, PAGE);
  $("fillsTable").innerHTML = TABLE_HEAD + `<tbody>${fillRows(shown, demo) ||
    `<tr><td colspan="10" class="empty">No fills match this filter.</td></tr>`}</tbody>`;
  $("fillsCount").textContent = `${shown.length} of ${plural(fills.length, "fill", "fills")} shown`;
  const btn = $("showAllBtn");
  btn.hidden = fills.length <= PAGE;
  btn.textContent = showAllFills ? `Show first ${PAGE} only` : `Show all ${fills.length} fills`;
}

/* ---------------- export / share ---------------- */

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
function exportCsv(data, demo) {
  const head = ["mode", "wallet", "timestamp_utc", "side", "dex", "token_symbol", "token_address", "pool_address",
    "executed_price_usd", "benchmark_1m_open_usd", "slippage_bps", "volume_usd", "hidden_cost_usd", "tx_hash", "solscan_url"];
  const rows = [...data.fills].sort((a, b) => a.timestampMs - b.timestampMs).map((f) => [
    demo ? "demo_illustrative_not_real_trades" : "live", data.wallet, new Date(f.timestampMs).toISOString(),
    f.kind, f.dex, f.assetSymbol ?? "", f.assetAddress, f.poolAddress, f.executedPriceUsd, f.benchmarkPriceUsd,
    f.slippageBps, f.volumeUsd, f.costUsd, f.txHash ?? "",
    demo || !f.txHash ? "" : `https://solscan.io/tx/${f.txHash}`,
  ].map(csvCell).join(","));
  download(`${demo ? "DEMO-" : ""}fillcheck-${demo ? "demo" : short(data.wallet).replace("…", "-")}.csv`,
    [head.join(","), ...rows].join("\n") + "\n", "text/csv");
  $("actionStatus").textContent = `CSV saved (${data.fills.length} fills)`;
}
function exportJson(data, demo) {
  download(`${demo ? "DEMO-" : ""}fillcheck-${demo ? "demo" : short(data.wallet).replace("…", "-")}.json`,
    JSON.stringify({ exportedBy: "FillCheck", attribution: "Data by CoinGecko; calculations are FillCheck's own", ...data }, null, 2),
    "application/json");
  $("actionStatus").textContent = "JSON saved";
}
async function copyShareLink() {
  const url = `${location.origin}${location.pathname}?wallet=${encodeURIComponent(current.wallet)}`;
  try {
    await navigator.clipboard.writeText(url);
    $("actionStatus").textContent = "Share link copied";
  } catch {
    $("actionStatus").textContent = url; // clipboard blocked: show it to copy by hand
  }
}

/* ---------------- render / states ---------------- */

function renderEmpty(data) {
  const reasons = Object.entries(data.skipped?.reasons ?? {})
    .map(([r, n]) => `${n} × ${r.replaceAll("_", " ")}`).join(", ");
  $("results").hidden = true;
  const el = $("emptyState");
  el.hidden = false;
  el.innerHTML = data.tradesReturned === 0
    ? `<h3>No DEX trades found for this wallet</h3>
       <p>CoinGecko's onchain API returned <strong>zero trades</strong> for
       <span class="mono">${esc(data.wallet)}</span>. That usually means the wallet has never traded on a
       Solana DEX the API indexes, or it is a token/program address rather than a trader.
       There is nothing to autopsy — and FillCheck will not invent a receipt for an empty wallet.
       Try one of the public example wallets above.</p>`
    : `<h3>${plural(data.tradesReturned, "trade", "trades")} found, none analyzable</h3>
       <p>Every returned trade had to be skipped${reasons ? ` (${esc(reasons)})` : ""} — for example when the
       traded asset is not the pool's base token, so the pool's USD candles price a different token.
       Skipped is skipped: no benchmark was guessed to fill the page. Try another wallet.</p>`;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
}

function render(data) {
  const demo = data.mode === "demo";
  current = data;
  showAllFills = false;
  $("sideFilter").value = "all"; $("sortSelect").value = "time-desc"; $("costlyOnly").checked = false;
  $("demoBanner").hidden = !demo;
  if (demo) showInfo("");
  if (!data.fills?.length) { renderEmpty(data); return; }
  $("emptyState").hidden = true;
  $("results").hidden = false;
  const s = data.summary;
  renderReceipt(data, demo);
  renderKpis(data);
  renderHistogram(data);
  renderCumulative(data);
  $("byDex").innerHTML = barRows(s.byDex, (b) => b.key) + `
    <h4 class="mini-head">Entries vs exits</h4>` + s.bySide.map((d) => `
    <div class="bar-row">
      <div class="bar-name"><span class="bar-title kind-${esc(d.kind)}">${d.kind === "buy" ? "BUYS" : "SELLS"}</span>
        <div class="bar-sub">${plural(d.trades, "trade", "trades")} · ${esc(usd(d.volumeUsd))} vol</div></div>
      <div class="bar-sub side-note">median ${esc(bps(d.medianBps))}</div>
      <div class="bar-val ${cls(d.netCostUsd)}">${esc(usd(d.netCostUsd))}<div class="bar-sub">${esc(bps(d.avgSlippageBps))} avg</div></div>
    </div>`).join("");
  const tokens = [...s.byToken].sort((a, b) => Math.abs(b.netCostUsd) - Math.abs(a.netCostUsd));
  // Two mints can share a symbol (memecoins do this constantly) — when they
  // do, show enough of the mint to tell them apart instead of looking buggy.
  const symbolCounts = {};
  for (const b of s.byToken) if (b.symbol) symbolCounts[b.symbol] = (symbolCounts[b.symbol] ?? 0) + 1;
  $("byToken").innerHTML = barRows(tokens.slice(0, 8), (b) =>
    !b.symbol ? short(b.key) : symbolCounts[b.symbol] > 1 ? `${b.symbol} · ${b.key.slice(0, 4)}…` : b.symbol);
  $("byTokenSub").textContent = tokens.length > 8
    ? `top 8 of ${tokens.length} by |net cost| — all of them in the CSV/JSON export` : "";
  const worst = s.worstFills.filter((f) => f.costUsd > 0);
  $("worstTable").innerHTML = TABLE_HEAD + `<tbody>${fillRows(worst, demo) ||
    `<tr><td colspan="10" class="empty">No analyzed fill was worse than its benchmark in dollar terms.</td></tr>`}</tbody>`;
  const reasons = Object.entries(data.skipped?.reasons ?? {}).map(([r, n]) => `${n} × ${r.replaceAll("_", " ")}`).join(", ");
  $("fillsMeta").textContent =
    `${data.tradesReturned} trades returned by CoinGecko · ${s.tradesAnalyzed} analyzed · ${data.skipped?.total ?? 0} skipped${reasons ? ` (${reasons})` : ""}.` +
    (demo ? " Illustrative demo data — not real trades." : " Benchmark = pool 1-minute candle open (USD). Data by CoinGecko.");
  renderFillsTable();
  $("results").scrollIntoView({ behavior: "smooth", block: "start" });
}

let loadingTimer = null;
function setLoading(on, live) {
  const el = $("loading");
  el.hidden = !on;
  document.querySelectorAll("#analyzeBtn, #demoBtn, .example").forEach((b) => { b.disabled = on || (b.classList.contains("example") && !serverHasKey); });
  clearInterval(loadingTimer);
  if (!on) return;
  $("loadingNote").textContent = live
    ? "Fetching the wallet's DEX trades, then 1-minute candles for every pool it touched. A quiet wallet takes a second or two; a hyperactive one spans 50+ pools, and dozens of CoinGecko calls can take 15–20 seconds. No fake progress bar; the clock is real."
    : "Building the clearly-labeled illustrative demo.";
  const t0 = Date.now();
  const tick = () => { $("loadingElapsed").textContent = `${((Date.now() - t0) / 1000).toFixed(1)}s`; };
  tick();
  loadingTimer = setInterval(tick, 100);
}

async function run(fn, live = true) {
  showError("");
  setLoading(true, live);
  try { render(await fn()); }
  catch (e) {
    showError(`${e.message} — nothing was estimated in its place. Check the address, or try again in a moment if the upstream API is busy.`);
  } finally { setLoading(false); }
}

function analyze(wallet) {
  if (!isAddr(wallet)) { showError("That does not look like a Solana address (base58, 32–44 characters)."); return; }
  if (!serverHasKey) { showError("Live mode needs COINGECKO_API_KEY on the server (see README). Demo mode works without it."); return; }
  $("walletInput").value = wallet;
  history.replaceState(null, "", `?wallet=${encodeURIComponent(wallet)}`); // the URL is the share link
  run(() => loadJson(`/api/analyze?wallet=${encodeURIComponent(wallet)}`));
}

$("analyzeForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  analyze($("walletInput").value.trim());
});
document.querySelectorAll(".example").forEach((b) =>
  b.addEventListener("click", () => analyze(b.dataset.wallet)));
$("demoBtn").addEventListener("click", () => {
  history.replaceState(null, "", location.pathname);
  run(() => loadJson("/api/sample"), false);
});
for (const id of ["sideFilter", "sortSelect", "costlyOnly"]) {
  $(id).addEventListener("change", () => { showAllFills = false; renderFillsTable(); });
}
$("showAllBtn").addEventListener("click", () => { showAllFills = !showAllFills; renderFillsTable(); });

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
    if (serverHasKey) analyze(w);
  } else if (w) {
    showError("The wallet in this link does not look like a Solana address (base58, 32–44 characters).");
  }
});
