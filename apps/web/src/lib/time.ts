import { formatIstTime } from '../../../../shared/time.ts';

export const nowIst = (d: Date = new Date()) => formatIstTime(d);

/** "1 h 52 min left" / "8 min left" / "passed". */
export function timeLeft(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'passed';
  const min = Math.floor(ms / 60_000);
  const h = Math.floor(min / 60);
  return h > 0 ? `${h} h ${min % 60} min left` : `${min} min left`;
}
