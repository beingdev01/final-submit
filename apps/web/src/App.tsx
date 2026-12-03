import { useEffect, useState } from 'react';
import type { HealthResponse } from '../../../shared/types.ts';

type Status =
  | { kind: 'checking' }
  | { kind: 'ok'; health: HealthResponse }
  | { kind: 'failed'; reason: string };

// Never a spinner forever: after this long we say so.
const HEALTH_TIMEOUT_MS = 5000;

export function App() {
  const [status, setStatus] = useState<Status>({ kind: 'checking' });

  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort('timeout'), HEALTH_TIMEOUT_MS);
    fetch('/healthz', { signal: ctrl.signal, cache: 'no-store' })
      .then(async (res) => {
        const health = (await res.json()) as HealthResponse;
        setStatus({ kind: 'ok', health });
      })
      .catch(() => {
        if (ctrl.signal.reason === 'unmount') return;
        setStatus({
          kind: 'failed',
          reason:
            ctrl.signal.reason === 'timeout'
              ? `The server did not answer within ${HEALTH_TIMEOUT_MS / 1000} s.`
              : 'Could not reach the server.',
        });
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      ctrl.abort('unmount');
    };
  }, []);

  return (
    <main className="page">
      <h1>Final Submit</h1>
      <p className="lede">
        Submit once and know it reached the server, even when the network drops. Let a cyber café
        print your form without ever receiving your Aadhaar or bank number.
      </p>

      <section className="status" aria-live="polite" aria-label="Server status">
        {status.kind === 'checking' && <p>Checking the server…</p>}
        {status.kind === 'failed' && (
          <p>
            <span className="badge badge--error">Unreachable</span> {status.reason}
          </p>
        )}
        {status.kind === 'ok' && (
          <dl>
            <dt>Server</dt>
            <dd>
              <span className={`badge ${status.health.ok ? 'badge--ok' : 'badge--error'}`}>
                {status.health.ok ? 'OK' : 'Degraded'}
              </span>
            </dd>
            <dt>Database</dt>
            <dd>{status.health.db}</dd>
            <dt>Server time</dt>
            <dd>{status.health.serverTime}</dd>
            <dt>Build</dt>
            <dd>{status.health.sha}</dd>
          </dl>
        )}
      </section>

      <p className="footnote">
        M0 skeleton · SNH&apos;26 Web Development, WD-01 StateSync. All data in this demo is
        fictional.
      </p>
    </main>
  );
}
