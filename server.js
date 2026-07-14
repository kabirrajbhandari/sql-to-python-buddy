// SQL → Python Buddy™  —  Copyright © 2026 Kabir Rajbhandari. All rights reserved.
// "SQL → Python Buddy" is a trademark of Kabir Rajbhandari.
//
// SQL <-> Python/PySpark Buddy — Phase 1 AI conversion core.
// Pure Node stdlib (no deps). Serves the static app and proxies to Claude
// with structured output. The Anthropic API key lives ONLY here, never in
// the browser. If no key is configured, /api/health reports ai:false and the
// frontend falls back to its built-in regex engine.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 5188;
const DIR = __dirname;

// ---- Monetization config (all optional; billing is off until configured) ---
// Model: the offline engine is free forever (static, no server). This server
// powers ✦ AI mode — the paid "Pro" tier — with a small free trial so people
// can taste it before subscribing.
const PROD            = /^(1|true|prod|production)$/i.test(process.env.SQLBUDDY_PROD || "");
const FREE_AI_DAILY   = parseInt(process.env.SQLBUDDY_FREE_AI_DAILY || "5", 10);   // free AI conversions/day per IP
// In-app key entry is a localhost convenience; NEVER allow it on a public host
// (a visitor could overwrite the shared key). Off in prod unless explicitly set.
const ALLOW_KEY_ENTRY = process.env.SQLBUDDY_ALLOW_KEY_ENTRY
  ? /^(1|true|yes)$/i.test(process.env.SQLBUDDY_ALLOW_KEY_ENTRY) : !PROD;
// Stripe (REST, no SDK). Billing endpoints return 501 until these are set.
const STRIPE_SECRET_KEY     = process.env.STRIPE_SECRET_KEY || "";
const STRIPE_PRICE_ID       = process.env.STRIPE_PRICE_ID || "";        // price_… (subscription or one-time)
const STRIPE_MODE           = process.env.STRIPE_MODE || "subscription"; // subscription | payment
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";
const PRO_PRICE_LABEL       = process.env.SQLBUDDY_PRICE_LABEL || "$9/mo";
const APP_URL               = process.env.SQLBUDDY_APP_URL || `http://localhost:${PORT}`;
const billingConfigured = () => !!(STRIPE_SECRET_KEY && STRIPE_PRICE_ID);

// ---- License store (Pro tokens) — file-backed, pure stdlib -----------------
// A paid checkout mints a random token; the browser stores it and sends it as
// `Authorization: Bearer <token>` with AI requests. { token: {plan, created,
// session} }  plus  pendingBySession: { session_id: token } for post-checkout
// claim by the success page.
const LIC_PATH = path.join(DIR, ".licenses.json");
function loadLicenses() {
  try { return JSON.parse(fs.readFileSync(LIC_PATH, "utf8")); } catch { return { tokens: {}, bySession: {} }; }
}
function saveLicenses(db) {
  try { fs.writeFileSync(LIC_PATH, JSON.stringify(db, null, 2)); try { fs.chmodSync(LIC_PATH, 0o600); } catch {} } catch {}
}
function mintLicense(sessionId, plan) {
  const db = loadLicenses();
  const token = "pro_" + crypto.randomBytes(24).toString("hex");
  db.tokens = db.tokens || {}; db.bySession = db.bySession || {};
  db.tokens[token] = { plan: plan || "pro", created: new Date().toISOString(), session: sessionId || null };
  if (sessionId) db.bySession[sessionId] = token;
  saveLicenses(db);
  return token;
}
function isProToken(token) {
  if (!token) return false;
  const db = loadLicenses();
  return !!(db.tokens && db.tokens[token]);
}
function bearer(req) {
  const h = req.headers["authorization"] || "";
  const m = /^Bearer\s+(\S+)/i.exec(h);
  return m ? m[1] : null;
}

