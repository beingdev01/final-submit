// The VM clock runs in UTC. Every time a person reads is formatted in
// Asia/Kolkata and labelled "IST" explicitly, never left to the host locale.

const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function pick(date: Date): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of parts.formatToParts(date)) out[p.type] = p.value;
  return out;
}

/** "03 Dec 2026, 18:42:07 IST" */
export function formatIst(date: Date): string {
  const p = pick(date);
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}:${p.second} IST`;
}

/** "18:42:07 IST" (receipts and logs). */
export function formatIstTime(date: Date): string {
  const p = pick(date);
  return `${p.hour}:${p.minute}:${p.second} IST`;
}

/** "18:42 IST" (the phone's café log: "Printed at 09:12 IST"). */
export function formatIstHm(date: Date): string {
  const p = pick(date);
  return `${p.hour}:${p.minute} IST`;
}

/** Both forms plus ISO, for API responses. */
export function istTime(date: Date): { iso: string; full: string; time: string } {
  return { iso: date.toISOString(), full: formatIst(date), time: formatIstTime(date) };
}
