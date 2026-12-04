# Final Submit (SNH'26 WD-01)

Source of truth: `.muse/BRIEF.md` (problem, scope, judging). Milestones: `.muse/PLAN.md`. Log every round in `.muse/BUILD_LOG.md`. VM rules: `CLAUDE.local.md`.

## Commands (Node 24.21 via nvm; system node v20 is too old)
- `npm run dev`: API on :5090 (`node --watch`) + Vite on :5173 (proxies `/api`, `/healthz`, `/socket.io`). Open :5173.
- `npm run build`: `prisma generate` → stamp git SHA into `dist/build-info.json` → `vite build` to `dist/web`.
- `npm start`: production server on :5090, serves `dist/web` (loads `.env`).
- `npm run typecheck` (tsc 7, `-b`, no emit) · `npm run lint` (oxlint) · `npm test` (vitest; integration tests use the `final_submit_test` DB, created automatically).
- `node scripts/qa-server.ts`: QA copy of this checkout on :5091 against its own database `final_submit_dev` (created and migrated on start; run it in tmux `fs-<milestone>`, e.g. `fs-m2b`, with a restart loop). Run `npm run build` first. `node scripts/dev-db.ts <cmd>` runs any command (e.g. `npx prisma migrate dev --create-only`) against that database.
- `npm run e2e`: Playwright 1.61.1 (matches the cached Chromium 1228) against a running server; `E2E_BASE_URL` defaults to http://localhost:5091. Screenshots go to `.muse/qa/round0N/`.
- `npm run db:migrate` (dev, creates a migration) · `npm run db:deploy` (apply only).
- Proof tools (M4; QA server only, they refuse :5090): `node scripts/load-test.ts --apps 50 --dupes 3 --rival 1` (exactly-once under a burst, p50/p95) · `node scripts/audit-secrets.ts` (bundle + API responses for secrets, 12-digit runs, served dotfiles) · `E2E_RESTART=1 npx playwright test e2e/m4-restart.spec.ts --project desktop-1440` (SIGKILLs the QA server mid-demo) · `scripts/ttfb.sh` (public URL through Cloudflare).
- Backups: `scripts/backup-db.sh backup|verify <dump>|prune` (pg_dump inside `final-submit-pg`, dumps in `~/final-submit/backups/`, mode 600). Runbook: `deploy/BACKUP.md`.

## Layout and conventions
- `apps/web`: Vite root, React 19. `apps/server/src`: Express 5. `shared/`: code used by both sides. It must be pure: no Node, DOM or React APIs. `shared/form.ts` is the single field schema, because the Final Submit fingerprint hashes fields in its fixed order. Append fields; never reorder them.
- The server runs TypeScript directly via Node 24 type stripping. No build step for it, so only erasable TS is allowed: no enums, namespaces or parameter properties. Relative imports use `.ts` extensions.
- Express 5 SPA catch-all is `/{*splat}`, never `*`.
- Never build URLs from `req.protocol`; use `PUBLIC_ORIGIN` (server) / `location.origin` (browser).
- Times shown to people: Asia/Kolkata, labelled "IST" (`shared/time.ts`).
- Security headers are set by hand in `apps/server/src/security.ts` (no helmet). Widen CSP only with a reason in a comment.
- Design tokens: `apps/web/src/styles/tokens.css`, the only place for colours, type, spacing and radii (and the `@page` A4 rule). Components use `var(--…)`. `styles/contrast.test.ts` checks every token pair in use (text 4.5:1, controls and focus 3:1); add a pair there when you pair two colours. Styles live in `base.css` (numbered sections; print media near the end).
- Design rules (M3): system fonts only, no downloads. Icons are inline SVG from `apps/web/src/ui/Icon.tsx`: aria-hidden and never a `<title>`, so an element's text stays exactly its words (e2e matches on it). Status chips never wrap: a second state is its own chip, and free text (a save error) is a sentence, not a chip. Every tap target on the form is ≥ 44 px. `e2e/m3-design.spec.ts` fails on overflow, clipped text, a wrapped chip/tag/button or a small tap target on any screen.
- Strict TS. Escape hatch: `// @ts-expect-error <reason>` with a real reason, never bare `any` casts.
- Pinned exactly (`.npmrc save-exact`). Prisma CLI and client must stay on the same version (6.19.3). Unpinned `prisma` installs the 8 RC.
- Demo data is fictional: Aadhaar-style numbers start with 1, no PAN, phone 90000 00001 shown masked.

## Ports and the live app
Live app 5090 (systemd `final-submit`, serves `~/final-submit/dist/web` from disk on every request) · QA 5091 · Postgres 5433 (container `final-submit-pg`) · Vite 5173.
Never build, migrate or edit files in the live checkout while the app runs from it: build a milestone in a git worktree (`~/final-submit/.worktrees/<name>`), and deploy by fast-forwarding the live checkout, then `deploy/deploy.sh` and a restart (Muse/Lakshya).

## Exactly-once rules (do not break)
- The browser writes the intent (intentId plus hash) to IndexedDB before sending. Retries reuse the same intentId (`Idempotency-Key`).
- The server's submit runs in one transaction under `SELECT … FOR UPDATE` on the application. Every attempt that arrives is recorded in `SubmitAttempt`, and the same key always gets the same answer.
- No reply means "ask `GET /api/application/attempts/:id`". Never show a plain "try again".

