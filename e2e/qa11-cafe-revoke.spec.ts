// Brief 11: does the café lock when the student revokes? The 5 Dec rehearsal saw
// a café tab stuck on "Printing…" with the masked sheet 15+ s after "Revoke now",
// in a cloud browser that never opened or closed a print dialog.
//
// Two café states, each with the live push and with Socket.IO blocked (the 3 s
// poll alone):
//   1. the normal café view (masked overview + "Print application");
//   2. the print preview ("Printing…" + the masked sheet), print dialog still open.
//
// Headless Chromium has no print dialog: window.print() returns at once and fires
// afterprint (measured: 6 ms), which would end the session as "printed" before any
// revoke. So the open dialog is modelled, as in the M2 spec, by a print() that
// returns without afterprint: the page keeps running.
//
// A third, diagnostic case models a dialog that BLOCKS the page, as desktop Chrome's
// native print dialog does (window.print() returns only when the dialog closes, then
// afterprint; not observable in headless Chromium). Nothing in a page can run while
// that dialog is open: no poll, no socket handler, no countdown.
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';

const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/qa11` : '.muse/qa/round11';
mkdirSync(QA, { recursive: true });

const width = (p: Page) => p.viewportSize()!.width;
const shot = (page: Page, name: string) => page.screenshot({ path: `${QA}/${name}-${width(page)}.png`, fullPage: true });
const deviceOf = (info: TestInfo) => (info.project.name.startsWith('mobile') ? 'Phone' : 'Laptop');
const REVOKED = 'The student revoked access from their phone.';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

async function startAsRohit(page: Page, info: TestInfo): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  await page.getByLabel('This device is my').selectOption(deviceOf(info));
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/\d$/);
  return applicationNo;
}

interface Cafe {
  ctx: BrowserContext;
  cafe: Page;
  errors: string[];
  /** Socket.IO traffic: requests aborted by the block, requests that got an answer, WebSockets opened. */
  socket: { aborted: number; answered: number; websockets: number };
}

/** A café PC (a fresh context, like an incognito window), paired and approved by the phone. */
async function pairedCafe(browser: Browser, page: Page, blockSocket: boolean): Promise<Cafe> {
  // Service workers stay allowed: Playwright's 'block' makes register() resolve to
  // undefined, which no real browser does, and the app's SW code then throws.
  const ctx = await browser.newContext({ viewport: page.viewportSize()!, baseURL: new URL(page.url()).origin });
  const socket = { aborted: 0, answered: 0, websockets: 0 };
  if (blockSocket) {
    await ctx.route('**/socket.io/**', (r) => {
      socket.aborted += 1;
      return r.abort();
    });
  }
  const cafe = await ctx.newPage();
  cafe.on('requestfinished', (r) => {
    if (r.url().includes('/socket.io/')) socket.answered += 1;
  });
  cafe.on('websocket', () => (socket.websockets += 1));
  const errors = watchErrors(cafe);
  await cafe.goto('/cafe');
  await cafe.getByRole('button', { name: 'Get a pairing code' }).click();
  const code = (await cafe.getByTestId('cafe-code').innerText()).replace(/\s/g, '');
  await page.goto('/pair');
  await page.getByTestId('pair-code').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(/^Approved\. /)).toBeVisible();
  await expect(cafe.getByTestId('cafe-active')).toBeVisible();
  await expect(cafe.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821');
  return { ctx, cafe, errors, socket };
}

/**
 * Café console errors up to the lock (the 401s of expectLocked's own old-token
 * requests come after). With the socket blocked, its aborted requests log
 * "net::ERR_FAILED": that is the block itself, proven by the counts.
 */
function cafeErrors(c: Cafe, blockSocket: boolean, upTo: number): string[] {
  const seen = c.errors.slice(0, upTo);
  if (!blockSocket) return seen;
  expect(c.socket.aborted, 'socket requests blocked').toBeGreaterThan(0);
  expect(c.socket.answered, 'socket requests answered').toBe(0);
  expect(c.socket.websockets, 'websockets opened').toBe(0);
  return seen.filter((e) => e !== 'Failed to load resource: net::ERR_FAILED');
}

/** Times on one machine: the revoke click on the phone, the ended screen on the café. */
async function armTimers(page: Page, cafe: Page): Promise<void> {
  await cafe.evaluate(() => {
    const w = window as unknown as { blankAt?: number };
    new MutationObserver(() => {
      if (!w.blankAt && document.querySelector('[data-testid="cafe-ended"]')) w.blankAt = Date.now();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page
    .getByTestId('revoke')
    .first()
    .evaluate((b) => b.addEventListener('click', () => ((window as unknown as { clickAt: number }).clickAt = Date.now()), { capture: true }));
}

interface Proof {
  state: string;
  delivery: 'push' | 'poll';
  msToLocked: number;
  serverAfter: { view: number; print: number };
  socket?: Cafe['socket'];
  extra?: Record<string, number>;
}

/** The café is locked: the ended card with the revoke message, no application data, no token, and the server refuses the old token. */
async function expectLocked(cafe: Page, applicationNo: string, token: string): Promise<{ view: number; print: number }> {
  await expect(cafe.getByTestId('cafe-ended')).toContainText(REVOKED);
  await expect(cafe.getByTestId('print-sheet')).toHaveCount(0);
  await expect(cafe.getByTestId('cafe-fields')).toHaveCount(0);
  const body = await cafe.locator('body').innerText();
  expect(body).not.toContain('XXXX');
  expect(body).not.toContain(applicationNo);
  expect(await cafe.evaluate(() => sessionStorage.getItem('fs-cafe'))).toBeNull();
  return cafe.evaluate(async (t) => {
    const h = { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' };
    const view = (await fetch('/api/cafe/view', { headers: h })).status;
    const print = (await fetch('/api/cafe/print', { method: 'POST', headers: h, body: '{}' })).status;
    return { view, print };
  }, token);
}

const tokenOf = async (cafe: Page) => (JSON.parse((await cafe.evaluate(() => sessionStorage.getItem('fs-cafe')))!) as { token: string }).token;

for (const delivery of ['push', 'poll'] as const) {
  const blockSocket = delivery === 'poll';
  const budget = blockSocket ? 3_500 : 1_000; // the 3 s poll (+ one round trip), or the live push

  test(`case 1, normal café view: "Revoke now" locks it (${delivery})`, async ({ page, browser }, info) => {
    const phoneErrors = watchErrors(page);
    const applicationNo = await startAsRohit(page, info);
    const c = await pairedCafe(browser, page, blockSocket);
    const { ctx, cafe } = c;
    const token = await tokenOf(cafe);
    await shot(cafe, `case1-${delivery}-before`);
    await armTimers(page, cafe);

    await page.getByTestId('revoke').first().click();
    await expect(page.getByTestId('handoff').first()).toContainText('Access revoked');
    await expect(cafe.getByTestId('cafe-ended')).toBeVisible({ timeout: budget });
    const errorsAtLock = c.errors.length;
    const serverAfter = await expectLocked(cafe, applicationNo, token);
    const msToLocked = (await cafe.evaluate(() => (window as unknown as { blankAt: number }).blankAt)) - (await page.evaluate(() => (window as unknown as { clickAt: number }).clickAt));
    expect(msToLocked).toBeLessThanOrEqual(budget);
    expect(serverAfter).toEqual({ view: 401, print: 401 });
    await shot(cafe, `case1-${delivery}-after`);

    const proof: Proof = { state: 'normal café view', delivery, msToLocked, serverAfter, socket: c.socket };
    writeFileSync(`${QA}/proof-case1-${delivery}-${width(page)}.json`, JSON.stringify(proof, null, 2) + '\n');
    expect(cafeErrors(c, blockSocket, errorsAtLock), 'café console errors').toEqual([]);
    expect(phoneErrors, 'phone console errors').toEqual([]);
    await ctx.close();
  });

  test(`case 2, print preview with the print dialog open: "Revoke now" locks it (${delivery})`, async ({ page, browser }, info) => {
    const phoneErrors = watchErrors(page);
    const applicationNo = await startAsRohit(page, info);
    const c = await pairedCafe(browser, page, blockSocket);
    const { ctx, cafe } = c;
    const token = await tokenOf(cafe);
    // The dialog opens and stays open: print() returns, afterprint never fires.
    await cafe.evaluate(() => {
      const w = window as unknown as { printCalls: number };
      w.printCalls = 0;
      window.print = () => {
        w.printCalls += 1;
      };
    });
    await cafe.getByRole('button', { name: 'Print application' }).click();
    await expect(cafe.getByText('Printing… The session ends when the print dialog closes.')).toBeVisible();
    await expect(cafe.getByTestId('print-sheet')).toContainText('XXXX XXXX 4821');
    await expect.poll(() => cafe.evaluate(() => (window as unknown as { printCalls: number }).printCalls)).toBe(1);
    await shot(cafe, `case2-${delivery}-before`);
    await armTimers(page, cafe);

    await page.getByTestId('revoke').first().click();
    await expect(page.getByTestId('handoff').first()).toContainText('Access revoked');
    await expect(cafe.getByTestId('cafe-ended')).toBeVisible({ timeout: budget });
    const errorsAtLock = c.errors.length;
    const serverAfter = await expectLocked(cafe, applicationNo, token);
    const msToLocked = (await cafe.evaluate(() => (window as unknown as { blankAt: number }).blankAt)) - (await page.evaluate(() => (window as unknown as { clickAt: number }).clickAt));
    expect(msToLocked).toBeLessThanOrEqual(budget);
    expect(serverAfter).toEqual({ view: 401, print: 401 });
    // The revoke came first, so the phone's log never says "Printed".
    await expect(page.getByTestId('handoff').first()).not.toContainText(/Printed at/);
    await shot(cafe, `case2-${delivery}-after`);

    const proof: Proof = { state: 'print preview, dialog open (page running)', delivery, msToLocked, serverAfter, socket: c.socket };
    writeFileSync(`${QA}/proof-case2-${delivery}-${width(page)}.json`, JSON.stringify(proof, null, 2) + '\n');
    expect(cafeErrors(c, blockSocket, errorsAtLock), 'café console errors').toEqual([]);
    expect(phoneErrors, 'phone console errors').toEqual([]);
    await ctx.close();
  });
}

test('diagnostic: a print dialog that blocks the page holds the preview until it closes, then the café locks at once', async ({ page, browser }, info) => {
  const HOLD_MS = 6_000;
  const applicationNo = await startAsRohit(page, info);
  const c = await pairedCafe(browser, page, false);
  const { ctx, cafe } = c;
  const token = await tokenOf(cafe);
  await cafe.evaluate((hold) => {
    const w = window as unknown as { dialogOpenAt?: number; dialogClosedAt?: number };
    window.print = () => {
      w.dialogOpenAt = Date.now();
      // A native modal dialog: no script, timer, poll or socket handler runs until it closes.
      const until = Date.now() + hold;
      while (Date.now() < until) {
        // blocked
      }
      w.dialogClosedAt = Date.now();
      window.dispatchEvent(new Event('afterprint'));
    };
  }, HOLD_MS);
  await armTimers(page, cafe);
  await cafe.getByRole('button', { name: 'Print application' }).click();
  await page.waitForTimeout(1_000); // the dialog is open by now
  await page.getByTestId('revoke').first().click();
  await expect(page.getByTestId('handoff').first()).toContainText('Access revoked');

  await expect(cafe.getByTestId('cafe-ended')).toBeVisible({ timeout: HOLD_MS + 5_000 });
  const errorsAtLock = c.errors.length;
  const serverAfter = await expectLocked(cafe, applicationNo, token);
  const { dialogOpenAt, dialogClosedAt, blankAt } = await cafe.evaluate(() => {
    const w = window as unknown as { dialogOpenAt: number; dialogClosedAt: number; blankAt: number };
    return { dialogOpenAt: w.dialogOpenAt, dialogClosedAt: w.dialogClosedAt, blankAt: w.blankAt };
  });
  const clickAt = await page.evaluate(() => (window as unknown as { clickAt: number }).clickAt);
  // The revoke happened while the dialog was open; the café could not change until it closed, then locked within 1 s.
  expect(clickAt).toBeGreaterThan(dialogOpenAt);
  expect(clickAt).toBeLessThan(dialogClosedAt);
  expect(blankAt).toBeGreaterThanOrEqual(dialogClosedAt);
  expect(blankAt - dialogClosedAt).toBeLessThanOrEqual(1_000);
  expect(serverAfter).toEqual({ view: 401, print: 401 });
  // afterprint after a revoke records no "Printed": the revoke ended the session first.
  await expect(page.getByTestId('handoff').first()).not.toContainText(/Printed at/);
  await shot(cafe, 'diag-blocking-dialog-after');

  const proof: Proof = {
    state: 'print preview, dialog blocking the page',
    delivery: 'push',
    msToLocked: blankAt - clickAt,
    serverAfter,
    extra: { revokeAfterDialogOpenedMs: clickAt - dialogOpenAt, dialogStillOpenForMs: dialogClosedAt - clickAt, lockedAfterDialogClosedMs: blankAt - dialogClosedAt },
  };
  writeFileSync(`${QA}/proof-diag-blocking-${width(page)}.json`, JSON.stringify(proof, null, 2) + '\n');
  expect(cafeErrors(c, false, errorsAtLock), 'café console errors').toEqual([]);
  await ctx.close();
});
