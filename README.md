https://final-submit.codescriet.dev

# Final Submit

**Submit once and know it reached the server, even when the network drops. Let a cyber café print your form without ever receiving your Aadhaar or bank number.**

SNH'26 · Web Development track · problem **SNH-WD-01, StateSync Web: "Websites That Resume Themselves"**. All data in the demo is fictional.

## What it is

Rohit Verma, 20, a second-year BTech student from Sitapur, is filling in a State Post-Matric Scholarship form (a demo scheme) on his phone. It is 11:40 pm and the portal closes at 23:59. He taps **Final Submit**, the signal drops, and the page spins. If he taps again, he risks a duplicate submission; if he waits, he risks the deadline; nothing tells him which is true. The next morning the cyber café asks for his password and OTP "to fix it", which hands over his whole account. Final Submit is a working scholarship form built around that moment. A Final Submit is recorded **exactly once**, and every device can ask the server what happened and get one of three answers with a receipt: *Reached*, *Never arrived* or *Arrived but rejected*. A café PC can be allowed to **print only**, for 15 minutes, revocable from the phone, and it is sent masked data only. Between devices, the form resumes where you were (step, field, open document, half-done photo crop), keeps working offline, and asks instead of guessing when two devices disagree.

## Try it (one laptop, about 3 minutes)

1. Open https://final-submit.codescriet.dev and press **Try it as Rohit**. You get your own private sandbox: Rohit's seed data, a deadline 2 hours from now, deleted after 48 hours. Nobody else sees it.
2. **Log in** with the demo OTP shown on screen (labelled "Demo — no SMS is sent"): press **Use it**, then **Log in**.
3. Three fields are empty on purpose. Each has a **Use it** hint; on step 5 press **Use a sample photo**. Go to **6 Review & Final Submit**.
4. Open **Demo controls** at the bottom (labelled **SIMULATION**) and tick **Drop the reply on my next Final Submit**. Press **Final Submit**. The server saves the submission and the reply is cut; the page asks the server and shows *Your submission reached the server … Receipt SCH-26-… Don't submit again.* **Server record** in the same panel shows one submission and "Reply lost after the server saved the submission (simulated drop)". Reload: the same receipt, still one submission.
5. **Café handoff:** open a private (incognito) window at https://final-submit.codescriet.dev/cafe and press **Get a pairing code**. In your normal window press **Print at a café**, type the 6-digit code and **Approve** ("Print only · Bank and Aadhaar hidden · 15 minutes"). The café window shows every step locked except Print, and the bank account as `XXXX XXXX 4821`. **Print application** ends the session when the print dialog closes; **Revoke now** on the phone side blanks the café screen.
6. **Another device:** start a fresh sandbox, then log in to the same application number from a second browser (or a private window) as "Tablet". Edit on one, watch the other. Take one window offline (DevTools → Network → Offline) and set IFSC to `DEMO0004821` there, set it to `DEMO0004812` in the other window, then bring the first back online: *Two devices changed IFSC. Which one is right?* Open the photo crop or a document on one device and log in on another to see the offer to resume where you were.

The other two outcomes: **Lose my next request before it arrives** gives *Never arrived* ("Your form is intact. Submit now; it can't create a duplicate."); an annual income above ₹2,50,000 gives *Arrived but rejected* with the step to fix.

## How it works

```mermaid
flowchart LR
  subgraph Device["Phone / laptop / tablet (browser)"]
    UI["React 19 app"] --- IDB[("IndexedDB: outbox, screen state,<br/>crop, submit intents, documents")]
    SW["Service worker (app shell, offline)"]
  end
  Cafe["Café PC browser<br/>(bearer token in sessionStorage)"]
  Device -- "HTTPS + Socket.IO" --> CF["Cloudflare (TLS)"]
  Cafe -- "HTTPS + Socket.IO" --> CF
  CF -- "HTTP" --> Caddy["Caddy :80"]
  Caddy --> API["Express 5 + Socket.IO<br/>Node 24, 127.0.0.1:5090"]
  API -- "Prisma 6" --> PG[("PostgreSQL 17")]
```

The server keeps no state in memory: sessions, presence, rate-limit counters, café sessions and submit attempts all live in Postgres, so a restart loses nothing (measured: a `kill -9` mid-demo, back in 3.6 s, every value, the open conflict, the café session and the receipt intact).

### Exactly-once Final Submit, in plain words

