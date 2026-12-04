import { useState } from 'react';
import { displayValue, validateField, type FieldDef } from '../../../../shared/form.ts';
import { Icon } from '../ui/Icon.tsx';

const PENDING_TEXT = 'Saved on this device · not sent yet';

export function FieldInput({ def, value, locked, wide = false, pending = false, remote, onChange }: {
  def: FieldDef;
  value: string;
  locked: boolean;
  /** Takes the full row on wide screens. */
  wide?: boolean;
  /** Saved on this device, not yet acknowledged by the server. */
  pending?: boolean;
  /** Another device changed this field while this one was open. */
  remote?: { by: string; at: string };
  onChange: (v: string) => void;
}) {
  const [touched, setTouched] = useState(false);
  // Once "not sent yet" has shown under this field, its line keeps its room
  // (empty) after the server acknowledges the edit. Otherwise everything below
  // it, the Next button included, jumps up half a second after the edit, just
  // as the user aims at the button, and the click lands on nothing.
  const [hadPending, setHadPending] = useState(false);
  if (pending && !hadPending) setHadPending(true);
  const error = touched || value !== '' ? validateField(def, value) : null;
  const id = `f-${def.id}`;
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const describedBy = [def.hint ? hintId : '', error ? errId : ''].filter(Boolean).join(' ') || undefined;
  const common = {
    id,
    className: `input${error ? ' input--error' : ''}`,
    disabled: locked,
    'aria-invalid': error ? true : undefined,
    'aria-required': def.required && !def.readOnly ? true : undefined,
    'aria-describedby': describedBy,
    onBlur: () => setTouched(true),
  } as const;

  let control;
  if (def.kind === 'mobile') {
    // Never shown in full: a real person may own any 10-digit number starting 6-9.
    control = <input {...common} value={displayValue(def, value)} readOnly disabled />;
  } else if (def.kind === 'select') {
    control = (
      <select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {def.options?.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    );
  } else if (def.kind === 'textarea') {
    control = <textarea {...common} rows={2} value={value} maxLength={def.maxLength} onChange={(e) => onChange(e.target.value)} />;
  } else {
    const numeric = ['aadhaar', 'pincode', 'money', 'account'].includes(def.kind);
    control = (
      <input
        {...common}
        type={def.kind === 'date' ? 'date' : 'text'}
        inputMode={numeric ? 'numeric' : def.kind === 'percent' ? 'decimal' : undefined}
        autoComplete="off"
        value={value}
        maxLength={def.maxLength ?? 40}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  return (
    <div className={`field${wide ? ' field--wide' : ''}${error ? ' field--error' : ''}`}>
      <label className="field__label" htmlFor={id}>
        {def.label}
        {def.required && !def.readOnly && <span className="req" aria-hidden="true"> *</span>}
      </label>
      {control}
      {def.hint && (
        <span className="field__hint" id={hintId}>
          {def.hint}
          {def.demoValue && !locked && value !== def.demoValue && (
            <>
              {' '}
              <button type="button" className="btn btn--small" onClick={() => onChange(def.demoValue!)}>
                Use it
              </button>
            </>
          )}
        </span>
      )}
      {pending && !locked && (
        <span className="field__pending">
          <Icon name="clock" size="sm" />
          <span>{PENDING_TEXT}</span>
        </span>
      )}
      {remote && !pending && (
        <span className="field__remote" data-testid="remote-note">
          <Icon name="devices" size="sm" />
          <span>
            Changed on {remote.by} at {remote.at}
          </span>
        </span>
      )}
      {hadPending && !pending && !remote && !locked && (
        // Same icon and (CSS-drawn, invisible) words, so exactly the same
        // height, wrapped or not; not page text, so never read or matched.
        <span className="field__pending field__pending--settled" aria-hidden="true">
          <Icon name="clock" size="sm" />
          <span data-text={PENDING_TEXT} />
        </span>
      )}
      {error && (
        <span className="field__error" id={errId} role="alert">
          <Icon name="alertCircle" size="sm" />
          <span>{error}</span>
        </span>
      )}
    </div>
  );
}
