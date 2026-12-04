import { useEffect, useMemo } from 'react';
import { FIELDS, STEPS, validateSnapshot, type StepNo } from '../../../../shared/form.ts';
import { DemoPanel } from '../demo/DemoPanel.tsx';
import { navigate } from '../lib/router.ts';
import { timeLeft } from '../lib/time.ts';
import { snapshotOf, valueOf, type Controller } from '../state/controller.ts';
import { ReceiptCard, SubmitPanel } from '../submit/SubmitPanel.tsx';
import { DocumentsStep } from './DocumentsStep.tsx';
import { FieldInput } from './FieldInput.tsx';
import { ReviewStep } from './ReviewStep.tsx';
import { ConflictPrompts, DeviceBanners, DevicesLine, Notice, ResumeCard } from './SyncBits.tsx';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Caret position in a text input or textarea (null for selects, dates…). */
function caretOf(t: EventTarget): number | null {
  if (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type === 'text')) return t.selectionStart;
  return null;
}

function SaveStatus({ c }: { c: Controller }) {
  const { save, pending, online, app } = c.state;
  if (app?.status === 'submitted') return <span className="status-pill">Locked</span>;
  const unsaved = Object.keys(pending).length;
  if (!online) {
    return (
      <span className="status-pill status-pill--warn" data-testid="pending-count">
        Offline · {plural(unsaved, 'change', 'changes')} pending
      </span>
    );
  }
  if (save.state === 'saving') return <span className="status-pill">Saving…</span>;
  if (save.state === 'offline' || save.state === 'error') {
    return <span className="status-pill status-pill--warn">{save.message ?? 'Not saved yet'}</span>;
  }
  if (unsaved > 0) return <span className="status-pill">{plural(unsaved, 'change', 'changes')} pending…</span>;
  const held = save.held ? ` · ${save.held} ${save.held === 1 ? 'needs' : 'need'} your choice` : '';
  if (save.synced && save.at) {
    return (
      <span className="status-pill" data-testid="synced">
        Synced {plural(save.synced, 'change', 'changes')} at {save.at}
        {held}
      </span>
    );
  }
  return <span className="status-pill">{save.at ? `Saved to server at ${save.at}${held}` : 'All changes saved'}</span>;
}

function DeviceStamp({ c }: { c: Controller }) {
  const { local } = c.state;
  if (!local.durable) return <span className="muted">Not saved on this device (storage unavailable)</span>;
  if (local.error) return <span className="error">{local.error}</span>;
  return local.savedAt ? (
    <span className="muted" data-testid="device-saved">
      Saved on this device at {local.savedAt}
    </span>
  ) : null;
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

  // For the offline test: when the form first painted, from navigation start.
  useEffect(() => {
    if (performance.getEntriesByName('fs-form-painted').length === 0) performance.mark('fs-form-painted');
  }, []);

  // After a restore or a resume: put the cursor back in the field the student
  // was in, at the same character, and scroll to that FIELD (screens differ,
  // so never to a saved pixel offset).
  const restoreFocus = state.restoreFocus;
  const screenStep = state.screen.step;
  useEffect(() => {
    if (!restoreFocus) return;
    const el = document.getElementById(`f-${restoreFocus.field}`);
    if (!el) {
      // The URL has not caught up with the restored step yet: wait for it.
      if (screenStep === step) actions.restoreDone();
      return;
    }
    el.focus({ preventScroll: true });
    const caret = restoreFocus.caret;
    if (caret !== null && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text'))) {
      el.setSelectionRange(caret, caret);
    }
    el.scrollIntoView({ block: 'center' });
    actions.restoreDone();
  }, [restoreFocus, actions, step, screenStep]);

  // Keep this device's screen state current: the step and the focused field.
  useEffect(() => {
    if (state.screen.step !== step) actions.syncStep(step);
  }, [step, state.screen.step, actions]);

  const receipt = state.submit.phase === 'reached' ? state.submit.receipt : app.receipt;

  return (
    <div className="apply">
      <header className="topbar">
        <div className="topbar__row">
          <strong>Final Submit</strong>
          <span className="muted">
            Application <span className="mono">{app.applicationNo}</span> · this device: {me.device.label}
          </span>
          <button type="button" className="btn btn--small" onClick={() => navigate('/pair')}>
            Print at a café
          </button>
          <button type="button" className="btn btn--small" onClick={() => void actions.logout()}>
            Log out
          </button>
        </div>
        <div className="topbar__row">
          <span className={app.deadline.passed ? 'error' : undefined}>
            Deadline {app.deadline.time} ({timeLeft(app.deadline.iso)})
          </span>
          <SaveStatus c={c} />
          <DeviceStamp c={c} />
          <span className="muted" title="Live updates from your other devices">
            {state.live === 'live' ? 'Live' : state.live === 'polling' ? 'Live updates: polling' : ''}
          </span>
          <DevicesLine c={c} />
        </div>
      </header>

      {!state.online && (
        <p className="banner banner--offline" role="status" data-testid="offline-banner">
          You are offline. Every change is saved on this device and will be sent when you reconnect.
          {Object.keys(state.pending).length > 0 && ` ${Object.keys(state.pending).length} pending.`}
        </p>
      )}
      {state.online && state.offlineBoot && (
        <p className="banner banner--offline" role="status" data-testid="unreachable-banner">
          Can&apos;t reach the server right now. You are seeing this device&apos;s copy; changes are kept here and sent when it
          answers.
        </p>
      )}
      <main className="page page--wide">
        {locked && receipt && step !== 6 && <ReceiptCard receipt={receipt} already myDevice={me.device.label} />}
        <Notice c={c} />
        <ResumeCard c={c} />
        <ConflictPrompts c={c} step={step} />
        <DeviceBanners c={c} />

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

        <section
          className="card"
          onFocus={(e) => {
            const id = (e.target as HTMLElement).id;
            if (id.startsWith('f-')) actions.setFocus(id.slice(2), caretOf(e.target));
          }}
          onSelect={(e) => {
            // Caret moves too, so a resume puts the cursor at the same character.
            const id = (e.target as HTMLElement).id;
            if (id.startsWith('f-')) actions.setFocus(id.slice(2), caretOf(e.target));
          }}
        >
          <h1 className="step-title">
            Step {step} of 6: {stepInfo.title}
          </h1>

          {step <= 4 && (
            <div className="form-grid">
              {FIELDS.filter((f) => f.step === step).map((f) => (
                <FieldInput
                  key={f.id}
                  def={f}
                  value={val(f.id)}
                  locked={locked}
                  pending={f.id in state.pending}
                  remote={state.remote[f.id]}
                  onChange={(v) => actions.editField(f.id, v)}
                />
              ))}
            </div>
          )}

          {step === 5 && <DocumentsStep c={c} locked={locked} />}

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

        {me.demoMode && <DemoPanel c={c} tick={state.serverTick} onReset={actions.handleReset} />}

        <p className="footnote">
          Open this application on another device: go to <span className="mono">{location.origin}/login</span> and enter{' '}
          <span className="mono">{app.applicationNo}</span>. All data here is fictional.
        </p>
      </main>
    </div>
  );
}
