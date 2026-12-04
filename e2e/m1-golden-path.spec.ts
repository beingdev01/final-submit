import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// QA_DIR (e.g. a later round's regression run) keeps this round's screenshots as they were.
const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/m1` : '.muse/qa/round01';
mkdirSync(QA, { recursive: true });

/** Record which sandbox each scenario used, so DB rows can be counted afterwards. */
function note(scenario: string, applicationNo: string, project: string) {
  appendFileSync(`${QA}/scenarios.jsonl`, JSON.stringify({ scenario, project, applicationNo }) + '\n');
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${QA}/${name}-${page.viewportSize()!.width}.png`, fullPage: false });

async function startAsRohit(page: Page, device: string): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  await page.getByLabel('This device is my').selectOption(device);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/1$/);
  return applicationNo;
}

async function fillRemainingSteps(page: Page, income = 'use') {
  await page.getByRole('button', { name: /Next: Academic/ }).click();
  await page.getByRole('button', { name: 'Use it' }).click(); // lastExamPercent
  await page.getByRole('button', { name: /Next: Income/ }).click();
  if (income === 'use') await page.getByRole('button', { name: 'Use it' }).click();
  else await page.getByLabel(/Annual family income/).fill(income);
  await page.getByRole('button', { name: /Next: Bank/ }).click();
  await page.getByRole('button', { name: 'Use it' }).click(); // IFSC
  await page.getByRole('button', { name: /Next: Documents/ }).click();
  await page.getByRole('button', { name: 'Use a sample photo' }).click();
  await expect(page.getByAltText('Passport photo preview')).toBeVisible();
  await page.getByRole('button', { name: /Next: Review/ }).click();
  await expect(page.getByTestId('final-submit')).toBeEnabled();
}

/** Arm a drop switch and wait until the server has it (the checkbox flips optimistically). */
async function arm(page: Page, testId: 'drop-reply' | 'lose-request') {
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/demo/drops') && r.ok()),
    page.getByTestId(testId).check(),
  ]);
  await expect(page.getByTestId(testId)).toBeChecked();
}

async function openDemo(page: Page) {
  await page.getByTestId('demo-panel').locator('summary').click();
  await expect(page.getByText('Server record')).toBeVisible();
}

async function serverSubmissions(page: Page): Promise<string> {
  const r = await page.request.get('/api/application/server-record');
  const body = (await r.json()) as { submission: { receiptNo: string } | null; attempts: unknown[] };
  return `${body.submission ? 1 : 0} submission(s), ${body.attempts.length} attempt(s)`;
}

test('golden path with "Drop the reply": spinner, checking, then the SAME receipt exactly once', async ({ page }, info) => {
  const device = info.project.name.startsWith('mobile') ? 'Phone' : 'Laptop';
  const appNo = await startAsRohit(page, device);
  note('drop-reply', appNo, info.project.name);
  await shot(page, '01-form-personal');
  await fillRemainingSteps(page);
  await shot(page, '02-review');

  await openDemo(page);
  await arm(page, 'drop-reply');

  // Hold the submit and the status check a moment so the transient
  // "Submitting…" and "Checking…" states can be photographed.
  const hold = (ms: number) => async (route: import('@playwright/test').Route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  };
  await page.route('**/api/application/submit', hold(2000));
  await page.route('**/api/application/attempts/*', hold(2500));
  await page.getByTestId('final-submit').scrollIntoViewIfNeeded();
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('submitting')).toBeVisible();
  await shot(page, '03-submitting-spinner');
  await expect(page.getByTestId('checking')).toBeVisible({ timeout: 10_000 });
  await shot(page, '04-checking');
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toBeVisible({ timeout: 15_000 });
  await expect(receipt).toContainText(/Your submission reached the server at \d{2}:\d{2}:\d{2} IST/);
  await expect(receipt).toContainText(/SCH-26-\d{6}/);
  await expect(receipt).toContainText("Don't submit again.");
  await receipt.scrollIntoViewIfNeeded();
  await shot(page, '05-receipt');
  // This device locks immediately: no Edit buttons on the review.
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  const receiptNo = (await receipt.locator('.outcome__receipt strong').textContent())!;

  expect(await serverSubmissions(page)).toBe('1 submission(s), 1 attempt(s)');
  await expect(page.getByTestId('server-submission')).toContainText(receiptNo);
  await page.getByText('Reply lost after the server saved').first().scrollIntoViewIfNeeded();
  await shot(page, '06-server-record');

  // Reload: the receipt comes back from the server, still exactly one row.
  await page.unrouteAll();
  await page.reload();
  await expect(page.getByTestId('receipt')).toContainText(receiptNo);
  expect(await serverSubmissions(page)).toBe('1 submission(s), 1 attempt(s)');

  // Locked: earlier steps show the receipt and disabled fields.
  await page.getByRole('button', { name: /^1 Personal/ }).click();
  await expect(page.getByTestId('receipt')).toContainText(receiptNo);
  await expect(page.getByLabel(/Full name/)).toBeDisabled();
});

test('"Lose the request": Never arrived, then Submit now succeeds once', async ({ page }, info) => {
  const appNo = await startAsRohit(page, 'Phone');
  note('lose-request', appNo, info.project.name);
  await fillRemainingSteps(page);
  await openDemo(page);
  await arm(page, 'lose-request');
  await page.getByTestId('final-submit').click();
  const never = page.getByTestId('never-arrived');
  await expect(never).toBeVisible({ timeout: 15_000 });
  await expect(never).toContainText("Your form is intact. Submit now; it can't create a duplicate.");
  await never.scrollIntoViewIfNeeded();
  await shot(page, '07-never-arrived');
  expect(await serverSubmissions(page)).toBe('0 submission(s), 0 attempt(s)');
  await never.getByRole('button', { name: 'Submit now' }).click();
  await expect(page.getByTestId('receipt')).toBeVisible({ timeout: 10_000 });
  expect(await serverSubmissions(page)).toBe('1 submission(s), 1 attempt(s)');
});

