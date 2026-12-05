# Number trace (brief 08)

Every number in the deck, the README, the video script and the Proposed Solution, and where it was measured or where it is defined. "Round NN" is the round of the private build log (`.muse/BUILD_LOG.md`); the commands are in this repo.

## Measured

| Number (as written) | Where it appears | Source |
|---|---|---|
| 1,000 applications × 3 duplicate submits → 1,000 submissions, 0 duplicates; p95 6.8 s (waves of 750 at once) | deck 9, README | Round 05 proof table, `node scripts/load-test.ts` (1000 apps × 3 duplicates, 4 waves of 750): "1000 rows, 0 duplicates, p50 6.4 s, p95 6.8 s" |
| 200 at once (50 × 3 duplicates + 1 rival) → 0 duplicates, p95 1.99 s | deck 9, README | Round 05: "200 at once: p50 1.89 s, p95 1.99 s, 50 rows, 0 duplicates" |
| A single submit: 28 ms | deck 9, README | Round 05: "1 submit alone: 28 ms" |
| kill -9 mid-demo → back in 3.6 s, nothing lost | deck 9, README | Round 05: restart proof "down 3.6 s … every field value and version equal, the open conflict … the café tab … printed after the restart, the receipt unchanged" |
| Sync about 0.5–0.7 s (incl. the 500 ms autosave pause); 2.7–2.9 s on the poll fallback | deck 7, deck 9, README | Every recorded run of the M2b live-edit test (`live-edit-latency-ms`, 10 runs per mode): Round 03 "Measured" (563 ms (375) / 559 ms (1440); socket blocked 2.93 s / 2.90 s) and the full-suite regressions of Rounds 04, 05 and 08: 521–666 ms; socket blocked 2661–2931 ms. The 500 ms is `SAVE_DEBOUNCE_MS`. Was "~560 ms; ~2.9 s" (Round 03, the first run) until brief 13 |
| Café revoke 15–104 ms; 2.3–2.8 s on the 3 s poll | deck 8, deck 9, README | Every recorded run of the M2 revoke test (`revoke-latency-ms`, 16 runs per mode): Round 02 proof ("café blank 28 ms / 15 ms with the socket (375/1440); socket blocked 2.7 s / 2.6 s") and its later re-runs, plus the full-suite regressions of Rounds 04, 05 and 08: socket 15–104 ms; socket blocked 2306–2777 ms. Was "15–28 ms; 2.6–2.7 s" (Round 02, the first run) until brief 13 |
| Second tab gets the receipt: median 282 ms, 150–453 ms over 22 runs | README | Every recorded run of the M1 second-tab test (`second-tab-latency-ms`): Round 01's `scenarios.jsonl` (14 runs, 150–404 ms) and the full-suite regressions of Rounds 04, 05 and 08 (8 runs, 228–453 ms); median of the 22 = 282 ms. Corrected 5 Dec (brief 12): this line used to say "~190 ms", from Round 01's proof table ("186 ms (375) and 190 ms (1440)"), but neither value is in any raw file, and only 5 of the 22 runs were that fast |
| Offline reload: form painted in 84–365 ms | deck 9, README | Every recorded run of the M2 offline test (`offline-repeat-visit-ms`, 16 runs): Round 02 ("form painted at ~95–120 ms from navigation, served by the SW"; 118.5 / 94.6 ms) and its later re-runs, plus the full-suite regressions of Rounds 04, 05 and 08: 84.5–365 ms, every one served by the service worker. Was "~95–120 ms" (Round 02, the first run) until brief 13 |
| Through Cloudflare p50 42–47 ms, p95 62–78 ms; the app ~2 ms | deck 9, README | Round 05 TTFB (`scripts/ttfb.sh`, from the VM, colo BOM): per path p50 42–47, p95 62–78; origin p50 1.8 ms, p95 2.3 ms |
| ~980 malformed requests over 18 endpoints → 0 server errors | deck 9, README | Round 05 hostile input: "980 requests over 18 endpoints … 0 × 5xx" |
| 217 unit + integration tests | deck 9 | Round 06: `npm test` 20 files, 217 passed |
| Initial JS 117 KB gzipped | deck 6 | Round 06: `npm run build` "initial JS 117.25 KB gzipped" |
| DB pool 20 / 10 s | deck 6 | `apps/server/src/db.ts`; Round 05 (Prisma defaults failed 248 of 600) |

## Product parameters (defined in code, not measured)

| Number | Where | Defined in |
|---|---|---|
| Café access 15 minutes | deck 3, 5, 6, 8; README; script; Proposed Solution | `SESSION_MS = 15 * 60 * 1000` (`apps/server/src/services/handoff.ts`) |
| Pairing code 6 digits, valid 2 minutes; 5 wrong codes lock pairing for 2 minutes | deck 8, README, Proposed Solution | `CODE_TTL_MS`, `PAIR_MAX_WRONG`, `PAIR_LOCK_MS` (handoff.ts) |
| Demo OTP 6 digits, 5 minutes, 5 tries | deck 6, README | `OTP_TTL_MS`, `OTP_MAX_ATTEMPTS` (`apps/server/src/services/sandbox.ts`) |
| Sandbox deadline now + 2 h, deleted after 48 h, at most 500 | deck 10, README | `DEADLINE_MS`, `SANDBOX_TTL_MS`, `MAX_ACTIVE_SANDBOXES` (`apps/server/src/services/seed.ts`) |
| 3 s poll fallback | deck 5, 8, 9; README | `POLL_MS = 3_000` (`apps/web/src/state/controller.ts`), café poll (`CafeApp.tsx`) |
| Rate limits 20 / 10 min, 100 / day, 60 / 10 min | README | `LIMITS` (`apps/server/src/services/rate-limit.ts`) |
| 12 digits in a row (masking test) | deck 8, README | `apps/server/test/handoff.test.ts` |
| Annual income above ₹2,50,000 is rejected | README | `INCOME_LIMIT = 250_000` (`apps/server/src/services/submit.ts`, demo scheme) |
| 375 px / 1440 px | deck 6, 9 | the Playwright projects (`playwright.config.ts`) |
| Receipt numbers `SCH-26-…`, attempt ids, times in screenshots | deck screenshots, video | real values from the recorded demo (see `docs/video-raw/inventory.json`) |

## Story, not statistics

11:40 pm, 23:59, "20", "BTech 2nd year", "Sitapur" belong to the persona (Rohit, fictional). No survey statistic, user count, Project ID or registration number appears anywhere: the pain-check survey was not run, and the Project ID is not known yet.
