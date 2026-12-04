import { useState } from 'react';
import { displayValue, validateField, type FieldDef } from '../../../../shared/form.ts';

export function FieldInput({ def, value, locked, pending = false, remote, onChange }: {
  def: FieldDef;
  value: string;
  locked: boolean;
  /** Saved on this device, not yet acknowledged by the server. */
  pending?: boolean;
  /** Another device changed this field while this one was open. */
  remote?: { by: string; at: string };
  onChange: (v: string) => void;
}) {
  const [touched, setTouched] = useState(false);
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
    <div className="field">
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
      {pending && !locked && <span className="field__pending">Saved on this device · not sent yet</span>}
      {remote && !pending && (
        <span className="field__remote" data-testid="remote-note">
          Changed on {remote.by} at {remote.at}
        </span>
      )}
      {error && (
        <span className="field__error" id={errId} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
