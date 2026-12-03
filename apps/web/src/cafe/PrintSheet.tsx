import type { CafePrint } from '../../../../shared/api.ts';

/** The printed page: the same masked data the café screen shows, nothing more. */
export function PrintSheet({ print }: { print: CafePrint }) {
  const v = print.view;
  return (
    <article className="print-sheet" data-testid="print-sheet" aria-label="Print preview">
      <header className="print-sheet__head">
        <h1>{v.scheme}</h1>
        <p>
          Application <strong className="mono">{v.applicationNo}</strong> ·{' '}
          {v.status === 'submitted' ? (
            <>
              Submitted at {v.submittedAt?.full}, receipt <strong className="mono">{v.receiptNo}</strong>
            </>
          ) : (
            'Not submitted yet (draft copy)'
          )}
        </p>
      </header>
      <dl className="print-sheet__fields">
        {v.fields.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd className={/XXXX/.test(f.value) ? 'mono' : undefined}>{f.value || '—'}</dd>
          </div>
        ))}
        {v.documents.map((d) => (
          <div key={d.label}>
            <dt>{d.label}</dt>
            <dd>{d.attached ? 'Attached (not printed at the café)' : 'Not attached'}</dd>
          </div>
        ))}
      </dl>
      <footer className="print-sheet__foot">
        Masked copy printed at {print.cafeName} on {print.fetchedAt.full}. Bank, Aadhaar and mobile numbers show only their
        last 4 digits: the café never received the full numbers. Demo data, not a real application.
      </footer>
    </article>
  );
}
