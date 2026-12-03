// The student's side of the café handoff, on their phone:
//   /pair         type the café's code, see café sessions, revoke, read the log
//   /pair/<code>  the approve screen (the café's QR opens this link)

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { HandoffPreview, HandoffSummary } from '../../../../shared/api.ts';
import { ApiError, api } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import type { Controller } from '../state/controller.ts';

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
    <main className="page">
      <p>
        <a href="/apply" onClick={(e) => (e.preventDefault(), navigate('/apply'))}>
          ← Back to my application
        </a>
      </p>
      {!c.state.online && (
        <p className="banner banner--offline" role="status">
          You are offline. Pairing with a café needs a connection.
        </p>
      )}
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
      <section className="card stack" role="alert">
        <h1>That code did not work</h1>
        <p className="error">{error}</p>
        <button type="button" className="btn btn--primary" onClick={() => onDone(null, false)}>
          Type the code again
        </button>
      </section>
    );
  }
  if (!preview) return <p role="status">Checking the code…</p>;

  const expired = left === 0;
  return (
    <section className="card stack approve" data-testid="approve-screen">
      <h1>Allow this PC?</h1>
      <div className="approve__cafe">
        <span className="muted">Café</span>
        <strong className="approve__name">{preview.cafeName}</strong>
        <span className="field__hint">Name typed by the café. Approve only if you are standing at this PC.</span>
      </div>
      <div className="approve__scope">
        <span className="muted">Allow this PC to:</span>
        <strong>{preview.scopeText}</strong>
      </div>
      <p className={expired ? 'error' : 'muted'}>
        {expired ? 'This code has expired. Ask the café for a new one.' : <>Code expires in <span className="mono">{mmss(left ?? 0)}</span>. Access ends {preview.durationMin} minutes after you approve, or when you revoke it.</>}
      </p>
      <details className="approve__preview" open>
        <summary>The café will see exactly this</summary>
        <dl className="review__list">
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
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="step-nav">
        <button type="button" className="btn" disabled={busy} onClick={() => void decide(false)}>
          Don&apos;t allow
        </button>
        <button type="button" className="btn btn--primary" disabled={busy || expired} onClick={() => void decide(true)}>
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
          {flash.text}
        </p>
      )}
      <form className="card stack" onSubmit={go}>
        <label className="field">
          <span className="field__label">Code on the café screen</span>
          <input
            className="input mono"
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="482913"
            data-testid="pair-code"
          />
        </label>
        <button className="btn btn--primary" type="submit" disabled={code.length !== 6}>
          Continue
        </button>
      </form>

      <section className="card stack" aria-labelledby="cafe-log">
        <h2 id="cafe-log">Café access</h2>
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
                      <span className="tag">Ended</span>
                    )}
                  </div>
                  {h.status === 'approved' && (
                    <div className="handoff__actions">
                      <span className="muted">Print only · ends {h.expiresAt?.time}</span>
                      <button type="button" className="btn btn--danger" onClick={() => void revoke(h.id)} data-testid="revoke">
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