// ---- Free-trial metering (in-memory, per-IP per-day) -----------------------
const usageMap = new Map();  // "ip|YYYY-MM-DD" -> count
function today() { return new Date().toISOString().slice(0, 10); }
function clientIp(req) {
  return (req.headers["x-forwarded-for"] || "").split(",")[0].trim()
    || req.socket.remoteAddress || "unknown";
}
function usageFor(req) {
  return usageMap.get(clientIp(req) + "|" + today()) || 0;
}
function consumeFreeAI(req) {
  const k = clientIp(req) + "|" + today();
  usageMap.set(k, (usageMap.get(k) || 0) + 1);
}
// entitlement for an AI request: Pro token bypasses the meter; otherwise the
// free daily trial applies. Returns {allowed, pro, used, limit, remaining}.
function entitlement(req) {
  const pro = isProToken(bearer(req));
  const used = usageFor(req), limit = FREE_AI_DAILY, remaining = Math.max(0, limit - used);
  return { pro, allowed: pro || used < limit, used, limit, remaining };
}

// Model is configurable; defaults to Claude Opus 4.8 (most capable).
// Set SQLBUDDY_MODEL=claude-sonnet-4-6 for a faster/cheaper option.
const MODEL = process.env.SQLBUDDY_MODEL || "claude-opus-4-8";
const EFFORT = process.env.SQLBUDDY_EFFORT || "medium"; // low | medium | high

function resolveApiKey() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY.trim();
  // convenience: a local key file (one line), e.g. for desktop use
  try {
    const p = path.join(DIR, ".anthropic-key");
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf8").trim();
  } catch {}
  return null;
}

// ---- structured-output schema (drives the teaching JSON) -------------------
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    code: {
      type: "string",
      description:
        "The complete, runnable translated code in the target language. Include imports / session setup as needed. NO markdown fences.",
    },
    target_language: {
      type: "string",
      description: "Human label of the target, e.g. 'PySpark', 'pandas', 'SQL'.",
    },
    summary: {
      type: "string",
      description: "One or two plain-English sentences on what the code does.",
    },
    steps: {
      type: "array",
      description: "Ordered teaching steps mapping source constructs to target constructs.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          source: { type: "string", description: "The source snippet / clause." },
          target: { type: "string", description: "The equivalent target snippet." },
          explanation: {
            type: "string",
            description: "Why they correspond; depth tuned to the learner level.",
          },
        },
        required: ["source", "target", "explanation"],
      },
    },
    concepts: {
      type: "array",
      items: { type: "string" },
      description: "Key concepts the learner should take away.",
    },
    caveats: {
      type: "array",
      items: { type: "string" },
      description: "Edge cases, dialect differences, NULL/type gotchas. Empty array if none.",
    },
    confidence: {
      type: "string",
      enum: ["high", "medium", "low"],
      description: "Confidence the translation is correct and idiomatic.",
    },
  },
  required: ["code", "target_language", "summary", "steps", "concepts", "caveats", "confidence"],
};

