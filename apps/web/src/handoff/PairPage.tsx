// The student's side of the café handoff, on their phone:
//   /pair         type the café's code, see café sessions, revoke, read the log
//   /pair/<code>  the approve screen (the café's QR opens this link)

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { HandoffPreview, HandoffSummary } from '../../../../shared/api.ts';
import { ApiError, api } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import type { Controller } from '../state/controller.ts';
import { Icon } from '../ui/Icon.tsx';
import { Masthead } from '../ui/Masthead.tsx';

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

// One lookup per code even if React mounts the screen twice (each lookup of a
// wrong code counts as a try on the server).
const lookups = new Map<string, Promise<HandoffPreview>>();
function lookupOnce(code: string): Promise<HandoffPreview> {
  let p = lookups.get(code);
  if (!p) {
    p = api<HandoffPreview>('POST', '/api/handoffs/lookup', { code });
    lookups.set(code, p);
    const forget = () => setTimeout(() => lookups.delete(code), 2000);
    p.then(forget, forget);
  }
  return p;
}

function useCountdown(seconds: number | null): number | null {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (seconds === null) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [seconds]);
  return seconds === null ? null : Math.max(0, seconds - Math.floor((now - start) / 1000));
}

export function PairPage({ c, code }: { c: Controller; code: string | null }) {
  const [flash, setFlash] = useState<{ text: string; whileActive: boolean } | null>(null);
  useEffect(() => {
    document.title = code ? 'Allow this PC? · Final Submit' : 'Print at a café · Final Submit';
  }, [code]);

  return (
    <>
      <Masthead sub="Print at a café" />
      {!c.state.online && (
        <p className="banner banner--offline" role="status">
          <Icon name="offline" size="sm" />
          <span>You are offline. Pairing with a café needs a connection.</span>
        </p>
      )}
      <main className="page">
      <a className="back-link" href="/apply" onClick={(e) => (e.preventDefault(), navigate('/apply'))}>
        <Icon name="arrowLeft" size="sm" />
        Back to my application
      </a>
      {code ? (
        <ApproveScreen
          code={code}
          onDone={(message, approved) => {
            setFlash(message ? { text: message, whileActive: approved } : null);
            navigate('/pair', { replace: true });
          }}
        />
      ) : (
        <PairHome c={c} flash={flash} />
      )}
      </main>
    </>
  );
}

function ApproveScreen({ code, onDone }: { code: string; onDone: (message: string | null, approved: boolean) => void }) {
  const [preview, setPreview] = useState<HandoffPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const left = useCountdown(preview ? preview.codeSecondsLeft : null);

  useEffect(() => {
    let live = true;
    lookupOnce(code).then(
      (p) => live && setPreview(p),
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
    };
  }, [code]);

  async function decide(approve: boolean) {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      if (approve) {
        const h = await api<HandoffSummary>('POST', `/api/handoffs/${preview.handoffId}/approve`, { code });
        onDone(`Approved. ${h.cafeName} can print until ${h.expiresAt?.time ?? 'the 15 minutes are over'}.`, true);
      } else {
        await api('POST', `/api/handoffs/${preview.handoffId}/decline`, { code });
        onDone('Not allowed. The café screen was told.', false);
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (error && !preview) {
    return (
      <section className="card" role="alert">
        <h1>That code did not work</h1>
        <p className="alert alert--error">
          <Icon name="alertCircle" />
          <span>{error}</span>
        </p>
        <div className="card__actions">
          <button type="button" className="btn btn--primary" onClick={() => onDone(null, false)}>
            Type the code again
          </button>
        </div>
      </section>
    );
  }
  if (!preview) {
    return (
      <p className="cluster" role="status">
        <span className="spinner" aria-hidden="true" />
        Checking the code…
      </p>
    );
  }

  const expired = left === 0;
  return (
    <section className="card approve" data-testid="approve-screen">
      <h1>Allow this PC?</h1>
      <div className="approve__cafe">
        <span className="muted">Café</span>
        <strong className="approve__name">{preview.cafeName}</strong>
        <span className="field__hint">Name typed by the café. Approve only if you are standing at this PC.</span>
      </div>
      <div className="approve__scope">
        <span className="muted">Allow this PC to:</span>
        <strong className="approve__scope-text">
          <Icon name="shield" />
          {preview.scopeText}
        </strong>
      </div>
      <p className={expired ? 'alert alert--error' : 'approve__timer muted'}>
        <Icon name={expired ? 'alertCircle' : 'clock'} size={expired ? 'md' : 'sm'} />
        <span>
          {expired ? 'This code has expired. Ask the café for a new one.' : <>Code expires in <span className="mono">{mmss(left ?? 0)}</span>. Access ends {preview.durationMin} minutes after you approve, or when you revoke it.</>}
        </span>
      </p>
      <details className="approve__preview" open>
        <summary>
          <Icon name="eye" size="sm" />
          The café will see exactly this
        </summary>
        <dl className="facts-list">
          <div>
            <dt>Application</dt>
            <dd className="mono">{preview.preview.applicationNo}</dd>
          </div>
          {preview.preview.fields.map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd className={/XXXX/.test(f.value) ? 'mono' : undefined}>{f.value}</dd>
            </div>
          ))}
        </dl>
        <p className="field__hint">Every step of the form stays locked. Other fields are never sent to the café.</p>
      </details>
      {error && (
        <p className="alert alert--error" role="alert">
          <Icon name="alertCircle" />
          <span>{error}</span>
        </p>
      )}
      <div className="approve__actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void decide(false)}>
          Don&apos;t allow
        </button>
        <button type="button" className="btn btn--primary" disabled={busy || expired} onClick={() => void decide(true)}>
          <Icon name="check" size="sm" />
          {busy ? 'Approving…' : 'Approve'}
        </button>
      </div>
    </section>
  );
}

