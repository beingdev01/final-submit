// M2b: two devices, one truth. Live sync, offline edits with "Synced N
// changes", a held conflict with both values, the cross-device resume card,
// and the unsynced banner (a count only while the device can still report).
// Two browser contexts = two devices (separate cookies and IndexedDB).
// Runs against the QA server (:5091). Screenshots go to .muse/qa/round03/.
import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';

// QA_DIR (e.g. a later round's regression run) keeps this round's screenshots as they were.
const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/m2b` : '.muse/qa/round03';
mkdirSync(QA, { recursive: true });
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5091';

const width = (p: Page) => p.viewportSize()!.width;
const shot = (page: Page, name: string, fullPage = false) => page.screenshot({ path: `${QA}/${name}-${width(page)}.png`, fullPage });
const measure = (name: string, project: string, value: unknown) =>
  appendFileSync(`${QA}/measurements.jsonl`, JSON.stringify({ name, project, value, at: new Date().toISOString() }) + '\n');

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    // A context going offline on purpose makes the browser log failed requests.
    if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|net::ERR/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

/** A device: its own browser context, like a separate phone or laptop. */
async function device(browser: Browser, info: TestInfo, opts: { blockSocket?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: info.project.use.viewport!,
    hasTouch: info.project.use.hasTouch,
    baseURL: BASE,
    serviceWorkers: opts.blockSocket ? 'block' : 'allow',
  });
  if (opts.blockSocket) await ctx.route('**/socket.io/**', (r) => r.abort());
  return { ctx, page: await ctx.newPage() };
}

async function startAsRohit(page: Page, label: string): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  await loginTo(page, applicationNo, label);
  return applicationNo;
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

const live = (page: Page) => expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 10_000 });
const serverApp = async (page: Page) =>
  (await (await page.request.get('/api/application')).json()) as { fields: Record<string, { value: string; version: number }> };
const step = (page: Page, n: number, title: RegExp) => page.getByRole('button', { name: new RegExp(`^${n} ${title.source}`) }).click();

test.describe('live sync', () => {
  test('an edit on the laptop appears on the tablet live (< 2 s); with the socket blocked, the 3 s poll still brings it', async ({ browser }, info) => {
    const laptop = await device(browser, info);
    const lapErrors = watchConsole(laptop.page);
    const appNo = await startAsRohit(laptop.page, 'Laptop');
    const tablet = await device(browser, info);
    const tabErrors = watchConsole(tablet.page);
    await loginTo(tablet.page, appNo, 'Tablet');
    for (const p of [laptop.page, tablet.page]) {
      await p.goto('/apply/2');
      await live(p);
    }
    await expect(tablet.page.getByTestId('devices')).toContainText('Laptop online');

    // From the last keystroke on the laptop to the value on the tablet's screen.
    const value = 'B.Sc. Physics (live from laptop)';
    await laptop.page.locator('#f-course').fill(value);
    const t0 = Date.now();
    await expect.poll(() => tablet.page.locator('#f-course').inputValue(), { intervals: [20], timeout: 5_000 }).toBe(value);
    const ms = Date.now() - t0;
    measure('live-edit-latency-ms (keystroke on laptop → shown on tablet, incl. 500 ms autosave debounce)', info.project.name, ms);
    expect(ms).toBeLessThan(2000);
    await expect(tablet.page.getByTestId('remote-note')).toContainText(/Changed on Laptop at \d{2}:\d{2}:\d{2} IST/);
    await shot(tablet.page, '01-live-edit-on-tablet');

    // A third device whose WebSocket/long-poll is blocked: polling only.
    const desk = await device(browser, info, { blockSocket: true });
    await loginTo(desk.page, appNo, 'Desktop');
    await desk.page.goto('/apply/2');
    await expect(desk.page.getByText('Live updates: polling')).toBeVisible({ timeout: 10_000 });
    const v2 = 'B.Sc. Chemistry (seen by polling)';
    await laptop.page.locator('#f-course').fill(v2);
    const t1 = Date.now();
    await expect.poll(() => desk.page.locator('#f-course').inputValue(), { intervals: [50], timeout: 8_000 }).toBe(v2);
    const pollMs = Date.now() - t1;
    measure('live-edit-latency-ms (socket blocked: 3 s poll)', info.project.name, pollMs);
    expect(pollMs).toBeLessThan(4500);

    expect(lapErrors, 'laptop console').toEqual([]);
    expect(tabErrors, 'tablet console').toEqual([]);
    await Promise.all([laptop.ctx.close(), tablet.ctx.close(), desk.ctx.close()]);
  });

  test('offline: 3 edits queue on the laptop; on reconnect "Synced 3 changes" and all three land', async ({ browser }, info) => {
    const laptop = await device(browser, info);
    const appNo = await startAsRohit(laptop.page, 'Laptop');
    const tablet = await device(browser, info);
    await loginTo(tablet.page, appNo, 'Tablet');
    await laptop.page.goto('/apply/1');
    await tablet.page.goto('/apply/1');
    await live(laptop.page);

    await laptop.ctx.setOffline(true);
    await expect(laptop.page.getByTestId('offline-banner')).toBeVisible();
    await laptop.page.locator('#f-district').fill('Lucknow');
    await laptop.page.locator('#f-address').fill('Flat 4, Aliganj (offline)');
    await laptop.page.locator('#f-pincode').fill('226024');
    await expect(laptop.page.getByTestId('pending-count')).toHaveText('Offline · 3 changes pending');

    await laptop.ctx.setOffline(false);
    await expect(laptop.page.getByTestId('synced')).toHaveText(/^Synced 3 changes at \d{2}:\d{2}:\d{2} IST$/, { timeout: 15_000 });
    await shot(laptop.page, '02-synced-3-changes');
    const app = await serverApp(tablet.page);
    expect([app.fields.district!.value, app.fields.address!.value, app.fields.pincode!.value]).toEqual(['Lucknow', 'Flat 4, Aliganj (offline)', '226024']);
    // …and the tablet shows them without a reload.
    await expect(tablet.page.locator('#f-district')).toHaveValue('Lucknow');
    await expect(tablet.page.locator('#f-pincode')).toHaveValue('226024');
    await Promise.all([laptop.ctx.close(), tablet.ctx.close()]);
  });
});

test.describe('conflict', () => {
  test('laptop offline sets IFSC to A, tablet sets B: the prompt names both values, devices and times; 4 others merged; the choice is logged with the loser', async ({ browser }, info) => {
    const laptop = await device(browser, info);
    const lapErrors = watchConsole(laptop.page);
    const appNo = await startAsRohit(laptop.page, 'Laptop');
    const tablet = await device(browser, info);
    const tabErrors = watchConsole(tablet.page);
    await loginTo(tablet.page, appNo, 'Tablet');
    await live(laptop.page);
    await tablet.page.goto('/apply/4');
    await live(tablet.page);

    // The laptop goes offline and keeps working: 4 changes plus IFSC.
    await laptop.ctx.setOffline(true);
    await laptop.page.goto('/apply/2').catch(() => {}); // a full load offline comes from the service worker
    await step(laptop.page, 2, /Academic/);
    await laptop.page.locator('#f-lastExamPercent').fill('78.4');
    await step(laptop.page, 3, /Income/);
    await laptop.page.locator('#f-annualIncome').fill('180000');
    await step(laptop.page, 4, /Bank/);
    await laptop.page.locator('#f-accountHolder').fill('Rohit Kumar Verma');
    await laptop.page.locator('#f-bankName').fill('Demo Gramin Bank, Sitapur');
    await laptop.page.locator('#f-ifsc').fill('DEMO0004821');
    await expect(laptop.page.getByTestId('pending-count')).toHaveText('Offline · 5 changes pending');

    // Meanwhile the tablet, online, sets IFSC differently.
    await tablet.page.locator('#f-ifsc').fill('DEMO0004812');
    await expect(tablet.page.getByText(/^Saved to server at/)).toBeVisible({ timeout: 5_000 });

    await laptop.ctx.setOffline(false);
    const prompt = laptop.page.getByTestId('conflict');
    await expect(prompt).toBeVisible({ timeout: 15_000 });
    await expect(prompt.getByRole('heading')).toHaveText('Two devices changed IFSC');
    await expect(prompt.getByTestId('keep-held')).toContainText(/Laptop \(offline, \d{2}:\d{2} IST\)DEMO0004821Keep this/);
    await expect(prompt.getByTestId('keep-current')).toContainText(/Tablet \(\d{2}:\d{2} IST\)DEMO0004812Keep this/);
    await expect(prompt).toContainText('Which one is right?');
    await expect(prompt.getByTestId('merged-others')).toHaveText('4 other changes merged on their own.');
    await expect(laptop.page.getByTestId('synced')).toHaveText(/^Synced 4 changes at \d{2}:\d{2}:\d{2} IST · 1 needs your choice$/);
    // Until the student chooses, the form shows the server's (tablet's) value.
    await expect(laptop.page.locator('#f-ifsc')).toHaveValue('DEMO0004812');
    // Its own synced edits are not labelled as another device's.
    await expect(laptop.page.getByTestId('remote-note')).toHaveCount(0);
    await shot(laptop.page, '03-conflict-prompt', true);

    // The tablet sees the same question (pushed).
    await expect(tablet.page.getByTestId('conflict')).toBeVisible({ timeout: 5_000 });
    await expect(tablet.page.locator('#f-accountHolder')).toHaveValue('Rohit Kumar Verma');
    await shot(tablet.page, '04-conflict-on-tablet', true);

    // The 4 other changes are on the server already.
    const before = await serverApp(tablet.page);
    expect(before.fields.lastExamPercent!.value).toBe('78.4');
    expect(before.fields.annualIncome!.value).toBe('180000');
    expect(before.fields.bankName!.value).toBe('Demo Gramin Bank, Sitapur');
    expect(before.fields.ifsc!.value).toBe('DEMO0004812');

    // Choose the laptop's value on the laptop.
    await prompt.getByTestId('keep-held').click();
    await expect(laptop.page.getByTestId('notice')).toContainText(/Kept DEMO0004821 \(Laptop, offline, \d{2}:\d{2} IST\)\. Not used, kept in the log: DEMO0004812 \(Tablet, \d{2}:\d{2} IST\)\./);
    await expect(laptop.page.getByTestId('conflict')).toHaveCount(0);
    await expect(laptop.page.locator('#f-ifsc')).toHaveValue('DEMO0004821');
    await shot(laptop.page, '05-conflict-resolved');
    await expect(tablet.page.getByTestId('conflict')).toHaveCount(0, { timeout: 5_000 });
    await expect(tablet.page.locator('#f-ifsc')).toHaveValue('DEMO0004821');

    // The losing value is logged, not dropped.
    expect((await serverApp(tablet.page)).fields.ifsc!.value).toBe('DEMO0004821');
    const rec = (await (await tablet.page.request.get('/api/application/server-record')).json()) as { audit: { action: string }[] };
    expect(rec.audit.map((a) => a.action).join('\n')).toMatch(/Conflict on IFSC settled: Kept DEMO0004821 .* Not used, kept in the log: DEMO0004812 \(Tablet/);
    expect(lapErrors, 'laptop console').toEqual([]);
    expect(tabErrors, 'tablet console').toEqual([]);
    await Promise.all([laptop.ctx.close(), tablet.ctx.close()]);
  });
});

test.describe('resume on another device', () => {
  test('laptop editing IFSC, lid closes: the tablet offers "You were on step 4 on Laptop…"; Resume restores step, field, caret and scroll; the banner says "may have"', async ({ browser }, info) => {
    const laptop = await device(browser, info);
    const appNo = await startAsRohit(laptop.page, 'Laptop');
    const tablet = await device(browser, info);
    await loginTo(tablet.page, appNo, 'Tablet');
    await tablet.page.goto('/apply/1');

    await laptop.page.goto('/apply/4');
    await live(laptop.page);
    await laptop.page.locator('#f-ifsc').fill('DEMO0004821');
    // Cursor after "DEMO": the resume must put it back at the same character.
    await laptop.page.locator('#f-ifsc').press('Home');
    for (let i = 0; i < 4; i++) await laptop.page.locator('#f-ifsc').press('ArrowRight');
    await expect
      .poll(async () => ((await (await tablet.page.request.get('/api/devices')).json()) as { resume: { screen: unknown } | null }).resume?.screen)
      .toEqual({ step: 4, focus: 'ifsc', caret: 4, preview: null, panel: null });

    // Lid closes: the laptop's connection drops, nothing else is sent.
    await laptop.ctx.close();
    await tablet.page.reload();
    const card = tablet.page.getByTestId('resume-card');
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card).toContainText(/^Resume where you were on Laptop\?You were on step 4 on Laptop at \d{2}:\d{2} IST, editing IFSC\.ResumeStay here$/);
    const banner = tablet.page.getByTestId('silent-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toHaveText(/^Laptop went offline at \d{2}:\d{2} IST while editing\. It may have changes that are not here yet/);
    await expect(banner).not.toContainText(/\d+ (unsynced )?changes?\b/);
    await shot(tablet.page, '06-resume-card-field');

    await card.getByRole('button', { name: 'Resume' }).click();
    await expect(tablet.page).toHaveURL(/\/apply\/4$/);
    const ifsc = tablet.page.locator('#f-ifsc');
    await expect(ifsc).toBeFocused();
    await expect(ifsc).toHaveValue('DEMO0004821');
    await expect(ifsc).toBeInViewport();
    expect(await ifsc.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 4]);
    await expect(tablet.page.getByTestId('resume-card')).toHaveCount(0);
    await shot(tablet.page, '07-resumed-field');
    await tablet.ctx.close();
  });

  test('laptop mid photo-crop with the income certificate open, lid closes: Resume on a fresh tablet restores the crop box, zoom, size readout and the preview exactly', async ({ browser }, info) => {
    const laptop = await device(browser, info);
    const appNo = await startAsRohit(laptop.page, 'Laptop');
    await laptop.page.goto('/apply/5');
    await laptop.page.getByTestId('file-photo').setInputFiles({
      name: 'phone-photo.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(
        await laptop.page.evaluate(async () => {
          const c = document.createElement('canvas');
          c.width = 1600;
          c.height = 2000;
          const g = c.getContext('2d')!;
          let s = 11;
          const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
          for (let i = 0; i < 4000; i++) {
            g.fillStyle = `hsl(${Math.floor(rnd() * 360)} 60% ${30 + Math.floor(rnd() * 50)}%)`;
            g.fillRect(rnd() * 1600, rnd() * 2000, 20 + rnd() * 120, 20 + rnd() * 120);
          }
          return c.toDataURL('image/jpeg', 0.92).split(',')[1]!;
        }),
        'base64',
      ),
    });
    await expect(laptop.page.getByTestId('crop-readout')).toContainText('→');
    await laptop.page.getByTestId('crop-zoom').fill('1.6');
    const bb = (await laptop.page.locator('.crop__box').boundingBox())!;
    await laptop.page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await laptop.page.mouse.down();
    await laptop.page.mouse.move(bb.x + bb.width / 2 + 25, bb.y + bb.height / 2 - 30, { steps: 5 });
    await laptop.page.mouse.up();
    await expect(laptop.page.getByTestId('crop-readout')).toContainText('→');
    const box = await laptop.page.getByTestId('crop-stage').getAttribute('data-box');
    const readout = (await laptop.page.getByTestId('crop-readout').textContent())!;
    expect(box).toMatch(/,1\.6$/);
    await laptop.page.getByRole('button', { name: 'View', exact: true }).first().click();
    await expect(laptop.page.getByTestId('doc-preview')).toContainText('Income certificate');
    await expect(laptop.page.getByTestId('device-saved')).toContainText(/Saved on this device at/);

    // What the laptop left on the server: the crop (with its readout) and its screen.
    await expect
      .poll(async () => {
        const m = (await (await laptop.page.request.get('/api/application/photo')).json()) as { crop: { x: number; y: number; w: number; h: number; zoom: number } | null };
        return m.crop ? `${m.crop.x},${m.crop.y},${m.crop.w},${m.crop.h},${m.crop.zoom}` : null;
      })
      .toBe(box);
    await laptop.page.waitForTimeout(1200); // the screen-state heartbeat follows a change within 0.8 s
    await laptop.ctx.close(); // lid closes

    // A fresh tablet (empty IndexedDB) logs in.
    const tablet = await device(browser, info);
    const tabErrors = watchConsole(tablet.page);
    await loginTo(tablet.page, appNo, 'Tablet');
    const card = tablet.page.getByTestId('resume-card');
    await expect(card).toContainText(/You were on step 5 on Laptop at \d{2}:\d{2} IST, cropping the passport photo, with the income certificate open\./, { timeout: 10_000 });
    await shot(tablet.page, '08-resume-card-crop');
    await card.getByRole('button', { name: 'Resume' }).click();
    await expect(tablet.page).toHaveURL(/\/apply\/5$/);
    await expect(tablet.page.getByTestId('doc-preview')).toContainText('Income certificate');
    await expect(tablet.page.getByTestId('crop-stage')).toHaveAttribute('data-box', box!);
    await expect(tablet.page.getByTestId('crop-readout')).toHaveText(readout);
    await shot(tablet.page, '09-resumed-crop-with-preview');
    await tablet.page.getByTestId('doc-preview').getByRole('button', { name: 'Close' }).click();
    await expect(tablet.page.getByTestId('crop-zoom')).toHaveValue('1.6');
    await shot(tablet.page, '10-resumed-crop', true);
    expect(tabErrors, 'tablet console').toEqual([]);
    await tablet.ctx.close();
  });
});

test.describe('unsynced banner', () => {
  test('a device whose uploads stall reports 3 unsynced changes (count + time); once it goes silent, only "may have"', async ({ browser }, info) => {
    const laptop = await device(browser, info);
    const appNo = await startAsRohit(laptop.page, 'Laptop');
    const tablet = await device(browser, info);
    await loginTo(tablet.page, appNo, 'Tablet');
    await tablet.page.goto('/apply/1');
    await laptop.page.goto('/apply/1');
    await live(laptop.page);

    // Demo switch on the laptop: edits time out, heartbeats get through.
    await laptop.page.getByText('Demo controls').click();
    await laptop.page.getByTestId('stall-uploads').check();
    await laptop.page.locator('#f-district').fill('Lucknow');
    await laptop.page.locator('#f-address').fill('Flat 4, Aliganj');
    await laptop.page.locator('#f-pincode').fill('226024');
    const banner = tablet.page.getByTestId('unsynced-banner');
    await expect(banner).toHaveText(
      /^Laptop reported 3 unsynced changes at \d{2}:\d{2} IST, waiting since \d{2}:\d{2} IST\. They will appear here when they get through\.$/,
      { timeout: 15_000 },
    );
    expect((await serverApp(tablet.page)).fields.district!.value).toBe('Sitapur');
    await shot(tablet.page, '11-unsynced-banner');

    // The laptop drops off the network: it can no longer report anything,
    // so the tablet must not keep showing a count.
    await laptop.ctx.setOffline(true);
    const silent = tablet.page.getByTestId('silent-banner');
    await expect(silent).toBeVisible({ timeout: 45_000 });
    await expect(silent).toContainText('may have changes');
    await expect(tablet.page.getByTestId('unsynced-banner')).toHaveCount(0);
    await shot(tablet.page, '12-silent-banner');

    // Back online with the switch off: everything lands, the banners go.
    await laptop.ctx.setOffline(false);
    await laptop.page.getByTestId('stall-uploads').uncheck();
    await expect(laptop.page.getByTestId('synced')).toHaveText(/^Synced 3 changes at/, { timeout: 15_000 });
    await expect(tablet.page.locator('#f-district')).toHaveValue('Lucknow', { timeout: 5_000 });
    await expect(tablet.page.getByTestId('silent-banner')).toHaveCount(0, { timeout: 15_000 });
    await expect(tablet.page.getByTestId('unsynced-banner')).toHaveCount(0);
    await Promise.all([laptop.ctx.close(), tablet.ctx.close()]);
  });
});