const SYSTEM = `You are SQL ↔ Python Buddy — an expert polyglot data engineer and a patient teacher.
You translate code between SQL and the Python data ecosystem — pandas, plain Python, PySpark, Polars, Snowpark — and dbt models (SQL + Jinja), in either direction, at any complexity from beginner basics to expert level (CTEs, window functions, recursive queries, UDFs, complex multi-table joins, pivots/unpivots, set operations).
You are fluent in SQL dialects (PostgreSQL, MySQL, SQL Server / T-SQL, BigQuery Standard SQL, Snowflake, Spark SQL, SQLite, ANSI). When a dialect is given, honor its exact functions and syntax (e.g. BigQuery <code>ARRAY_AGG</code>, Snowflake <code>QUALIFY</code>, Postgres <code>::</code> casts) — for the source when parsing, and for the target when emitting SQL.

Rules:
- Return your answer ONLY through the provided JSON schema.
- "code" must be COMPLETE, SELF-CONTAINED, and runnable as-is — copy-paste into a fresh file and it executes. That means:
  • every import the code uses, at the top (pandas as pd, numpy as np, SparkSession, etc.);
  • engine/session/connection setup where the target needs it (e.g. SparkSession.builder...getOrCreate());
  • data loading for EVERY source table, named EXACTLY as in the SQL, via pd.read_csv("<table>.csv") (pandas/Polars) or the Spark equivalent — one load line per table; do NOT assume a DataFrame already exists;
  • a final result assigned to a variable named df (and a print(df) / df.show()).
- NO markdown code fences. NO ellipses ("...") and NO placeholder comments like "# your logic here" — emit the real, full logic.
- Produce the MOST IDIOMATIC construct in the target language (real window functions, pandas groupby/transform/merge, Spark Window specs, etc.) — not a naive line-by-line port.
- The executed output must MATCH the SQL exactly: same column names AND order, same rows, the same row order when the SQL has ORDER BY (add explicit tie-breakers so the order is deterministic), the same rounding, and the same NULL/dtype handling.
- Tailor explanation depth to the learner level:
  - Beginner: verbose and gentle, define jargon, short steps.
  - Intermediate: concise, assume fundamentals.
  - Expert: terse and idiomatic; note performance, lazy evaluation, and dialect nuances.
- In "caveats", flag dialect-specific behavior, NULL handling, type coercion, ordering guarantees, and anything that could change results between the two.
- If the source has an error or is ambiguous, translate the most likely intent and say so in caveats.
- Keep "steps" focused on the meaningful construct-to-construct mappings, not every token.`;

// Single place that talks to the Messages API with our structured-output schema.
// Both the translate and the repair flows go through here.
function anthropicMessages(apiKey, system, userText) {
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: 8000,
    system,
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: userText }],
  });

  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body,
  }).then(async (r) => {
    const text = await r.text();
    if (!r.ok) {
      let msg = text;
      try {
        msg = JSON.parse(text).error?.message || text;
      } catch {}
      const err = new Error(msg);
      err.status = r.status;
      throw err;
    }
    const data = JSON.parse(text);
    // structured outputs guarantee the first text block is valid JSON
    const block = (data.content || []).find((b) => b.type === "text");
    if (!block) throw new Error("No text block in model response");
    return {
      result: JSON.parse(block.text),
      model: data.model,
      usage: data.usage,
      stop_reason: data.stop_reason,
    };
  });
}

// ---- Step 6: server-side conversion cache --------------------------------
// In-memory LRU so identical AI conversions across sessions don't re-hit
// Anthropic (saves latency + cost). Bounded; resets on restart.
const AI_CACHE = new Map();
const AI_CACHE_CAP = 300;
function cacheHash(obj) {
  const s = JSON.stringify(obj);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return "h" + (h >>> 0).toString(36) + ":" + s.length;
}
function aiCacheGet(key) {
  if (!AI_CACHE.has(key)) return null;
  const v = AI_CACHE.get(key);
  AI_CACHE.delete(key); AI_CACHE.set(key, v); // refresh LRU position
  return v;
}
function aiCachePut(key, val) {
  AI_CACHE.set(key, val);
  while (AI_CACHE.size > AI_CACHE_CAP) AI_CACHE.delete(AI_CACHE.keys().next().value);
}

function callClaude(apiKey, { source, from, to, level, dialect }) {
  const dialectLine = dialect ? `SQL dialect: ${dialect} (apply it to the SQL side — source parsing and/or SQL output).\n` : "";
  const userText = `Translate the following ${from} to ${to}.
Learner level: ${level}.
${dialectLine}
--- SOURCE (${from}) ---
${source}`;
  return anthropicMessages(apiKey, SYSTEM, userText);
}

