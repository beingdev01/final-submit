// Brief 09: the first click on Step 6 "Final Submit" must submit.
//
// The golden-path walk (live, 5 Dec 05:48 IST) found a dead first click, 3 of 3:
// no "Submitting…", no error, nothing stored, and after a reload one click
// worked. A cold Step 6 does not show it. It needs what the walk did between
// runs: an application in the same page reached its receipt (submitted here,
// or opened already submitted), then Log out and "Try it as Rohit" again,
// without a reload. The new application's Final Submit then ignored every
// click, because the controller still held the old application's "reached".
//
// Each test clicks Final Submit exactly once per application and proves the
// submit started from that click: "Submitting…" or the receipt, one request,
// and the server's record of one attempt and one submission.
// Runs against the QA server (:5091); screenshots go to .muse/qa/round08/.
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/qa08` : '.muse/qa/round08';
mkdirSync(QA, { recursive: true });

const width = (info: TestInfo) => info.project.use.viewport!.width;
const deviceOf = (info: TestInfo) => (info.project.name.startsWith('mobile') ? 'Phone' : 'Laptop');

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/net::ERR|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

/** From the landing page: a new sandbox, logged in on this device. */
async function newApplication(page: Page, info: TestInfo): Promise<string> {
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  await page.getByLabel('This device is my').selectOption(deviceOf(info));
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/1$/);
  return applicationNo;
}

/** Steps 2-5 as the demo fills them, then Step 6 with Final Submit enabled. */
async function fillToReview(page: Page) {
  await page.getByRole('button', { name: /Next: Academic/ }).click();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: /Next: Income/ }).click();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: /Next: Bank/ }).click();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: /Next: Documents/ }).click();
  await page.getByRole('button', { name: 'Use a sample photo' }).click();
  await expect(page.getByAltText('Passport photo preview')).toBeVisible();
  await page.getByRole('button', { name: /Next: Review/ }).click();
  await expect(page).toHaveURL(/\/apply\/6$/);
  await expect(page.getByTestId('final-submit')).toBeEnabled();
}

interface Proof {
  applicationNo: string;
  receiptNo: string;
  clicks: 1;
  submitRequests: number;
  server: string;
}

/** ONE click on Final Submit, and proof that this click submitted. */
async function clickOnceAndProve(page: Page, applicationNo: string, shotName: string): Promise<Proof> {
  let submitRequests = 0;
  const count = (r: { url(): string; method(): string }) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/application/submit')) submitRequests += 1;
  };
  page.on('request', count);
  const button = page.getByTestId('final-submit');
  await button.scrollIntoViewIfNeeded();
  await button.click();
  // The click starts the submit: "Submitting…" (or already the receipt) at once,
  // not after a reload or a second click.
  await expect(page.getByTestId('submitting').or(page.getByTestId('receipt'))).toBeVisible({ timeout: 3_000 });
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toBeVisible({ timeout: 10_000 });
  await expect(receipt).toContainText(/Your submission reached the server at \d{2}:\d{2}:\d{2} IST/);
  const receiptNo = (await receipt.locator('.outcome__receipt strong').textContent())!;
  page.off('request', count);
  const r = await page.request.get('/api/application/server-record');
  const body = (await r.json()) as { submission: { receiptNo: string } | null; attempts: unknown[] };
  const server = `${body.submission ? 1 : 0} submission(s), ${body.attempts.length} attempt(s)`;
  expect(server).toBe('1 submission(s), 1 attempt(s)');
  expect(body.submission?.receiptNo).toBe(receiptNo);
  expect(submitRequests).toBe(1);
  await receipt.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${QA}/${shotName}.png` });
  return { applicationNo, receiptNo, clicks: 1, submitRequests, server };
}

async function logOut(page: Page) {
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('button', { name: 'Try it as Rohit' })).toBeVisible();
}

