// WCAG 2.2 contrast for every token pair the stylesheet actually uses:
// text >= 4.5:1 (1.4.3), control boundaries and focus rings >= 3:1 (1.4.11).
// Reads tokens.css itself, so changing a colour there re-runs this check.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('./tokens.css', import.meta.url)), 'utf8');
const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
const raw = new Map([...root.matchAll(/(--color-[a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));

function hex(name: string): string {
  let v = raw.get(name);
  for (let i = 0; v && v.startsWith('var(') && i < 5; i++) v = raw.get(v.slice(4, -1));
  if (!v || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${name} is not a #rrggbb colour (${v})`);
  return v;
}

function luminance(h: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(hex(a)), luminance(hex(b))].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** [foreground, background]: text drawn in base.css. */
const TEXT: [string, string][] = [
  ['--color-ink', '--color-surface'],
  ['--color-ink', '--color-paper'],
  ['--color-ink', '--color-sunk'],
  ['--color-ink', '--color-brand-tint'],
  ['--color-ink', '--color-ok-bg'],
  ['--color-ink', '--color-warn-bg'],
  ['--color-ink', '--color-error-bg'],
  ['--color-ink-muted', '--color-surface'],
  ['--color-ink-muted', '--color-paper'],
  ['--color-ink-muted', '--color-sunk'],
  ['--color-ink-muted', '--color-brand-tint'],
  ['--color-ink-muted', '--color-ok-bg'],
  ['--color-ink-muted', '--color-warn-bg'],
  ['--color-ink-muted', '--color-error-bg'],
  ['--color-brand', '--color-surface'], // links, kickers, "Keep this"
  ['--color-brand', '--color-paper'],
  ['--color-brand', '--color-brand-tint'], // busy chip, quiet button hover
  ['--color-brand-dark', '--color-brand-tint'], // form section bands, café code
  ['--color-on-brand', '--color-brand'], // masthead, primary buttons
  ['--color-on-brand', '--color-brand-dark'], // primary hover
  ['--color-on-brand-muted', '--color-brand'], // masthead sub-title
  ['--color-on-brand', '--color-ink'], // café masthead
  ['--color-on-brand-muted', '--color-ink'],
  ['--color-ok', '--color-surface'],
  ['--color-ok', '--color-ok-bg'], // "Synced", receipt kicker, Attached
  ['--color-ok', '--color-paper'], // "done" under a step in the laptop rail
  ['--color-warn', '--color-surface'],
  ['--color-warn', '--color-paper'],
  ['--color-warn', '--color-warn-bg'], // tags, offline banner, conflict
  ['--color-error', '--color-surface'],
  ['--color-error', '--color-error-bg'], // rejected, field errors in alerts
];

/** Non-text: what identifies a control or shows focus or state. */
const UI: [string, string][] = [
  ['--color-control', '--color-surface'], // input and checkbox borders
  ['--color-control', '--color-paper'],
  ['--color-focus', '--color-surface'], // focus ring
  ['--color-focus', '--color-paper'],
  ['--color-focus-on-brand', '--color-brand'], // focus ring on the masthead
  ['--color-on-brand', '--color-ok'], // white tick on the green step badge
  ['--color-on-brand', '--color-warn'], // white "!" on the amber step badge
  ['--color-ok', '--color-surface'], // step dots and rules
  ['--color-warn', '--color-surface'],
  ['--color-error', '--color-surface'],
  ['--color-brand', '--color-surface'],
];

describe('design token contrast (WCAG 2.2 AA)', () => {
  it.each(TEXT)('text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(UI)('control/focus %s against %s is at least 3:1', (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(3);
  });
  it('the brief\'s light border (#9CA3AF) is decoration only: it fails 3:1, so no control uses it', () => {
    expect(ratio('--color-line-strong', '--color-surface')).toBeLessThan(3);
    const base = readFileSync(fileURLToPath(new URL('./base.css', import.meta.url)), 'utf8');
    const inputRule = base.slice(base.indexOf('.input {'), base.indexOf('}', base.indexOf('.input {')));
    expect(inputRule).toContain('var(--color-control)');
  });
});
