# Performance Audit

Ran against a production build (`next build` + `next start`) on a local demo
database, using Lighthouse 13.5 (desktop preset) via a headless Chromium
binary. Four authenticated pages were measured:

| Page | Performance score | LCP | TBT |
|---|---|---|---|
| `/` (Dashboard) | 99/100 | 0.8s | 0ms |
| `/grades` | 99/100 | 0.8s | 0ms |
| `/classes` | 99/100 | 0.9s | 20ms |
| `/schedule` | 99/100 | 0.8s | 10ms |
| `/tasks` | 99/100 | 0.9s | — |

The app's own code is already in good shape:

- Fonts are self-hosted via `next/font/google` (no external request, no
  render-blocking `<link>`, no CLS from late font swap).
- No raw `<img>` tags anywhere — the app has no images to optimize.
- Every MUI import is already per-component (`@mui/material/Box`, not a
  barrel import), which is the tree-shaking-friendly pattern.
- Heavy, rarely-opened dialogs (ClassDialog, the Schedule Wizard, etc.) are
  already behind `dynamic(..., { ssr: false })`, keeping them out of each
  page's initial JS.
- Per-page data hooks (`useClasses`, `useHomework`, `useTasks`,
  `useDisruptions`, `useSettings`, …) all fire on mount independently, so
  they run as parallel requests, not a sequential waterfall.
- `next.config.ts` already sets `serverExternalPackages` for the
  Puppeteer/mysql2 native deps (keeps them out of the client/edge bundle)
  and sets real security headers without a per-request middleware function.

## Fixed

- **Removed the `date-fns` dependency** — it was listed in `package.json`
  but not imported anywhere in the codebase (the app uses `dayjs`
  exclusively). Zero risk, shrinks `npm install` and the dependency tree.

## Since addressed: repeated downloads of unchanged lists

Every list is polled once a minute. Instead of bounding history by date (which
would have hidden older work from the Transcript page, heatmap and counts), the
server now answers "not modified" without reading the list at all:

- Each list table has a `row_version` timestamp that the database maintains
  itself. The ETag comes from the row count and newest timestamp
  (`src/lib/versionedJson.ts`), so an unchanged list costs one small indexed
  query and an empty 304 — no rows fetched, decrypted or sent.
- The first load still returns the whole history. `/api/bootstrap` delivers the
  dashboard's lists in one request.

Still unbounded: the first load grows with the account's history.

## Why this can't fully answer the real Vercel "Real Experience Score"

This audit measured a localhost app talking to a localhost database — both
network latency to a real remote database and Vercel serverless cold starts
are zero here, and both are real contributors to field performance (RES is
measured from actual visitors, not a lab run). The 99/100 scores above
represent the app's code-level ceiling; the actual production RES gap is
more likely explained by the size of the first load at real data scale,
plus infrastructure factors (database region/latency, cold
starts) that aren't something code changes alone can fix.
