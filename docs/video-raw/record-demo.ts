// Records the raw demo footage for the video (brief 08) against the deployed
// app: one video per device (laptop 1440×900, phone 375×812, café PC
// 1440×900, tablet 1440×900), plus a mark for every shot. `cut-shots.py` then
// cuts one clip per shot from these and pulls a check frame for each claim.
//
//   node docs/video-raw/record-demo.ts           # FS_BASE defaults to the public URL
//
// Nothing here changes the app. The recorder only adds what a screen
// recording needs: pauses so a viewer can read, and a drawn pointer (headless
// Chromium records no cursor). Every sandbox is a fresh "Try it as Rohit" copy
// with fictional data. The demo switches it uses are the app's own, labelled
// SIMULATION on screen.
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { chromium, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';

const BASE = process.env.FS_BASE ?? 'https://final-submit.codescriet.dev';
const OUT = new URL('.', import.meta.url).pathname;
const FULL = `${OUT}full`;
rmSync(FULL, { recursive: true, force: true });
mkdirSync(FULL, { recursive: true });

interface Dev {
  name: string;
  ctx: BrowserContext;
  page: Page;
  t0: number;
  phone: boolean;
}
interface Mark {
  device: string;
  shot: string;
  kind: 'start' | 'end' | 'check';
  at: number;
  note?: string;
  screenshot?: string;
}
const marks: Mark[] = [];
const log = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);

const CHECKS = `${OUT}checks-live`;
rmSync(CHECKS, { recursive: true, force: true });
mkdirSync(CHECKS, { recursive: true });
const shotsTaken: Promise<unknown>[] = [];

/** A mark on the device's timeline. A "check" also saves a screenshot of the page at that
 * moment: cut-shots.py finds the matching frame in the video, which proves the claimed
 * screen is in the footage and measures how far the video timeline lags the clock. */
function mark(d: Dev, shot: string, kind: Mark['kind'], note?: string) {
  const m: Mark = { device: d.name, shot, kind, at: Math.round((Date.now() - d.t0) / 100) / 10, note };
  if (kind === 'check') {
    const n = marks.filter((x) => x.shot === shot && x.kind === 'check').length + 1;
    m.screenshot = `checks-live/${shot}-${n}.png`;
    shotsTaken.push(d.page.screenshot({ path: `${OUT}${m.screenshot}` }).catch(() => (m.screenshot = undefined)));
  }
  marks.push(m);
  if (kind !== 'end') log(`${d.name} ${shot} ${kind}${note ? `: ${note}` : ''}`);
}

/** Pointer for the recording only: a dot that follows the mouse (desktop), a ring on every tap. */
const pointerScript = (phone: boolean) => `
  addEventListener('DOMContentLoaded', () => {
    const dot = document.createElement('div');
    dot.style.cssText = 'position:fixed;left:-40px;top:-40px;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(20,20,20,.55);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.35);z-index:2147483647;pointer-events:none;transition:transform .12s';
    if (!${phone}) document.documentElement.appendChild(dot);
    addEventListener('mousemove', (e) => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
    addEventListener('pointerdown', (e) => {
      dot.style.transform = 'scale(.7)';
      const r = document.createElement('div');
      r.style.cssText = 'position:fixed;left:' + e.clientX + 'px;top:' + e.clientY + 'px;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:3px solid rgba(30,80,160,.8);background:rgba(30,80,160,.15);z-index:2147483647;pointer-events:none;transition:all .45s ease-out';
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = 'scale(1.6)'; r.style.opacity = '0'; });
      setTimeout(() => r.remove(), 600);
    }, true);
    addEventListener('pointerup', () => { dot.style.transform = ''; }, true);
  });`;

