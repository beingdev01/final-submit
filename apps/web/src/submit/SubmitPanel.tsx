import type { Receipt } from '../../../../shared/api.ts';
import { STEPS, type StepNo } from '../../../../shared/form.ts';
import { Icon } from '../ui/Icon.tsx';
import type { SubmitView } from './flow.ts';

export function ReceiptCard({ receipt, already, myDevice }: { receipt: Receipt; already: boolean; myDevice: string }) {
  const elsewhere = already && receipt.deviceLabel !== myDevice;
  return (
    <section className="outcome outcome--ok" role="status" aria-live="polite" data-testid="receipt">
      <div className="outcome__head">
        <Icon name="checkCircle" size="lg" />
        <p className="outcome__kicker">Reached the server</p>
      </div>
      <h2 className="outcome__title">
        {elsewhere ? 'Already submitted' : 'Your submission reached the server'} at {receipt.submittedAt.time}.
      </h2>
      <p className="outcome__receipt">
        Receipt <strong className="mono">{receipt.receiptNo}</strong>
      </p>
      <p className="outcome__strong">
        <Icon name="lock" size="sm" />
        Don&apos;t submit again.
      </p>
      <p className="outcome__meta">
        Submitted from {receipt.deviceLabel} on {receipt.submittedAt.full}. The form is now locked.
      </p>
      <div className="outcome__actions">
        <button type="button" className="btn" onClick={() => window.print()}>
          <Icon name="printer" size="sm" />
          Print receipt
        </button>
        <span className="outcome__meta">A4 acknowledgement, with Aadhaar and bank account masked.</span>
      </div>
    </section>
  );
}

function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function SubmitPanel({ view, canSubmit, blockers, myDevice, onSubmit, onCheckNow, onGoToStep }: {
  view: SubmitView;
  canSubmit: boolean;
  blockers: number;
  myDevice: string;
  onSubmit: () => void;
  onCheckNow: () => void;
  onGoToStep: (s: StepNo) => void;
}) {
  switch (view.phase) {
    case 'reached':
      return <ReceiptCard receipt={view.receipt} already={view.already} myDevice={myDevice} />;

    case 'sending':
      return (
        <section className="outcome outcome--wait" role="status" aria-live="polite" data-testid="submitting">
          <p className="outcome__title">
            <Spinner /> Submitting…
          </p>
          <p className="outcome__meta">Keep this page open.</p>
        </section>
      );

    case 'checking':
      return (
        <section className="outcome outcome--wait" role="status" aria-live="polite" data-testid="checking">
          <p className="outcome__title">
            <Spinner /> {view.offline ? 'Waiting for the network…' : 'Checking what the server received…'}
          </p>
          <p>
            {view.note === 'Checking what the server received…'
              ? "The reply didn't come back, so we're asking the server what it got. Don't submit again."
              : view.note}
          </p>
          <button type="button" className="btn btn--small" onClick={onCheckNow}>
            <Icon name="sync" size="sm" />
            Check now
          </button>
        </section>
      );

    case 'never_arrived':
      return (
        <section className="outcome outcome--warn" role="status" aria-live="polite" data-testid="never-arrived">
          <div className="outcome__head">
            <Icon name="cloudOff" size="lg" />
            <p className="outcome__kicker">Never arrived</p>
          </div>
          <h2 className="outcome__title">Your submission never reached the server.</h2>
          <p>Your form is intact. Submit now; it can&apos;t create a duplicate.</p>
          <button type="button" className="btn btn--primary" onClick={onSubmit}>
            <Icon name="send" size="sm" />
            Submit now
          </button>
        </section>
      );

    case 'rejected': {
      const step = view.step ? STEPS.find((s) => s.n === view.step) : null;
      return (
        <section className="outcome outcome--bad" role="alert" data-testid="rejected">
          <div className="outcome__head">
            <Icon name="xCircle" size="lg" />
            <p className="outcome__kicker">Arrived but rejected</p>
          </div>
          <h2 className="outcome__title">The server received your submission but did not accept it.</h2>
          <p>{view.reason}</p>
          {step && (
            <button type="button" className="btn btn--primary btn--wrap" onClick={() => onGoToStep(step.n)}>
              Fix it on step {step.n}: {step.title}
              <Icon name="arrowRight" size="sm" />
            </button>
          )}
        </section>
      );
    }

    case 'idle':
      return (
        <section className="submit-box" aria-label="Final Submit">
          {view.error && (
            <p className="alert alert--error" role="alert">
              <Icon name="alertCircle" />
              <span>{view.error}</span>
            </p>
          )}
          <button
            type="button"
            className="btn btn--primary btn--big"
            onClick={onSubmit}
            disabled={!canSubmit}
            data-testid="final-submit"
          >
            <Icon name="send" />
            Final Submit
          </button>
          <p className="submit-box__note">
            <Icon name={canSubmit ? 'shield' : 'alertCircle'} size="sm" />
            <span>
              {canSubmit
                ? 'If the network drops after you tap, this page will find out what the server received. You will never be asked to guess.'
                : `Fix ${blockers} ${blockers === 1 ? 'thing' : 'things'} above before you can submit.`}
            </span>
          </p>
        </section>
      );
  }
}
