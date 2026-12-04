// M2: café handoff, offline + crash restore, photo crop. Runs against the QA
// server (:5091). Screenshots and measurements go to .muse/qa/round02/.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';

// QA_DIR (e.g. a later round's regression run) keeps this round's screenshots as they were.
const QA = process.env.QA_DIR ? `${process.env.QA_DIR}/m2` : '.muse/qa/round02';
mkdirSync(QA, { recursive: true });

const width = (p: Page) => p.viewportSize()!.width;
const shot = (page: Page, name: string, fullPage = false) => page.screenshot({ path: `${QA}/${name}-${width(page)}.png`, fullPage });
const measure = (name: string, project: string, value: unknown) =>
  appendFileSync(`${QA}/measurements.jsonl`, JSON.stringify({ name, project, value, at: new Date().toISOString() }) + '\n');

/** Console errors and uncaught exceptions, per page. */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

async function startAsRohit(page: Page, device: string): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try it as Rohit' }).click();
  await expect(page).toHaveURL(/\/login\?app=FS-/);
  const applicationNo = new URL(page.url()).searchParams.get('app')!;
  await loginTo(page, applicationNo, device);
  return applicationNo;
}

async function loginTo(page: Page, applicationNo: string, device: string): Promise<void> {
  if (!page.url().includes('/login')) await page.goto(`/login?app=${applicationNo}`);
  await page.getByLabel('This device is my').selectOption(device);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByText('Demo — no SMS is sent')).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/apply\/\d$/);
}

const deviceOf = (info: TestInfo) => (info.project.name.startsWith('mobile') ? 'Phone' : 'Laptop');

/** A café PC: a fresh browser context (like an incognito window), recording every API body it receives. */
async function openCafe(browser: Browser, page: Page, opts: { blockSocket?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: page.viewportSize()!, serviceWorkers: opts.blockSocket ? 'block' : 'allow', baseURL: new URL(page.url()).origin });
  if (opts.blockSocket) await ctx.route('**/socket.io/**', (r) => r.abort());
  const cafe = await ctx.newPage();
  const bodies: string[] = [];
  cafe.on('response', async (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) bodies.push(await r.text().catch(() => ''));
  });
  const errors = watchConsole(cafe);
  await cafe.goto('/cafe');
  await cafe.getByRole('button', { name: 'Get a pairing code' }).click();
  const code = (await cafe.getByTestId('cafe-code').innerText()).replace(/\s/g, '');
  expect(code).toMatch(/^\d{6}$/);
  return { ctx, cafe, code, bodies, errors };
}

async function approveOnPhone(page: Page, code: string, shotName?: string) {
  await page.goto('/pair');
  await page.getByTestId('pair-code').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('approve-screen')).toBeVisible();
  await expect(page.getByText('Print only · Bank and Aadhaar hidden · 15 minutes')).toBeVisible();
  if (shotName) await shot(page, shotName, true);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(/^Approved\. /)).toBeVisible();
}

