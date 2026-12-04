import { useEffect, useRef, useState } from 'react';
import type { DocMeta } from '../../../../shared/api.ts';
import { DOCS, DOC_MIME, type DocKind } from '../../../../shared/form.ts';
import { localStore } from '../lib/idb.ts';
import { PhotoCrop } from '../photo/PhotoCrop.tsx';
import { kb } from '../photo/fit.ts';
import { compressDocument, samplePhoto } from '../photo/image.ts';
import { fetchBlob, usePhotoDraft } from '../photo/usePhotoDraft.ts';
import type { Controller } from '../state/controller.ts';
import { Icon } from '../ui/Icon.tsx';

/** Canvas cannot use var(--…), so read the design tokens' computed values. */
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** How long a preview waits on this device's copy before asking the server. */
const LOCAL_WAIT_MS = 800;

/** A document image as an object URL: from this device's copy when it has
 * one (so previews open offline), else from the server (then kept here).
 * Online, the preview never waits long on this device's storage (a busy,
 * slow or closed IndexedDB), and never waits for the copy to be written:
 * it shows the image as soon as it has it, and says so if it cannot. */
function useDocUrl(applicationNo: string, kind: DocKind, meta: DocMeta | null, online: boolean): { url: string | null; failed: boolean } {
  const [state, setState] = useState<{ sha: string; url: string | null; failed: boolean } | null>(null);
  const sha = meta?.sha256 ?? '';
  // Retry a preview that failed offline as soon as the network is back.
  const retry = online && state?.sha === sha && state.failed;
  useEffect(() => {
    if (!sha) return;
    let live = true;
    let url: string | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number) => new Promise<undefined>((r) => timers.push(setTimeout(() => r(undefined), ms)));
    void (async () => {
      const read = localStore()
        .then((s) => s.getDoc(applicationNo, kind, sha))
        .catch(() => undefined);
      let blob = navigator.onLine ? await Promise.race([read, after(LOCAL_WAIT_MS)]) : await read;
      if (!blob && navigator.onLine) {
        blob = (await fetchBlob(`/api/application/documents/${kind}?v=${sha.slice(0, 12)}`)) ?? undefined;
        const got = blob;
        // Keep a copy, in the background, once the read has settled: only if
        // this device did not have it after all (a slow read is not a miss).
        if (got) {
          void read
            .then(async (had) => {
              if (!had) await (await localStore()).putDoc({ applicationNo, kind, sha256: sha, blob: got });
            })
            .catch(() => {});
        }
      }
      // The server did not answer: this device's copy after all, if it turns up.
      blob ??= await Promise.race([read, after(5_000)]);
      if (!live) return;
      url = blob ? URL.createObjectURL(blob) : null;
      setState({ sha, url, failed: !blob });
    })();
    return () => {
      live = false;
      for (const t of timers) clearTimeout(t);
      if (url) URL.revokeObjectURL(url);
    };
  }, [applicationNo, kind, sha, retry]);
  return state && state.sha === sha ? state : { url: null, failed: false };
}

function DocThumb({ applicationNo, kind, label, meta, online, onOpen }: {
  applicationNo: string;
  kind: DocKind;
  label: string;
  meta: DocMeta;
  online: boolean;
  onOpen: () => void;
}) {
  const { url, failed } = useDocUrl(applicationNo, kind, meta, online);
  return (
    <figure className="doc__preview">
      {url ? (
        <button type="button" className="doc__thumb doc__frame" onClick={onOpen} aria-label={`View ${label} larger`}>
          <img src={url} alt={`${label} preview`} />
        </button>
      ) : (
        <div className="doc__frame">
          <p className="doc__empty">
            <Icon name={failed ? 'cloudOff' : 'image'} />
            {failed ? 'Preview opens when you are back online.' : 'Loading preview…'}
          </p>
        </div>
      )}
      <figcaption className="muted">
        {meta.mime.replace('image/', '').replace('+xml', '').toUpperCase()} · {kb(meta.size)}
      </figcaption>
    </figure>
  );
}

function DocPreview({ applicationNo, kind, label, meta, online, onClose }: {
  applicationNo: string;
  kind: DocKind;
  label: string;
  meta: DocMeta | null;
  online: boolean;
  onClose: () => void;
}) {
  const { url, failed } = useDocUrl(applicationNo, kind, meta, online);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
    const esc = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="doc-preview-title"
        data-testid="doc-preview"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog__head">
          <h2 id="doc-preview-title">{label}</h2>
          <button ref={close} type="button" className="btn btn--small" onClick={onClose}>
            <Icon name="xCircle" size="sm" />
            Close
          </button>
        </div>
        {!meta ? (
          <p className="muted">Not attached.</p>
        ) : url ? (
          <img className="dialog__img" src={url} alt={`${label}, large preview`} />
        ) : (
          <p className="muted">{failed ? 'This preview needs a connection the first time. It opens once you are back online.' : 'Loading…'}</p>
        )}
      </div>
    </div>
  );
}

