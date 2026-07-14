# SQL → Python Buddy™

Convert **any SQL** — CTEs, window functions, `CASE`, subqueries, set operations —
into runnable **Python (pandas) / PySpark / SQLAlchemy / sqlite3**, and back
(`PySpark → SQL`) — with **in-browser verification that proves the output
matches**. Built for learning and for copy-paste-safe production code.

> © 2026 Kabir Rajbhandari. All rights reserved. "SQL → Python Buddy" is a trademark of Kabir Rajbhandari.

## Why it's different

Most converters just *guess* a translation. This one **proves** it:

- **DuckDB engine (offline, 100% accurate).** For any SQL, it emits Python that
  runs your query verbatim through DuckDB → a pandas DataFrame. Correct **by
  construction**, works with no internet, no API key.
- **Adversarial verification.** Before showing ✅, it re-runs both sides on
  auto-generated hostile datasets (NULLs, duplicate keys, ties) and requires
  they agree on *all* of them. If the idiomatic translation diverges, it
  auto-falls back to the guaranteed engine.
- **Two-tier validation.** Instant lint + the real DuckDB parser catch broken
  SQL and block conversion with a clear "fix & resubmit" message.
- **Output preview.** See the actual result rows your query returns, not just a
  green checkmark.
- **✦ AI mode (optional).** Claude translates to idiomatic pandas/PySpark/Polars
  with line-by-line explanations and an auto-repair loop — gated behind a Pro
  tier (see `MONETIZATION.md`).

## Run it locally

```bash
node server.js
# → http://localhost:5188
```

That's it — no build step, no dependencies (pure Node stdlib). The offline
engine + verification work immediately. For ✦ AI mode, set an Anthropic key:

```bash
ANTHROPIC_API_KEY=sk-ant-… node server.js
```

## Deploy

- **Free / static** (offline engine only, no server): host `index.html` +
  `vendor/` on Netlify / Cloudflare Pages / GitHub Pages — see `DEPLOY.md`.
- **Full (with hosted AI + Pro billing):** run `server.js` on a Node host and
  configure Stripe — see `MONETIZATION.md`.

## Architecture

| File | Role |
|---|---|
| `index.html` | The whole app — UI, offline regex + DuckDB engines, verification, validation |
| `server.js` | Pure-stdlib backend — Claude proxy, free-trial metering, Stripe billing |
| `vendor/duckdb/` | Vendored DuckDB-WASM so verification runs fully offline |

Run the built-in release checklist in the browser console before shipping:

```js
__selfTest()   // → 32-check regression suite
```

## Tech

Single-file HTML app · DuckDB-WASM · Pyodide · Claude API (structured outputs) ·
Stripe (REST, no SDK) · zero build step, zero npm dependencies.