function PairHome({ c, flash }: { c: Controller; flash: { text: string; whileActive: boolean } | null }) {
  const [code, setCode] = useState('');
  const [list, setList] = useState<HandoffSummary[] | null>(null);
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const tick = c.state.handoffTick;

  const load = useCallback(() => {
    api<HandoffSummary[]>('GET', '/api/handoffs').then(
      (l) => {
        setList(l);
        setLoadedAt(Date.now());
        setError(null);
      },
      (err: Error) => setError(err.message),
    );
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load, tick]);

  const anyActive = list?.some((h) => h.status === 'approved') ?? false;
  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    // Backup to the socket push: catch prints and expiry within 3 s.
    const p = setInterval(load, 3000);
    return () => {
      clearInterval(t);
      clearInterval(p);
    };
  }, [anyActive, load]);

  async function revoke(id: string) {
    try {
      await api('POST', `/api/handoffs/${id}/revoke`, {});
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    }
  }

  function go(e: FormEvent) {
    e.preventDefault();
    navigate(`/pair/${code}`);
  }

  return (
    <>
      <h1>Print at a cyber café</h1>
      <p className="lede">
        The café never needs your password or OTP. On the café PC, open <span className="mono">{location.origin}/cafe</span>. Scan its
        QR with your phone camera, or type its 6-digit code here.
      </p>
      {/* "Approved…" only while that session is live; other notes stay. */}
      {flash && (!flash.whileActive || list === null || list.some((h) => h.status === 'approved')) && (
        <p className="note" role="status">
          <Icon name="checkCircle" className="note__icon" />
          <span className="note__text">{flash.text}</span>
        </p>
      )}
      <form className="card" onSubmit={go}>
        <label className="field">
          <span className="field__label">Code on the café screen</span>
          <input
            className="input mono input--code"
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="482913"
            data-testid="pair-code"
          />
        </label>
        <div className="card__actions">
          <button className="btn btn--primary btn--block" type="submit" disabled={code.length !== 6}>
            Continue
            <Icon name="arrowRight" size="sm" />
          </button>
        </div>
      </form>

      <section className="card" aria-labelledby="cafe-log">
        <h2 id="cafe-log" className="doc__title">
          <Icon name="shield" />
          <span>Café access</span>
        </h2>
        {error && <p className="error">{error}</p>}
        {list === null ? (
          <p role="status">Loading…</p>
        ) : list.length === 0 ? (
          <p className="muted">No café has had access to this application.</p>
        ) : (
          <ul className="handoffs">
            {list.map((h) => {
              const left = Math.max(0, h.secondsLeft - Math.floor((now - loadedAt) / 1000));
              return (
                <li key={h.id} className="handoff" data-testid="handoff">
                  <div className="handoff__head">
                    <strong>{h.cafeName}</strong>
                    {h.status === 'approved' ? (
                      <span className="tag tag--allowed">Active · {mmss(left)} left</span>
                    ) : (
                      <span className="tag tag--ended">Ended</span>
                    )}
                  </div>
                  {h.status === 'approved' && (
                    <div className="handoff__actions">
                      <span className="muted">Print only · ends {h.expiresAt?.time}</span>
                      <button type="button" className="btn btn--danger" onClick={() => void revoke(h.id)} data-testid="revoke">
                        <Icon name="xCircle" size="sm" />
                        Revoke now
                      </button>
                    </div>
                  )}
                  <ol className="log" aria-label={`${h.cafeName} log, newest first`}>
                    {h.events.map((e, i) => (
                      <li key={i}>
                        <span className="mono">{e.at.time}</span> · {e.text}
                      </li>
                    ))}
                  </ol>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
