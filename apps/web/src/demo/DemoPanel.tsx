import { useCallback, useEffect, useRef, useState } from 'react';
import type { DemoState, ServerRecord } from '../../../../shared/api.ts';
import { api, simulation } from '../lib/api.ts';
import { APP_BUDGET_BYTES, OUTBOX_CAP, localStore } from '../lib/idb.ts';
import { kb } from '../photo/fit.ts';
import type { Controller } from '../state/controller.ts';
import { useSwState } from '../sw/register.ts';
import { Icon } from '../ui/Icon.tsx';

const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;

interface DeviceInfo {
  usage: { total: number; docs: number; photo: number; outbox: number };
  intents: number;
  estimate: { usage?: number; quota?: number } | null;
}

/** Debug: what this device holds for this application, and the browser's storage. */
function DevicePanel({ c, open }: { c: Controller; open: boolean }) {
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const sw = useSwState();
  const app = c.state.app!;
  const { local, pending } = c.state;
  useEffect(() => {
    if (!open) return;
    let live = true;
    void (async () => {
      const store = await localStore();
      const [usage, intents, estimate] = await Promise.all([
        store.usageFor(app.applicationNo),
        store.intentsFor(app.applicationNo),
        navigator.storage?.estimate?.().catch(() => null) ?? Promise.resolve(null),
      ]);
      if (live) setInfo({ usage, intents: intents.length, estimate });
    })();
    return () => {
      live = false;
    };
  }, [open, app.applicationNo, local.savedAt]);
  return (
    <section className="stack" data-testid="device-panel">
      <h3>This device (debug)</h3>
      <dl className="facts-list">
        <div>
          <dt>Saved on this device</dt>
          <dd>{local.savedAt ?? 'not yet'}{local.durable ? ' (IndexedDB)' : ' (memory only: storage unavailable)'}</dd>
        </div>
        <div>
          <dt>Outbox (edits not yet on the server)</dt>
          <dd data-testid="outbox-size">
            {c.state.outbox} of {OUTBOX_CAP} max ({Object.keys(pending).length} {Object.keys(pending).length === 1 ? 'field' : 'fields'})
          </dd>
        </div>
        {info && (
          <>
            <div>
              <dt>This application on this device</dt>
              <dd data-testid="app-usage">
                {kb(info.usage.total)} of {mb(APP_BUDGET_BYTES)} budget (photo {kb(info.usage.photo)}, documents {kb(info.usage.docs)}, form and attempts{' '}
                {kb(info.usage.outbox)})
              </dd>
            </div>
            <div>
              <dt>Final Submit attempts stored</dt>
              <dd>{info.intents}</dd>
            </div>
            <div>
              <dt>storage.estimate()</dt>
              <dd data-testid="storage-estimate">
                {info.estimate?.usage !== undefined ? `${mb(info.estimate.usage)} used of ${mb(info.estimate.quota ?? 0)}` : 'not available'}
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>storage.persist()</dt>
          <dd>{local.persisted === null ? 'not asked' : local.persisted ? 'granted: the browser will not evict this data' : 'not granted (best effort)'}</dd>
        </div>
        <div>
          <dt>App shell cache</dt>
          <dd className="mono">{sw.cache ?? 'no service worker yet'}</dd>
        </div>
      </dl>
    </section>
  );
}

/** Demo mode only: per-sandbox network simulations and the server's own record. */
export function DemoPanel({ c, tick, onReset }: { c: Controller; tick: number; onReset: () => Promise<void> }) {
  const [rec, setRec] = useState<ServerRecord | null>(null);
  // Switch state is optimistic: it flips on click and reverts if the server refuses.
  const [demo, setDemo] = useState<DemoState>({ dropNextReply: false, loseNextRequest: false });
  // A record fetched before the latest toggle must not overwrite that toggle.
  const toggles = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [stall, setStall] = useState(() => simulation.stallUploads);

  const load = useCallback(() => {
    const seen = toggles.current;
    api<ServerRecord>('GET', '/api/application/server-record').then(
      (r) => {
        setRec(r);
        if (seen === toggles.current) setDemo(r.demo);
        setError(null);
      },
      (err: Error) => setError(err.message),
    );
  }, []);

  // Refresh when opened and whenever the app's state changes; again a moment
  // later, because a simulated drop finishes after the visible outcome.
  useEffect(() => {
    if (!open) return;
    const now = setTimeout(load, 0);
    const later = setTimeout(load, 1800);
    return () => {
      clearTimeout(now);
      clearTimeout(later);
    };
  }, [open, tick, load]);

  async function setDrop(patch: Partial<DemoState>) {
    const before = demo;
    toggles.current += 1;
    setDemo({ ...demo, ...patch });
    try {
      setDemo(await api<DemoState>('PUT', '/api/demo/drops', patch));
    } catch (err) {
      setDemo(before);
      setError((err as Error).message);
    }
  }

  async function reset() {
    if (!confirm('Reset this sandbox to Rohit’s seed data? The submission and its receipt will be deleted.')) return;
    try {
      await api('POST', '/api/demo/reset', {});
      await onReset();
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <details className="demo" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} data-testid="demo-panel">
      <summary className="demo__summary">
        <Icon name="flask" />
        Demo controls <span className="tag">Simulation</span>
      </summary>
      <div className="demo__body">
        <p className="muted">
          For judges and the demo video. These switches fake a bad network on purpose; a real student never sees this panel.
        </p>
        <fieldset>
          <legend>Simulate a bad network (this sandbox only)</legend>
          <label className="check sim">
            <input
              type="checkbox"
              checked={demo.dropNextReply}
              onChange={(e) => void setDrop({ dropNextReply: e.target.checked })}
              data-testid="drop-reply"
            />
            <span className="sim__text">
              <span className="sim__title">
                Drop the reply on my next Final Submit <span className="tag">Simulation</span>
              </span>
              <span className="field__hint">The server saves the submission, then the connection is cut before the reply.</span>
            </span>
          </label>
          <label className="check sim">
            <input
              type="checkbox"
              checked={demo.loseNextRequest}
              onChange={(e) => void setDrop({ loseNextRequest: e.target.checked })}
              data-testid="lose-request"
            />
            <span className="sim__text">
              <span className="sim__title">
                Lose my next request before it arrives <span className="tag">Simulation</span>
              </span>
              <span className="field__hint">The request is dropped before the app processes it.</span>
            </span>
          </label>
          <label className="check sim">
            <input
              type="checkbox"
              checked={stall}
              onChange={(e) => {
                simulation.stallUploads = e.target.checked;
                setStall(e.target.checked);
                if (!e.target.checked) {
                  void c.actions.flush();
                  c.actions.photoChanged();
                }
              }}
              data-testid="stall-uploads"
            />
            <span className="sim__text">
              <span className="sim__title">
                Stall uploads from this device only <span className="tag">Simulation</span>
              </span>
              <span className="field__hint">
                Edits and photo uploads time out; the small heartbeat still gets through, so your other devices see how many
                changes are waiting here.
              </span>
            </span>
          </label>
        </fieldset>
        <div className="demo__reset">
          <button type="button" className="btn btn--small btn--danger" onClick={() => void reset()}>
            <Icon name="reset" size="sm" />
            Reset this sandbox to the seed
          </button>
          <span className="muted">Deletes the submission and its receipt; Rohit&apos;s seed data comes back.</span>
        </div>

        <DevicePanel c={c} open={open} />

        <h3>Server record</h3>
        {error && <p className="error">{error}</p>}
        {rec && (
          <>
            <p data-testid="server-submission">
              Submissions for this application:{' '}
              <strong>{rec.submission ? `1 · ${rec.submission.receiptNo} at ${rec.submission.submittedAt.time}` : '0'}</strong>
            </p>
            {rec.attempts.length > 0 && (
              <div className="table-wrap">
              <table className="table">
                <caption>Final Submit attempts that reached the server</caption>
                <thead>
                  <tr>
                    <th>Received</th>
                    <th>Attempt</th>
                    <th>From</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {rec.attempts.map((a) => (
                    <tr key={a.intentShort + a.receivedAt.iso}>
                      <td className="mono">{a.receivedAt.time}</td>
                      <td className="mono">{a.intentShort}</td>
                      <td>{a.deviceLabel}</td>
                      <td>{a.outcome}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
            <ol className="log" aria-label="Server log, newest first">
              {rec.audit.map((e, i) => (
                <li key={i}>
                  <span className="mono">{e.at.time}</span> · <span className="log__actor">{e.actor}</span> · {e.action}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </details>
  );
}
