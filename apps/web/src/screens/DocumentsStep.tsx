import { useState } from 'react';
import type { ApplicationDto } from '../../../../shared/api.ts';
import { DOCS, DOC_MIME, MAX_DOC_BYTES, type DocKind } from '../../../../shared/form.ts';

/** Canvas cannot use var(--…), so read the design tokens' computed values. */
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** A placeholder passport photo drawn on a canvas (PNG), so a judge needs no file. */
async function samplePhoto(): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = 240;
  c.height = 300;
  const g = c.getContext('2d')!;
  g.fillStyle = token('--color-sample-bg');
  g.fillRect(0, 0, 240, 300);
  g.fillStyle = token('--color-sample-figure');
  g.beginPath();
  g.arc(120, 115, 52, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.ellipse(120, 300, 100, 110, 0, Math.PI, 0);
  g.fill();
  g.fillStyle = token('--color-error');
  g.font = `bold 22px ${token('--font-sans')}`;
  g.textAlign = 'center';
  g.fillText('SAMPLE PHOTO', 120, 34);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas'))), 'image/png'));
}

const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

export function DocumentsStep({ app, locked, upload }: {
  app: ApplicationDto;
  locked: boolean;
  upload: (kind: DocKind, blob: Blob) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState<DocKind | null>(null);
  const [errors, setErrors] = useState<Partial<Record<DocKind, string>>>({});

  async function send(kind: DocKind, blob: Blob) {
    if (!(DOC_MIME as readonly string[]).includes(blob.type)) {
      setErrors((e) => ({ ...e, [kind]: 'Choose a JPEG, PNG or WebP image.' }));
      return;
    }
    if (blob.size > MAX_DOC_BYTES) {
      setErrors((e) => ({ ...e, [kind]: `That file is ${kb(blob.size)}; the limit is 2 MB.` }));
      return;
    }
    setBusy(kind);
    const err = await upload(kind, blob);
    setErrors((e) => ({ ...e, [kind]: err ?? undefined }));
    setBusy(null);
  }

  return (
    <div className="docs">
      {DOCS.map((d) => {
        const meta = app.documents[d.kind];
        return (
          <section key={d.kind} className="doc">
            <h3>
              {d.label} <span className="req" aria-hidden="true">*</span>
            </h3>
            {meta ? (
              <figure className="doc__preview">
                <img
                  src={`/api/application/documents/${d.kind}?v=${meta.sha256.slice(0, 12)}`}
                  alt={`${d.label} preview`}
                  loading="lazy"
                />
                <figcaption className="muted">
                  {meta.mime.replace('image/', '').toUpperCase()} · {kb(meta.size)}
                </figcaption>
              </figure>
            ) : (
              <p className="muted">Not attached yet.</p>
            )}
            {!locked && (
              <div className="doc__actions">
                <label className="btn btn--small">
                  {meta ? 'Replace' : 'Choose image'}
                  <input
                    type="file"
                    accept={DOC_MIME.join(',')}
                    className="visually-hidden"
                    disabled={busy !== null}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void send(d.kind, f);
                    }}
                  />
                </label>
                {d.kind === 'photo' && !meta && (
                  <button type="button" className="btn btn--small" disabled={busy !== null} onClick={async () => send('photo', await samplePhoto())}>
                    Use a sample photo
                  </button>
                )}
                {busy === d.kind && <span className="muted">Uploading…</span>}
              </div>
            )}
            <p className="field__hint">{d.hint}</p>
            {errors[d.kind] && (
              <p className="field__error" role="alert">
                {errors[d.kind]}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