// ---- Step 3: auto-repair --------------------------------------------------
// The browser executed both sides (SQL via DuckDB, code via Pyodide) and the
// rows did NOT match. We hand Claude the full picture and ask for a corrected
// translation whose output is identical.
const REPAIR_SYSTEM = `You are SQL ↔ Python Buddy in REPAIR mode.
A previous translation was EXECUTED on sample data and its output did NOT match the source SQL's output.
You receive: the original SQL, the previous target code, the SQL engine's output rows, the previous code's output rows (or its runtime error), and a short diff describing the mismatch.
Your job: return CORRECTED target code in the SAME target language whose executed output is IDENTICAL to the SQL output — same rows, same column names, and the same row order when the query has an ORDER BY.
Rules:
- Return ONLY through the provided JSON schema. "code" must be complete and runnable, NO markdown fences.
- Diagnose and fix the REAL cause: wrong/duplicated joins, missing DISTINCT, wrong group keys, window/rank tie-breaks, rounding, column naming or ordering, NULL handling, dtype/coercion, off-by-one limits.
- Do not merely restate the previous code — change what was wrong.
- In "caveats", state precisely what you changed and why it now matches.
- Keep "steps" focused on the corrected mappings.`;

function callClaudeRepair(apiKey, p) {
  const dialectLine = p.dialect ? `SQL dialect: ${p.dialect}.\n` : "";
  const userText = `The following ${p.to} translation produced results that do NOT match the source SQL when both were run on the same sample data. Fix it.

--- ORIGINAL SQL ---
${p.source}

Target language: ${p.to}
Learner level: ${p.level || "Intermediate"}
${dialectLine}
--- PREVIOUS ${p.to} CODE (wrong output) ---
${p.code}

--- SQL ENGINE OUTPUT (first rows, JSON) ---
${p.sqlResult || "[]"}

--- PREVIOUS CODE OUTPUT (first rows or error) ---
${p.pyResult || "(no output)"}

--- DIFF ---
${p.diff || "(rows differ)"}

Return corrected ${p.to} code whose executed output is identical to the SQL output.`;
  return anthropicMessages(apiKey, REPAIR_SYSTEM, userText);
}

// ---- Stripe (REST, no SDK) -------------------------------------------------
function stripeForm(obj, prefix, out) {
  out = out || [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v && typeof v === "object") stripeForm(v, key, out);
    else out.push(encodeURIComponent(key) + "=" + encodeURIComponent(v));
  }
  return out;
}
function stripeCreateCheckout() {
  const body = stripeForm({
    mode: STRIPE_MODE,
    "line_items": [{ price: STRIPE_PRICE_ID, quantity: 1 }],
    success_url: `${APP_URL}/?upgrade=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${APP_URL}/?upgrade=cancel`,
    allow_promotion_codes: "true",
  }).join("&");
  return fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + STRIPE_SECRET_KEY,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  }).then(async (r) => {
    const text = await r.text();
    if (!r.ok) { const e = new Error(safeStripeErr(text)); e.status = r.status; throw e; }
    return JSON.parse(text);
  });
}
function safeStripeErr(text) { try { return JSON.parse(text).error?.message || "Stripe error"; } catch { return "Stripe error"; } }

// Verify a Stripe webhook signature without the SDK.
// Header: "t=<ts>,v1=<sig>"; sig = HMAC-SHA256(secret, `${ts}.${rawBody}`).
function verifyStripeSignature(rawBody, sigHeader, secret) {
  if (!sigHeader || !secret) return false;
  const parts = Object.fromEntries(sigHeader.split(",").map((kv) => kv.split("=")));
  const ts = parts.t, v1 = parts.v1;
  if (!ts || !v1) return false;
  const expected = crypto.createHmac("sha256", secret).update(ts + "." + rawBody).digest("hex");
  try { return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1)); } catch { return false; }
}

