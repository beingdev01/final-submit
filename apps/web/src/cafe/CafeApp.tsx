// The cyber café's page (/cafe). It has no login and no cookie: the café holds
// one bearer token in THIS tab's sessionStorage, so closing the tab loses it.
// Everything it shows comes from the server already masked; when the session
// ends (printed, revoked, expired) every bit of application data is dropped
// from memory and the screen goes blank.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { CafeCreateResponse, CafePrint, CafeProjection, CafeSession, CafeViewResponse } from '../../../../shared/api.ts';
import { CAFE_SCOPE_TEXT } from '../../../../shared/api.ts';
import { ApiError, api } from '../lib/api.ts';
import { Icon } from '../ui/Icon.tsx';
import { Masthead } from '../ui/Masthead.tsx';
import { PrintSheet } from './PrintSheet.tsx';

const KEY = 'fs-cafe';
const POLL_MS = 3000;

interface Stored {
  token: string;
  code: string;
  cafeName: string;
}

type Approved = Extract<CafeSession, { status: 'approved' }>;
type Screen =
  | { kind: 'start' }
  | { kind: 'loading' }
  | { kind: 'waiting'; until: number }
  | { kind: 'active'; session: Approved; until: number; view: CafeProjection | null }
  | { kind: 'printing'; print: CafePrint; until: number }
  | { kind: 'ended'; message: string };