test('after a receipt: Log out, a new application, and its first click on Final Submit submits (3 in a row, no reload)', async ({ page }, info) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await page.goto('/');
  const proofs: Proof[] = [];
  for (let run = 1; run <= 4; run++) {
    if (run > 1) await logOut(page);
    const applicationNo = await newApplication(page, info);
    await fillToReview(page);
    proofs.push(await clickOnceAndProve(page, applicationNo, `after-logout-run${run}-${width(info)}`));
  }
  // Four different applications, four receipts, each from its one click.
  expect(new Set(proofs.map((p) => p.receiptNo)).size).toBe(4);
  expect(errors).toEqual([]);
  writeFileSync(`${QA}/proof-after-logout-${width(info)}.json`, JSON.stringify(proofs, null, 2) + '\n');
});

test('opened already submitted, then Log out and a new application: its first click on Final Submit submits', async ({ page }, info) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await page.goto('/');
  const first = await newApplication(page, info);
  await fillToReview(page);
  const done = await clickOnceAndProve(page, first, `submitted-before-${width(info)}`);
  // A fresh page that opens on the submitted application: the receipt comes from the server.
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue your application' }).click();
  await expect(page.getByTestId('receipt')).toContainText(done.receiptNo);
  await logOut(page);
  const next = await newApplication(page, info);
  await fillToReview(page);
  const proof = await clickOnceAndProve(page, next, `opened-submitted-then-new-${width(info)}`);
  expect(proof.receiptNo).not.toBe(done.receiptNo);
  expect(errors).toEqual([]);
  writeFileSync(`${QA}/proof-opened-submitted-${width(info)}.json`, JSON.stringify([done, proof], null, 2) + '\n');
});

test('another application opened in the same page (Back to the start, "Log in with it", no logout): its Step 6 offers Final Submit, and the first click submits', async ({ page }, info) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await page.goto('/');
  const first = await newApplication(page, info);
  await fillToReview(page);
  const done = await clickOnceAndProve(page, first, `switch-first-${width(info)}`);
  // A second application exists (another of the visitor's numbers).
  const created = (await (await page.request.post('/api/sandboxes', { data: {} })).json()) as { applicationNo: string };
  // Browser Back, in this page, to the start; still logged in to the first one.
  while (new URL(page.url()).pathname !== '/') await page.goBack();
  await expect(page.getByRole('button', { name: 'Continue your application' })).toBeVisible();
  await page.getByRole('link', { name: 'Log in with it' }).click();
  await page.getByLabel('Application number').fill(created.applicationNo);
  await page.getByLabel('This device is my').selectOption(deviceOf(info));
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/1$/);
  await fillToReview(page);
  // The first application's receipt is not shown as this one's.
  await expect(page.getByText(done.receiptNo)).toHaveCount(0);
  const proof = await clickOnceAndProve(page, created.applicationNo, `switch-second-${width(info)}`);
  expect(proof.receiptNo).not.toBe(done.receiptNo);
  expect(errors).toEqual([]);
  writeFileSync(`${QA}/proof-switch-application-${width(info)}.json`, JSON.stringify([done, proof], null, 2) + '\n');
});