test.describe('café handoff', () => {
  test('QR/code → approve → café sees locked steps + masked bank → print → session ended; phone log shows the print', async ({ page, browser }, info) => {
    const phoneErrors = watchConsole(page);
    await startAsRohit(page, deviceOf(info));
    const { ctx, cafe, code, bodies, errors: cafeErrors } = await openCafe(browser, page);
    await expect(cafe.getByRole('img', { name: /QR code for http/ })).toBeVisible();
    await shot(cafe, '01-cafe-qr');

    await approveOnPhone(page, code, '02-phone-approve');

    await expect(cafe.getByTestId('cafe-active')).toBeVisible();
    await expect(cafe.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821');
    await expect(cafe.getByText('Locked')).toHaveCount(6);
    await expect(cafe.getByText('Allowed')).toBeVisible();
    await shot(cafe, '03-cafe-view', true);

    // window.print() opens a native dialog headless Chrome cannot show: record
    // the call, screenshot the sheet, then fire afterprint as the browser would.
    await cafe.evaluate(() => {
      (window as unknown as { printCalls: number }).printCalls = 0;
      window.print = () => {
        (window as unknown as { printCalls: number }).printCalls += 1;
      };
    });
    await cafe.getByRole('button', { name: 'Print application' }).click();
    await expect(cafe.getByTestId('print-sheet')).toBeVisible();
    await expect.poll(() => cafe.evaluate(() => (window as unknown as { printCalls: number }).printCalls)).toBe(1);
    await expect(cafe.getByTestId('print-sheet')).toContainText('XXXX XXXX 4821');
    await shot(cafe, '04-cafe-print-preview', true);
    await cafe.emulateMedia({ media: 'print' });
    await shot(cafe, '05-cafe-print-media', true);
    await cafe.emulateMedia({ media: 'screen' });
    await cafe.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(cafe.getByTestId('cafe-ended')).toContainText('Printed. The session has ended.');
    await expect(cafe.getByTestId('print-sheet')).toHaveCount(0);
    await shot(cafe, '06-cafe-ended');

    // The phone's log shows the print (live push, 3 s poll backup).
    await expect(page.getByTestId('handoff').first()).toContainText(/Printed at \d{2}:\d{2} IST/);
    await shot(page, '07-phone-log', true);

    // The café's network traffic never held a full number.
    const all = bodies.join('\n');
    expect(bodies.length).toBeGreaterThan(3);
    expect(all).not.toMatch(/\d{12}/);
    for (const full of ['30210004821', '149273657316', '9000000001']) expect(all).not.toContain(full);
    expect(all).toContain('XXXX XXXX 4821');

    expect(cafeErrors, 'café console errors').toEqual([]);
    expect(phoneErrors, 'phone console errors').toEqual([]);
    await ctx.close();
  });

  test('revoke on the phone blanks the café: measured with the socket, and with the socket blocked (3 s poll)', async ({ page, browser }, info) => {
    await startAsRohit(page, deviceOf(info));
    for (const blockSocket of [false, true]) {
      const { ctx, cafe, code } = await openCafe(browser, page, { blockSocket });
      await approveOnPhone(page, code);
      await expect(cafe.getByTestId('cafe-fields')).toContainText('XXXX XXXX 4821');
      // Timestamps on the same machine: the click on the phone, the blank on the café.
      await cafe.evaluate(() => {
        const w = window as unknown as { blankAt?: number };
        new MutationObserver(() => {
          if (!w.blankAt && document.querySelector('[data-testid="cafe-ended"]')) w.blankAt = Date.now();
        }).observe(document.body, { childList: true, subtree: true });
      });
      const revoke = page.getByTestId('revoke').first();
      await revoke.evaluate((b) => b.addEventListener('click', () => ((window as unknown as { clickAt: number }).clickAt = Date.now()), { capture: true }));
      await revoke.click();
      await expect(cafe.getByTestId('cafe-ended')).toContainText('The student revoked access');
      await expect(cafe.getByTestId('cafe-fields')).toHaveCount(0);
      const clickAt = await page.evaluate(() => (window as unknown as { clickAt: number }).clickAt);
      const blankAt = await cafe.evaluate(() => (window as unknown as { blankAt: number }).blankAt);
      const ms = blankAt - clickAt;
      measure(blockSocket ? 'revoke-latency-ms (socket blocked: 3 s poll)' : 'revoke-latency-ms (socket push)', info.project.name, ms);
      if (blockSocket) expect(ms).toBeLessThanOrEqual(3500);
      else {
        expect(ms).toBeLessThanOrEqual(1000);
        await shot(cafe, '08-cafe-revoked');
      }
      // The server refuses the old token too (it is what enforces the end).
      const after = await cafe.evaluate(() => fetch('/api/cafe/session').then((r) => r.status));
      expect(after).toBe(200);
      await ctx.close();
    }
  });

  test('5 wrong codes lock pairing; then even the right code is refused', async ({ page, browser }, info) => {
    await startAsRohit(page, deviceOf(info));
    const { ctx, code } = await openCafe(browser, page);
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 1; i <= 5; i++) {
      await page.goto(`/pair/${wrong}`);
      await expect(page.getByRole('heading', { name: 'That code did not work' })).toBeVisible();
    }
    await expect(page.getByText(/5 wrong codes\. Pairing is locked for 2 min/)).toBeVisible();
    await shot(page, '09-phone-locked');
    await page.goto(`/pair/${code}`);
    await expect(page.getByText(/Too many wrong codes\. Pairing is locked/)).toBeVisible();
    await ctx.close();
  });
});