1. **Before anything leaves the device**, the browser creates an attempt id (`crypto.randomUUID()`) and a SHA-256 fingerprint of the whole form, taken in a fixed field order, and writes both to IndexedDB.
2. It sends the form with the attempt id as the `Idempotency-Key` header. Every retry, including after a reload or a crash, reuses the same id.
3. **On the server, one database transaction** locks the application row (`SELECT … FOR UPDATE`), records the attempt, checks the fingerprint and the rules, and creates the submission with the server's time and a receipt number from a Postgres sequence (`SCH-26-004821`). Unique constraints allow one submission per application and per attempt id.
4. The same attempt id always gets the same answer. A *different* attempt after the application was submitted gets `409` with the existing receipt.
5. **If no reply arrives**, the browser never guesses and never says just "try again": it asks `GET /api/application/attempts/:id` and shows one of three outcomes. *Reached* (with the receipt), *Never arrived* (safe to submit now: it cannot create a duplicate), or *Arrived but rejected* (with the reason and the step to fix).

### Café handoff (permissions as part of the state)

- The café PC shows a QR code and a 6-digit code (valid 2 minutes, single use; 5 wrong codes lock pairing for that application for 2 minutes). The student's phone opens it and sees exactly what the café will see before approving.
- The café gets **Print only** for **15 minutes**, checked by the server on every request. The café view is an **allowlist** projection built on the server: bank account and Aadhaar are masked *before* they are sent, so the full numbers never reach that PC. A test fails if any café response holds a run of 12 digits or a full number.
- The print data can be fetched once; the session ends when the print dialog closes. **Revoke** on the phone is pushed over Socket.IO (measured: café blank in 15–104 ms; 2.3–2.8 s on the 3-second poll fallback with the socket blocked). Every step is in an append-only audit log the student can see.

### Sync, conflicts, resume and offline

- Every change goes to IndexedDB at once (outbox, step, focused field and caret, open document, photo crop box and zoom), so a killed tab, a closed browser or a reboot comes back where it was.
- Edits go to the server as edit operations with ids made on the device, so a replayed request is never applied twice. Each field has a version.
- An edit made on a version that another device has since changed, with a different value, is a **conflict**: it is held and the student chooses ("Two devices changed IFSC. Which one is right?"), while the other changes merge on their own. The losing value is kept in the log.
- Other devices get changes over Socket.IO (measured: a laptop keystroke shows on the tablet in about 0.5–0.7 s, including the 500 ms autosave pause; with the socket blocked, the 3-second poll brings it in 2.7–2.9 s).
- Another device offers to **resume** where you were: "You were on step 5 on Laptop at 23:38 IST, cropping the passport photo, with the income certificate open." A device that went silent with unsent work is shown as "may have changes", never with a made-up count.
- A hand-written service worker caches the app shell, so the form opens with no network (measured: the form painted in 84–365 ms after an offline reload) and edits queue until the connection is back.

## Stack

| Part | Choice |
|---|---|
| Frontend | React 19.3 + Vite 8.4, TypeScript 7.0; IndexedDB via `idb` 8.0; hand-written service worker; QR codes via `qrcode` 1.5 |
| Backend | Node 24.21 running TypeScript directly (type stripping, no server build step), Express 5.3, Socket.IO 4.8 |
| Database | PostgreSQL 17 (Docker) via Prisma 6.19 (migrations in `prisma/migrations`) |
| Auth | Demo OTP shown on screen (6 digits, 5 minutes, 5 tries); HttpOnly session cookie per device; café uses a separate bearer token per tab |
| Hosting | Oracle Cloud VM (Mumbai) → Cloudflare → Caddy → Express on 127.0.0.1:5090, systemd restarts it on a crash |
| Tests | Vitest 5.1 (unit + HTTP integration on a real Postgres), Playwright 1.61 (end to end at 375 px and 1440 px), oxlint |

## Run it locally

Needs Node 24.21 (`nvm use`) and Docker.

```bash
npm ci
docker run -d --name final-submit-pg --restart unless-stopped \
  -p 127.0.0.1:5433:5432 -v final-submit-pgdata:/var/lib/postgresql/data \
  -e POSTGRES_PASSWORD=<superuser-password> postgres:17-alpine
# create a role and a database named final_submit, then:
cp .env.example .env   # fill in DATABASE_URL and SESSION_SECRET (openssl rand -hex 32); chmod 600 .env
npm run db:deploy      # apply the migrations
npm run build && npm start   # http://localhost:5090, health check at /healthz
```

