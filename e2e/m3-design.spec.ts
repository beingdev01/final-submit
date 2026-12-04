// M3: every screen in the new design, at 375 and 1440 (the two projects),
// plus 768 and 1280 spot checks and A4 print. Each screen is checked before
// its screenshot: no horizontal overflow, no clipped text, no chip/tag/button
// whose text wraps onto a second line, and (on the form) no tap target under
// 44 px. Screenshots, PDFs and the check log go to .muse/qa/round04/.
// Runs against the QA server (:5091).
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';

// QA_DIR (e.g. a later round's regression run) keeps this round's screenshots as they were.
const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/m3` : '.muse/qa/round04';
mkdirSync(QA, { recursive: true });
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5091';
/** A4 at 96 dpi inside 10 mm margins: 190 × 277 mm. */
const A4_AREA = { width: 718, height: 1047 };
/** The seed's real-looking (fictional) numbers: never on paper or a café screen in full. */
const FULL_NUMBERS = ['149273657316', '30210004821', '9000000001'];

const width = (p: Page) => p.viewportSize()!.width;

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    // Simulated drops and offline contexts make the browser log failed requests.
    if (m.type() === 'error' && !/net::ERR|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

interface LayoutReport {
  overflow: string[];
  wraps: string[];
  small: string[];
}

/** Runs in the page: what is wider than the screen, clipped, wrapped, or too small to tap. */
function inspect(taps: boolean): LayoutReport {
  const vw = document.documentElement.clientWidth;
  const hidden = (el: Element) => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.clipPath.startsWith('inset(50%')) return true;
    }
    return false;
  };
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && !hidden(el);
  };
  const desc = (el: Element) =>
    `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : ''} "${(el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48)}"`;

  const overflow: string[] = [];
  if (document.documentElement.scrollWidth > vw + 1) overflow.push(`document is ${document.documentElement.scrollWidth}px wide (viewport ${vw}px)`);
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg, .table-wrap, .log, .crop__stage, .dialog-backdrop') && !el.matches('.dialog-backdrop')) continue;
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) overflow.push(`${desc(el)} spans ${Math.round(r.left)}..${Math.round(r.right)}px`);
    // Text inputs scroll their own value; everything else must not clip.
    if (el.matches('input, textarea, select')) continue;
    const ox = getComputedStyle(el).overflowX;
    if ((ox === 'hidden' || ox === 'clip') && el.scrollWidth > el.clientWidth + 1) overflow.push(`${desc(el)} clips its content`);
  }

  // Lines of visible text in an element (text nodes only; icons ignored).
  const lines = (el: Element) => {
    const tops: number[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent?.trim() || hidden(n.parentElement!)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const rc of range.getClientRects()) {
        if (rc.width > 0 && !tops.some((t) => Math.abs(t - rc.top) < 8)) tops.push(rc.top);
      }
    }
    return tops.length;
  };
  const wraps: string[] = [];
  for (const el of document.querySelectorAll('.chip:not(.chip--wrap), .tag, .btn:not(.btn--wrap), .rail__dot, .live, .stamp')) {
    if (shown(el) && lines(el) > 1) wraps.push(desc(el));
  }

  const small: string[] = [];
  if (taps) {
    for (const el of document.querySelectorAll('button, a[href], input, select, textarea, summary, label.btn')) {
      if (!shown(el) && !(el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'file'))) continue;
      if (el.closest('.crop__stage')) continue;
      // WCAG's inline exception: a link inside a sentence.
      if (getComputedStyle(el).display === 'inline') continue;
      let target: Element = el;
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'file')) {
        const label = el.closest('label');
        if (!label || !shown(label)) continue;
        target = label;
      }
      const r = target.getBoundingClientRect();
      if (r.height < 44 - 0.5 || r.width < 44 - 0.5) small.push(`${desc(target)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
  }
  return { overflow, wraps, small };
}

async function check(page: Page, name: string, taps: boolean) {
  const res = await page.evaluate(inspect, taps);
  appendFileSync(`${QA}/layout-checks.jsonl`, JSON.stringify({ name, width: width(page), ...res, at: new Date().toISOString() }) + '\n');
  expect(res.overflow, `${name} @${width(page)}: overflow or clipping`).toEqual([]);
  expect(res.wraps, `${name} @${width(page)}: text wrapped inside a chip, tag or button`).toEqual([]);
  if (taps) expect(res.small, `${name} @${width(page)}: tap targets under 44 px`).toEqual([]);
}