test('a second tab on the same sandbox shows the receipt within 2 s', async ({ page, context }, info) => {
  const appNo = await startAsRohit(page, 'Laptop');
  note('second-tab', appNo, info.project.name);
  await fillRemainingSteps(page);
  const tab2 = await context.newPage();
  await tab2.goto('/apply/3');
  await expect(tab2.getByText('Live', { exact: true })).toBeVisible({ timeout: 5_000 });
  const t0 = Date.now();
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  await expect(tab2.getByTestId('receipt')).toBeVisible({ timeout: 2_000 });
  const ms = Date.now() - t0;
  appendFileSync(`${QA}/scenarios.jsonl`, JSON.stringify({ scenario: 'second-tab-latency-ms', project: info.project.name, ms }) + '\n');
  await tab2.getByTestId('receipt').scrollIntoViewIfNeeded();
  await shot(tab2, '08-second-tab-receipt');
  await expect(tab2.getByLabel(/Annual family income/)).toBeDisabled();
});

test('double-tap on Final Submit creates exactly one submission and one attempt', async ({ page }, info) => {
  const appNo = await startAsRohit(page, 'Phone');
  note('double-tap', appNo, info.project.name);
  await fillRemainingSteps(page);
  await page.getByTestId('final-submit').dblclick();
  await expect(page.getByTestId('receipt')).toBeVisible();
  expect(await serverSubmissions(page)).toBe('1 submission(s), 1 attempt(s)');
});

test('refresh mid-form restores the step and the value typed just before it', async ({ page }, info) => {
  const appNo = await startAsRohit(page, 'Phone');
  note('refresh', appNo, info.project.name);
  await page.goto('/apply/4');
  // Type, then reload inside the 500 ms autosave debounce: only IndexedDB has it.
  // The reload waits for the device's write (a few ms), not for the server: a
  // reload in the same millisecond as the keystroke races the IndexedDB write
  // itself, which no browser promises to keep (seen at 375 px on a cold server).
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/application/edits')) sent.push(r.url());
  });
  await page.getByLabel('IFSC').fill('DEMO0004821');
  await page.waitForFunction(
    (no) =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open('final-submit');
        open.onsuccess = () => {
          const get = open.result.transaction('drafts').objectStore('drafts').get(no);
          get.onsuccess = () => {
            const ops = (get.result?.ops ?? []) as { field: string; value: string }[];
            open.result.close();
            resolve(ops.some((o) => o.field === 'ifsc' && o.value === 'DEMO0004821'));
          };
          get.onerror = () => resolve(false);
        };
        open.onerror = () => resolve(false);
      }),
    appNo,
    { polling: 10, timeout: 2_000 },
  );
  expect(sent, 'nothing sent to the server yet: only IndexedDB has the value').toEqual([]);
  await page.reload();
  await expect(page).toHaveURL(/\/apply\/4$/);
  await expect(page.getByLabel('IFSC')).toHaveValue('DEMO0004821');
  await expect(page.getByText(/Saved to server at/)).toBeVisible({ timeout: 5_000 });
  const r = await page.request.get('/api/application');
  const app = (await r.json()) as { fields: Record<string, { value: string }> };
  expect(app.fields.ifsc?.value).toBe('DEMO0004821');
});

test('server rule: income above the limit is "Arrived but rejected" with the step to fix', async ({ page }, info) => {
  const appNo = await startAsRohit(page, 'Phone');
  note('rejected', appNo, info.project.name);
  await fillRemainingSteps(page, '320000');
  await page.getByTestId('final-submit').click();
  const card = page.getByTestId('rejected');
  await expect(card).toBeVisible();
  await expect(card).toContainText('above this scheme');
  await card.scrollIntoViewIfNeeded();
  await shot(page, '09-rejected');
  await card.getByRole('button', { name: /Fix it on step 3/ }).click();
  await expect(page).toHaveURL(/\/apply\/3$/);
  expect(await serverSubmissions(page)).toBe('0 submission(s), 1 attempt(s)');
  // Fix it, come back, submit again: a new attempt is accepted.
  await page.getByLabel(/Annual family income/).fill('180000');
  await page.getByRole('button', { name: /^6 Review/ }).click();
  await expect(page.getByTestId('rejected')).toHaveCount(0);
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  expect(await serverSubmissions(page)).toBe('1 submission(s), 2 attempt(s)');
});

test('demo reset between takes: back to the seed, receipt gone, one reset logged', async ({ page }, info) => {
  const appNo = await startAsRohit(page, 'Phone');
  note('reset', appNo, info.project.name);
  await fillRemainingSteps(page);
  await page.getByTestId('final-submit').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  await openDemo(page);
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Reset this sandbox to the seed' }).click();
  await expect(page).toHaveURL(/\/apply\/1$/);
  await expect(page.getByTestId('receipt')).toHaveCount(0);
  await page.getByRole('button', { name: /^4 Bank/ }).click();
  await expect(page.getByLabel('IFSC')).toHaveValue('');
  await expect(page.getByLabel('IFSC')).toBeEnabled();
  const rec = (await (await page.request.get('/api/application/server-record')).json()) as {
    submission: unknown;
    audit: { action: string }[];
  };
  expect(rec.submission).toBeNull();
  expect(rec.audit.filter((a) => a.action.startsWith('Sandbox reset')).length).toBe(1);
});
