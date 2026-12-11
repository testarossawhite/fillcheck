// Vercel serverless entry point: every /api/* route, handled by the same
// api-core.mjs the long-lived Node server runs. The static frontend is
// served from public/ by Vercel; COINGECKO_API_KEY comes from the project
// environment variables in the dashboard and stays server-side.
//
// Duration: a hyperactive wallet takes 18-24s of live CoinGecko calls
// (45-63 upstream requests, 12 in flight). Vercel Hobby functions on
// Fluid compute run up to 300s, so vercel.json pins maxDuration to 300
// rather than trusting a default that could change under the demo.
import { handleApiSafely } from "../api-core.mjs";

export default async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (!(await handleApiSafely(req, res, url))) {
    res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "Unknown API route." }));
  }
}
