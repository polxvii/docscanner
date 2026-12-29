# CLAUDE.md — DocScanner

Client-side document scanner (CamScanner-like, no watermark) — React 18 + Vite 6, no backend / accounts / secrets; all data in the browser's IndexedDB.
Hosted on Cloudflare Pages (Git integration): push `main` → auto-deploy → https://docscanner-7lj.pages.dev (repo `github.com/polxvii/docscanner`).
Read **docs/ARCHITECTURE.md** first (flow, imaging engine, data model, account-migration checklist §10); diagrams in **docs/architecture.html** (offline); deploy in **DEPLOY.md**; quick tour in **README.md**. `scanner-app-spec.md` is the original spec — its OpenCV/CDN parts are superseded.

## Working with the owner
- The owner writes in Thai (sometimes English) — reply in Thai. **All in-app UI text is English** (no Thai strings in `src/`); OCR uses `tha+eng` because the documents are bilingual.
- The owner expects you to test it yourself instead of handing them manual steps. Verify (build + Playwright, see Gotchas), then ship; the owner does the final check on their phone (iPhone / iOS Safari — unverified).
- Standing request: **auto commit + push after each verified change** (push = deploy). Git Credential Manager (`credential.helper=manager`) has cached creds on this machine, so `git push` runs non-interactively.
- Before large or risky batches, list the options in Thai and let the owner pick. Keep labels/button sizes consistent across screens (the owner flagged mismatches before; Library's `📷 New scan / 🖼 Upload / 📄 Import PDF` is the reference).

## Hard rules
- Keep it backend-free and secret-free. The only secrets are `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` (GitHub Actions secrets for the *optional* `.github/workflows/deploy.yml`); never write their values anywhere. Use one deploy path only — Git integration is current; enabling both deploys twice.
- User data exists only in each browser (IndexedDB `docscanner` v1: `folders`, `documents`, `signatures`). Any schema change = bump `DB_VERSION` + a data-preserving `upgrade` in `src/lib/db.js`, and old Backup JSON (`src/lib/backup.js`) must still restore. Discuss with the owner first.
- Don't bring back OpenCV.js (its 11 MB WASM hung on "Loading detector" on real phones; removed 2026-07-18).
- Pages stay non-destructive: keep `originalImage` + `cropCorners` + `filter` alongside `processedImage`; re-edits re-run from the original.

## Code conventions
- No router: `src/App.jsx` `nav` state machine (`library → camera → crop → filter → editor`, `PageDetail` for one page) + a `draft` for the scan in progress.
- All state and every IndexedDB write go through `src/store/StoreContext.jsx` (`useStore()`); it catches quota errors → global "Storage is full" modal. Components don't call `db.js` directly.
- Pixel work = pure JS canvas in `src/lib/imaging.js`. Reuse `MAX_WARP_DIM` (2600) and the single `JPEG_Q` (0.95); avoid extra re-encodes (they softened pages before). In `autoDetectCorners` keep the Otsu + border-class fallback — the colour flood alone can leak.
- Annotation x/y/w/h are ratios of the page image content rect (`geometry.contentRect`); scope via `applicableAnnotations` in `src/lib/annotations.js` only. Editor and `src/lib/exporter.js` must agree (font size from height ratio). Drags update in memory and persist once on release (`onCommit`) — never write IndexedDB per pointermove.
- PDF placement: one pure `placeImageOnPage` (`geometry.js`, wrapped by `imageRectOnPaper` in `exporter.js`, mm → pt) drives both the Export dialog preview and the PDF — keep them on it. Layout = `{ mode, margin (mm), scale, x, y }`; per-page overrides `pageLayouts[page.id]`; Export settings are session memory only (no persistence).
- Heavy libs stay lazy via dynamic `import()`: `jspdf` v4 (inside `exportPdf`), `pdfjs-dist` (`lib/pdf.js`), `tesseract.js` (`lib/ocr.js`). Main chunk ≈ 234 KB.
- Plain CSS: shared primitives in `src/styles.css` (`.screen .topbar .toolbar .btn .chip .modal`…), one `.css` per component; reuse `Modal`, `PromptModal`, `Spinner`, `ImportingOverlay`, `hooks/usePinchZoom.js`. `#root` is `100dvh`; `.topbar`/`.toolbar` pad with safe-area insets.
- Commits: plain imperative English subject (`Add …`, `Fix …` — not conventional prefixes), body explains why, end with the harness Co-Authored-By line; multi-line via `git commit -F - <<'EOF'`.

## Commands
```bash
npm install
npm run dev        # Vite on :5173, LAN-exposed; camera needs HTTPS or localhost
npm run build      # → dist/ — must pass before shipping
npm run preview    # serve the production build
git add -A && git commit -F - <<'EOF' ... EOF && git push   # deploy (~1 min)
```
Node 20 (`.node-version`; Cloudflare uses `NODE_VERSION=20`, build `npm run build`, output `dist`).

## Gotchas
- The Claude preview pane / claude-in-chrome were unreliable here — verify with **Playwright headless + system Chrome** (`chromium.launch({ channel: 'chrome', headless: true })`). Playwright is *not* a dependency: `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm i -D playwright`, write throwaway `_*.mjs` in the project root, then `rm -f _*.mjs && npm uninstall playwright` before committing; snapshot `package.json` + lockfile first and `cmp` them after.
- Easiest full-flow test is the upload path (`page.setInputFiles('input[type=file][accept^="image"]', …)`): upload → crop Confirm → filter Done → assert `.page-card` (repeat in the editor for a 2-page doc). Use `waitUntil: 'domcontentloaded'` (networkidle hangs while Vite re-optimizes deps). For exports: set `navigator.canShare = undefined` in an init script to force the download path, then check a PDF by rendering it back in the page via `pdfToPageImages` from `/src/lib/pdf.js` (dev server) and measuring the non-white box. Camera: `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream` + `permissions:['camera']`. Append logs to a file as you go (a wedged renderer can hide end-of-run output). `imaging.js` needs a real canvas — test it in the browser, not Node.
- "Change isn't showing": there is **no service worker**, so check that the live bundle actually contains the change (curl the site) and that the owner reloaded the tab; then check the mobile layout — bottom bars hidden behind iOS browser chrome was a real cause once.
- `http://<lan-ip>` blocks `getUserMedia`; use a tunnel or the live URL. Tap-to-focus works on Android only (iOS ignores it). OCR downloads Tesseract language data from a CDN on first run.
- Images are base64 data URLs in the document records, so storage grows quickly. `.claude/launch.json` is tracked — don't commit local edits to it.

## Status & next steps (as of 2026-12-29)
- All 11 spec phases plus many post-launch features are shipped. Latest (Dec 2026): PDF page layout — Auto or Custom margin / size / position with a to-scale drag preview, one layout for all pages or set per page (`f1841a0`); A3/A4/A5/B5/Letter/Legal + custom W × H mm (`112a413`); jsPDF 4 + `npm audit fix` → 0 vulnerabilities (`0842476`).
- The owner confirmed PDF export (layout + per-page) works on their phone (2026-12-29). Still open: camera + OCR on a real iPhone — can't be done by machine.
- Deferred, discuss first (need a data migration): store images as Blobs; move pages into their own IndexedDB store. Optional: a service worker for offline use. Rejected: AI super-resolution (5–60 MB models, slow on mobile) — ✨ Enhance covers it.

## Keep docs current
- Features/flow → README.md + the matching docs/ARCHITECTURE.md section (bump "Last updated"); data model → §6; deploy/accounts → DEPLOY.md + §9–10; new live URL → README + §1.
- `docs/architecture.html` is hand-written inline SVG (no generator) — edit the affected diagram and its "Last updated" footer by hand.