/** Check, then screenshot `<name>-<width>.png`. */
async function screen(page: Page, name: string, opts: { full?: boolean; taps?: boolean } = {}) {
  await check(page, name, opts.taps ?? false);
  // A full-page shot from the top: sticky parts (the step rail) then sit where a reader starts.
  if (opts.full ?? true) await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${QA}/${name}-${width(page)}.png`, fullPage: opts.full ?? true });
}

/** Print media inside an A4 page area: a PNG of the first page, the real A4 PDF,
 * and the text that would be on paper (checked for full numbers). */
async function printProof(page: Page, name: string): Promise<{ pages: number; text: string }> {
  const before = page.viewportSize()!;
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize(A4_AREA);
  await page.screenshot({ path: `${QA}/${name}-a4.png` });
  const text = await page.evaluate(() => document.body.innerText);
  const pdf = await page.pdf({ path: `${QA}/${name}.pdf`, format: 'A4', preferCSSPageSize: true, printBackground: true });
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize(before);
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  writeFileSync(`${QA}/${name}.txt`, text);
  expect(text).not.toMatch(/\d{12}/);
  for (const n of FULL_NUMBERS) expect(text).not.toContain(n);
  expect(text).toContain('XXXX XXXX');
  return { pages, text };
}

async function device(browser: Browser, info: TestInfo): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: info.project.use.viewport!, hasTouch: info.project.use.hasTouch, baseURL: BASE });
  return { ctx, page: await ctx.newPage() };
}

async function loginTo(page: Page, applicationNo: string, label: string, shotName?: string): Promise<void> {
  if (!page.url().includes('/login')) await page.goto(`/login?app=${applicationNo}`);
  await page.getByLabel('This device is my').selectOption(label);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  if (shotName) await screen(page, shotName, { taps: true });
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/\d$/);
}

async function startAsRohit(page: Page, label: string, shots = false): Promise<string> {
  await page.goto('/');
  if (shots) await screen(page, '01-landing', { taps: true });
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  await loginTo(page, applicationNo, label, shots ? '02-login-otp' : undefined);
  return applicationNo;
}

const live = (page: Page) => expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 10_000 });
const toStep = (page: Page, n: number) => page.getByRole('button', { name: new RegExp(`^${n} `) }).click();
const deviceOf = (info: TestInfo) => (info.project.name.startsWith('mobile') ? 'Phone' : 'Laptop');

async function fillRest(page: Page) {
  await toStep(page, 2);
  await page.getByRole('button', { name: 'Use it' }).click();
  await toStep(page, 3);
  await page.getByRole('button', { name: 'Use it' }).click();
  await toStep(page, 4);
  await page.getByRole('button', { name: 'Use it' }).click();
  await toStep(page, 5);
  await page.getByRole('button', { name: 'Use a sample photo' }).click();
  await expect(page.getByAltText('Passport photo preview')).toBeVisible();
}

async function arm(page: Page, testId: 'drop-reply' | 'lose-request') {
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/demo/drops') && r.ok()), page.getByTestId(testId).check()]);
  await expect(page.getByTestId(testId)).toBeChecked();
}

test('student screens: landing, login, the six steps with an error state, the three outcome cards, the locked form and its A4 print', async ({ page }, info) => {
  const errors = watchConsole(page);
  await startAsRohit(page, deviceOf(info), true);
  await live(page);
  await screen(page, '03-step1-personal', { taps: true });

  // An error state: a PIN code that is too short.
  const pin = page.locator('#f-pincode');
  const seedPin = await pin.inputValue();
  await pin.fill('2260');
  await pin.blur();
  const pinError = page.getByText('Enter a 6-digit PIN code.');
  await expect(pinError).toBeVisible();
  await pinError.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await screen(page, '04-field-error', { full: false, taps: true });
  await pin.fill(seedPin);

  // The review before the rest is filled in: what still needs fixing.
  await toStep(page, 6);
  await expect(page.getByRole('heading', { name: /things need fixing/ })).toBeVisible();
  await screen(page, '05-review-with-problems', { taps: true });

  for (const [n, name] of [
    [2, '06-step2-academic'],
    [3, '07-step3-income'],
    [4, '08-step4-bank'],
  ] as const) {
    await toStep(page, n);
    await screen(page, name, { taps: true });
    await page.getByRole('button', { name: 'Use it' }).click();
  }
  await toStep(page, 5);
  await screen(page, '09-step5-documents', { taps: true });
  await page.getByRole('button', { name: 'Use a sample photo' }).click();
  await expect(page.getByAltText('Passport photo preview')).toBeVisible();
  await page.getByRole('button', { name: 'Edit crop' }).click();
  await expect(page.getByTestId('crop-readout')).toContainText('→');
  await screen(page, '10-step5-crop', { taps: true });
  await page.getByTestId('crop-editor').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'View', exact: true }).nth(1).click();
  await expect(page.getByTestId('doc-preview')).toContainText('Income certificate');
  await screen(page, '11-document-preview', { full: false });
  await page.getByTestId('doc-preview').getByRole('button', { name: 'Close' }).click();

  // Outcome 1: arrived but rejected (income above the scheme limit).
  await toStep(page, 3);
  await page.getByLabel(/Annual family income/).fill('300000');
  await toStep(page, 6);
  await screen(page, '12-review-ready', { taps: true });
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('rejected')).toContainText('above this scheme');
  await page.getByTestId('rejected').scrollIntoViewIfNeeded();
  await screen(page, '13-outcome-rejected', { full: false });
  await page.getByRole('button', { name: /Fix it on step 3/ }).click();
  await page.getByLabel(/Annual family income/).fill('180000');
  await toStep(page, 6);

  // Outcome 2: never arrived (the demo switch loses the request).
  await page.getByTestId('demo-panel').locator('summary').click();
  await expect(page.getByText('Server record')).toBeVisible();
  await arm(page, 'lose-request');
  await page.getByTestId('demo-panel').scrollIntoViewIfNeeded();
  await screen(page, '14-demo-panel', { taps: true });
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('never-arrived')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('never-arrived').scrollIntoViewIfNeeded();
  await screen(page, '15-outcome-never-arrived', { full: false });

  // Outcome 3: reached (the reply is dropped after the server saved it).
  // Hold the requests a moment so "Submitting…" and "Checking…" can be photographed.
  await arm(page, 'drop-reply');
  const hold = (ms: number) => async (route: import('@playwright/test').Route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  };
  await page.route('**/api/application/submit', hold(2000));
  await page.route('**/api/application/attempts/*', hold(2500));
  await page.getByRole('button', { name: 'Submit now' }).click();
  await expect(page.getByTestId('submitting')).toBeVisible();
  await screen(page, '15b-outcome-submitting', { full: false });
  await expect(page.getByTestId('checking')).toBeVisible({ timeout: 10_000 });
  await screen(page, '15c-outcome-checking', { full: false });
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toContainText(/Your submission reached the server at \d{2}:\d{2}:\d{2} IST/, { timeout: 20_000 });
  await page.unrouteAll();
  await receipt.scrollIntoViewIfNeeded();
  await screen(page, '16-outcome-reached-receipt', { full: false });
  await page.evaluate(() => window.scrollTo(0, 0));
  await screen(page, '17-receipt-step6', { taps: true });

  // Locked: an earlier step shows the receipt and read-only fields.
  await toStep(page, 1);
  await expect(receipt).toBeVisible();
  await screen(page, '18-locked-step1', { taps: true });

  // A4 print of the acknowledgement (once; paper does not depend on the screen).
  if (info.project.name === 'desktop-1440') {
    const { pages, text } = await printProof(page, '19-print-receipt');
    expect(pages).toBe(1);
    expect(text).toMatch(/Receipt SCH-26-\d{6}/);
    expect(text).not.toMatch(/Log out|Print at a café|Demo controls|Next:/);
  }

  await page.goto('/no-such-page');
  await screen(page, '20-not-found');
  expect(errors, 'console errors on the golden path').toEqual([]);
});

test('café and phone: start, QR, pair, approve, masked café view, print preview and A4 print, ended, phone log', async ({ page, browser }, info) => {
  const phoneErrors = watchConsole(page);
  await startAsRohit(page, deviceOf(info));
  // Submitted first, so the café's view and print carry the receipt.
  await fillRest(page);
  await toStep(page, 6);
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('receipt')).toBeVisible({ timeout: 15_000 });
  await page.goto('/pair');
  await screen(page, '21-pair-home', { taps: true });

  const ctx = await browser.newContext({ viewport: page.viewportSize()!, hasTouch: info.project.use.hasTouch, baseURL: BASE });
  const cafe = await ctx.newPage();
  const cafeErrors = watchConsole(cafe);
  await cafe.goto('/cafe');
  await screen(cafe, '22-cafe-start', { taps: true });
  await cafe.getByRole('button', { name: 'Get a pairing code' }).click();
  await expect(cafe.getByRole('img', { name: /QR code for http/ })).toBeVisible();
  await screen(cafe, '23-cafe-qr', { taps: true });
  const code = (await cafe.getByTestId('cafe-code').innerText()).replace(/\s/g, '');

  await page.getByTestId('pair-code').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('approve-screen')).toBeVisible();
  await screen(page, '24-phone-approve', { taps: true });
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(/^Approved\. /)).toBeVisible();
  await expect(page.getByTestId('revoke')).toBeVisible();
  await screen(page, '25-phone-active-session', { taps: true });

  await expect(cafe.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821');
  await expect(cafe.getByText('Locked')).toHaveCount(6);
  await screen(cafe, '26-cafe-active', { taps: true });

  await cafe.evaluate(() => {
    window.print = () => {};
  });
  await cafe.getByRole('button', { name: 'Print application' }).click();
  await expect(cafe.getByTestId('print-sheet')).toContainText('XXXX XXXX 4821');
  await screen(cafe, '27-cafe-print-preview');
  if (info.project.name === 'desktop-1440') {
    const { pages, text } = await printProof(cafe, '28-print-cafe');
    expect(pages).toBe(1);
    expect(text).toMatch(/Receipt SCH-26-\d{6}/);
    expect(text).not.toMatch(/Printing…|QR code|Print application|End session/);
  }
  await cafe.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(cafe.getByTestId('cafe-ended')).toContainText('Printed. The session has ended.');
  await screen(cafe, '29-cafe-ended', { taps: true });
  await expect(page.getByTestId('handoff').first()).toContainText(/Printed at \d{2}:\d{2} IST/);
  await screen(page, '30-phone-cafe-log', { taps: true });

  expect(cafeErrors, 'café console').toEqual([]);
  expect(phoneErrors, 'phone console').toEqual([]);
  await ctx.close();
});

test('sync screens: offline banner, conflict prompt with both status chips on one line each, resolved notice, unsynced banner', async ({ browser }, info) => {
  const laptop = await device(browser, info);
  const lapErrors = watchConsole(laptop.page);
  const appNo = await startAsRohit(laptop.page, 'Laptop');
  const tablet = await device(browser, info);
  await loginTo(tablet.page, appNo, 'Tablet');
  await live(laptop.page);
  await tablet.page.goto('/apply/4');
  await live(tablet.page);

  // Offline on the laptop: four changes plus IFSC queue on the device.
  await laptop.ctx.setOffline(true);
  await toStep(laptop.page, 2);
  await laptop.page.locator('#f-lastExamPercent').fill('78.4');
  await toStep(laptop.page, 3);
  await laptop.page.locator('#f-annualIncome').fill('180000');
  await toStep(laptop.page, 4);
  await laptop.page.locator('#f-accountHolder').fill('Rohit Kumar Verma');
  await laptop.page.locator('#f-bankName').fill('Demo Gramin Bank, Sitapur');
  await laptop.page.locator('#f-ifsc').fill('DEMO0004821');
  await expect(laptop.page.getByTestId('pending-count')).toHaveText('Offline · 5 changes pending');
  await laptop.page.evaluate(() => window.scrollTo(0, 0));
  await screen(laptop.page, '31-offline-pending', { full: false, taps: true });

  await tablet.page.locator('#f-ifsc').fill('DEMO0004812');
  await expect(tablet.page.getByText(/^Saved to server at/)).toBeVisible({ timeout: 5_000 });
  await laptop.ctx.setOffline(false);
  await expect(laptop.page.getByTestId('conflict')).toBeVisible({ timeout: 15_000 });
  await expect(laptop.page.getByTestId('synced')).toHaveText(/^Synced 4 changes at \d{2}:\d{2}:\d{2} IST · 1 needs your choice$/);
  await laptop.page.evaluate(() => window.scrollTo(0, 0));
  // The M2b nit: at 375 the status used to wrap inside one pill. Now two chips, each one line.
  await screen(laptop.page, '32-conflict-status-chips', { full: false, taps: true });
  await screen(laptop.page, '33-conflict-prompt-laptop', { taps: true });
  await expect(tablet.page.getByTestId('conflict')).toBeVisible({ timeout: 5_000 });
  await screen(tablet.page, '34-conflict-prompt-tablet', { taps: true });

  await laptop.page.getByTestId('keep-held').click();
  await expect(laptop.page.getByTestId('notice')).toContainText(/Kept DEMO0004821/);
  await laptop.page.evaluate(() => window.scrollTo(0, 0));
  await screen(laptop.page, '35-conflict-resolved', { full: false, taps: true });

  // The stall switch: the tablet sees the laptop's count.
  await laptop.page.getByText('Demo controls').click();
  await laptop.page.getByTestId('stall-uploads').check();
  await toStep(laptop.page, 1);
  await laptop.page.locator('#f-district').fill('Lucknow');
  await laptop.page.locator('#f-address').fill('Flat 4, Aliganj');
  await laptop.page.locator('#f-pincode').fill('226024');
  await expect(tablet.page.getByTestId('unsynced-banner')).toBeVisible({ timeout: 15_000 });
  await tablet.page.evaluate(() => window.scrollTo(0, 0));
  await screen(tablet.page, '36-unsynced-banner', { full: false, taps: true });
  await laptop.page.getByTestId('stall-uploads').uncheck();
  await expect(laptop.page.getByTestId('synced')).toHaveText(/^Synced 3 changes at/, { timeout: 15_000 });

  expect(lapErrors, 'laptop console').toEqual([]);
  await Promise.all([laptop.ctx.close(), tablet.ctx.close()]);
});

test('resume card and the silent-device banner, then the resumed field', async ({ browser }, info) => {
  const laptop = await device(browser, info);
  const appNo = await startAsRohit(laptop.page, 'Laptop');
  const tablet = await device(browser, info);
  const tabErrors = watchConsole(tablet.page);
  await loginTo(tablet.page, appNo, 'Tablet');
  await tablet.page.goto('/apply/1');
  await laptop.page.goto('/apply/4');
  await live(laptop.page);
  await laptop.page.locator('#f-ifsc').fill('DEMO0004821');
  await expect
    .poll(async () => ((await (await tablet.page.request.get('/api/devices')).json()) as { resume: { screen: { focus: string } } | null }).resume?.screen.focus)
    .toBe('ifsc');
  await laptop.ctx.close();
  await tablet.page.reload();
  await expect(tablet.page.getByTestId('resume-card')).toBeVisible({ timeout: 10_000 });
  await expect(tablet.page.getByTestId('silent-banner')).toBeVisible({ timeout: 10_000 });
  await screen(tablet.page, '37-resume-card-and-silent-banner', { full: false, taps: true });
  await tablet.page.getByTestId('resume-card').getByRole('button', { name: 'Resume' }).click();
  await expect(tablet.page.locator('#f-ifsc')).toBeFocused();
  await screen(tablet.page, '38-resumed-field', { full: false, taps: true });
  expect(tabErrors, 'tablet console').toEqual([]);
  await tablet.ctx.close();
});

test('responsive spot checks at 768 and 1280: a form step and the receipt', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop-1440', 'one run is enough: it sets its own sizes');
  const { ctx, page } = await device(browser, info);
  await startAsRohit(page, 'Tablet');
  await fillRest(page);
  const sizes = [
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ];
  for (const size of sizes) {
    await page.setViewportSize(size);
    await toStep(page, 1);
    await screen(page, '39-spot-form-step1', { taps: true });
    await toStep(page, 5);
    await screen(page, '40-spot-documents', { taps: true });
  }
  await toStep(page, 6);
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('receipt')).toBeVisible({ timeout: 15_000 });
  for (const size of sizes) {
    await page.setViewportSize(size);
    await page.evaluate(() => window.scrollTo(0, 0));
    await screen(page, '41-spot-receipt', { taps: true });
  }
  await ctx.close();
});
