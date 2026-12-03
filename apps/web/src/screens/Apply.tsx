import { useEffect, useMemo } from 'react';
import { FIELDS, STEPS, validateSnapshot, type StepNo } from '../../../../shared/form.ts';
import { DemoPanel } from '../demo/DemoPanel.tsx';
import { timeLeft } from '../lib/time.ts';
import { snapshotOf, valueOf, type Controller } from '../state/controller.ts';
import { ReceiptCard, SubmitPanel } from '../submit/SubmitPanel.tsx';
import { DocumentsStep } from './DocumentsStep.tsx';
import { FieldInput } from './FieldInput.tsx';
import { ReviewStep } from './ReviewStep.tsx';

function SaveStatus({ c }: { c: Controller }) {
  const { save, pending, online, app } = c.state;
  if (app?.status === 'submitted') return <span className="status-pill">Locked</span>;
  const unsaved = Object.keys(pending).length;
  if (!online) return <span className="status-pill status-pill--warn">Offline · {unsaved} change(s) kept on this device</span>;
  if (save.state === 'saving') return <span className="status-pill">Saving…</span>;
  if (save.state === 'offline' || save.state === 'error') {
    return <span className="status-pill status-pill--warn">{save.message ?? 'Not saved yet'}</span>;
  }
  if (unsaved > 0) return <span className="status-pill">Unsaved changes…</span>;
  return <span className="status-pill">{save.at ? `Saved to server at ${save.at}` : 'All changes saved'}</span>;
}

export function Apply({ c, step }: { c: Controller; step: StepNo }) {
  const { state, actions } = c;
  const app = state.app!;
  const me = state.me!;
  const locked = app.status === 'submitted';
  const problems = useMemo(() => validateSnapshot(snapshotOf(state)), [state]);
  const stepInfo = STEPS.find((s) => s.n === step)!;
  const val = (f: string) => valueOf(state, f);

  useEffect(() => {
    document.title = `${stepInfo.title} · Final Submit`;
  }, [stepInfo.title]);

  const receipt = state.submit.phase === 'reached' ? state.submit.receipt : app.receipt;

  return (
    <div className="apply">
      <header className="topbar">
        <div className="topbar__row">
          <strong>Final Submit</strong>
          <span className="muted">
            Application <span className="mono">{app.applicationNo}</span> · this device: {me.device.label}
          </span>
          <button type="button" className="btn btn--small" onClick={() => void actions.logout()}>
            Log out
          </button>
        </div>
        <div className="topbar__row">
          <span className={app.deadline.passed ? 'error' : undefined}>
            Deadline {app.deadline.time} ({timeLeft(app.deadline.iso)})
          </span>
          <SaveStatus c={c} />
          <span className="muted" title="Live updates from your other devices">
            {state.live === 'live' ? 'Live' : state.live === 'polling' ? 'Live updates: polling' : ''}
          </span>
        </div>
      </header>

      <main className="page page--wide">
        {locked && receipt && step !== 6 && <ReceiptCard receipt={receipt} already myDevice={me.device.label} />}

        <nav aria-label="Steps" className="steps">
          <ol>
            {STEPS.map((s) => {
              const open = problems.filter((p) => p.step === s.n).length;
              return (
                <li key={s.n}>
                  <button
                    type="button"
                    className={`steps__item${s.n === step ? ' steps__item--current' : ''}`}
                    aria-current={s.n === step ? 'step' : undefined}
                    onClick={() => actions.goToStep(s.n)}
                  >
                    <span className="steps__n">{s.n}</span> {s.title}
                    {s.n < 6 && <span className={open ? 'steps__todo' : 'steps__done'}>{open ? `${open} to do` : 'done'}</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <section className="card">
          <h1 className="step-title">
            Step {step} of 6: {stepInfo.title}
          </h1>

          {step <= 4 && (
            <div className="form-grid">
              {FIELDS.filter((f) => f.step === step).map((f) => (
                <FieldInput key={f.id} def={f} value={val(f.id)} locked={locked} onChange={(v) => actions.editField(f.id, v)} />
              ))}
            </div>
          )}

          {step === 5 && <DocumentsStep app={app} locked={locked} upload={actions.uploadDoc} />}

          {step === 6 && (
            <>
              {!locked && <ReviewStep app={app} valueOf={val} problems={problems} onGoToStep={actions.goToStep} />}
              <SubmitPanel
                view={locked && receipt && state.submit.phase !== 'reached' ? { phase: 'reached', receipt, already: true } : state.submit}
                canSubmit={problems.length === 0 && !locked && !app.deadline.passed}
                blockers={problems.length}
                myDevice={me.device.label}
                onSubmit={() => void actions.finalSubmit()}
                onCheckNow={actions.checkNow}
                onGoToStep={actions.goToStep}
              />
            </>
          )}

          <div className="step-nav">
            {step > 1 && (
              <button type="button" className="btn" onClick={() => actions.goToStep((step - 1) as StepNo)}>
                Back
              </button>
            )}
            {step < 6 && (
              <button type="button" className="btn btn--primary" onClick={() => actions.goToStep((step + 1) as StepNo)}>
                Next: {STEPS[step]!.title}
              </button>
            )}
          </div>
        </section>

        {me.demoMode && <DemoPanel tick={state.serverTick} onReset={actions.handleReset} />}

        <p className="footnote">
          Open this application on another device: go to <span className="mono">{location.origin}/login</span> and enter{' '}
          <span className="mono">{app.applicationNo}</span>. All data here is fictional.
        </p>
      </main>
    </div>
  );
}
