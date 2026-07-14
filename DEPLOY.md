# Putting SQL → Python Buddy online (static, free)

This deploys the app as a **static site**. Everything that runs in the browser
works: converting *any* SQL (incl. CTEs, window functions, CASE, subqueries) to
runnable Python/PySpark via the built-in **DuckDB engine**, full in-browser
**verification** (base + adversarial edge-case datasets), the example library,
and the `.py` / `.sql` downloads.

**What is NOT in a static deploy:** ✦ AI mode (Claude translate + auto-repair).
That needs the Node backend (`server.js`) and an Anthropic API key, which can't
live on a static host. The app detects there's no backend and simply hides the
AI button — the offline engine already produces correct, copy-paste-safe code.

---

## What to upload

Upload these two items, keeping the folder structure intact:

```
index.html
vendor/                         (the whole folder, ~77 MB — the DuckDB engine)
  duckdb/
    duckdb-eh.wasm
    duckdb-mvp.wasm
    duckdb-browser-eh.worker.js
    duckdb-browser-mvp.worker.js
    esm/{duckdb,arrow,tslib,flatbuffers}.mjs
```

**Do NOT upload** `server.js`, `DEPLOY.md`, or any `.anthropic-key` file — they
aren't needed for the static site, and the key file must never be public.
(There is currently no `.anthropic-key` in this folder, so nothing to leak.)

---

## Option 1 — Netlify Drop (fastest, no account commands)

1. Go to <https://app.netlify.com/drop>.
2. Drag the `sql-to-python` folder onto the page (it can contain `server.js`;
   Netlify just ignores it).
3. You get a live `https://random-name.netlify.app` URL. Done.
4. (Optional) In the site settings you can rename it or attach a custom domain.

## Option 2 — Cloudflare Pages

1. Push this folder to a GitHub repo.
2. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git**.
3. Build command: *none*. Build output directory: `/` (the repo root, where
   `index.html` is). Deploy.

## Option 3 — GitHub Pages

1. Put `index.html` + `vendor/` in a repo (e.g. at the root, or in `/docs`).
2. Repo **Settings → Pages → Source: Deploy from a branch**, pick `main` and
   `/ (root)` (or `/docs`).
3. Your site appears at `https://<user>.github.io/<repo>/`.
   The app uses relative paths, so a sub-path URL works fine.

---

## Notes

- **Internet is still required at runtime** for two CDN-loaded pieces: the
  DuckDB *verification* falls back to local vendored files (offline-capable),
  but the *idiomatic-pandas* cross-check loads **Pyodide** from a CDN. Online
  visitors have internet, so this is a non-issue in a web deployment.
- **First verify is slow** (~20 s) while Pyodide downloads; it's cached after.
- **MIME types:** the major hosts above serve `.wasm` and `.mjs` correctly. If
  you self-host with a custom server, ensure `.wasm → application/wasm` and
  `.mjs → text/javascript`.
- **Want AI online too?** That's a different setup: deploy `server.js` to a Node
  host (Render / Railway / Fly), set `ANTHROPIC_API_KEY` as a secret, and add
  rate-limiting + disable the in-app key entry first. Ask and I'll prep it.