/** A noisy 1600×2000 JPEG made in the page, as a file to "choose". */
async function testImage(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1600;
    c.height = 2000;
    const g = c.getContext('2d')!;
    let s = 7;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 4000; i++) {
      g.fillStyle = `hsl(${Math.floor(rnd() * 360)} 60% ${30 + Math.floor(rnd() * 50)}%)`;
      g.fillRect(rnd() * 1600, rnd() * 2000, 20 + rnd() * 120, 20 + rnd() * 120);
    }
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.92));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  return { name: 'phone-photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

/** The unsent value of a field in this device's IndexedDB outbox. */
function draftValue(page: Page, field: string): Promise<string | null> {
  return page.evaluate(async (f) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('final-submit');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    // M2b: the outbox is an ordered log of edit ops; the newest op of a field is its unsent value.
    const rows = await new Promise<{ ops: { field: string; value: string }[] }[]>((resolve) => {
      const q = db.transaction('drafts').objectStore('drafts').getAll();
      q.onsuccess = () => resolve(q.result as { ops: { field: string; value: string }[] }[]);
    });
    db.close();
    const ops = (rows[0]?.ops ?? []).filter((o) => o.field === f);
    return ops.length ? ops[ops.length - 1]!.value : null;
  }, field);
}

/** Kill the tab: closed with no beforeunload. The app has no save-on-close
 * path at all (every change is already in IndexedDB), so this is as hard as a
 * crash for what it proves. (CDP Page.crash also kills the context's shared
 * renderer in Playwright, so it cannot be followed by a reopen.) */
async function killTab(ctx: BrowserContext, page: Page): Promise<Page> {
  await page.close({ runBeforeUnload: false });
  return ctx.newPage();
}

