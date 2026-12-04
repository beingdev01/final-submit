// What the student sees of sync: the conflict prompt, the resume card, their
// devices, and what the other devices reported (or could not report).

import { useState } from 'react';
import type { ConflictDto, ConflictSide, DevicePresence, IstTime, ResumeOffer } from '../../../../shared/api.ts';
import { DOCS, displayValue, fieldDef } from '../../../../shared/form.ts';
import type { Controller } from '../state/controller.ts';

/** "23:38 IST"; with the date when it was more than 12 hours ago ("03 Dec 2026, 23:38 IST"). */
const hm = (t: IstTime) =>
  Date.now() - Date.parse(t.iso) > 12 * 60 * 60 * 1000 ? t.full.replace(/:\d{2} IST$/, ' IST') : `${t.time.slice(0, 5)} IST`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const fieldLabel = (id: string) => fieldDef(id)?.label ?? id;
const docLabel = (kind: string) => DOCS.find((d) => d.kind === kind)?.label ?? kind;

/** "Laptop (offline, 23:38 IST)" */
const who = (s: ConflictSide) => `${s.deviceLabel} (${s.offline ? 'offline, ' : ''}${hm(s.at)})`;

function ConflictCard({ c, conflict, onStep }: { c: Controller; conflict: ConflictDto; onStep: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const def = fieldDef(conflict.field);
  // Aadhaar and account numbers are shown in full only on their own step.
  const show = (v: string) => (v === '' ? '(empty)' : def && def.step !== onStep ? displayValue(def, v) : v);
  const label = fieldLabel(conflict.field);

  async function keep(which: 'held' | 'current') {
    setBusy(true);
    setError(await c.actions.resolveConflict(conflict.id, which, conflict.current.version));
    setBusy(false);
  }

  const choice = (which: 'held' | 'current', side: ConflictSide) => (
    <button
      type="button"
      className="conflict__choice"
      disabled={busy}
      onClick={() => void keep(which)}
      data-testid={`keep-${which}`}
      aria-label={`Keep ${show(side.value)} from ${side.deviceLabel}`}
    >
      <span className="conflict__who">{who(side)}</span>
      <span className="conflict__value mono">{show(side.value)}</span>
      <span className="conflict__keep">Keep this</span>
    </button>
  );

  return (
    <section className="conflict" role="alert" aria-labelledby={`conflict-${conflict.id}`} data-testid="conflict">
      <h2 id={`conflict-${conflict.id}`}>Two devices changed {label}</h2>
      <div className="conflict__choices">
        {choice('held', conflict.held)}
        {choice('current', conflict.current)}
      </div>
      <p>
        <strong>Which one is right?</strong> Until you choose, the form shows {conflict.current.deviceLabel}&apos;s value and Final
        Submit waits. The other value stays in the log either way.
      </p>
      {conflict.mergedOthers > 0 && (
        <p className="muted" data-testid="merged-others">
          {plural(conflict.mergedOthers, 'other change', 'other changes')} merged on their own.
        </p>
      )}
      {def && def.step !== onStep && (
        <button type="button" className="btn btn--small" onClick={() => c.actions.goToStep(def.step)}>
          Go to step {def.step} to see {label}
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function ConflictPrompts({ c, step }: { c: Controller; step: number }) {
  const conflicts = c.state.app?.conflicts ?? [];
  if (conflicts.length === 0 || c.state.app?.status === 'submitted') return null;
  return (
    <>
      {conflicts.map((x) => (
        <ConflictCard key={x.id} c={c} conflict={x} onStep={step} />
      ))}
    </>
  );
}

/** "You were on step 5 on Laptop at 23:38 IST, cropping the passport photo, with the income certificate open." */
function resumeText(o: ResumeOffer): string {
  const s = o.screen;
  const parts = [`You were on step ${s.step} on ${o.deviceLabel} at ${hm(o.at)}`];
  if (s.focus) parts.push(`editing ${fieldLabel(s.focus)}`);
  if (s.panel === 'crop') parts.push('cropping the passport photo');
  if (s.preview) parts.push(`with the ${docLabel(s.preview).toLowerCase()} open`);
  return `${parts.join(', ')}.`;
}

export function ResumeCard({ c }: { c: Controller }) {
  const offer = c.state.resume;
  if (!offer) return null;
  return (
    <section className="resume" aria-labelledby="resume-title" data-testid="resume-card">
      <h2 id="resume-title">Resume where you were on {offer.deviceLabel}?</h2>
      <p>{resumeText(offer)}</p>
      <div className="resume__actions">
        <button type="button" className="btn btn--primary" onClick={c.actions.resume}>
          Resume
        </button>
        <button type="button" className="btn" onClick={c.actions.dismissResume}>
          Stay here
        </button>
      </div>
    </section>
  );
}

function deviceText(d: DevicePresence): string {
  if (d.me) return `${d.label} (this one)`;
  return d.online ? `${d.label} online` : `${d.label} last seen ${hm(d.lastSeen)}`;
}

/** "Your devices: Laptop (this one) · Tablet online · Phone last seen 21:02 IST" */
export function DevicesLine({ c }: { c: Controller }) {
  const list = c.state.devices?.devices;
  if (!list || list.length < 2) return null;
  return (
    <span className="devices" data-testid="devices">
      Your devices:{' '}
      {list.map((d, i) => (
        <span key={d.id}>
          {i > 0 && ' · '}
          <span className={d.me ? undefined : d.online ? 'devices__on' : 'devices__off'}>{deviceText(d)}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * What the other devices could not send yet. A device that is still talking
 * to the server reports a count; a silent one cannot, so for it we only say
 * what is true: it MAY have changes.
 */
export function DeviceBanners({ c }: { c: Controller }) {
  const others = c.state.devices?.devices.filter((d) => !d.me) ?? [];
  if (c.state.app?.status === 'submitted') return null;
  return (
    <>
      {others.map((d) => {
        if (d.online && d.pending) {
          const p = d.pending;
          return (
            <p key={d.id} className="banner banner--sync" role="status" data-testid="unsynced-banner">
              {d.label} reported {plural(p.count, 'unsynced change', 'unsynced changes')} at {hm(p.reportedAt)}
              {p.since ? `, waiting since ${hm(p.since)}` : ''}
              {p.note ? ` (${p.note})` : ''}. They will appear here when they get through.
            </p>
          );
        }
        if (!d.online && d.editing) {
          return (
            <p key={d.id} className="banner banner--sync" role="status" data-testid="silent-banner">
              {d.label} went offline at {hm(d.lastSeen)} while editing. It may have changes that are not here yet; anything made
              after that will appear when it reconnects.
            </p>
          );
        }
        return null;
      })}
    </>
  );
}

export function Notice({ c }: { c: Controller }) {
  const n = c.state.notice;
  if (!n) return null;
  return (
    <p className={n.tone === 'warn' ? 'note note--warn' : 'note'} role="status" data-testid="notice">
      {n.text}{' '}
      <button type="button" className="btn btn--small" onClick={c.actions.dismissNotice}>
        OK
      </button>
    </p>
  );
}