async function device(browser: Browser, name: string, kind: 'desktop' | 'phone'): Promise<Dev> {
  const phone = kind === 'phone';
  const ctx = await browser.newContext({
    baseURL: BASE,
    viewport: phone ? { width: 375, height: 812 } : { width: 1440, height: 900 },
    hasTouch: phone,
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    // Playwright records CSS pixels: a bigger video size only pads the frame, so record each at its viewport.
    recordVideo: { dir: FULL, size: phone ? { width: 375, height: 812 } : { width: 1440, height: 900 } },
  });
  await ctx.addInitScript(pointerScript(phone));
  const page = await ctx.newPage();
  const d = { name, ctx, page, t0: Date.now(), phone };
  page.on('pageerror', (e) => log(`${name} PAGE ERROR ${e.message}`));
  return d;
}

const pause = (d: Dev, ms: number) => d.page.waitForTimeout(ms);

/** Into view smoothly, the pointer glides there, then the click. */
async function click(d: Dev, loc: Locator, after = 700) {
  await show(d, loc, 250);
  const b = await loc.boundingBox();
  if (b && !d.phone) await d.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 16 });
  await pause(d, d.phone ? 300 : 200);
  await loc.click();
  await pause(d, after);
}

async function show(d: Dev, loc: Locator, after = 600) {
  await loc.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await pause(d, after);
}

async function type(d: Dev, loc: Locator, text: string) {
  await click(d, loc, 150);
  await loc.fill('');
  await loc.pressSequentially(text, { delay: 70 });
  await pause(d, 400);
}

const live = (d: Dev) => expect(d.page.getByText('Live', { exact: true })).toBeVisible({ timeout: 15_000 });
const step = (d: Dev, n: number) => d.page.getByRole('button', { name: new RegExp(`^${n} `) });

async function tryAsRohit(d: Dev, label: string, shot?: string): Promise<string> {
  await d.page.goto('/');
  await pause(d, 1200);
  await click(d, d.page.getByRole('button', { name: 'Try it as Rohit' }));
  await expect(d.page).toHaveURL(/\/login\?app=FS-/);
  const no = new URL(d.page.url()).searchParams.get('app')!;
  await login(d, no, label, shot);
  return no;
}

async function login(d: Dev, applicationNo: string, label: string, shot?: string) {
  if (!d.page.url().includes('/login')) await d.page.goto(`/login?app=${applicationNo}`);
  await d.page.getByLabel('This device is my').selectOption(label);
  await click(d, d.page.getByRole('button', { name: 'Send OTP' }), 900);
  await expect(d.page.getByText('Demo — no SMS is sent')).toBeVisible();
  if (shot) {
    mark(d, shot, 'check', 'demo OTP shown on screen, "Demo — no SMS is sent"');
    await pause(d, 1500);
  }
  await click(d, d.page.getByRole('button', { name: 'Use it' }), 400);
  await click(d, d.page.getByRole('button', { name: 'Log in' }), 300);
  await expect(d.page).toHaveURL(/\/apply\/\d$/);
  await live(d);
}

/** Steps 2–5 with the on-screen "Use it" hints; `income` typed instead when given. */
async function fill(d: Dev, income?: string) {
  await click(d, d.page.getByRole('button', { name: /Next: Academic/ }));
  await click(d, d.page.getByRole('button', { name: 'Use it' }));
  await click(d, d.page.getByRole('button', { name: /Next: Income/ }));
  if (income) await type(d, d.page.getByLabel(/Annual family income/), income);
  else await click(d, d.page.getByRole('button', { name: 'Use it' }));
  await click(d, d.page.getByRole('button', { name: /Next: Bank/ }));
  await click(d, d.page.getByRole('button', { name: 'Use it' }));
  await click(d, d.page.getByRole('button', { name: /Next: Documents/ }));
  await click(d, d.page.getByRole('button', { name: 'Use a sample photo' }));
  await expect(d.page.getByAltText('Passport photo preview')).toBeVisible();
  await pause(d, 800);
  await click(d, d.page.getByRole('button', { name: /Next: Review/ }), 900);
  await expect(d.page.getByTestId('final-submit')).toBeEnabled();
}

async function openDemo(d: Dev) {
  await click(d, d.page.getByTestId('demo-panel').locator('summary'), 800);
  await expect(d.page.getByText('Server record')).toBeVisible();
}

