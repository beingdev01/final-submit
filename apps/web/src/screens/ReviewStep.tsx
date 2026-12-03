import type { ApplicationDto } from '../../../../shared/api.ts';
import { DOCS, FIELDS, STEPS, displayValue, type Problem, type StepNo } from '../../../../shared/form.ts';

export function ReviewStep({ app, valueOf, problems, onGoToStep }: {
  app: ApplicationDto;
  valueOf: (field: string) => string;
  problems: Problem[];
  onGoToStep: (s: StepNo) => void;
}) {
  return (
    <div className="review">
      {problems.length > 0 && (
        <section className="problems" role="alert">
          <h3>
            {problems.length} {problems.length === 1 ? 'thing needs' : 'things need'} fixing
          </h3>
          <ul>
            {problems.map((p) => (
              <li key={p.field}>
                <button type="button" className="link" onClick={() => onGoToStep(p.step)}>
                  Step {p.step}, {p.label}
                </button>
                : {p.message}
              </li>
            ))}
          </ul>
        </section>
      )}
      {STEPS.filter((s) => s.n < 6).map((s) => (
        <section key={s.n} className="review__section">
          <div className="review__head">
            <h3>
              {s.n}. {s.title}
            </h3>
            {app.status === 'draft' && (
              <button type="button" className="btn btn--small" onClick={() => onGoToStep(s.n)}>
                Edit
              </button>
            )}
          </div>
          <dl className="review__list">
            {s.n === 5
              ? DOCS.map((d) => (
                  <div key={d.kind}>
                    <dt>{d.label}</dt>
                    <dd>{app.documents[d.kind] ? 'Attached' : <span className="field__error">Missing</span>}</dd>
                  </div>
                ))
              : FIELDS.filter((f) => f.step === s.n).map((f) => (
                  <div key={f.id}>
                    <dt>{f.label}</dt>
                    <dd className={f.kind === 'aadhaar' || f.kind === 'account' || f.kind === 'mobile' ? 'mono' : undefined}>
                      {displayValue(f, valueOf(f.id)) || <span className="field__error">Missing</span>}
                    </dd>
                  </div>
                ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
