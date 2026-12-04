import { memo, useDeferredValue, useEffect, useMemo } from 'react';
import type { ApplicationDto, Receipt } from '../../../../shared/api.ts';
import { STEPS, maskAadhaar, maskAccount, validateSnapshot, type Problem, type StepNo } from '../../../../shared/form.ts';
import { DemoPanel } from '../demo/DemoPanel.tsx';
import { navigate } from '../lib/router.ts';
import { timeLeft } from '../lib/time.ts';
import { snapshotOf, valueOf, type Controller } from '../state/controller.ts';
import { ReceiptCard, SubmitPanel } from '../submit/SubmitPanel.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Masthead } from '../ui/Masthead.tsx';
import { DocumentsStep } from './DocumentsStep.tsx';
import { FieldInput } from './FieldInput.tsx';
import { ReviewStep, SummaryTables } from './ReviewStep.tsx';
import { WIDE_FIELDS, sectionsFor } from './sections.ts';
import { ConflictPrompts, DeviceBanners, DevicesLine, Notice, ResumeCard } from './SyncBits.tsx';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Caret position in a text input or textarea (null for selects, dates…). */
function caretOf(t: EventTarget): number | null {
  if (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type === 'text')) return t.selectionStart;
  return null;
}

/** The save state as chips. A second state ("1 needs your choice") gets its own
 * chip, so no chip ever wraps; the element's text still reads as one sentence. */
function SaveStatus({ c }: { c: Controller }) {
  const { save, pending, online, app } = c.state;
  if (app?.status === 'submitted') {
    return (
      <span className="chip chip--locked">
        <Icon name="lock" size="sm" />
        Locked
      </span>
    );
  }
  const unsaved = Object.keys(pending).length;
  if (!online) {
    return (
      <span className="chip chip--warn" data-testid="pending-count">
        <Icon name="offline" size="sm" />
        Offline · {plural(unsaved, 'change', 'changes')} pending
      </span>
    );
  }
  if (save.state === 'saving') {
    return (
      <span className="chip chip--busy">
        <Icon name="sync" size="sm" />
        Saving…
      </span>
    );
  }
  if (save.state === 'offline' || save.state === 'error') {
    return (
      <span className="status-note">
        <Icon name="alert" size="sm" />
        <span>{save.message ?? 'Not saved yet'}</span>
      </span>
    );
  }
  if (unsaved > 0) {
    return (
      <span className="chip chip--busy">
        <Icon name="clock" size="sm" />
        {plural(unsaved, 'change', 'changes')} pending…
      </span>
    );
  }
  const held = save.held ? (
    <span className="chip chip--warn">
      <Icon name="alert" size="sm" />
      <span className="visually-hidden"> · </span>
      {save.held} {save.held === 1 ? 'needs' : 'need'} your choice
    </span>
  ) : null;
  if (save.synced && save.at) {
    return (
      <span className="chips" data-testid="synced">
        <span className="chip chip--ok">
          <Icon name="check" size="sm" />
          Synced {plural(save.synced, 'change', 'changes')} at {save.at}
        </span>
        {held}
      </span>
    );
  }
  return (
    <span className="chips">
      <span className="chip chip--ok">
        <Icon name="check" size="sm" />
        {save.at ? `Saved to server at ${save.at}` : 'All changes saved'}
      </span>
      {held}
    </span>
  );
}

function DeviceStamp({ c }: { c: Controller }) {
  const { local } = c.state;
  if (!local.durable) return <span className="stamp">Not saved on this device (storage unavailable)</span>;
  if (local.error) return <span className="error">{local.error}</span>;
  return local.savedAt ? (
    <span className="stamp" data-testid="device-saved">
      <Icon name="devices" size="sm" />
      Saved on this device at {local.savedAt}
    </span>
  ) : null;
}

