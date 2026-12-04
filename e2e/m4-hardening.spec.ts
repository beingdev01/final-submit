// M4: the fix list and hardening, seen in the browser.
//   - Login has a back link; date of birth reads "14 Mar 2006" on the review
//     and on paper; "Print receipt" prints the A4 acknowledgement.
//   - Two offline devices give the same field different values: two conflict cards.
//   - Abuse (a sandbox flood, a café-code flood) is refused with a clear 429 while a
//     judge on another network does the whole tour, untouched.
//   - A value the server refuses is named in the notice.
// Screens are layout-checked like M3. Runs against the QA server (:5091);
// screenshots go to .muse/qa/round05/ (or $QA_DIR/m4).
import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type APIResponse, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { layoutKit } from './lib/layout.ts';

const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/m4` : '.muse/qa/round05';
mkdirSync(QA, { recursive: true });
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5091';
const { screen, printProof } = layoutKit(QA);

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    // Offline contexts and refused requests (429 on purpose) log failed loads.
    if (m.type() === 'error' && !/net::ERR|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

/** A device. `ip` sets the X-Forwarded-For hop the way Caddy does, so the
 * server's per-IP limits apply to this browser as to a visitor. */
async function device(browser: Browser, info: TestInfo, ip?: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: info.project.use.viewport!,
    hasTouch: info.project.use.hasTouch,
    baseURL: BASE,
    ...(ip ? { extraHTTPHeaders: { 'x-forwarded-for': ip } } : {}),
  });
  return { ctx, page: await ctx.newPage() };
}

async function loginTo(page: Page, applicationNo: string, label: string): Promise<void> {
  if (!page.url().includes('/login')) await page.goto(`/login?app=${applicationNo}`);
  await page.getByLabel('This device is my').selectOption(label);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/\d$/);
}

async function startAsRohit(page: Page, label: string): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  await loginTo(page, applicationNo, label);
  return applicationNo;
}

const live = (page: Page) => expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 10_000 });
const toStep = (page: Page, n: number) => page.getByRole('button', { name: new RegExp(`^${n} `) }).click();
const deviceOf = (info: TestInfo) => (info.project.name.startsWith('mobile') ? 'Phone' : 'Laptop');
const testIp = (a: number) => `${a}.${randomInt(0, 256)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;

/** Rate limits count in fixed 10-minute windows on the clock. A flood that
 * straddles an edge gets a fresh window half-way; start at least a minute
 * before the next edge so the whole test sits in one window. */
async function clearOfWindowEdge(): Promise<void> {
  const left = 600_000 - (Date.now() % 600_000);
  if (left < 60_000) await new Promise((r) => setTimeout(r, left + 1_000));
}

async function fillRest(page: Page) {
  for (const n of [2, 3, 4]) {
    await toStep(page, n);
    await page.getByRole('button', { name: 'Use it' }).click();
  }
  await toStep(page, 5);
  await page.getByRole('button', { name: 'Use a sample photo' }).click();
  await expect(page.getByAltText('Passport photo preview')).toBeVisible();
}

test('fix list: login back link; date of birth "14 Mar 2006" on the review and on paper; Print receipt prints the A4 acknowledgement', async ({ page }, info) => {
  const errors = watchConsole(page);
  // Count window.print() calls (headless Chromium has no print dialog).
  await page.addInitScript(() => {
    const w = window as unknown as { __prints: number };
    w.__prints = 0;
    window.print = () => {
      w.__prints += 1;
    };
  });

  // Login: a way back to the start.
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  const back = page.getByRole('link', { name: 'Back to the start' });
  await expect(back).toBeVisible();
  await screen(page, '01-login-back-link', { taps: true });
  await back.click();
  await expect(page).toHaveURL(`${BASE}/`);
  await expect(page.getByRole('heading', { name: 'Try it as Rohit' })).toBeVisible();
  await loginTo(page, applicationNo, deviceOf(info));
  await live(page);

  // Date of birth: ISO in the form (a date input), "14 Mar 2006" wherever it is shown.
  await expect(page.locator('#f-dob')).toHaveValue('2006-03-14');
  await fillRest(page);
  await toStep(page, 6);
  const dobRow = page.getByRole('row', { name: /Date of birth/ });
  await expect(dobRow).toHaveText(/Date of birth\s*14 Mar 2006/);
  await dobRow.scrollIntoViewIfNeeded();
  await screen(page, '02-review-dob', { full: false, taps: true });
  const draft = await printProof(page, '03-print-draft-dob');
  expect(draft.text).toContain('14 Mar 2006');
  expect(draft.text).not.toContain('2006-03-14');

  // Final Submit, then "Print receipt".
  await page.getByTestId('final-submit').click();
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toBeVisible({ timeout: 15_000 });
  const receiptNo = (await receipt.locator('.outcome__receipt strong').innerText()).trim();
  const printBtn = receipt.getByRole('button', { name: 'Print receipt' });
  await expect(printBtn).toBeVisible();
  await receipt.scrollIntoViewIfNeeded();
  await screen(page, '04-receipt-print-button', { full: false, taps: true });
  await printBtn.click();
  expect(await page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);

  const paper = await printProof(page, '05-print-receipt');
  expect(paper.pages).toBe(1);
  expect(paper.text).toMatch(new RegExp(`Receipt number\\s+${receiptNo}`, 'i'));
  expect(paper.text).toContain('Acknowledgement');
  expect(paper.text).toContain('14 Mar 2006');
  expect(paper.text).not.toContain('Print receipt'); // the button itself is never on paper
  expect(errors, 'console').toEqual([]);
});

test('two offline devices give IFSC two different values: two conflict cards, each naming its device and value; both settle, both losers logged', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop-1440', 'three devices: the laptop view is the one checked at both widths below');
  const laptop = await device(browser, info);
  const errs = watchConsole(laptop.page);
  const appNo = await startAsRohit(laptop.page, 'Laptop');
  const tablet = await device(browser, info);
  await loginTo(tablet.page, appNo, 'Tablet');
  const phone = await device(browser, info);
  await loginTo(phone.page, appNo, 'Phone');
  for (const d of [laptop, tablet, phone]) {
    await d.page.goto('/apply/4');
    await live(d.page);
  }

  // Tablet and phone lose the network and each change IFSC.
  await tablet.ctx.setOffline(true);
  await phone.ctx.setOffline(true);
  await tablet.page.locator('#f-ifsc').fill('DEMO0004812');
  await phone.page.locator('#f-ifsc').fill('DEMO0004813');
  await expect(tablet.page.getByTestId('pending-count')).toHaveText('Offline · 1 change pending');
  await expect(phone.page.getByTestId('pending-count')).toHaveText('Offline · 1 change pending');

  // Meanwhile the laptop, online, saves its own value.
  await laptop.page.locator('#f-ifsc').fill('DEMO0004821');
  await expect(laptop.page.getByText(/^Saved to server at/)).toBeVisible({ timeout: 5_000 });

  // Both come back: each held edit is its own conflict.
  await tablet.ctx.setOffline(false);
  await expect(tablet.page.getByTestId('conflict')).toHaveCount(1, { timeout: 15_000 });
  await phone.ctx.setOffline(false);
  const cards = laptop.page.getByTestId('conflict');
  await expect(cards).toHaveCount(2, { timeout: 15_000 });
  const fromTablet = cards.filter({ hasText: 'DEMO0004812' });
  const fromPhone = cards.filter({ hasText: 'DEMO0004813' });
  await expect(fromTablet.getByTestId('keep-held')).toContainText(/Tablet \(offline, \d{2}:\d{2} IST\)DEMO0004812Keep this/);
  await expect(fromPhone.getByTestId('keep-held')).toContainText(/Phone \(offline, \d{2}:\d{2} IST\)DEMO0004813Keep this/);
  for (const c of [fromTablet, fromPhone]) {
    await expect(c.getByRole('heading')).toHaveText('Two devices changed IFSC');
    await expect(c.getByTestId('keep-current')).toContainText(/Laptop \(\d{2}:\d{2} IST\)DEMO0004821Keep this/);
  }
  await expect(laptop.page.locator('#f-ifsc')).toHaveValue('DEMO0004821');
  // Once both have reported in again, the "unsynced change" banners go.
  await expect(laptop.page.getByText(/reported 1 unsynced change/)).toHaveCount(0, { timeout: 15_000 });
  await screen(laptop.page, '06-two-conflict-cards', { taps: true });
  // The same two cards at phone width, on the phone itself.
  await phone.page.setViewportSize({ width: 375, height: 812 });
  await expect(phone.page.getByTestId('conflict')).toHaveCount(2, { timeout: 5_000 });
  await screen(phone.page, '06-two-conflict-cards', { taps: true });

  // Settle them one by one on the laptop: keep the tablet's, then keep what the form has.
  await fromTablet.getByTestId('keep-held').click();
  await expect(laptop.page.getByTestId('notice')).toContainText(/Kept DEMO0004812 \(Tablet, offline, \d{2}:\d{2} IST\)\. Not used, kept in the log: DEMO0004821/);
  await expect(cards).toHaveCount(1);
  await expect(laptop.page.locator('#f-ifsc')).toHaveValue('DEMO0004812');
  await expect(cards.getByTestId('keep-current')).toContainText('DEMO0004812');
  await cards.getByTestId('keep-current').click();
  await expect(cards).toHaveCount(0);
  await expect(phone.page.getByTestId('conflict')).toHaveCount(0, { timeout: 5_000 });
  await expect(phone.page.locator('#f-ifsc')).toHaveValue('DEMO0004812');
  const rec = (await (await laptop.page.request.get('/api/application/server-record')).json()) as { audit: { action: string }[] };
  const log = rec.audit.map((a) => a.action).join('\n');
  expect(log).toMatch(/Conflict on IFSC settled: Kept DEMO0004812 .*Not used, kept in the log: DEMO0004821 \(Laptop/);
  expect(log).toMatch(/Conflict on IFSC settled: Kept DEMO0004812 .*Not used, kept in the log: DEMO0004813 \(Phone, offline/);
  expect(errs, 'laptop console').toEqual([]);
  await Promise.all([laptop.ctx.close(), tablet.ctx.close(), phone.ctx.close()]);
});

test('abuse is refused, the demo is not: while one network floods sandboxes and café codes, a judge on another network does the whole tour', async ({ browser, playwright }, info) => {
  test.setTimeout(150_000);
  await clearOfWindowEdge();
  const abuserIp = testIp(203);
  const judgeIp = testIp(198);
  const abuser = await playwright.request.newContext({ baseURL: BASE, extraHTTPHeaders: { 'x-forwarded-for': abuserIp } });
  const statuses = (rs: APIResponse[]) => rs.map((r) => r.status());

  // The flood runs while the judge works.
  const flood = (async () => {
    const sandboxes = await Promise.all(Array.from({ length: 30 }, () => abuser.post('/api/sandboxes', { data: {} })));
    const codes = await Promise.all(Array.from({ length: 30 }, () => abuser.post('/api/cafe/handoffs', { data: { cafeName: 'Flood' } })));
    return { sandboxes, codes };
  })();

  const judge = await device(browser, info, judgeIp);
  const errs = watchConsole(judge.page);
  const judgeCodes: number[] = [];
  judge.page.on('response', (r) => {
    if (r.url().includes('/api/')) judgeCodes.push(r.status());
  });
  await startAsRohit(judge.page, deviceOf(info));
  await live(judge.page);
  await fillRest(judge.page);
  await toStep(judge.page, 6);
  await judge.page.getByTestId('final-submit').click();
  await expect(judge.page.getByTestId('receipt')).toBeVisible({ timeout: 15_000 });

  // The judge's café PC is on the same network as the judge.
  const cafe = await device(browser, info, judgeIp);
  await cafe.page.goto('/cafe');
  await cafe.page.getByRole('button', { name: 'Get a pairing code' }).click();
  const code = (await cafe.page.getByTestId('cafe-code').innerText()).replace(/\s/g, '');
  await judge.page.goto('/pair');
  await judge.page.getByTestId('pair-code').fill(code);
  await judge.page.getByRole('button', { name: 'Continue' }).click();
  await judge.page.getByRole('button', { name: 'Approve' }).click();
  await expect(cafe.page.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821');

  const { sandboxes, codes } = await flood;
  const sb = statuses(sandboxes);
  const cc = statuses(codes);
  expect(sb.filter((s) => s === 201).length).toBeGreaterThanOrEqual(20);
  expect(sb.filter((s) => s === 429).length).toBeGreaterThanOrEqual(1);
  expect(sb.filter((s) => s !== 201 && s !== 429)).toEqual([]);
  expect(cc.filter((s) => s === 429).length).toBeGreaterThanOrEqual(1);
  const refused = sandboxes.find((r) => r.status() === 429)!;
  expect(await refused.json()).toEqual({ error: 'rate_limited', message: expect.stringMatching(/^Too many new demo applications from your network\. Try again in \d+ min\.$/) });
  expect(Number(refused.headers()['retry-after'])).toBeGreaterThan(0);

  // What the abuser's own browser shows: the message, not a broken page.
  const blocked = await device(browser, info, abuserIp);
  await blocked.page.goto('/');
  await blocked.page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(blocked.page.getByRole('alert')).toHaveText(/Too many new demo applications from your network\. Try again in \d+ min\./);
  await screen(blocked.page, '07-rate-limited-landing', { taps: true });

  expect(judgeCodes.filter((s) => s === 429), 'judge got a 429').toEqual([]);
  expect(judgeCodes.filter((s) => s >= 500), 'judge got a 5xx').toEqual([]);
  expect(errs, 'judge console').toEqual([]);
  await Promise.all([abuser.dispose(), judge.ctx.close(), cafe.ctx.close(), blocked.ctx.close()]);
});

test('a value the server refuses is named in the notice, and the field shows the last saved value', async ({ page }, info) => {
  const errors = watchConsole(page);
  await startAsRohit(page, deviceOf(info));
  await live(page);
  const aadhaar = page.locator('#f-aadhaar');
  const saved = await aadhaar.inputValue();
  await aadhaar.fill('14927365731a');
  const notice = page.getByTestId('notice');
  await expect(notice).toContainText('Not saved: the server refused the value for Aadhaar number (demo): wrong format or too long. The form shows the last saved value.', { timeout: 10_000 });
  await expect(aadhaar).toHaveValue(saved);
  await notice.scrollIntoViewIfNeeded();
  await screen(page, '08-refused-value-notice', { full: false, taps: true });
  expect(errors, 'console').toEqual([]);
});