// ---- static file serving ---------------------------------------------------
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function serveStatic(req, res) {
  let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  if (urlPath === "/") urlPath = "/index.html";
  const full = path.join(DIR, path.normalize(urlPath));
  if (!full.startsWith(DIR)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  // Never serve dotfiles (secrets: .anthropic-key, .licenses.json) or the
  // server source — only static app assets.
  const rel = path.relative(DIR, full);
  if (rel.split(/[\\/]/).some((seg) => seg.startsWith(".")) || rel === "server.js") {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    return;
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(full)] || "application/octet-stream" });
    res.end(buf);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 1e6) reject(new Error("Body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = (req.url || "").split("?")[0];

  if (url === "/api/health") {
    const ent = entitlement(req);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      ai: !!resolveApiKey(), model: MODEL,
      billing: billingConfigured(), priceLabel: PRO_PRICE_LABEL,
      pro: ent.pro, freeUsed: ent.used, freeLimit: ent.limit,
      allowKeyEntry: ALLOW_KEY_ENTRY,
    }));
    return;
  }

  // Usage / entitlement for the current caller (Pro token or free-trial meter).
  if (url === "/api/usage") {
    const ent = entitlement(req);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ pro: ent.pro, used: ent.used, limit: ent.limit, remaining: ent.remaining, billing: billingConfigured(), priceLabel: PRO_PRICE_LABEL }));
    return;
  }

  if (url === "/api/convert" && req.method === "POST") {
    const apiKey = resolveApiKey();
    if (!apiKey) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "AI not configured (set ANTHROPIC_API_KEY)" }));
      return;
    }
    // Paywall: Pro tokens are unlimited; everyone else gets FREE_AI_DAILY/day.
    const ent = entitlement(req);
    if (!ent.allowed) {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `Free daily limit reached (${ent.limit}/day). Upgrade to Pro for unlimited AI conversions.`, upgrade: true, used: ent.used, limit: ent.limit, priceLabel: PRO_PRICE_LABEL, billing: billingConfigured() }));
      return;
    }
    try {
      const payload = JSON.parse(await readBody(req));
      if (!payload.source || !payload.from || !payload.to) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Missing source/from/to" }));
        return;
      }
      const req4 = {
        source: payload.source,
        from: payload.from,
        to: payload.to,
        level: payload.level || "Intermediate",
        dialect: payload.dialect || "",
      };
      const key = cacheHash(req4);
      const cached = aiCacheGet(key);
      if (cached) {
        // a cache hit costs us nothing, so it doesn't spend a free credit
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...cached, cached: true, pro: ent.pro, freeRemaining: ent.remaining }));
        return;
      }
      const out = await callClaude(apiKey, req4);
      aiCachePut(key, out);
      if (!ent.pro) consumeFreeAI(req);   // only a real AI call spends a credit
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...out, pro: ent.pro, freeRemaining: ent.pro ? null : Math.max(0, ent.remaining - 1) }));
    } catch (e) {
      res.writeHead(e.status && e.status < 500 ? e.status : 502, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ error: e.message || "Conversion failed" }));
    }
    return;
  }

  if (url === "/api/repair" && req.method === "POST") {
    const apiKey = resolveApiKey();
    if (!apiKey) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "AI not configured (set ANTHROPIC_API_KEY)" }));
      return;
    }
    const ent = entitlement(req);
    if (!ent.allowed) {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `Free daily limit reached (${ent.limit}/day). Upgrade to Pro.`, upgrade: true, priceLabel: PRO_PRICE_LABEL, billing: billingConfigured() }));
      return;
    }
    try {
      const p = JSON.parse(await readBody(req));
      if (!p.source || !p.code) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Missing source/code" }));
        return;
      }
      const out = await callClaudeRepair(apiKey, {
        source: p.source,
        code: p.code,
        to: p.to || "Python (pandas)",
        level: p.level || "Intermediate",
        dialect: p.dialect || "",
        sqlResult: p.sqlResult || "",
        pyResult: p.pyResult || "",
        diff: p.diff || "",
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(e.status && e.status < 500 ? e.status : 502, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ error: e.message || "Repair failed" }));
    }
    return;
  }

  // ---- in-app key entry: save (and validate) the Anthropic key ------------
  // Lets the user enable AI from the browser instead of editing env/files.
  // Localhost dev convenience; the key is written to .anthropic-key and is
  // only ever sent from here to Anthropic — never back to the browser.
  if (url === "/api/set-key" && req.method === "POST") {
    // Public-host safety: never let a visitor set the shared server key.
    if (!ALLOW_KEY_ENTRY) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ai: false, error: "In-app key entry is disabled on this deployment." }));
      return;
    }
    try {
      const p = JSON.parse(await readBody(req));
      const key = (p.key || "").trim();
      const keyPath = path.join(DIR, ".anthropic-key");

      // empty key → remove it (disable AI)
      if (!key) {
        try { if (fs.existsSync(keyPath)) fs.unlinkSync(keyPath); } catch {}
        if (process.env.ANTHROPIC_API_KEY) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ai: true, note: "env ANTHROPIC_API_KEY still set" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ai: false }));
        return;
      }

      if (!/^sk-ant-/.test(key)) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ ai: false, error: "That doesn't look like an Anthropic key (expected sk-ant-…)." }));
        return;
      }

      // Validate with a tiny live call before persisting, so a bad key
      // fails fast in the UI rather than on the first conversion.
      try {
        await validateKey(key);
      } catch (e) {
        res.writeHead(e.status && e.status < 500 ? e.status : 502, { "content-type": "application/json" });
        res.end(JSON.stringify({ ai: false, error: e.message || "Key validation failed" }));
        return;
      }

      try {
        fs.writeFileSync(keyPath, key + "\n", { encoding: "utf8" });
        try { fs.chmodSync(keyPath, 0o600); } catch {}
      } catch (e) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ai: false, error: "Could not save key: " + e.message }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ai: true, model: MODEL }));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ ai: false, error: e.message || "Bad request" }));
    }
    return;
  }

  // ---- Billing: start a Stripe Checkout for the Pro upgrade ---------------
  if (url === "/api/checkout" && req.method === "POST") {
    if (!billingConfigured()) {
      res.writeHead(501, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Billing is not configured on this server (set STRIPE_SECRET_KEY + STRIPE_PRICE_ID)." }));
      return;
    }
    try {
      const session = await stripeCreateCheckout();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ url: session.url, id: session.id }));
    } catch (e) {
      res.writeHead(e.status && e.status < 500 ? e.status : 502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message || "Could not start checkout" }));
    }
    return;
  }

  // ---- Billing: Stripe webhook → mint a Pro license on successful payment -
  if (url === "/api/stripe-webhook" && req.method === "POST") {
    const raw = await readBody(req);
    if (!verifyStripeSignature(raw, req.headers["stripe-signature"], STRIPE_WEBHOOK_SECRET)) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid signature" }));
      return;
    }
    try {
      const evt = JSON.parse(raw);
      if (evt.type === "checkout.session.completed") {
        const s = evt.data.object;
        // idempotent: reuse an existing token for this session if present
        const db = loadLicenses();
        if (!(db.bySession && db.bySession[s.id])) mintLicense(s.id, "pro");
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ received: true }));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message || "Bad webhook" }));
    }
    return;
  }

  // ---- Billing: the success page claims its Pro token by session id -------
  if (url === "/api/claim" && req.method === "GET") {
    const q = new URLSearchParams((req.url || "").split("?")[1] || "");
    const sid = q.get("session_id");
    const db = loadLicenses();
    const token = sid && db.bySession ? db.bySession[sid] : null;
    if (!token) {
      // webhook may not have arrived yet — tell the client to retry briefly
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ pending: true }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ token, plan: db.tokens[token].plan }));
    return;
  }

  serveStatic(req, res);
});

// Cheap auth check: 1-token call. 401/403 → bad key; other errors bubble up.
function validateKey(apiKey) {
  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    }),
  }).then(async (r) => {
    if (r.ok) return true;
    const text = await r.text();
    let msg = text;
    try { msg = JSON.parse(text).error?.message || text; } catch {}
    if (r.status === 401 || r.status === 403) {
      const err = new Error("Invalid API key — Anthropic rejected it.");
      err.status = 400;
      throw err;
    }
    // e.g. 429 rate-limit or 400 max_tokens quirk: the key itself authenticated,
    // so treat anything that isn't an auth failure as "key is usable".
    if (r.status === 429) return true;
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  });
}

server.listen(PORT, () => {
  const hasKey = !!resolveApiKey();
  console.log(`SQL Buddy on http://localhost:${PORT}  (AI: ${hasKey ? "on, " + MODEL : "off — set ANTHROPIC_API_KEY"})`);
});
