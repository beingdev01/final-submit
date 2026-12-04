import type { CafePrint } from '../../../../shared/api.ts';
import { fieldDef } from '../../../../shared/form.ts';

// The café projection labels each field with its label from shared/form.ts
// (the same source as here); apps/server/test/handoff.test.ts fails if the
// masked Aadhaar or account stops being findable this way.
const AADHAAR_LABEL = fieldDef('aadhaar')?.label;
const ACCOUNT_LABEL = fieldDef('accountNo')?.label;

/** The printed page: the same masked data the café screen shows, nothing more.
 * On paper: an A4 form with a header and footer on every page (receipt, date,
 * masked Aadhaar and bank account); no QR, buttons or banners. */
export function PrintSheet({ print }: { print: CafePrint }) {
  const v = print.view;
  const masked = (label: string | undefined) => v.fields.find((f) => f.label === label)?.value || '—';
  const receiptLine = v.status === 'submitted' ? `Receipt ${v.receiptNo} · ${v.submittedAt?.full ?? ''}` : 'Not submitted yet (draft copy)';
  return (
    <article className="print-sheet" data-testid="print-sheet" aria-label="Print preview">
      <div className="print-only print-head">
        <span className="print-head__title">Final Submit · masked print copy</span>
        <span>Application {v.applicationNo}</span>
        <span>{receiptLine}</span>
      </div>

      <header className="print-sheet__head">
        <p className="print-sheet__brand">Final Submit · masked copy for printing</p>
        <h1>{v.scheme}</h1>
        <dl className="print-ids">
          <div>
            <dt>Application</dt>
            <dd className="mono">{v.applicationNo}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{v.status === 'submitted' ? 'Submitted' : 'Not submitted yet (draft copy)'}</dd>
          </div>
          {v.status === 'submitted' && (
            <>
              <div>
                <dt>Receipt</dt>
                <dd className="mono">{v.receiptNo}</dd>
              </div>
              <div>
                <dt>Submitted at</dt>
                <dd>{v.submittedAt?.full}</dd>
              </div>
            </>
          )}
        </dl>
      </header>

      <section className="summary-block" aria-labelledby="print-fields">
        <div className="summary-block__head">
          <h2 id="print-fields">Application details</h2>
        </div>
        <table className="summary">
          <tbody>
            {v.fields.map((f) => (
              <tr key={f.label}>
                <th scope="row">{f.label}</th>
                <td className={/XXXX/.test(f.value) ? 'mono' : undefined}>{f.value || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="summary-block" aria-labelledby="print-docs">
        <div className="summary-block__head">
          <h2 id="print-docs">Documents</h2>
        </div>
        <table className="summary">
          <tbody>
            {v.documents.map((d) => (
              <tr key={d.label}>
                <th scope="row">{d.label}</th>
                <td>{d.attached ? 'Attached (not printed at the café)' : 'Not attached'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <footer className="print-sheet__foot">
        Masked copy printed at {print.cafeName} on {print.fetchedAt.full}. Bank, Aadhaar and mobile numbers show only their
        last 4 digits: the café never received the full numbers. Demo data, not a real application.
      </footer>

      <div className="print-only print-foot">
        <span>
          Aadhaar {masked(AADHAAR_LABEL)} · Bank account {masked(ACCOUNT_LABEL)} (masked by the server)
        </span>
        <span>
          Printed at {print.cafeName} · {print.fetchedAt.full}
        </span>
      </div>
    </article>
  );
}
