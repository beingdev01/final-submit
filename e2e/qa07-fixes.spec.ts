// Brief 07: the fix list from the independent browser QA walk, proved in a real browser.
//   1. Login works first time, 5 times in a row, with no reload, even when the
//      browser drops this site's IndexedDB under the open page (the trigger of
//      "The database connection is closing" in the QA walk). A wrong code,
//      then a fresh one, logs in.
//   2. A failure in this page after the server said yes does not use up the
//      OTP: pressing Log in again with the same code logs in.
//   3. One browser is one device: logging in again lists it once.
//   4. Bank: "Next: Documents" works on the first click after "Use it" (5/5),
//      clicked where the button was when the person aimed at it.
//   5. Documents: the pre-attached previews render at once, with no photo,
//      with a busy IndexedDB, and with one the browser closed.
//   6. The login's demo notice is a tag on a notice, not a box like a field.
// Runs against the QA server (:5091); screenshots and proof files go to
// .muse/qa/round06/ (or $QA_DIR/qa07).
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { layoutKit } from './lib/layout.ts';

const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/qa07` : '.muse/qa/round06';
mkdirSync(QA, { recursive: true });
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5091';
const ORIGIN = new URL(BASE).origin;
const { screen } = layoutKit(QA);
const NOT_SENT = 'Saved on this device · not sent yet';

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/net::ERR|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

async function device(browser: Browser, info: TestInfo): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: info.project.use.viewport!, hasTouch: info.project.use.hasTouch, baseURL: BASE });
  return { ctx, page: await ctx.newPage() };
}

async function loginTo(page: Page, applicationNo: string, label: string): Promise<void> {
  if (!page.url().includes('/login')) await page.goto(`/login?app=${applicationNo}`);
  await page.getByLabel('This device is my').selectOption(label);
  await page.getByRole('button', { name: /^Send (a new )?OTP$/ }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/\d$/);
}

async function newApplication(page: Page): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  return new URL(page.url()).searchParams.get('app')!;
}

/** What Chrome does on "clear site data" (settings, DevTools, an automation
 * tool) or a storage failure: this site's IndexedDB goes away under the open
 * page, and the page's open connection is closed by the browser. */
async function browserDropsDatabase(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'indexeddb' });
  await cdp.detach();
}

/** Another connection holds a read-write transaction on the document cache
 * for `ms`: every read of it waits (a busy or slow IndexedDB). */
async function busyDocCache(page: Page, ms: number): Promise<void> {
  await page.evaluate(
    (ms) =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('final-submit');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const store = db.transaction('docs', 'readwrite').objectStore('docs');
          const until = Date.now() + ms;
          const spin = () => {
            if (Date.now() < until) store.get('busy').onsuccess = spin;
            else db.close();
          };
          spin();
          resolve();
        };
      }),
    ms,
  );
}

const live = (page: Page) => expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 10_000 });
const toStep = (page: Page, n: number) => page.getByRole('button', { name: new RegExp(`^${n} `) }).click();
const deviceOf = (info: TestInfo) => (info.project.name.startsWith('mobile') ? 'Phone' : 'Laptop');
const width = (info: TestInfo) => info.project.use.viewport!.width;
const proof = (name: string, info: TestInfo, data: unknown) =>
  writeFileSync(`${QA}/${name}-${width(info)}.json`, JSON.stringify(data, null, 2) + '\n');

test('1. login works first time, 5 times in a row (fresh OTP each, no reload), even when the browser drops the database under the page; a wrong code then a fresh one logs in', async ({ page }, info) => {
  test.setTimeout(120_000);
  const errors = watchConsole(page);
  const applicationNo = await newApplication(page);
  await page.evaluate(() => ((window as unknown as { sameDocument: boolean }).sameDocument = true));
  const attempts: { attempt: number; otp: string; databaseDropped: boolean; loginMs: number; result: string }[] = [];
  for (let i = 1; i <= 5; i++) {
    if (i > 1) {
      // Out and back in through the UI: the same page, never reloaded.
      await page.getByRole('button', { name: 'Log out' }).click();
      await expect(page).toHaveURL(`${BASE}/`);
      await page.getByRole('link', { name: 'Log in with it' }).click();
      await page.getByLabel('Application number').fill(applicationNo);
    }
    await page.getByLabel('This device is my').selectOption(deviceOf(info));
    await page.getByRole('button', { name: /^Send (a new )?OTP$/ }).click();
    await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
    const otp = await page.locator('.otp').innerText();
    if (i === 1) await screen(page, '01-login-demo-notice', { taps: true });
    // The trigger from the QA walk, before every attempt.
    await browserDropsDatabase(page);
    await page.getByRole('button', { name: 'Use it' }).click();
    const t0 = Date.now();
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/apply\/\d$/);
    await live(page);
    await expect(page.getByRole('alert')).toHaveCount(0);
    attempts.push({ attempt: i, otp, databaseDropped: true, loginMs: Date.now() - t0, result: 'logged in first time' });
  }
  expect(new Set(attempts.map((a) => a.otp)).size).toBe(5);
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
  // This device keeps its copy again (IndexedDB reopened, not a memory fallback).
  await expect(page.getByText('Not saved on this device (storage unavailable)')).toHaveCount(0);

  // A wrong code, then a fresh one.
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('link', { name: 'Log in with it' }).click();
  await page.getByLabel('Application number').fill(applicationNo);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  const shown = await page.locator('.otp').innerText();
  await page.getByLabel('6-digit OTP').fill(shown === '000000' ? '000001' : '000000');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText(/Wrong OTP\. 4 tries left\./);
  // A new OTP may be requested 20 s after the last one.
  await expect(async () => {
    await page.getByRole('button', { name: 'Send a new OTP' }).click();
    await expect(page.locator('.otp')).not.toHaveText(shown, { timeout: 1_000 });
  }).toPass({ timeout: 30_000, intervals: [2_000] });
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/\d$/);
  await live(page);

  expect(errors).toEqual([]);
  proof('proof-login-5x', info, { applicationNo, attempts, wrongThenFresh: 'logged in', consoleErrors: errors.length });
});

test('2. a failure in this page after the server said yes does not use up the OTP: the same code logs in', async ({ page }, info) => {
  const applicationNo = await newApplication(page);
  const calls = { otp: 0, verify: 0 };
  page.on('request', (r) => {
    if (r.url().endsWith('/api/auth/otp')) calls.otp += 1;
    if (r.url().endsWith('/api/auth/verify')) calls.verify += 1;
  });
  // Simulated client-side failure: the page cannot open the application
  // right after the login (the connection drops once).
  let dropped = false;
  await page.route('**/api/application', (route) => {
    if (!dropped && route.request().method() === 'GET') {
      dropped = true;
      return route.abort('connectionreset');
    }
    return route.continue();
  });
  await page.getByLabel('This device is my').selectOption(deviceOf(info));
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await page.getByRole('button', { name: 'Use it' }).click();
  const otp = await page.getByLabel('6-digit OTP').inputValue();
  await page.getByRole('button', { name: 'Log in' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Logged in, but this page could not open the application');
  await expect(alert).toContainText('this OTP still works on this device until it expires');
  await screen(page, '02-login-client-failure', { taps: true });

  // Same code, Log in again: in.
  expect(await page.getByLabel('6-digit OTP').inputValue()).toBe(otp);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/\d$/);
  await live(page);
  expect(calls).toEqual({ otp: 1, verify: 2 });
  // One login, one device.
  const devices = await (await page.request.get('/api/devices')).json();
  expect(devices.devices).toHaveLength(1);
  proof('proof-otp-not-burnt', info, { applicationNo, calls, devices: devices.devices.map((d: { label: string }) => d.label) });
});

test('3. one browser is one device: logging in again (after a reload, no logout) lists it once', async ({ browser }, info) => {
  const laptop = await device(browser, info);
  const phone = await device(browser, info);
  const applicationNo = await newApplication(laptop.page);
  await loginTo(laptop.page, applicationNo, 'Laptop');
  await live(laptop.page);
  // The QA walk: a reload on the login page, then a login again.
  await laptop.page.goto(`/login?app=${applicationNo}`);
  await loginTo(laptop.page, applicationNo, 'Laptop');
  await live(laptop.page);
  await loginTo(phone.page, applicationNo, 'Phone');
  await live(phone.page);

  const onLaptop = laptop.page.getByTestId('devices');
  const onPhone = phone.page.getByTestId('devices');
  // The phone lists on connect; the laptop learns of a new device with its next heartbeat (10 s).
  await expect(onPhone).toHaveText('Your devices: Laptop online · Phone (this one)');
  await expect(onLaptop).toHaveText('Your devices: Laptop (this one) · Phone online', { timeout: 15_000 });
  for (const p of [laptop.page, phone.page]) await p.evaluate(() => window.scrollTo(0, 0));
  await screen(laptop.page, '03-devices-after-relogin', { full: false });
  await screen(phone.page, '03-devices-other-device', { full: false });
  proof('proof-devices', info, { applicationNo, laptop: await onLaptop.innerText(), phone: await onPhone.innerText() });
  await laptop.ctx.close();
  await phone.ctx.close();
});

test('4. bank: "Next: Documents" works on the first click after "Use it", 5 of 5, clicked where the button was when aimed at', async ({ page }, info) => {
  test.setTimeout(90_000);
  const applicationNo = await newApplication(page);
  await loginTo(page, applicationNo, deviceOf(info));
  await live(page);
  const next = page.getByRole('button', { name: /^Next: Documents/ });
  const ifsc = page.locator('#f-ifsc');
  const runs: { run: number; aimedY: number; settledY: number; moved: number; navigated: boolean }[] = [];
  for (let run = 1; run <= 5; run++) {
    await toStep(page, 4);
    await expect(page).toHaveURL(/\/apply\/4$/);
    if (run > 1) await ifsc.fill('');
    await expect(page.getByText(NOT_SENT)).toBeHidden();
    await next.scrollIntoViewIfNeeded();
    await page.locator('.field', { has: ifsc }).getByRole('button', { name: 'Use it' }).click();
    await expect(page.getByText(NOT_SENT)).toBeVisible();
    // Where the button is as the person (or a tool) aims at it ...
    const aimed = (await next.boundingBox())!;
    // ... and where it is after the server acknowledged the edit.
    await expect(page.getByText(NOT_SENT)).toBeHidden();
    await page.waitForTimeout(300);
    const settled = (await next.boundingBox())!;
    // The click lands low on the button, where the old 25 px jump made it miss.
    await page.mouse.click(aimed.x + aimed.width / 2, aimed.y + aimed.height * 0.8);
    await expect(page).toHaveURL(/\/apply\/5$/, { timeout: 3_000 });
    runs.push({ run, aimedY: Math.round(aimed.y), settledY: Math.round(settled.y), moved: Math.round(settled.y - aimed.y), navigated: true });
    expect(Math.abs(settled.y - aimed.y)).toBeLessThan(1);
  }
  await expect(ifsc).toHaveCount(0);
  proof('proof-bank-next', info, { applicationNo, runs });
});

test('5. documents: the pre-attached previews render at once, with no photo attached, with a busy IndexedDB, and with one the browser closed', async ({ browser }, info) => {
  test.setTimeout(90_000);
  const timings: Record<string, number> = {};
  for (const mode of ['plain', 'busy-storage', 'database-dropped'] as const) {
    const { ctx, page } = await device(browser, info);
    const errors = watchConsole(page);
    const applicationNo = await newApplication(page);
    await loginTo(page, applicationNo, deviceOf(info));
    await live(page);
    await toStep(page, 4);
    if (mode === 'busy-storage') await busyDocCache(page, 6_000);
    if (mode === 'database-dropped') await browserDropsDatabase(page);
    const t0 = Date.now();
    await page.getByRole('button', { name: /^Next: Documents/ }).click();
    await expect(page.getByAltText('Income certificate preview')).toBeVisible({ timeout: 3_000 });
    await expect(page.getByAltText('Caste certificate preview')).toBeVisible({ timeout: 3_000 });
    timings[mode] = Date.now() - t0;
    // No photo yet: the previews do not wait for one.
    const photo = page.locator('section.doc', { has: page.getByRole('heading', { name: /Passport photo/ }) });
    await expect(photo.getByText('Not attached')).toBeVisible();
    await expect(page.getByText('Loading preview…')).toHaveCount(0);
    if (mode === 'plain') await screen(page, '04-documents-previews', { taps: true });
    expect(errors).toEqual([]);
    await ctx.close();
  }
  proof('proof-documents', info, { previewsVisibleMs: timings, budgetMs: 3_000 });
});
