// Layout checks and print proofs shared by the screen-gallery specs (M3, M4).
// Each screen is checked before its screenshot: no horizontal overflow, no
// clipped text, no chip/tag/button whose text wraps onto a second line, and
// (on the form) no tap target under 44 px.
import { appendFileSync, writeFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

/** A4 at 96 dpi inside 10 mm margins: 190 × 277 mm. */
export const A4_AREA = { width: 718, height: 1047 };
/** The seed's real-looking (fictional) numbers: never on paper or a café screen in full. */
export const FULL_NUMBERS = ['149273657316', '30210004821', '9000000001'];

export const width = (p: Page) => p.viewportSize()!.width;

export interface LayoutReport {
  overflow: string[];
  wraps: string[];
  small: string[];
}

/** Runs in the page: what is wider than the screen, clipped, wrapped, or too small to tap. */
export function inspect(taps: boolean): LayoutReport {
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

/** check / screen / printProof writing into one QA folder. */
export function layoutKit(QA: string) {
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

  return { check, screen, printProof };
}
