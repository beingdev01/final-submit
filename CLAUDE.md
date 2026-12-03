# Final Submit (SNH'26 WD-01)

Source of truth: `.muse/BRIEF.md` (problem, scope, judging). Milestones: `.muse/PLAN.md`. Log every round in `.muse/BUILD_LOG.md`. VM rules: `CLAUDE.local.md`.

## Commands (Node 24.21 via nvm; system node v20 is too old)
- `npm run dev`: API on :5090 (`node --watch`) + Vite on :5173 (proxies `/api`, `/healthz`, `/socket.io`). Open :5173.
- `npm run build`: `prisma generate` → stamp git SHA into `dist/build-info.json` → `vite build` to `dist/web`.
- `npm start`: production server on :5090, serves `dist/web` (loads `.env`).
- `npm run typecheck` (tsc 7, `-b`, no emit) · `npm run lint` (oxlint) · `npm test` (vitest).
- `npm run db:migrate` (dev, creates a migration) · `npm run db:deploy` (apply only).

## Layout and conventions
- `apps/web`: Vite root, React 19. `apps/server/src`: Express 5. `shared/`: types only, `import type` only.
- The server runs TypeScript directly via Node 24 type stripping. No build step for it, so only erasable TS is allowed: no enums, namespaces or parameter properties. Relative imports use `.ts` extensions.
- Express 5 SPA catch-all is `/{*splat}`, never `*`.
- Never build URLs from `req.protocol`; use `PUBLIC_ORIGIN` (server) / `location.origin` (browser).
- Times shown to people: Asia/Kolkata, labelled "IST" (`apps/server/src/time.ts`).
- Security headers are set by hand in `apps/server/src/security.ts` (no helmet). Widen CSP only with a reason in a comment.
- Design tokens: `apps/web/src/styles/tokens.css`, the only place for colours, type, spacing and radii. Components use `var(--…)`.
- Strict TS. Escape hatch: `// @ts-expect-error <reason>` with a real reason, never bare `any` casts.
- Pinned exactly (`.npmrc save-exact`). Prisma CLI and client must stay on the same version (6.19.3). Unpinned `prisma` installs the 8 RC.
- Demo data is fictional: Aadhaar-style numbers start with 1, no PAN, phone 90000 00001 shown masked.

## Ports
App 5090 · Postgres 5433 (container `final-submit-pg`) · Vite 5173.

## Definition of done
Typecheck, lint and tests pass. `npm run build` is clean. The server was started and the changed behaviour checked with real requests (curl output or headless screenshots at 375 and 1440 px). Changes are committed with a clear message, and `.muse/BUILD_LOG.md` is updated. Never claim done on a green build alone.
