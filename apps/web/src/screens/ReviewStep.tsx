import type { ApplicationDto } from '../../../../shared/api.ts';
import { DOCS, FIELDS, STEPS, displayValue, type Problem, type StepNo } from '../../../../shared/form.ts';
import { Icon } from '../ui/Icon.tsx';

const MASKED_KINDS = new Set(['aadhaar', 'account', 'mobile']);

function Missing() {
  return (
    <span className="missing">
      <Icon name="alertCircle" size="sm" />
      Missing
    </span>
  );
}

/** Steps 1-5 as summary tables (masked values). Also what the print copy shows. */
export function SummaryTables({ app, valueOf, onEdit }: {
  app: ApplicationDto;
  valueOf: (field: string) => string;
  /** Edit buttons per section; omitted on paper. */
  onEdit?: (s: StepNo) => void;
}) {
  return (
    <>
      {STEPS.filter((s) => s.n < 6).map((s) => (
        <section key={s.n} className="summary-block" aria-labelledby={onEdit ? `summary-${s.n}` : undefined}>
          <div className="summary-block__head">
            <h2 id={onEdit ? `summary-${s.n}` : undefined}>
              {s.n}. {s.title}
            </h2>
            {onEdit && app.status === 'draft' && (
              <button type="button" className="btn btn--small btn--quiet" onClick={() => onEdit(s.n)}>
                Edit<span className="visually-hidden"> {s.title}</span>
              </button>
            )}
          </div>
          <table className="summary">
            <tbody>
              {s.n === 5
                ? DOCS.map((d) => (
                    <tr key={d.kind}>
                      <th scope="row">{d.label}</th>
                      <td>
                        {app.documents[d.kind] ? (
                          <span className="attached">
                            <Icon name="check" size="sm" />
                            Attached
                          </span>
                        ) : (
                          <Missing />
                        )}
                      </td>
                    </tr>
                  ))
                : FIELDS.filter((f) => f.step === s.n).map((f) => (
                    <tr key={f.id}>
                      <th scope="row">{f.label}</th>
                      <td className={MASKED_KINDS.has(f.kind) ? 'mono' : undefined}>{displayValue(f, valueOf(f.id)) || <Missing />}</td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}

export function ReviewStep({ app, valueOf, problems, onGoToStep }: {
  app: ApplicationDto;
  valueOf: (field: string) => string;
  problems: Problem[];
  onGoToStep: (s: StepNo) => void;
}) {
  return (
    <div className="review">
      {problems.length > 0 && (
        <section className="alert alert--error problems" role="alert" aria-labelledby="problems-title">
          <Icon name="alertCircle" />
          <div className="alert__body">
            <h2 id="problems-title">
              {problems.length} {problems.length === 1 ? 'thing needs' : 'things need'} fixing
            </h2>
            <ul>
              {problems.map((p) => (
                <li key={p.field}>
                  <button type="button" className="link" onClick={() => onGoToStep(p.step)}>
                    Step {p.step}, {p.label}
                  </button>
                  <span className="problems__msg">
                    <span className="visually-hidden">: </span>
                    {p.message}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      <SummaryTables app={app} valueOf={valueOf} onEdit={onGoToStep} />
    </div>
  );
}