function Rail({ step, problems, locked, onGoToStep }: {
  step: StepNo;
  problems: Problem[];
  locked: boolean;
  onGoToStep: (s: StepNo) => void;
}) {
  return (
    <nav aria-label="Steps" className="rail">
      <p className="rail__title" aria-hidden="true">
        Application steps
      </p>
      <ol className="rail__list">
        {STEPS.map((s) => {
          const open = problems.filter((p) => p.step === s.n).length;
          // Status (badge, colour, the line to the next step) is the step's own;
          // being the current step only changes the dot's fill.
          const status = s.n < 6 ? (open ? 'todo' : 'done') : locked ? 'done' : null;
          const cls = `rail__item${status ? ` rail__item--${status}` : ''}${s.n === step ? ' rail__item--current' : ''}`;
          return (
            <li key={s.n} className={cls}>
              <button
                type="button"
                className="rail__btn"
                aria-current={s.n === step ? 'step' : undefined}
                onClick={() => onGoToStep(s.n)}
              >
                <span className="rail__dot">
                  {s.n}
                  {status && (
                    <span className="rail__badge">
                      <Icon name={status === 'done' ? 'check' : 'exclaim'} size="sm" />
                    </span>
                  )}
                </span>{' '}
                <span className="rail__text">
                  <span className="rail__name">{s.title}</span>
                  {s.n < 6 && (
                    <>
                      {' '}
                      <span className="rail__state">{open ? `${open} to do` : 'done'}</span>
                    </>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** What goes on paper (Ctrl+P on any step): a header and footer on every page
 * with the receipt and masked numbers, the acknowledgement, and the masked
 * summary. Hidden on screen, rendered after the screen's own content (so text
 * lookups find the visible receipt first), memoised, and fed a deferred
 * snapshot so typing never waits for it. */
const PrintCopy = memo(function PrintCopy({ app, receipt, fields }: {
  app: ApplicationDto;
  receipt: Receipt | null;
  fields: Record<string, string>;
}) {
  const valueOf = (f: string) => fields[f] ?? '';
  const aadhaar = maskAadhaar(valueOf('aadhaar')) || 'not given';
  const account = maskAccount(valueOf('accountNo')) || 'not given';
  return (
    <div className="print-only print-copy">
      <div className="print-head">
        <span className="print-head__title">Final Submit · {receipt ? 'Acknowledgement' : 'Draft copy, not submitted'}</span>
        <span>Application {app.applicationNo}</span>
        {receipt && (
          <span>
            Receipt {receipt.receiptNo} · {receipt.submittedAt.full}
          </span>
        )}
      </div>
      <div className="print-copy__body">
        {receipt && (
          <section className="outcome outcome--ok" aria-label="Acknowledgement">
            <p className="outcome__kicker outcome__head">Reached the server</p>
            <p className="outcome__title">Submission received at {receipt.submittedAt.full}</p>
            <p className="outcome__receipt">
              Receipt number <strong className="mono">{receipt.receiptNo}</strong>
            </p>
            <p className="outcome__meta">
              Submitted from {receipt.deviceLabel}. Recorded exactly once; keep this slip and do not submit again.
            </p>
          </section>
        )}
        <div className="print-summary">
          <SummaryTables app={app} valueOf={valueOf} />
        </div>
      </div>
      <div className="print-foot">
        <span>
          Aadhaar {aadhaar} · Bank account {account} (masked: last 4 digits only)
        </span>
        <span>{receipt ? `Receipt ${receipt.receiptNo} · ${receipt.submittedAt.full}` : 'Not submitted'}</span>
        <span>Demo data, not a real application.</span>
      </div>
    </div>
  );
});

export function Apply({ c, step }: { c: Controller; step: StepNo }) {
  const { state, actions } = c;
  const app = state.app!;
  const me = state.me!;
  const locked = app.status === 'submitted';
  const snapshot = useMemo(() => snapshotOf(state), [state]);
  const problems = useMemo(() => validateSnapshot(snapshot), [snapshot]);
  const printFields = useDeferredValue(snapshot.fields);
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
  const pendingCount = Object.keys(state.pending).length;

  return (
    <div className="apply">
      <Masthead>
        <button type="button" className="btn btn--small btn--on-brand" onClick={() => navigate('/pair')}>
          <Icon name="printer" size="sm" />
          Print at a café
        </button>
        <button type="button" className="btn btn--small btn--on-brand" onClick={() => void actions.logout()}>
          <Icon name="logout" size="sm" />
          <span className="label-collapse">Log out</span>
        </button>
      </Masthead>

      <div className="appbar">
        <div className="appbar__inner">
          <dl className="appbar__facts">
            <div>
              <dt>Application</dt>
              <dd className="mono">{app.applicationNo}</dd>
            </div>
            <div>
              <dt>This device</dt>
              <dd>{me.device.label}</dd>
            </div>
            <div className={app.deadline.passed ? 'appbar__late' : undefined}>
              <dt>
                <Icon name="clock" size="sm" className="appbar__icon" />
                Deadline
              </dt>
              <dd>
                {app.deadline.time} ({timeLeft(app.deadline.iso)})
              </dd>
            </div>
          </dl>
          <div className="statusbar">
            <SaveStatus c={c} />
            <DeviceStamp c={c} />
            {state.live !== 'off' && (
              <span className={`live${state.live === 'polling' ? ' live--polling' : ''}`} title="Live updates from your other devices">
                {state.live === 'live' ? 'Live' : 'Live updates: polling'}
              </span>
            )}
            <DevicesLine c={c} />
          </div>
        </div>
      </div>

      {!state.online && (
        <p className="banner banner--offline" role="status" data-testid="offline-banner">
          <Icon name="offline" size="sm" />
          <span>
            You are offline. Every change is saved on this device and will be sent when you reconnect.
            {pendingCount > 0 && ` ${pendingCount} pending.`}
          </span>
        </p>
      )}
      {state.online && state.offlineBoot && (
        <p className="banner banner--offline" role="status" data-testid="unreachable-banner">
          <Icon name="cloudOff" size="sm" />
          <span>
            Can&apos;t reach the server right now. You are seeing this device&apos;s copy; changes are kept here and sent when it
            answers.
          </span>
        </p>
      )}

      <main className="shell">
        <Rail step={step} problems={problems} locked={locked} onGoToStep={actions.goToStep} />

        <div className="shell__main">
          <div className="shell__alerts">
            {locked && receipt && step !== 6 && <ReceiptCard receipt={receipt} already myDevice={me.device.label} />}
            <Notice c={c} />
            <ResumeCard c={c} />
            <ConflictPrompts c={c} step={step} />
            <DeviceBanners c={c} />
          </div>

          <section
            className="sheet"
            aria-labelledby="step-title"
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
            <header className="sheet__head">
              <h1 className="step-title" id="step-title">
                <span className="step-title__kicker">
                  Step {step} of 6<span className="visually-hidden">:</span>
                </span>{' '}
                <span>{stepInfo.title}</span>
              </h1>
              {step <= 5 && !locked && (
                <p className="sheet__legend">
                  <span className="req" aria-hidden="true">
                    *
                  </span>{' '}
                  Required
                </p>
              )}
            </header>

            <div className="sheet__body">
              {step <= 4 &&
                sectionsFor(step).map((sec, i) => (
                  <fieldset key={sec.title} className="form-section">
                    <legend className="form-section__title">
                      <span className="form-section__no">
                        {step}.{i + 1}
                      </span>{' '}
                      {sec.title}
                    </legend>
                    <div className="form-grid">
                      {sec.fields.map((f) => (
                        <FieldInput
                          key={f.id}
                          def={f}
                          value={val(f.id)}
                          locked={locked}
                          wide={WIDE_FIELDS.has(f.id)}
                          pending={f.id in state.pending}
                          remote={state.remote[f.id]}
                          onChange={(v) => actions.editField(f.id, v)}
                        />
                      ))}
                    </div>
                  </fieldset>
                ))}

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
            </div>

            <div className="step-nav sheet__foot">
              {step > 1 && (
                <button type="button" className="btn" onClick={() => actions.goToStep((step - 1) as StepNo)}>
                  <Icon name="arrowLeft" size="sm" />
                  Back
                </button>
              )}
              {step < 6 && (
                <button type="button" className="btn btn--primary" onClick={() => actions.goToStep((step + 1) as StepNo)}>
                  Next: {STEPS[step]!.title}
                  <Icon name="arrowRight" size="sm" />
                </button>
              )}
            </div>
          </section>

          {me.demoMode && <DemoPanel c={c} tick={state.serverTick} onReset={actions.handleReset} />}

          <p className="footnote">
            Open this application on another device: go to <span className="mono">{location.origin}/login</span> and enter{' '}
            <span className="mono nowrap">{app.applicationNo}</span>. All data here is fictional.
          </p>
        </div>
      </main>

      <PrintCopy app={app} receipt={locked ? receipt ?? null : null} fields={printFields} />
    </div>
  );
}