function readStored(): Stored | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null;
  }
}
function writeStored(s: Stored | null): void {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private mode without storage: the session lives in memory only.
  }
}

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const spacedCode = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`;


function Qr({ url }: { url: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    // Loaded only here: the QR library never ships to the student's form.
    void import('qrcode').then((QR) => {
      const css = getComputedStyle(document.documentElement);
      const color = { dark: css.getPropertyValue('--color-text').trim(), light: css.getPropertyValue('--color-surface').trim() };
      if (!cancelled && ref.current) void QR.toCanvas(ref.current, url, { margin: 2, width: 232, errorCorrectionLevel: 'M', color });
    });
    return () => {
      cancelled = true;
    };
  }, [url]);
  return <canvas ref={ref} className="qr" width={232} height={232} role="img" aria-label={`QR code for ${url}`} />;
}

export function CafeApp() {
  const [stored, setStored] = useState<Stored | null>(readStored);
  const [screen, setScreen] = useState<Screen>(() => (readStored() ? { kind: 'loading' } : { kind: 'start' }));
  const [cafeName, setCafeName] = useState('Shree Cyber Point (demo)');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const screenRef = useRef(screen);
  const token = stored?.token ?? null;
  const authRef = useRef<Record<string, string> | undefined>(undefined);
  useLayoutEffect(() => {
    screenRef.current = screen;
    authRef.current = token ? { Authorization: `Bearer ${token}` } : undefined;
  }, [screen, token]);

  const end = useCallback((message: string) => {
    // Blank: drop every piece of application data this tab holds.
    writeStored(null);
    setStored(null);
    setScreen({ kind: 'ended', message });
  }, []);

  const loadView = useCallback(async () => {
    try {
      const r = await api<CafeViewResponse>('GET', '/api/cafe/view', undefined, { headers: authRef.current });
      if (r.session.status !== 'approved') return;
      const s = r.session;
      setScreen((cur) => (cur.kind === 'ended' || cur.kind === 'printing' ? cur : { kind: 'active', session: s, until: Date.now() + s.secondsLeft * 1000, view: r.view }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) end(err.message);
    }
  }, [end]);

  const apply = useCallback(
    (s: CafeSession) => {
      const cur = screenRef.current;
      if (s.status === 'ended') {
        if (cur.kind !== 'ended') end(s.message);
        return;
      }
      if (s.status === 'waiting') {
        setScreen({ kind: 'waiting', until: Date.now() + s.codeSecondsLeft * 1000 });
        return;
      }
      if (cur.kind === 'printing') return;
      const until = Date.now() + s.secondsLeft * 1000;
      if (cur.kind === 'active') setScreen({ ...cur, session: s, until });
      else {
        setScreen({ kind: 'active', session: s, until, view: null });
        void loadView();
      }
    },
    [end, loadView],
  );

  // The server's answer is the truth: poll it every 3 s as a backup to the push.
  const poll = useCallback(async () => {
    if (!authRef.current) return;
    try {
      apply(await api<CafeSession>('GET', '/api/cafe/session', undefined, { headers: authRef.current }));
    } catch {
      // Offline for a moment: the next poll or the push will tell.
    }
  }, [apply]);

  useEffect(() => {
    if (!token) return;
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    let socket: Socket | null = io({ auth: { cafeToken: token }, reconnectionAttempts: 20 });
    socket.on('handoff:session', (s: CafeSession) => apply(s));
    return () => {
      clearInterval(t);
      socket?.close();
      socket = null;
    };
  }, [token, poll, apply]);

  const ticking = screen.kind === 'waiting' || screen.kind === 'active' || screen.kind === 'printing';
  const left = ticking ? Math.max(0, Math.ceil((screen.until - now) / 1000)) : 0;

  // The countdown. When the 15 minutes are up on this clock, blank at once;
  // the server refuses the token anyway.
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      const s = screenRef.current;
      if ((s.kind === 'active' || s.kind === 'printing') && s.until <= n) end('The 15 minutes are over. The session has ended.');
    }, 500);
    return () => clearInterval(t);
  }, [ticking, end]);

  useEffect(() => {
    document.title = 'Café printing · Final Submit';
  }, []);

  // afterprint ends the session (the print data was already fetched once).
  useEffect(() => {
    if (screen.kind !== 'printing') return;
    const after = async () => {
      try {
        const s = await api<CafeSession>('POST', '/api/cafe/end', { printed: true }, { headers: authRef.current });
        end(s.status === 'ended' ? s.message : 'Printed. The session has ended.');
      } catch {
        end('Printed. The session has ended.');
      }
    };
    window.addEventListener('afterprint', after, { once: true });
    const t = setTimeout(() => window.print(), 50);
    return () => {
      clearTimeout(t);
      window.removeEventListener('afterprint', after);
    };
  }, [screen.kind, end]);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<CafeCreateResponse>('POST', '/api/cafe/handoffs', { cafeName });
      const s = { token: r.token, code: r.code, cafeName: r.cafeName };
      writeStored(s);
      setStored(s);
      setScreen({ kind: 'waiting', until: Date.now() + r.codeSecondsLeft * 1000 });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function print() {
    setBusy(true);
    setError(null);
    try {
      const p = await api<CafePrint>('POST', '/api/cafe/print', {}, { headers: authRef.current });
      setScreen((cur) => ({ kind: 'printing', print: p, until: cur.kind === 'active' ? cur.until : Date.now() + 60_000 }));
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 410)) end(err.message);
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function endNow() {
    try {
      await api('POST', '/api/cafe/end', { printed: false }, { headers: authRef.current });
    } catch {
      // Ending locally is what matters; the server session also expires.
    }
    end('You ended the session.');
  }

  function newSession() {
    writeStored(null);
    setStored(null);
    setError(null);
    setScreen({ kind: 'start' });
  }

  if (screen.kind === 'printing') {
    return (
      <>
        <p className="no-print print-status alert alert--info" role="status">
          <Icon name="printer" />
          <span>Printing… The session ends when the print dialog closes.</span>
        </p>
        <PrintSheet print={screen.print} />
      </>
    );
  }

  return (
    <>
    <Masthead cafe sub="Café printing" />
    <main className={`page cafe${screen.kind === 'waiting' || screen.kind === 'active' ? ' page--wide' : ''}`}>
      {screen.kind === 'loading' && (
        <p className="cluster" role="status">
          <span className="spinner" aria-hidden="true" />
          Checking this session…
        </p>
      )}

      {screen.kind === 'start' && (
        <form className="card" onSubmit={start}>
          <p className="kicker">Café PC</p>
          <h1>Print a student&apos;s application</h1>
          <p>
            The student approves this PC on their own phone. You get a masked, print-only view for 15 minutes. You never
            need their password or OTP.
          </p>
          <label className="field">
            <span className="field__label">Café name (shown on the student&apos;s phone)</span>
            <input className="input" value={cafeName} maxLength={40} onChange={(e) => setCafeName(e.target.value)} required />
          </label>
          <div className="card__actions">
            <button className="btn btn--primary" type="submit" disabled={busy || cafeName.trim().length < 2}>
              <Icon name="qr" size="sm" />
              {busy ? 'Getting a code…' : 'Get a pairing code'}
            </button>
          </div>
        </form>
      )}

      {screen.kind === 'waiting' && stored && (
        <section className="card cafe__pair" aria-live="polite">
          <h1>Ask the student to approve this PC</h1>
          <div className="cafe__pair-grid">
            <div className="qr-box">
              <Qr url={`${location.origin}/pair/${stored.code}`} />
              <p className="muted">Scan with the phone camera. No app or camera permission needed.</p>
            </div>
            <div className="cafe__or">
              <p>Or, in the app on their phone: Print at a café, then type</p>
              <p className="cafe__code mono" data-testid="cafe-code" aria-label={`Pairing code ${stored.code.split('').join(' ')}`}>
                {spacedCode(stored.code)}
              </p>
              <p className={left > 0 ? 'approve__timer' : 'alert alert--error'}>
                <Icon name={left > 0 ? 'clock' : 'alertCircle'} size={left > 0 ? 'sm' : 'md'} />
                {left > 0 ? (
                  <span>
                    Code valid for <strong className="mono">{mmss(left)}</strong>
                  </span>
                ) : (
                  <span>This code has expired.</span>
                )}
              </p>
              <p className="muted">
                Café: {stored.cafeName}. The phone will show: {CAFE_SCOPE_TEXT}.
              </p>
              {left === 0 && (
                <div>
                  <button type="button" className="btn btn--primary" onClick={newSession}>
                    Get a new code
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {screen.kind === 'active' && (
        <section className="stack" data-testid="cafe-active">
          <div className="cafe__scope" role="status">
            <Icon name="shield" />
            <div className="cafe__scope-body">
              <strong>{screen.session.cafeName}</strong>{' '}
              <span>
                Print only · <span className="cafe__timer"><span className="mono">{mmss(left)}</span> left</span>
              </span>{' '}
              <span className="muted">
                Ends {screen.session.expiresAt.time} · approved on {screen.session.approvedBy}
              </span>
            </div>
          </div>
          {screen.view ? (
            <CafeOverview view={screen.view} />
          ) : (
            <p role="status">Loading the masked view…</p>
          )}
          <div className="card">
            <h2 className="doc__title">
              <Icon name="printer" />
              <span>Print</span>
            </h2>
            <p>The print data can be fetched once. The session ends when the print dialog closes.</p>
            <div className="approve__actions">
              <button type="button" className="btn" onClick={() => void endNow()}>
                End session
              </button>
              <button type="button" className="btn btn--primary" onClick={() => void print()} disabled={busy || screen.session.printUsed || !screen.view}>
                <Icon name="printer" size="sm" />
                {screen.session.printUsed ? 'Already printed' : busy ? 'Preparing…' : 'Print application'}
              </button>
            </div>
          </div>
        </section>
      )}

      {screen.kind === 'ended' && (
        <section className="card cafe__ended" data-testid="cafe-ended" role="status">
          <h1 className="doc__title">
            <Icon name="checkCircle" size="lg" />
            <span>Session ended</span>
          </h1>
          <p>{screen.message}</p>
          <p className="muted">Nothing from the student&apos;s application is left on this screen.</p>
          <button type="button" className="btn btn--primary" onClick={newSession}>
            Start a new session
          </button>
        </section>
      )}

      {error && (
        <p className="alert alert--error" role="alert">
          <Icon name="alertCircle" />
          <span>{error}</span>
        </p>
      )}
    </main>
    </>
  );
}

function CafeOverview({ view }: { view: CafeProjection }) {
  return (
    <>
      <div className="card">
        <div>
          <p className="kicker">{view.scheme}</p>
          <h1>
            Application <span className="mono nowrap">{view.applicationNo}</span>
          </h1>
        </div>
        <p className={view.status === 'submitted' ? 'chip chip--ok cafe__status' : 'chip cafe__status'}>
          <Icon name={view.status === 'submitted' ? 'checkCircle' : 'clock'} size="sm" />
          {view.status === 'submitted' ? `Submitted, receipt ${view.receiptNo}` : 'Not submitted yet'}
        </p>
        <ol className="cafe__steps" aria-label="What this PC may do">
          {view.steps.map((s) => (
            <li key={s.n}>
              <span>
                {s.n}. {s.title}
              </span>
              <span className="tag tag--locked">Locked</span>
            </li>
          ))}
          <li className="cafe__steps-print">
            <span>Print</span>
            <span className="tag tag--allowed">Allowed</span>
          </li>
        </ol>
      </div>
      <div className="card">
        <h2 className="doc__title">
          <Icon name="shield" />
          <span>What this PC received</span>
        </h2>
        <p className="muted">Masked by the server before it was sent: the full numbers never reached this PC.</p>
        <dl className="facts-list" data-testid="cafe-fields">
          {view.fields.map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd className={/XXXX/.test(f.value) ? 'mono' : undefined}>{f.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  );
}
