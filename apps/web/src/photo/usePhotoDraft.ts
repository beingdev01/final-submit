// The photo being cropped, as "temporary calculations" state:
//   - written to IndexedDB on every change (a killed tab reopens mid-crop),
//   - sent to the server shortly after (another device restores the same box,
//     zoom and size readout), and re-sent when the network comes back.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CropBox, CropReadout, PhotoDraftMeta } from '../../../../shared/api.ts';
import { api } from '../lib/api.ts';
import { localStore, type StoredPhoto } from '../lib/idb.ts';
import type { Controller } from '../state/controller.ts';
import { clampBox, decode, defaultBox, makeWorkingCopy, renderCrop, sha256OfBlob } from './image.ts';

export interface PhotoDraft {
  working: Blob;
  url: string;
  sha256: string;
  width: number;
  height: number;
  box: CropBox;
  readout: CropReadout | null;
  workingSynced: boolean;
  cropSynced: boolean;
  updatedAt: number;
}

/** Binary GET with a hard deadline; null on any failure. */
export async function fetchBlob(url: string, timeoutMs = 30_000): Promise<Blob | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal });
    return res.ok ? await res.blob() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

const SERVER_DEBOUNCE_MS = 600;
const READOUT_DEBOUNCE_MS = 150;
const sameBox = (a: CropBox | null, b: CropBox | null) =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.zoom === b.zoom;