async function arm(d: Dev, testId: 'drop-reply' | 'lose-request') {
  await show(d, d.page.getByTestId(testId), 600);
  await Promise.all([d.page.waitForResponse((r) => r.url().endsWith('/api/demo/drops') && r.ok()), click(d, d.page.getByTestId(testId), 300)]);
  await expect(d.page.getByTestId(testId)).toBeChecked();
  await pause(d, 1500);
}

/** A still (title card, end card, a JSON view): a screenshot, turned into a clip by cut-shots.py. */
const STILLS = `${OUT}stills`;
rmSync(STILLS, { recursive: true, force: true });
mkdirSync(STILLS, { recursive: true });
const stills: { name: string; seconds: number; note: string }[] = [];
async function still(browser: Browser, name: string, html: string, seconds: number, note: string) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent(html);
  await page.screenshot({ path: `${STILLS}/${name}.png` });
  await page.close();
  stills.push({ name, seconds, note });
  log(`still ${name}`);
}
const cardHtml = (inner: string) =>
  `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;background:#1f4e9c;color:#fff;font:600 64px/1.25 system-ui,'Segoe UI',Arial,sans-serif;text-align:center">${inner}</body></html>`;

async function main() {
  const browser = await chromium.launch();
  const files: Record<string, string> = {};
  const track = (d: Dev) => d;
  /** Done with a device: close it now, so at most two videos are being encoded at once. */
  const done = async (d: Dev) => {
    const p = await d.page.video()!.path();
    await d.ctx.close();
    renameSync(p, `${FULL}/${d.name}.webm`);
    files[d.name] = `full/${d.name}.webm`;
    log(`${d.name} closed`);
  };
  log(`recording against ${BASE}`);

  await still(browser, 'c01-title-deadline', cardHtml('Scholarship deadline.<br><span style="font-size:96px">11:40 pm.</span>'), 4, 'title card (caption for the opening)');

  // --- 2. The other two outcomes ---------------------------------------------
  const never = track(await device(browser, 'laptop-never-arrived', 'desktop'));
  await tryAsRohit(never, 'Laptop');
  await fill(never);
  mark(never, 's07-never-arrived', 'start');
  await openDemo(never);
  await arm(never, 'lose-request');
  await click(never, never.page.getByTestId('final-submit'), 0);
  const nv = never.page.getByTestId('never-arrived');
  await expect(nv).toBeVisible({ timeout: 20_000 });
  await show(never, nv, 300);
  mark(never, 's07-never-arrived', 'check', 'Never arrived: "Your form is intact. Submit now; it can\'t create a duplicate."');
  await pause(never, 3000);
  await click(never, nv.getByRole('button', { name: 'Submit now' }), 0);
  await expect(never.page.getByTestId('receipt')).toBeVisible({ timeout: 15_000 });
  await show(never, never.page.getByTestId('receipt'), 300);
  mark(never, 's07-never-arrived', 'check', 'Submit now → receipt');
  await pause(never, 2500);
  mark(never, 's07-never-arrived', 'end');
  await done(never);

  const rej = track(await device(browser, 'laptop-rejected', 'desktop'));
  await tryAsRohit(rej, 'Laptop');
  await fill(rej, '320000');
  mark(rej, 's08-arrived-but-rejected', 'start');
  await click(rej, rej.page.getByTestId('final-submit'), 0);
  const rc = rej.page.getByTestId('rejected');
  await expect(rc).toBeVisible({ timeout: 15_000 });
  await show(rej, rc, 300);
  mark(rej, 's08-arrived-but-rejected', 'check', 'Arrived but rejected: income above this scheme\'s limit, "Fix it on step 3"');
  await pause(rej, 4000);
  mark(rej, 's08-arrived-but-rejected', 'end');
  await done(rej);

  // --- 1. Phone submits; the reply is lost; the same receipt everywhere -------
  const phone = track(await device(browser, 'phone', 'phone'));
  const laptop = track(await device(browser, 'laptop', 'desktop'));
  mark(phone, 's01-try-as-rohit-login', 'start');
  const appNo = await tryAsRohit(phone, 'Phone', 's01-try-as-rohit-login');
  mark(phone, 's01-try-as-rohit-login', 'check', 'logged in: step 1 Personal, Live');
  await pause(phone, 1500);
  mark(phone, 's01-try-as-rohit-login', 'end');
  log(`application ${appNo}`);
  await login(laptop, appNo, 'Laptop');

  mark(phone, 's02-phone-fills-form', 'start');
  await fill(phone);
  mark(phone, 's02-phone-fills-form', 'check', 'step 6 Review & Final Submit, Final Submit enabled');
  mark(phone, 's02-phone-fills-form', 'end');

  mark(phone, 's03-arm-drop-reply', 'start');
  await openDemo(phone);
  await arm(phone, 'drop-reply');
  mark(phone, 's03-arm-drop-reply', 'check', '"Drop the reply" checked, panel labelled SIMULATION');
  mark(phone, 's03-arm-drop-reply', 'end');

  const submit = phone.page.getByTestId('final-submit');
  await show(phone, submit, 1200);
  mark(phone, 's04-final-submit-reply-lost', 'start');
  mark(laptop, 's05-laptop-same-receipt', 'start');
  // When each state first appears, seen from inside the page (some last under a second).
  await phone.page.evaluate(() => {
    const seen: Record<string, number> = {};
    (window as unknown as { seen: Record<string, number> }).seen = seen;
    const t0 = performance.now();
    new MutationObserver(() => {
      for (const id of ['submitting', 'checking', 'receipt']) {
        if (!(id in seen) && document.querySelector(`[data-testid="${id}"]`)) seen[id] = Math.round(performance.now() - t0);
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  const tapAt = Date.now();
  await click(phone, submit, 0);
  const receipt = phone.page.getByTestId('receipt');
  await expect(receipt).toBeVisible({ timeout: 20_000 });
  const seen = await phone.page.evaluate(() => (window as unknown as { seen: Record<string, number> }).seen);
  for (const [id, ms] of Object.entries(seen)) {
    marks.push({ device: 'phone', shot: 's04-final-submit-reply-lost', kind: 'check', at: Math.round((tapAt - phone.t0 + ms) / 100) / 10, note: `state "${id}" first on screen` });
  }
  log(`phone states after the tap (ms): ${JSON.stringify(seen)}`);
  await expect(receipt).toBeVisible({ timeout: 20_000 });
  await expect(receipt).toContainText("Don't submit again.");
  await show(phone, receipt, 300);
  mark(phone, 's04-final-submit-reply-lost', 'check', 'Your submission reached the server … Receipt … Don\'t submit again.');
  const receiptNo = (await receipt.locator('.outcome__receipt strong').textContent())!.trim();
  log(`receipt ${receiptNo}`);
  await pause(phone, 3500);
  mark(phone, 's04-final-submit-reply-lost', 'end');

  await expect(laptop.page.getByTestId('receipt')).toContainText(receiptNo, { timeout: 10_000 });
  mark(laptop, 's05-laptop-same-receipt', 'check', `laptop shows the same receipt ${receiptNo}`);
  await pause(laptop, 3000);
  mark(laptop, 's05-laptop-same-receipt', 'end');

  mark(laptop, 's06-server-record-reply-lost', 'start');
  await openDemo(laptop);
  await show(laptop, laptop.page.getByTestId('server-submission'), 1500);
  await show(laptop, laptop.page.getByText('Reply lost after the server saved').first(), 2500);
  mark(laptop, 's06-server-record-reply-lost', 'check', 'server record: 1 submission; "Reply lost after the server saved the submission (simulated drop)"');
  await pause(laptop, 2500);
  mark(laptop, 's06-server-record-reply-lost', 'end');
  await done(laptop);

  // --- 3. Café handoff (the phone from scene 1: its application is submitted) --
  const cafe = track(await device(browser, 'cafe-pc', 'desktop'));
  const cafeBodies: { url: string; status: number; body: string }[] = [];
  cafe.page.on('response', async (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) cafeBodies.push({ url: `${r.request().method()} ${u.pathname}`, status: r.status(), body: await r.text().catch(() => '') });
  });
  await cafe.page.goto('/cafe');
  mark(cafe, 's09-cafe-qr-code', 'start');
  await pause(cafe, 1500);
  await click(cafe, cafe.page.getByRole('button', { name: 'Get a pairing code' }), 600);
  const code = (await cafe.page.getByTestId('cafe-code').innerText()).replace(/\s/g, '');
  await expect(cafe.page.getByRole('img', { name: /QR code for http/ })).toBeVisible();
  mark(cafe, 's09-cafe-qr-code', 'check', `QR + code ${code}, "Shree Cyber Point (demo)"`);
  await pause(cafe, 3000);
  mark(cafe, 's09-cafe-qr-code', 'end');

  mark(phone, 's10-phone-approves', 'start');
  await phone.page.goto('/apply/6');
  await live(phone);
  await click(phone, phone.page.getByRole('button', { name: /Print at a café/ }), 900);
  await type(phone, phone.page.getByTestId('pair-code'), code);
  await click(phone, phone.page.getByRole('button', { name: 'Continue' }), 300);
  await expect(phone.page.getByTestId('approve-screen')).toBeVisible();
  await expect(phone.page.getByText('Print only · Bank and Aadhaar hidden · 15 minutes')).toBeVisible();
  mark(phone, 's10-phone-approves', 'check', 'Allow this PC? · Print only · Bank and Aadhaar hidden · 15 minutes');
  await pause(phone, 2500);
  await show(phone, phone.page.getByText('The café will see exactly this'), 2500);
  await click(phone, phone.page.getByRole('button', { name: 'Approve' }), 300);
  await expect(phone.page.getByText(/^Approved\. /)).toBeVisible();
  mark(phone, 's10-phone-approves', 'check', 'Approved. … can print until HH:MM');
  await pause(phone, 2500);
  mark(phone, 's10-phone-approves', 'end');

  mark(cafe, 's11-cafe-locked-masked', 'start');
  await expect(cafe.page.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821', { timeout: 10_000 });
  await expect(cafe.page.getByText('Locked')).toHaveCount(6);
  await pause(cafe, 1500);
  mark(cafe, 's11-cafe-locked-masked', 'check', '6 steps Locked, Print Allowed');
  await show(cafe, cafe.page.getByText('What this PC received'), 2500);
  mark(cafe, 's11-cafe-locked-masked', 'check', 'What this PC received: Aadhaar XXXX XXXX 7316, mobile XXXXX X0001');
  await show(cafe, cafe.page.getByTestId('cafe-fields').getByText('XXXX XXXX 4821'), 2000);
  mark(cafe, 's11-cafe-locked-masked', 'check', 'What this PC received: account number XXXX XXXX 4821');
  await pause(cafe, 2000);
  mark(cafe, 's11-cafe-locked-masked', 'end');

  // The system print dialog cannot be recorded headless: the app's window.print()
  // is counted, the print sheet is shown, then afterprint fires as the browser would.
  mark(cafe, 's12-cafe-print-session-ends', 'start');
  await cafe.page.evaluate(() => {
    window.print = () => {};
  });
  await click(cafe, cafe.page.getByRole('button', { name: 'Print application' }), 300);
  await expect(cafe.page.getByTestId('print-sheet')).toBeVisible();
  await show(cafe, cafe.page.getByTestId('print-sheet'), 300);
  mark(cafe, 's12-cafe-print-session-ends', 'check', 'print sheet: masked copy for printing');
  await pause(cafe, 3500);
  await cafe.page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(cafe.page.getByTestId('cafe-ended')).toContainText('Printed. The session has ended.');
  await pause(cafe, 300);
  mark(cafe, 's12-cafe-print-session-ends', 'check', 'Printed. The session has ended.');
  await pause(cafe, 3000);
  mark(cafe, 's12-cafe-print-session-ends', 'end');
  await done(cafe);

  mark(phone, 's13-phone-log-printed', 'start');
  const entry = phone.page.getByTestId('handoff').first();
  await expect(entry).toContainText(/Printed at \d{2}:\d{2} IST/, { timeout: 10_000 });
  await show(phone, entry, 300);
  mark(phone, 's13-phone-log-printed', 'check', 'Café access log: Printed at HH:MM IST');
  await pause(phone, 3000);
  mark(phone, 's13-phone-log-printed', 'end');

  // Second take: approve again, then revoke from the phone.
  const cafe2 = track(await device(browser, 'cafe-pc-revoke', 'desktop'));
  await cafe2.page.goto('/cafe');
  await click(cafe2, cafe2.page.getByRole('button', { name: 'Get a pairing code' }), 600);
  const code2 = (await cafe2.page.getByTestId('cafe-code').innerText()).replace(/\s/g, '');
  await phone.page.goto('/pair');
  await type(phone, phone.page.getByTestId('pair-code'), code2);
  await click(phone, phone.page.getByRole('button', { name: 'Continue' }), 600);
  await click(phone, phone.page.getByRole('button', { name: 'Approve' }), 300);
  await expect(cafe2.page.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821', { timeout: 10_000 });
  mark(cafe2, 's14-revoke-cafe-blanks', 'start');
  mark(phone, 's14-revoke-phone', 'start');
  await pause(cafe2, 2000);
  await click(phone, phone.page.getByTestId('revoke').first(), 0);
  await expect(cafe2.page.getByTestId('cafe-ended')).toContainText('The student revoked access');
  await expect(cafe2.page.getByTestId('cafe-fields')).toHaveCount(0);
  mark(cafe2, 's14-revoke-cafe-blanks', 'check', 'café: "The student revoked access", nothing left on screen');
  await expect(phone.page.getByTestId('handoff').first()).toContainText(/ended/i, { timeout: 10_000 });
  await show(phone, phone.page.getByTestId('handoff').first(), 300);
  mark(phone, 's14-revoke-phone', 'check', 'phone: the café entry is Ended after Revoke now');
  await pause(cafe2, 3500);
  mark(cafe2, 's14-revoke-cafe-blanks', 'end');
  mark(phone, 's14-revoke-phone', 'end');
  await done(cafe2);
  await done(phone);

  // What the café PC received, byte for byte (its own responses, recorded above).
  const view = cafeBodies.find((b) => b.url === 'GET /api/cafe/view' && b.status === 200);
  writeFileSync(`${OUT}cafe-network-bodies.json`, JSON.stringify(cafeBodies, null, 2) + '\n');
  if (view) {
    const pretty = JSON.stringify(JSON.parse(view.body), null, 2).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
    await still(
      browser,
      's15-cafe-network-response',
      `<!doctype html><html><body style="margin:0;background:#fff;font:15px/1.45 ui-monospace,'DejaVu Sans Mono',monospace;color:#111">
       <div style="padding:14px 24px;background:#eef2f8;border-bottom:1px solid #c8d0dc;font:600 18px system-ui,Arial,sans-serif">Response body received by the café PC · ${view.url} · ${view.status} <span style="font-weight:400;color:#555">(recorded from the café browser during this take)</span></div>
       <pre style="margin:0;padding:14px 24px;white-space:pre-wrap;column-count:3;column-gap:28px;font-size:12.5px;line-height:1.35">${pretty.replace(/XXXX[ X0-9]*/g, (m) => `<mark style="background:#ffe58a">${m}</mark>`)}</pre></body></html>`,
      6,
      'raw JSON the café received (GET /api/cafe/view): masked values only',
    );
  }

  // --- 4. Sync: resume on another device, offline edits, a conflict -----------
  const lap = track(await device(browser, 'laptop-sync', 'desktop'));
  const syncNo = await tryAsRohit(lap, 'Laptop');
  await lap.page.goto('/apply/5');
  await live(lap);
  mark(lap, 's16-laptop-mid-crop-saved', 'start');
  await click(lap, lap.page.getByRole('button', { name: 'Use a sample photo' }), 1200);
  await expect(lap.page.getByAltText('Passport photo preview')).toBeVisible();
  await click(lap, lap.page.getByRole('button', { name: 'Edit crop' }), 800);
  await expect(lap.page.getByTestId('crop-stage')).toBeVisible();
  const zoom = lap.page.getByTestId('crop-zoom');
  await show(lap, zoom, 300);
  await zoom.fill('1.5');
  await pause(lap, 900);
  const bb = (await lap.page.locator('.crop__box').boundingBox())!;
  await lap.page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 12 });
  await lap.page.mouse.down();
  await lap.page.mouse.move(bb.x + bb.width / 2 + 30, bb.y + bb.height / 2 - 25, { steps: 14 });
  await lap.page.mouse.up();
  await expect(lap.page.getByTestId('crop-readout')).toContainText('→');
  await pause(lap, 1200);
  await click(lap, lap.page.getByRole('button', { name: 'View', exact: true }).first(), 900);
  await expect(lap.page.getByTestId('doc-preview')).toContainText('Income certificate');
  await expect(lap.page.getByTestId('device-saved')).toContainText(/Saved on this device at/);
  mark(lap, 's16-laptop-mid-crop-saved', 'check', 'crop open, income certificate preview open, "Saved on this device at …"');
  await pause(lap, 2500);
  mark(lap, 's16-laptop-mid-crop-saved', 'end');

  // The laptop drops off the network (lid closed / signal gone).
  mark(lap, 's17-laptop-goes-offline', 'start');
  await lap.page.getByTestId('doc-preview').getByRole('button', { name: 'Close' }).click();
  await lap.ctx.setOffline(true);
  await expect(lap.page.getByTestId('offline-banner')).toBeVisible({ timeout: 10_000 });
  await pause(lap, 400);
  mark(lap, 's17-laptop-goes-offline', 'check', 'offline banner');
  await pause(lap, 2500);
  mark(lap, 's17-laptop-goes-offline', 'end');

  const tab = track(await device(browser, 'tablet', 'desktop'));
  mark(tab, 's18-tablet-resume', 'start');
  await login(tab, syncNo, 'Tablet');
  const rcard = tab.page.getByTestId('resume-card');
  await expect(rcard).toContainText(/You were on step 5 on Laptop at \d{2}:\d{2} IST, cropping the passport photo/, { timeout: 15_000 });
  await show(tab, rcard, 300);
  mark(tab, 's18-tablet-resume', 'check', 'Resume where you were on Laptop? You were on step 5 on Laptop at HH:MM IST, cropping the passport photo …');
  await pause(tab, 3500);
  await click(tab, rcard.getByRole('button', { name: 'Resume' }), 600);
  await expect(tab.page).toHaveURL(/\/apply\/5$/);
  // The open document comes back too.
  await expect(tab.page.getByTestId('doc-preview')).toContainText('Income certificate');
  mark(tab, 's18-tablet-resume', 'check', 'Resume: step 5 with the income certificate preview open, as on the laptop');
  await pause(tab, 3000);
  await click(tab, tab.page.getByTestId('doc-preview').getByRole('button', { name: 'Close' }), 600);
  await expect(tab.page.getByTestId('crop-stage')).toBeVisible();
  await expect(tab.page.getByTestId('crop-zoom')).toHaveValue('1.5');
  await show(tab, tab.page.getByTestId('crop-stage'), 300);
  mark(tab, 's18-tablet-resume', 'check', 'tablet on step 5 with the same crop box, zoom 1.5 and readout');
  await pause(tab, 3500);
  const silent = tab.page.getByTestId('silent-banner');
  if (await silent.isVisible()) {
    await show(tab, silent, 300);
    mark(tab, 's18-tablet-resume', 'check', 'Laptop went offline … It may have changes that are not here yet');
    await pause(tab, 3000);
  }
  mark(tab, 's18-tablet-resume', 'end');

  // Offline, the laptop keeps working: account holder, bank name and IFSC.
  mark(lap, 's19-laptop-offline-edits', 'start');
  await lap.page.getByRole('button', { name: 'Done' }).click().catch(() => {});
  await click(lap, step(lap, 4), 800);
  await type(lap, lap.page.locator('#f-accountHolder'), 'Rohit Kumar Verma');
  await type(lap, lap.page.locator('#f-bankName'), 'Demo Gramin Bank, Sitapur');
  await type(lap, lap.page.locator('#f-ifsc'), 'DEMO0004821');
  await expect(lap.page.getByTestId('pending-count')).toHaveText('Offline · 3 changes pending');
  await show(lap, lap.page.getByTestId('pending-count'), 300);
  mark(lap, 's19-laptop-offline-edits', 'check', 'Offline · 3 changes pending');
  await pause(lap, 2500);
  mark(lap, 's19-laptop-offline-edits', 'end');

  // Meanwhile the tablet, online, sets IFSC differently.
  mark(tab, 's20-tablet-sets-ifsc', 'start');
  await click(tab, step(tab, 4), 800);
  await type(tab, tab.page.locator('#f-ifsc'), 'DEMO0004812');
  await expect(tab.page.getByText(/^Saved to server at/)).toBeVisible({ timeout: 8_000 });
  mark(tab, 's20-tablet-sets-ifsc', 'check', 'tablet IFSC DEMO0004812 saved to server');
  await pause(tab, 2000);
  mark(tab, 's20-tablet-sets-ifsc', 'end');

  // The laptop is back: two changes merge, IFSC asks.
  mark(lap, 's21-conflict-prompt', 'start');
  await lap.ctx.setOffline(false);
  const prompt = lap.page.getByTestId('conflict');
  await expect(prompt).toBeVisible({ timeout: 20_000 });
  await expect(prompt).toContainText('Which one is right?');
  await show(lap, prompt, 300);
  mark(lap, 's21-conflict-prompt', 'check', `Two devices changed IFSC · Which one is right? · ${await prompt.getByTestId('merged-others').innerText()}`);
  await pause(lap, 4500);
  await click(lap, prompt.getByTestId('keep-held'), 300);
  await expect(lap.page.getByTestId('notice')).toContainText(/Kept DEMO0004821 \(Laptop, offline, \d{2}:\d{2} IST\)\. Not used, kept in the log: DEMO0004812/);
  await show(lap, lap.page.getByTestId('notice'), 300);
  mark(lap, 's21-conflict-prompt', 'check', 'Kept DEMO0004821 (Laptop, offline …). Not used, kept in the log: DEMO0004812 (Tablet …)');
  await pause(lap, 3500);
  mark(lap, 's21-conflict-prompt', 'end');

  await expect(tab.page.locator('#f-ifsc')).toHaveValue('DEMO0004821', { timeout: 8_000 });
  mark(tab, 's22-tablet-gets-choice', 'start');
  await show(tab, tab.page.locator('#f-ifsc'), 300);
  mark(tab, 's22-tablet-gets-choice', 'check', 'tablet shows DEMO0004821 (the choice, pushed live)');
  await pause(tab, 2500);
  mark(tab, 's22-tablet-gets-choice', 'end');

  await done(lap);
  await done(tab);

  // --- End card ----------------------------------------------------------------
  await still(browser, 'c02-end-url', cardHtml('Final Submit<br><span style="font-size:52px;font-weight:500">https://final-submit.codescriet.dev</span>'), 5, 'end card with the live URL');
  await browser.close();
  await Promise.all(shotsTaken);
  writeFileSync(
    `${OUT}marks.json`,
    JSON.stringify({ base: BASE, recordedAt: new Date().toISOString(), application: appNo, receipt: receiptNo, syncApplication: syncNo, files, stills, marks }, null, 2) + '\n',
  );
  log(`done: ${readdirSync(FULL).length} videos, ${stills.length} stills, ${marks.length} marks`);
}

await main();
