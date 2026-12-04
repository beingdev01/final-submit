// M4: restart the server in the middle of a demo. With a conflict open on one
// application, a café session live on it, and another application submitted,
// the QA server is killed with SIGKILL (a crash, not a clean shutdown) and
// comes back from its restart loop. Nothing is lost: everything lives in
// Postgres, not in server memory. Open tabs reconnect and carry on.
//
// Opt-in, because it kills the server it runs against:
//   E2E_RESTART=1 npx playwright test e2e/m4-restart.spec.ts --project desktop-1440
// It refuses anything but a QA server running from a git worktree (never :5090).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { layoutKit } from './lib/layout.ts';

const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/m4` : '.muse/qa/round05';
mkdirSync(QA, { recursive: true });
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5091';
const { screen } = layoutKit(QA);

test.skip(process.env.E2E_RESTART !== '1', 'kills the QA server: run with E2E_RESTART=1');

/** The QA server's own process, checked twice: not the live port, and served from a worktree. */
function qaServerPid(): number {
  const port = new URL(BASE).port;
  if (!port || port === '5090') throw new Error('refusing: never the live app');
  const out = execFileSync('ss', ['-ltnpH', `sport = :${port}`], { encoding: 'utf8' });
  const pid = Number(/pid=(\d+)/.exec(out)?.[1]);
  if (!pid) throw new Error(`nothing listens on :${port}`);
  const cwd = readlinkSync(`/proc/${pid}/cwd`);
  if (!cwd.includes('/final-submit/.worktrees/')) throw new Error(`refusing: :${port} is served from ${cwd}, not a QA worktree`);
  return pid;
}

async function health(): Promise<{ ok: boolean; bootedAt: string } | null> {
  try {
    return (await (await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(1000) })).json()) as { ok: boolean; bootedAt: string };
  } catch {
    return null;
  }
}

async function device(browser: Browser, info: TestInfo): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: info.project.use.viewport!, hasTouch: info.project.use.hasTouch, baseURL: BASE });
  return { ctx, page: await ctx.newPage() };
}

async function loginTo(page: Page, applicationNo: string, label: string): Promise<void> {
  if (!page.url().includes('/login')) await page.goto(`/login?app=${applicationNo}`);
  await page.getByLabel('This device is my').selectOption(label);
  await page.getByRole('button', { name: 'Send OTP' }).click();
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

const live = (page: Page) => expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 15_000 });
const toStep = (page: Page, n: number) => page.getByRole('button', { name: new RegExp(`^${n} `) }).click();
type App = { epoch: number; fields: Record<string, { value: string; version: number }>; conflicts: { id: string }[]; receipt: { receiptNo: string; intentId: string } | null };
const serverApp = async (page: Page) => (await (await page.request.get('/api/application')).json()) as App;

test('kill -9 the server mid-demo: submissions, edits, the open conflict and the live café session all survive; open tabs reconnect', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop-1440', 'one run is enough');
  test.setTimeout(120_000);

  // Application A: laptop + tablet, with a held IFSC conflict.
  const laptop = await device(browser, info);
  const appA = await startAsRohit(laptop.page, 'Laptop');
  const tablet = await device(browser, info);
  await loginTo(tablet.page, appA, 'Tablet');
  await laptop.page.goto('/apply/4');
  await tablet.page.goto('/apply/4');
  await live(laptop.page);
  await live(tablet.page);
  await laptop.ctx.setOffline(true);
  await laptop.page.locator('#f-ifsc').fill('DEMO0004821');
  await laptop.page.locator('#f-bankName').fill('Demo Gramin Bank, Sitapur');
  await tablet.page.locator('#f-ifsc').fill('DEMO0004812');
  await expect(tablet.page.getByText(/^Saved to server at/)).toBeVisible({ timeout: 5_000 });
  await laptop.ctx.setOffline(false);
  await expect(laptop.page.getByTestId('conflict')).toBeVisible({ timeout: 15_000 });

  // A café session on application A, approved from the tablet.
  const cafe = await device(browser, info);
  await cafe.page.goto('/cafe');
  await cafe.page.getByRole('button', { name: 'Get a pairing code' }).click();
  const code = (await cafe.page.getByTestId('cafe-code').innerText()).replace(/\s/g, '');
  await tablet.page.goto('/pair');
  await tablet.page.getByTestId('pair-code').fill(code);
  await tablet.page.getByRole('button', { name: 'Continue' }).click();
  await tablet.page.getByRole('button', { name: 'Approve' }).click();
  await expect(cafe.page.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821');

  // Application B: submitted, with a receipt.
  const phone = await device(browser, info);
  await startAsRohit(phone.page, 'Phone');
  for (const n of [2, 3, 4]) {
    await toStep(phone.page, n);
    await phone.page.getByRole('button', { name: 'Use it' }).click();
  }
  await toStep(phone.page, 5);
  await phone.page.getByRole('button', { name: 'Use a sample photo' }).click();
  await expect(phone.page.getByAltText('Passport photo preview')).toBeVisible();
  await toStep(phone.page, 6);
  await phone.page.getByTestId('final-submit').click();
  await expect(phone.page.getByTestId('receipt')).toBeVisible({ timeout: 15_000 });

  const beforeA = await serverApp(laptop.page);
  const beforeB = await serverApp(phone.page);
  expect(beforeA.conflicts).toHaveLength(1);
  expect(beforeA.fields.bankName!.value).toBe('Demo Gramin Bank, Sitapur');
  expect(beforeB.receipt).not.toBeNull();

  // --- Crash and come back ------------------------------------------------------
  const was = await health();
  const pid = qaServerPid();
  const killedAt = Date.now();
  process.kill(pid, 'SIGKILL');
  let back: { ok: boolean; bootedAt: string } | null = null;
  let sawDown = false;
  for (let i = 0; i < 120; i++) {
    const h = await health();
    if (!h) sawDown = true;
    if (h?.ok && h.bootedAt !== was?.bootedAt) {
      back = h;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const downMs = Date.now() - killedAt;
  expect(sawDown, 'the server really went away').toBe(true);
  expect(back, 'the restart loop brought it back').not.toBeNull();
  expect(qaServerPid()).not.toBe(pid);

  // Everything is still there, unchanged.
  const afterA = await serverApp(laptop.page);
  const afterB = await serverApp(phone.page);
  expect(afterA.fields).toEqual(beforeA.fields);
  expect(afterA.conflicts.map((c) => c.id)).toEqual(beforeA.conflicts.map((c) => c.id));
  expect(afterB.receipt).toEqual(beforeB.receipt);
  const status = (await (await phone.page.request.get(`/api/application/attempts/${beforeB.receipt!.intentId}`)).json()) as { intent: string; receipt: { receiptNo: string } };
  expect(status).toMatchObject({ intent: 'known', receipt: { receiptNo: beforeB.receipt!.receiptNo } });

  // The café tab was never reloaded: its session (in the DB) still works, including print.
  await expect(cafe.page.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821');
  await cafe.page.evaluate(() => {
    window.print = () => {};
  });
  await cafe.page.getByRole('button', { name: 'Print application' }).click();
  await expect(cafe.page.getByTestId('print-sheet')).toContainText('XXXX XXXX 4821');
  await screen(cafe.page, '09-after-restart-cafe-print');

  // The phone reloads: same receipt.
  await phone.page.reload();
  await expect(phone.page.getByTestId('receipt')).toContainText(beforeB.receipt!.receiptNo);
  await screen(phone.page, '10-after-restart-receipt');

  // The laptop reloads: the conflict card is still there, with both values; it can be settled.
  await laptop.page.reload();
  await live(laptop.page);
  const card = laptop.page.getByTestId('conflict');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('keep-held')).toContainText('DEMO0004821');
  await expect(card.getByTestId('keep-current')).toContainText('DEMO0004812');
  await screen(laptop.page, '11-after-restart-conflict', { taps: true });
  await card.getByTestId('keep-held').click();
  await expect(card).toHaveCount(0);

  // The tablet was never reloaded: its socket reconnected and it hears about the choice live.
  await tablet.page.goto('/apply/4');
  await live(tablet.page);
  await expect(tablet.page.locator('#f-ifsc')).toHaveValue('DEMO0004821', { timeout: 10_000 });
  // A new edit after the restart reaches the other device live (no reload).
  await toStep(laptop.page, 1);
  await toStep(tablet.page, 1);
  await tablet.page.locator('#f-district').fill('Lucknow');
  await expect(laptop.page.locator('#f-district')).toHaveValue('Lucknow', { timeout: 5_000 });

  writeFileSync(`${QA}/restart-proof.json`, JSON.stringify({ killedPid: pid, downMs, bootedBefore: was?.bootedAt, bootedAfter: back?.bootedAt, at: new Date().toISOString() }, null, 2) + '\n');
  await Promise.all([laptop.ctx.close(), tablet.ctx.close(), cafe.ctx.close(), phone.ctx.close()]);
});