export function DocumentsStep({ c, locked }: { c: Controller; locked: boolean }) {
  const app = c.state.app!;
  const { screen } = c.state;
  const { setPanel, setPreview, uploadDoc } = c.actions;
  const photo = usePhotoDraft(c);
  const [busy, setBusy] = useState<DocKind | null>(null);
  const [errors, setErrors] = useState<Partial<Record<DocKind, string>>>({});

  // A restored "crop panel open" with nothing to crop (e.g. reset elsewhere): close it.
  useEffect(() => {
    if (screen.panel === 'crop' && photo.loaded && !photo.photo) setPanel(null);
  }, [screen.panel, photo.loaded, photo.photo, setPanel]);

  async function replaceCert(kind: DocKind, file: File) {
    if (!(DOC_MIME as readonly string[]).includes(file.type)) {
      setErrors((e) => ({ ...e, [kind]: 'Choose a JPEG, PNG or WebP image (no PDFs).' }));
      return;
    }
    setBusy(kind);
    setErrors((e) => ({ ...e, [kind]: undefined }));
    try {
      const blob = await compressDocument(file);
      const err = await uploadDoc(kind, blob);
      setErrors((e) => ({ ...e, [kind]: err ?? undefined }));
    } catch (err) {
      setErrors((e) => ({ ...e, [kind]: (err as Error).message }));
    } finally {
      setBusy(null);
    }
  }

  async function choosePhoto(file: File) {
    if (!(DOC_MIME as readonly string[]).includes(file.type)) {
      setErrors((e) => ({ ...e, photo: 'Choose a JPEG, PNG or WebP photo.' }));
      return;
    }
    if (await photo.choose(file)) setPanel('crop');
  }

  async function addSample() {
    const blob = await samplePhoto({
      bg: token('--color-sample-bg'),
      figure: token('--color-sample-figure'),
      text: token('--color-error'),
      font: token('--font-sans'),
    });
    if (await photo.choose(blob)) await photo.applyCrop();
  }

  const cropOpen = screen.panel === 'crop' && !locked;
  const previewMeta = screen.preview ? app.documents[screen.preview] : null;
  const previewLabel = DOCS.find((d) => d.kind === screen.preview)?.label ?? '';

  return (
    <>
      <div className="docs">
        {DOCS.map((d) => {
          const meta = app.documents[d.kind];
          const isPhoto = d.kind === 'photo';
          const working = isPhoto && cropOpen;
          return (
            <section key={d.kind} className={`doc${working ? ' doc--wide' : ''}`} aria-labelledby={`doc-${d.kind}`}>
              <div className="doc__head">
                <h2 className="doc__title" id={`doc-${d.kind}`}>
                  <Icon name={isPhoto ? 'user' : 'file'} />
                  <span>
                    {d.label} <span className="req" aria-hidden="true">*</span>
                  </span>
                </h2>
                {meta ? (
                  <span className="chip chip--ok">
                    <Icon name="check" size="sm" />
                    Attached
                  </span>
                ) : (
                  <span className="chip chip--warn">
                    <Icon name="alertCircle" size="sm" />
                    Not attached
                  </span>
                )}
              </div>
              {working ? (
                photo.photo ? (
                  <PhotoCrop
                    photo={photo.photo}
                    finalUrl={photo.finalUrl}
                    busy={photo.busy !== null}
                    onBox={photo.setBox}
                    onUse={async () => {
                      if (await photo.applyCrop()) setPanel(null);
                    }}
                    onClose={() => setPanel(null)}
                  />
                ) : (
                  <p role="status">Restoring your crop…</p>
                )
              ) : meta ? (
                <DocThumb applicationNo={app.applicationNo} kind={d.kind} label={d.label} meta={meta} online={c.state.online} onOpen={() => setPreview(d.kind)} />
              ) : (
                <div className="doc__frame">
                  <p className="doc__empty">
                    <Icon name="upload" />
                    No file yet
                  </p>
                </div>
              )}
              {!locked && !working && (
                <div className="doc__actions">
                  <label className={`btn btn--small${!meta && !(isPhoto && photo.photo) ? ' btn--primary' : ''}`}>
                    <Icon name="upload" size="sm" />
                    {isPhoto ? (meta ? 'Choose another photo' : 'Choose photo') : meta ? 'Replace' : 'Choose image'}
                    <input
                      type="file"
                      accept={DOC_MIME.join(',')}
                      className="visually-hidden"
                      disabled={busy !== null || photo.busy !== null}
                      data-testid={`file-${d.kind}`}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) void (isPhoto ? choosePhoto(f) : replaceCert(d.kind, f));
                      }}
                    />
                  </label>
                  {isPhoto && photo.photo && (
                    <button type="button" className="btn btn--small" onClick={() => setPanel('crop')}>
                      {meta ? 'Edit crop' : 'Continue cropping'}
                    </button>
                  )}
                  {isPhoto && !meta && !photo.photo && (
                    <button type="button" className="btn btn--small" disabled={photo.busy !== null} onClick={() => void addSample()}>
                      Use a sample photo
                    </button>
                  )}
                  {meta && (
                    <button type="button" className="btn btn--small" onClick={() => setPreview(d.kind)}>
                      <Icon name="eye" size="sm" />
                      View
                    </button>
                  )}
                  {(busy === d.kind || (isPhoto && photo.busy)) && (
                    <span className="doc__busy" role="status">
                      <span className="spinner spinner--sm" aria-hidden="true" />
                      {isPhoto ? photo.busy : 'Resizing and uploading…'}
                    </span>
                  )}
                </div>
              )}
              <p className="field__hint">{d.hint}</p>
              {(errors[d.kind] || (isPhoto && photo.error)) && (
                <p className="field__error" role="alert">
                  <Icon name="alertCircle" size="sm" />
                  <span>{errors[d.kind] ?? photo.error}</span>
                </p>
              )}
            </section>
          );
        })}
      </div>
      {screen.preview && (
        <DocPreview
          applicationNo={app.applicationNo}
          kind={screen.preview}
          label={previewLabel}
          meta={previewMeta}
          online={c.state.online}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