// The golden-path walk as the 5 Dec walk did it, 3 runs in one page with Log out
// between: values typed key by key, the sample photo, a wheel scroll down to Final
// Submit and ONE click at the point aimed at. Proof for brief 09 (slow, so opt-in):
//   QA08_WALK=1 npx playwright test e2e/qa08-step6-first-click.spec.ts -g "walk"
test('the golden-path walk, 3 runs in one page with Log out between: one click on Final Submit each, receipt every time', async ({ page }, info) => {
  test.skip(!process.env.QA08_WALK, 'opt-in proof walk: QA08_WALK=1');
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  const at = async (name: RegExp | string) => {
    const b = page.getByRole('button', { name }).first();
    await b.scrollIntoViewIfNeeded();
    const box = (await b.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  const type = async (id: string, value: string) => {
    const el = page.locator(`#f-${id}`);
    await el.scrollIntoViewIfNeeded();
    const box = (await el.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 3 });
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(value, { delay: 40 });
    await page.waitForTimeout(600);
  };
  await page.goto('/');
  const runs: (Proof & { msToSubmitting: number; aimedY: number; clickedY: number })[] = [];
  for (let run = 1; run <= 3; run++) {
    if (run > 1) {
      await at('Log out');
      await expect(page.getByRole('button', { name: 'Try it as Rohit' })).toBeVisible();
    }
    await at('Try it as Rohit');
    await expect(page).toHaveURL(/\/login\?app=FS-/);
    const applicationNo = new URL(page.url()).searchParams.get('app')!;
    await page.getByLabel('This device is my').selectOption(deviceOf(info));
    await at('Send OTP');
    await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
    await at('Use it');
    await at('Log in');
    await expect(page).toHaveURL(/\/apply\/1$/);
    await type('fullName', 'Test User');
    await type('fatherName', 'Test Father');
    await at(/^Next: Academic/);
    await type('institution', 'Fake Test College (demo)');
    await type('lastExamPercent', '78.4');
    await at(/^Next: Income/);
    await type('annualIncome', '180000');
    await at(/^Next: Bank/);
    await type('accountHolder', 'Test User');
    await type('ifsc', 'DEMO0004821');
    await at(/^Next: Documents/);
    await at('Use a sample photo');
    await expect(page.getByAltText('Passport photo preview')).toBeVisible();
    await at(/^Next: Review/);
    await expect(page).toHaveURL(/\/apply\/6$/);
    const button = page.getByTestId('final-submit');
    await expect(button).toBeEnabled();
    // Look, scroll down with the wheel, look again, aim, click once.
    await page.waitForTimeout(800);
    for (let i = 0; i < 20; i++) {
      const b = (await button.boundingBox())!;
      if (b.y + b.height < page.viewportSize()!.height - 40) break;
      await page.mouse.move(page.viewportSize()!.width / 2, page.viewportSize()!.height / 2);
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(200);
    }
    await page.waitForTimeout(800);
    const aimed = (await button.boundingBox())!;
    await page.screenshot({ path: `${QA}/walk-run${run}-step6-${width(info)}.png` });
    await page.waitForTimeout(800);
    let submitRequests = 0;
    const count = (r: { url(): string; method(): string }) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/application/submit')) submitRequests += 1;
    };
    page.on('request', count);
    const clickedY = Math.round((await button.boundingBox())!.y);
    const t0 = Date.now();
    await page.mouse.click(aimed.x + aimed.width / 2, aimed.y + aimed.height / 2);
    await expect(page.getByTestId('submitting').or(page.getByTestId('receipt'))).toBeVisible({ timeout: 3_000 });
    const msToSubmitting = Date.now() - t0;
    const receipt = page.getByTestId('receipt');
    await expect(receipt).toBeVisible({ timeout: 10_000 });
    await expect(receipt).toContainText(/Your submission reached the server at \d{2}:\d{2}:\d{2} IST/);
    const receiptNo = (await receipt.locator('.outcome__receipt strong').textContent())!;
    page.off('request', count);
    const rec = (await (await page.request.get('/api/application/server-record')).json()) as { submission: { receiptNo: string } | null; attempts: unknown[] };
    const server = `${rec.submission ? 1 : 0} submission(s), ${rec.attempts.length} attempt(s)`;
    expect(server).toBe('1 submission(s), 1 attempt(s)');
    expect(rec.submission?.receiptNo).toBe(receiptNo);
    expect(submitRequests).toBe(1);
    await receipt.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${QA}/walk-run${run}-receipt-${width(info)}.png` });
    runs.push({ applicationNo, receiptNo, clicks: 1, submitRequests, server, msToSubmitting, aimedY: Math.round(aimed.y), clickedY });
  }
  expect(new Set(runs.map((r) => r.receiptNo)).size).toBe(3);
  expect(errors).toEqual([]);
  writeFileSync(`${QA}/proof-walk-${width(info)}.json`, JSON.stringify(runs, null, 2) + '\n');
});