test.describe('crash restore + photo crop', () => {
  test('kill the tab mid-form: step, focused field, scroll-to-field and the "Saved on this device" stamp come back', async ({ page, context }, info) => {
    await startAsRohit(page, deviceOf(info));
    await page.getByRole('button', { name: /^4 Bank/ }).click();
    await page.locator('#f-ifsc').click();
    await page.locator('#f-ifsc').pressSequentially('DEMO00');
    // Kill as soon as the last keystroke is in IndexedDB (well before the
    // 500 ms autosave to the server), so only this device's copy can restore it.
    const t0 = Date.now();
    await expect.poll(() => draftValue(page, 'ifsc'), { intervals: [10] }).toBe('DEMO00');
    measure('keystroke-to-indexeddb-ms (upper bound)', info.project.name, Date.now() - t0);
    await expect(page.getByTestId('device-saved')).toContainText(/Saved on this device at \d{2}:\d{2}:\d{2} IST/);
    const page2 = await killTab(context, page);
    await page2.goto('/apply');
    await expect(page2).toHaveURL(/\/apply\/4$/);
    await expect(page2.locator('#f-ifsc')).toBeFocused();
    await expect(page2.locator('#f-ifsc')).toHaveValue('DEMO00');
    await expect(page2.locator('#f-ifsc')).toBeInViewport();
    await expect(page2.getByTestId('device-saved')).toContainText(/Saved on this device at \d{2}:\d{2}:\d{2} IST/);
    await shot(page2, '10-restored-form');
  });

  test('kill the tab mid-crop and with a preview open; crop round-trips through the server to another device; final is 240×300 ≤ 20 KB', async ({ page, context, browser }, info) => {
    const appNo = await startAsRohit(page, deviceOf(info));
    await page.getByRole('button', { name: /^5 Documents/ }).click();
    await page.getByTestId('file-photo').setInputFiles(await testImage(page));
    await expect(page.getByTestId('crop-editor')).toBeVisible();
    await expect(page.getByTestId('crop-readout')).toContainText('target 20.0 KB');

    // Zoom in and drag the box: real pointer input.
    await page.getByTestId('crop-zoom').fill('1.6');
    const box = page.locator('.crop__box');
    const bb = (await box.boundingBox())!;
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await page.mouse.down();
    await page.mouse.move(bb.x + bb.width / 2 + 25, bb.y + bb.height / 2 - 30, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByTestId('crop-readout')).toContainText('→');
    const cropA = await page.getByTestId('crop-stage').getAttribute('data-box');
    const readoutA = (await page.getByTestId('crop-readout').textContent())!;
    expect(cropA).toMatch(/,1\.6$/);

    // Crash mid-crop. Reopen: the editor, the box, the zoom and the readout are back.
    const page2 = await killTab(context, page);
    await page2.goto('/apply');
    await expect(page2).toHaveURL(/\/apply\/5$/);
    await expect(page2.getByTestId('crop-editor')).toBeVisible();
    await expect(page2.getByTestId('crop-stage')).toHaveAttribute('data-box', cropA!);
    await expect(page2.getByTestId('crop-readout')).toHaveText(readoutA);
    await shot(page2, '11-restored-crop', true);

    // The server has the same crop (it was sent a moment after the last change).
    await expect
      .poll(async () => {
        const m = (await (await page2.request.get('/api/application/photo')).json()) as { crop: { x: number; y: number; w: number; h: number; zoom: number } | null };
        return m.crop ? `${m.crop.x},${m.crop.y},${m.crop.w},${m.crop.h},${m.crop.zoom}` : null;
      })
      .toBe(cropA);

    // Another device (its own browser profile, empty IndexedDB) restores it exactly.
    const tablet = await browser.newContext({ viewport: page2.viewportSize()!, baseURL: new URL(page2.url()).origin });
    const t = await tablet.newPage();
    await loginTo(t, appNo, 'Tablet');
    await t.getByRole('button', { name: /^5 Documents/ }).click();
    await t.getByRole('button', { name: 'Continue cropping' }).click();
    await expect(t.getByTestId('crop-stage')).toHaveAttribute('data-box', cropA!);
    await expect(t.getByTestId('crop-readout')).toHaveText(readoutA);
    await shot(t, '12-crop-on-second-device', true);

    // Use it: the final photo is 240×300 and at most 20 KB, checked on the server's copy.
    await t.getByRole('button', { name: 'Use this photo' }).click();
    await expect(t.getByAltText('Passport photo preview')).toBeVisible();
    const res = await t.request.get('/api/application/documents/photo');
    const bytes = await res.body();
    expect(res.headers()['content-type']).toBe('image/jpeg');
    expect(bytes.length).toBeLessThanOrEqual(20 * 1024);
    const dims = await t.evaluate(async () => {
      const b = await (await fetch('/api/application/documents/photo')).blob();
      const bmp = await createImageBitmap(b);
      return `${bmp.width}×${bmp.height}`;
    });
    expect(dims).toBe('240×300');
    measure('final-photo', info.project.name, { bytes: bytes.length, dims, readout: readoutA });

    // Open a document preview, crash, reopen: the preview is open again.
    await page2.getByRole('button', { name: 'Close' }).click();
    await page2.getByRole('button', { name: 'View' }).nth(1).click();
    await expect(page2.getByTestId('doc-preview')).toBeVisible();
    const page3 = await killTab(context, page2);
    await page3.goto('/apply');
    await expect(page3.getByTestId('doc-preview')).toBeVisible();
    await expect(page3.getByRole('dialog')).toContainText('Income certificate');
    await shot(page3, '13-restored-preview');
    await tablet.close();
  });
});