export function usePhotoDraft(c: Controller) {
  const app = c.state.app!;
  const { applicationNo, epoch } = app;
  // A Resume from another device reloads the crop that device left on the server.
  const { resumeTick } = c.state;
  const { photoChanged } = c.actions;
  const [photo, setPhotoState] = useState<PhotoDraft | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finalUrl, setFinalUrl] = useState<string | null>(null);
  const ref = useRef<PhotoDraft | null>(null);
  const bitmap = useRef<{ sha: string; bmp: ImageBitmap } | null>(null);
  const finalBlob = useRef<Blob | null>(null);
  const timers = useRef<{ server?: ReturnType<typeof setTimeout>; readout?: ReturnType<typeof setTimeout>; retry?: ReturnType<typeof setTimeout> }>({});
  const writing = useRef<{ latest: PhotoDraft | null; running: boolean }>({ latest: null, running: false });

  /** IndexedDB, at once, coalesced: the last write is always the latest state.
   * The ~200 KB image is written only when it (or its synced flag) changes;
   * a crop move rewrites only the small crop record. */
  const lastWorking = useRef<{ sha: string; synced: boolean } | null>(null);
  const writeLocal = useCallback(
    (p: PhotoDraft) => {
      const w = writing.current;
      w.latest = p;
      if (w.running) return;
      w.running = true;
      void (async () => {
        const store = await localStore();
        while (w.latest) {
          const v = w.latest;
          w.latest = null;
          try {
            const lw = lastWorking.current;
            if (!lw || lw.sha !== v.sha256 || lw.synced !== v.workingSynced) {
              await store.putPhotoWorking({
                applicationNo,
                epoch,
                working: v.working,
                workingSha256: v.sha256,
                width: v.width,
                height: v.height,
                workingSynced: v.workingSynced,
                updatedAt: v.updatedAt,
              });
              lastWorking.current = { sha: v.sha256, synced: v.workingSynced };
            }
            await store.putPhotoCrop({
              applicationNo,
              epoch,
              workingSha256: v.sha256,
              crop: v.box,
              readout: v.readout,
              cropSynced: v.cropSynced,
              updatedAt: v.updatedAt,
            });
          } catch (err) {
            setError((err as Error).message);
          }
        }
        w.running = false;
      })();
    },
    [applicationNo, epoch],
  );

  const set = useCallback(
    (p: PhotoDraft | null) => {
      ref.current = p;
      setPhotoState(p);
      if (p) writeLocal(p);
      // The heartbeat reports a photo that has not reached the server yet.
      photoChanged();
    },
    [writeLocal, photoChanged],
  );

  const bitmapFor = useCallback(async (p: PhotoDraft) => {
    if (bitmap.current?.sha !== p.sha256) {
      bitmap.current?.bmp.close();
      bitmap.current = { sha: p.sha256, bmp: await decode(p.working) };
    }
    return bitmap.current.bmp;
  }, []);

  /** Push what the server does not have yet. One run at a time (a second call
   * during a run asks for one more pass), so a slow upload is never sent
   * twice and never lands after the crop it belongs to. */
  const syncing = useRef<{ run: Promise<void> | null; again: boolean }>({ run: null, again: false });
  /** The retry timer calls the latest syncServer through this. */
  const syncServerRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const syncOnce = useCallback(async () => {
    const p = ref.current;
    if (!p || !navigator.onLine) return;
    try {
      if (!p.workingSynced) {
        await api<PhotoDraftMeta>('PUT', `/api/application/photo/working?w=${p.width}&h=${p.height}`, undefined, { raw: p.working, timeoutMs: 30_000 });
        if (ref.current?.sha256 === p.sha256) set({ ...ref.current, workingSynced: true, cropSynced: false });
      }
      const q = ref.current;
      if (q && q.workingSynced && !q.cropSynced) {
        await api<PhotoDraftMeta>('PUT', '/api/application/photo/crop', { workingSha256: q.sha256, crop: q.box, readout: q.readout });
        const now = ref.current;
        if (now && now.sha256 === q.sha256 && sameBox(now.box, q.box) && now.readout === q.readout) set({ ...now, cropSynced: true });
      }
    } catch {
      // Offline or refused: it stays on this device and is sent later.
    }
  }, [set]);

  const syncServer = useCallback((): Promise<void> => {
    const s = syncing.current;
    if (s.run) {
      s.again = true;
      return s.run;
    }
    s.run = (async () => {
      do {
        s.again = false;
        await syncOnce();
      } while (s.again);
      // Still not on the server while the browser says online (a flaky or
      // stalled connection): try again in a few seconds.
      const p = ref.current;
      clearTimeout(timers.current.retry);
      if (p && (!p.workingSynced || !p.cropSynced) && navigator.onLine) {
        timers.current.retry = setTimeout(() => void syncServerRef.current(), 5_000);
      }
    })().finally(() => {
      s.run = null;
    });
    return s.run;
  }, [syncOnce]);
  useLayoutEffect(() => {
    syncServerRef.current = syncServer;
  }, [syncServer]);

  const scheduleServer = useCallback(() => {
    clearTimeout(timers.current.server);
    timers.current.server = setTimeout(() => void syncServer(), SERVER_DEBOUNCE_MS);
  }, [syncServer]);

  const computeReadout = useCallback(async () => {
    const p = ref.current;
    if (!p) return;
    const box = p.box;
    const { blob, readout } = await renderCrop(await bitmapFor(p), box);
    const now = ref.current;
    if (!now || now.sha256 !== p.sha256 || !sameBox(now.box, box)) return; // moved on
    finalBlob.current = blob;
    setFinalUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(blob);
    });
    if (!now.readout) {
      set({ ...now, readout, cropSynced: false, updatedAt: Date.now() });
      scheduleServer();
    }
  }, [bitmapFor, scheduleServer, set]);

  // Load: this device's copy and the server's, newest unsynced work wins.
  useEffect(() => {
    let live = true;
    void (async () => {
      const store = await localStore();
      const local = await store.getPhoto(applicationNo);
      const mine = local && local.epoch === epoch ? local : null;
      let meta: PhotoDraftMeta | null = null;
      if (navigator.onLine) meta = await api<PhotoDraftMeta>('GET', '/api/application/photo').catch(() => null);
      let next: PhotoDraft | null = null;
      const fromLocal = (l: StoredPhoto): PhotoDraft => ({
        working: l.working,
        url: URL.createObjectURL(l.working),
        sha256: l.workingSha256,
        width: l.width,
        height: l.height,
        box: l.crop ?? defaultBox(l.width, l.height),
        readout: l.readout,
        workingSynced: l.workingSynced,
        cropSynced: l.cropSynced,
        updatedAt: l.updatedAt,
      });
      if (meta?.working && !(mine && (!mine.workingSynced || (mine.workingSha256 === meta.working.sha256 && !mine.cropSynced)))) {
        // The server has the newer (or the only) copy: e.g. a crop made on another device.
        let working = mine && mine.workingSha256 === meta.working.sha256 ? mine.working : null;
        working ??= await fetchBlob('/api/application/photo/working');
        if (working) {
          next = {
            working,
            url: URL.createObjectURL(working),
            sha256: meta.working.sha256,
            width: meta.working.width,
            height: meta.working.height,
            box: meta.crop ?? defaultBox(meta.working.width, meta.working.height),
            readout: meta.readout,
            workingSynced: true,
            cropSynced: meta.crop !== null,
            updatedAt: meta.updatedAt ? Date.parse(meta.updatedAt.iso) : Date.now(),
          };
        } else if (mine) next = fromLocal(mine);
      } else if (mine) {
        next = fromLocal(mine);
        if (meta && !meta.working) next = { ...next, workingSynced: false, cropSynced: false };
      }
      if (!live) {
        if (next) URL.revokeObjectURL(next.url);
        return;
      }
      if (next) {
        // What IndexedDB already holds, so the first write skips the image.
        if (mine && mine.workingSha256 === next.sha256) lastWorking.current = { sha: mine.workingSha256, synced: mine.workingSynced };
        set(next);
      }
      setLoaded(true);
      if (next) {
        void syncServer();
        void computeReadout();
      }
    })();
    return () => {
      live = false;
    };
    // Load once per application take (and again on a Resume from another
    // device); later changes come from this hook itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationNo, epoch, resumeTick]);

  // Back online: send what is waiting.
  useEffect(() => {
    const on = () => void syncServer();
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [syncServer]);

  useEffect(
    () => () => {
      const t = timers.current;
      clearTimeout(t.server);
      clearTimeout(t.readout);
      clearTimeout(t.retry);
    },
    [],
  );

  const setBox = useCallback(
    (box: CropBox) => {
      const p = ref.current;
      if (!p) return;
      const b = clampBox(box, p.width, p.height);
      if (sameBox(b, p.box)) return;
      set({ ...p, box: b, readout: null, cropSynced: false, updatedAt: Date.now() });
      clearTimeout(timers.current.readout);
      timers.current.readout = setTimeout(() => void computeReadout(), READOUT_DEBOUNCE_MS);
      scheduleServer();
    },
    [computeReadout, scheduleServer, set],
  );

  /** A new photo: make the 1200 px working copy and start with the default box. */
  const choose = useCallback(
    async (file: Blob): Promise<boolean> => {
      setError(null);
      setBusy('Preparing the photo…');
      try {
        const w = await makeWorkingCopy(file);
        const sha256 = await sha256OfBlob(w.blob);
        if (ref.current) URL.revokeObjectURL(ref.current.url);
        set({
          working: w.blob,
          url: URL.createObjectURL(w.blob),
          sha256,
          width: w.width,
          height: w.height,
          box: defaultBox(w.width, w.height),
          readout: null,
          workingSynced: false,
          cropSynced: false,
          updatedAt: Date.now(),
        });
        await computeReadout();
        void syncServer();
        return true;
      } catch (err) {
        setError((err as Error).message);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [computeReadout, set, syncServer],
  );

  /** "Use this photo": the 240×300, <= 20 KB JPEG becomes the application's photo. */
  const applyCrop = useCallback(async (): Promise<boolean> => {
    const p = ref.current;
    if (!p) return false;
    setError(null);
    setBusy('Making the 20 KB photo…');
    try {
      const { blob, readout } = await renderCrop(await bitmapFor(p), p.box);
      const now = ref.current;
      if (now && sameBox(now.box, p.box) && now.readout?.finalBytes !== readout.finalBytes) {
        set({ ...now, readout, cropSynced: false, updatedAt: Date.now() });
      }
      void syncServer();
      const err = await c.actions.uploadDoc('photo', blob);
      if (err) {
        setError(err);
        return false;
      }
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }, [bitmapFor, c.actions, set, syncServer]);

  return { photo, loaded, busy, error, finalUrl, setBox, choose, applyCrop };
}
