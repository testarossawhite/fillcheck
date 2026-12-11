// FillCheck server — zero-dependency Node (>=20, built/tested on Node 24).
// Serves the static frontend and delegates every /api/* route to
// api-core.mjs, the same code the Vercel serverless function runs, so
// COINGECKO_API_KEY never reaches the browser or the repo on any host.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { handleApiSafely, sendJson, hasApiKey } from "./api-core.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC = join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;
    if (await handleApiSafely(req, res, url)) return;
    if (req.method !== "GET") return sendJson(res, 405, { error: "GET only" });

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
    sendJson(res, 500, { error: e.message ?? "Internal error", code: e.code ?? null });
  }
});

server.listen(PORT, () => {
  console.log(`FillCheck listening on http://localhost:${PORT} (mode: ${hasApiKey() ? "live" : "demo-only, no COINGECKO_API_KEY"})`);
});