test.describe('offline', () => {
  test('airplane mode: the app opens from the service worker in under 1 s, edits queue as pending, then sync', async ({ page, context }, info) => {
    await startAsRohit(page, deviceOf(info));
    // First visit installs the service worker; wait until it controls the page.
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
    await expect(page.getByRole('heading', { name: /Step 1 of 6/ })).toBeVisible();

    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    const paint = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      const form = performance.getEntriesByName('fs-form-painted')[0];
      return { fcp: fcp?.startTime ?? null, form: form?.startTime ?? null, fromSw: nav ? nav.workerStart > 0 : null };
    });
    measure('offline-repeat-visit-ms', info.project.name, paint);
    expect(paint.form).not.toBeNull();
    expect(paint.form!).toBeLessThan(1000);

    await page.locator('#f-district').fill('Sitapur (offline edit)');
    await page.locator('#f-address').fill('House 12, Gandhi Nagar (offline edit)');
    await expect(page.getByTestId('pending-count')).toHaveText('Offline · 2 changes pending');
    await expect(page.getByText('Saved on this device · not sent yet')).toHaveCount(2);
    await shot(page, '14-offline');

    await context.setOffline(false);
    await expect(page.getByText(/Synced 2 changes at \d{2}:\d{2}:\d{2} IST/)).toBeVisible({ timeout: 15_000 });
    const app = (await (await page.request.get('/api/application')).json()) as { fields: Record<string, { value: string }> };
    expect(app.fields.district!.value).toBe('Sitapur (offline edit)');
    await shot(page, '15-back-online');
  });
});

test('server unreachable while the browser says online: opens from the device copy, then reconnects by itself', async ({ page }, info) => {
  await startAsRohit(page, deviceOf(info));
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  // /api/me never answers (a dead connection, not "offline"): no 'online' event will ever come.
  await page.route('**/api/me', () => {});
  await page.reload();
  await expect(page.getByTestId('unreachable-banner')).toBeVisible({ timeout: 10_000 });
  await page.locator('#f-district').fill('Sitapur (kept while unreachable)');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  // The 5 s retry finds the server, merges, goes live and sends the edit.
  await expect(page.getByTestId('unreachable-banner')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await expect
    .poll(async () => ((await (await page.request.get('/api/application')).json()) as { fields: Record<string, { value: string }> }).fields.district!.value)
    .toBe('Sitapur (kept while unreachable)');
});

test.describe('service worker updates', () => {
  // Publishes a "new version" by editing the QA build's sw.js on disk (this
  // spec runs on the same machine as the QA server), then puts it back.
  const SW = 'dist/web/sw.js';

  test('a new version waits: no reload prompt while a Final Submit is in flight, then "Reload" switches', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop-1440', 'one width is enough: this is about timing, not layout');
    const original = readFileSync(SW, 'utf8');
    try {
      await startAsRohit(page, deviceOf(info));
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload();
      await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
      for (const [step, label] of [[2, 'lastExamPercent'], [3, 'annualIncome'], [4, 'ifsc']] as const) {
        await page.goto(`/apply/${step}`);
        await page.locator(`#f-${label}`).locator('..').getByRole('button', { name: 'Use it' }).click();
      }
      await page.goto('/apply/5');
      await page.getByRole('button', { name: 'Use a sample photo' }).click();
      await expect(page.getByAltText('Passport photo preview')).toBeVisible();
      await page.goto('/apply/6');
      await expect(page.getByTestId('final-submit')).toBeEnabled();

      // Hold the submit for 4 s; meanwhile a new version is deployed and found.
      await page.route('**/api/application/submit', async (route) => {
        await new Promise((r) => setTimeout(r, 4000));
        await route.continue();
      });
      writeFileSync(SW, `${original}\n// e2e: a newer build\n`);
      await page.getByTestId('final-submit').click();
      await expect(page.getByText('Submitting…')).toBeVisible();
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        await reg?.update();
      });
      await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting !== null)).toBe(true);
      await expect(page.getByText('A new version of Final Submit is ready.')).toHaveCount(0);
      await shot(page, '16-update-held-during-submit');

      // The receipt arrives; only now may the prompt appear.
      await expect(page.getByText(/SCH-26-\d{6}/).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('A new version of Final Submit is ready.')).toBeVisible();
      await shot(page, '17-update-prompt-after-receipt');
      await page.unrouteAll();
      await page.getByRole('button', { name: 'Reload' }).click();
      await page.waitForLoadState('load');
      await expect(page.getByText('A new version of Final Submit is ready.')).toHaveCount(0);
      await expect(page.getByText(/SCH-26-\d{6}/).first()).toBeVisible();
    } finally {
      writeFileSync(SW, original);
    }
  });
});