## Café handoff and device state rules (do not break)
- The café view is an ALLOWLIST projection on the server (`apps/server/src/services/cafe-view.ts`). New fields stay hidden from cafés unless added there. `apps/server/test/handoff.test.ts` fails if any café response holds a 12-digit run or the full account/Aadhaar/mobile.
- Café requests use a bearer token from that tab's sessionStorage, never a cookie. Every café request is checked on the server; socket pushes only make screens faster.
- Every change on a student device goes to IndexedDB at once (`apps/web/src/lib/idb.ts`): outbox, screen state, crop. Budget 10 MB per application, outbox ≤ 500.
- The browser may close the IndexedDB connection under a running page (site data cleared, eviction, a storage error, another tab upgrading). Every store call goes through `withDb`: a closed connection is reopened and the call retried once. Never cache an `IDBDatabase` yourself, and never fall back to memory in mid-page (it would hide drafts and intents). Reads that only speed things up (document previews) never block on IndexedDB: race it, then use the network.
- The service worker (`apps/web/sw/sw.js`, stamped at build) never touches `/api`, `/socket.io` or `/healthz`, and never prompts for a reload while a Final Submit is in flight.
- Encode JPEGs with `toDataURL` (see `apps/web/src/photo/image.ts`): Chrome's idle-time `toBlob` stalls after pointer input.

## Login and device rules (do not break)
- One browser is one device: `/auth/verify` with a session cookie for the same application reuses that device and ends the old login at once; a cookie for another application ends that login (unless its device reported unsent changes). Logins never heard from (no heartbeat, socket or disconnect) are left out of the device list after 2 min (`NEVER_OPENED_AFTER_MS`).
- An OTP is used up by the login it creates for everyone else; the browser holding that login may present it again until the OTP expires and gets the same login back (`Session.otpHash/otpUntil`). So a page that fails after the server's yes never burns the OTP. `apps/server/test/login.test.ts`, `e2e/qa07-fixes.spec.ts`.
- Nothing below a field may move after the user's own action has settled: the "not sent yet" line keeps its room once shown (`FieldInput.tsx`), or a click aimed at Next lands on nothing.

## Sync rules (do not break)
- Field edits go to the server only as EditOps with ids made on the device (`POST /api/application/edits`, `apps/server/src/services/sync.ts`). A known id gets its first outcome back and is never applied twice. `PATCH /application/fields` is only a shim for tabs on an older build.
- On the device (`apps/web/src/state/outbox.ts`): an op that was ever sent is never changed under its id (its answer may have been lost); at most 500 ops, compacted per field on the earliest base version.
- A conflict is an edit made on a version another device has since changed, with a different value. It is held (Conflict row), never guessed; the choice logs the losing value. Same value is never a conflict, and neither is a device's own earlier save.
- Presence, unsynced counts and screen state live in the Device row (heartbeat + socket connect/disconnect), never only in server memory. A silent device never gets a count: the UI says "may have".
- Device clocks are corrected with `sentAt`; never compare one device's clock with another's.

## Abuse limits and input rules (do not break)
- Rate limits: `apps/server/src/services/rate-limit.ts` (`LIMITS`), counters in the `RateLimit` table (fixed windows, HMAC of the IP, never the raw IP). Per IP: sandboxes 20/10 min + 100/day, OTP and login 60/10 min, café codes 20/10 min, wrong café codes 20/10 min. Per application: 20 new Final Submit attempts/10 min; a retry of a known intent is never limited. Answer 429 + `Retry-After` + a plain sentence; log once per blocked window.
- Who is asking: `apps/server/src/client-ip.ts`. CF-Connecting-IP only when the last X-Forwarded-For hop (what Caddy saw) is in Cloudflare's ranges; otherwise that hop. IPv6 counts by /64. Loopback with no forwarding header is a local tool (tests, load test): no per-IP limit. e2e tests that need limits send `X-Forwarded-For`.
- Validation: the edit log refuses (outcome `invalid`) unknown or read-only fields and any value that can never become valid (`validateDraft` in `shared/form.ts`: per-kind characters and lengths, options, no control bytes); Final Submit runs `validateField` on every field and refuses unknown fields or documents. Whatever reaches Postgres from a client is made storable first (`pgSafe` for NUL, `isVersion` for int4).
- Errors: no response carries a stack trace or internal message; 4xx from parsers keep their status with a plain message; dotfiles are 404. `apps/server/test/hostile.test.ts` fuzzes every endpoint (malformed JSON, wrong types, NUL bytes, huge values) and fails on any 500: add new endpoints to its list.
- DB pool: 20 connections and a 10 s transaction wait (`apps/server/src/db.ts`); with Prisma's defaults a 600-submit burst failed 248 times.

## Definition of done
Typecheck, lint and tests pass. `npm run build` is clean. The server was started and the changed behaviour checked with real requests (curl output or headless screenshots at 375 and 1440 px). Changes are committed with a clear message, and `.muse/BUILD_LOG.md` is updated. Never claim done on a green build alone.