Environment variables (`.env.example`): `DATABASE_URL`, `SESSION_SECRET`, `PUBLIC_ORIGIN` (the https origin the browser sees), `PORT` (5090), `NODE_ENV`, `DEMO_MODE=1` (shows the demo OTP and the simulation switches).

Development: `npm run dev` (API on :5090, Vite on :5173; open http://localhost:5173). Checks: `npm run typecheck`, `npm run lint`, `npm test`, and `npm run e2e` against a running server (`node scripts/qa-server.ts` serves a QA copy on :5091 with its own database).

## What we measured

On the deployed VM (2 ARM cores) or its QA copy; scripts are in `scripts/` and `e2e/`.

| What | Result |
|---|---|
| Exactly-once under load (`scripts/load-test.ts`) | 1,000 applications × 3 duplicate submits sent at once: **1,000 submissions, 0 duplicates** (p95 6.8 s for waves of 750 simultaneous requests). 50 applications × 3 duplicates + 1 rival = 200 at once: 50 rows, 0 duplicates, p95 1.99 s. A single submit: 28 ms |
| Crash proof | `kill -9` of the server mid-demo: back in 3.6 s; field values, an open conflict, an approved café session (which still printed) and the receipt all intact |
| Sync | laptop keystroke → tablet: about 0.5–0.7 s (incl. the 500 ms autosave pause); 2.7–2.9 s on the poll fallback |
| Café revoke | café screen blank 15–104 ms after the tap; 2.3–2.8 s with Socket.IO blocked |
| Second tab gets the receipt | median 282 ms after submit (150–453 ms over 22 runs) |
| Hostile input | about 980 malformed requests over 18 endpoints: 0 server errors, no internal details in any response |
| Response time through Cloudflare (from the VM) | p50 42–47 ms, p95 62–78 ms; the app itself answers in ~2 ms |

## Honest limitations

- **No real OTP, Aadhaar, DigiLocker or SMS.** The OTP is shown on screen and labelled as a demo. There is no institute or admin side; a read-only "Server record" panel shows what the server holds.
- **Demo data only:** Aadhaar-style numbers start with 1 (no real one does), the phone is 90000 00001 shown masked, the bank is "Demo Gramin Bank", and the certificates are watermarked "SAMPLE — NOT A REAL DOCUMENT". Documents are images only (no PDFs).
- **The network failures in the demo are simulations,** switched on per sandbox and labelled SIMULATION: the server really saves and then cuts the reply, or really drops the request, but on purpose.
- **Rate limits** protect the shared demo: per network, 20 new sandboxes per 10 minutes and 100 per day, 60 OTP requests and 60 logins per 10 minutes, 20 café codes and 20 wrong café codes per 10 minutes; per application, 20 new Final Submit attempts per 10 minutes. At most 500 sandboxes exist at once (48 hours each).
- **Response times were measured from the VM itself** through Cloudflare's Mumbai edge, so they do not include a visitor's own distance to Cloudflare.
- **Real-hardware lid-close behaviour is untested.** "Lid closes" and "signal drops" were tested by taking a browser offline or closing it; not on a real laptop lid or a real phone losing signal. Café printing was tested in headless Chromium, where the system print dialog cannot be shown.
- **One VM, one process.** The design keeps no server state in memory, but scaling out (a Socket.IO Redis adapter, sticky sessions) is not built. Cloudflare → VM is plain HTTP inside the provider's network.
- Not done: an automated accessibility audit (axe/Lighthouse), a test matrix on real Android and Firefox devices, and an off-machine copy of the database backups.

## AI tools disclosure

This project was built with AI assistance, which is disclosed here as the rules ask. Code, tests and documentation were written with Claude Code (Anthropic) working under the author's direction, review and testing. The problem choice, the scope and every decision recorded for the build were reviewed by the author, who can explain every part.

## Credits and licences

Open-source libraries, all used under their licences: React and React DOM (MIT), Vite (MIT), Express (MIT), Socket.IO (MIT), `idb` (ISC), `qrcode` (MIT), Prisma (Apache-2.0), TypeScript (Apache-2.0), Vitest (MIT), Playwright (Apache-2.0), oxlint (MIT). PostgreSQL (PostgreSQL License), Node.js (MIT). Fonts are the device's own system fonts; icons are drawn in the repo. No code was copied from other projects.
