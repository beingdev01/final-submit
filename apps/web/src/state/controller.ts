// One store for the whole app (useReducer, no state library) plus the
// side effects around it: autosave, IndexedDB drafts, live push and submit.

import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { ApplicationDto, DocMeta, MeResponse, Receipt, SaveFieldsResponse } from '../../../../shared/api.ts';
import { DOCS, FIELDS, type DocKind, type FormSnapshot, type StepNo } from '../../../../shared/form.ts';
import { ApiError, NetworkError, api } from '../lib/api.ts';
import { localStore, type StoredDraft } from '../lib/idb.ts';
import { navigate } from '../lib/router.ts';
import { nowIst } from '../lib/time.ts';
import { SubmitFlow, browserFlowDeps, type SubmitView } from '../submit/flow.ts';
import { mergeApp } from './merge.ts';

type Pending = Record<string, { value: string; baseVersion: number }>;

export interface SaveState {
  state: 'idle' | 'saving' | 'saved' | 'offline' | 'error';
  /** "23:39:12 IST" */
  at?: string;
  message?: string;
}

export interface State {
  boot: 'loading' | 'anon' | 'ready' | 'error';
  bootError?: string;
  me: MeResponse | null;
  app: ApplicationDto | null;
  pending: Pending;
  save: SaveState;
  submit: SubmitView;
  online: boolean;
  live: 'off' | 'live' | 'polling';
  /** Bumps whenever the server record may have changed (demo panel refresh). */
  serverTick: number;
}

type Action =
  | { type: 'boot/anon' }
  | { type: 'boot/error'; message: string }
  | { type: 'boot/ready'; me: MeResponse; app: ApplicationDto; pending: Pending }
  | { type: 'app/loaded'; app: ApplicationDto }
  | { type: 'pending'; pending: Pending }
  | { type: 'save/start' }
  | { type: 'save/ok'; app: ApplicationDto; pending: Pending; at: string }
  | { type: 'save/fail'; offline: boolean; message: string }
  | { type: 'doc/saved'; app: ApplicationDto }
  | { type: 'submit/view'; view: SubmitView }
  | { type: 'online'; online: boolean }
  | { type: 'live'; live: State['live'] }
  | { type: 'server/tick' };

const initial: State = {
  boot: 'loading',
  me: null,
  app: null,
  pending: {},
  save: { state: 'idle' },
  submit: { phase: 'idle' },
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  live: 'off',
  serverTick: 0,
};

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'boot/anon':
      return { ...initial, boot: 'anon', online: s.online };
    case 'boot/error':
      return { ...s, boot: 'error', bootError: a.message };
    case 'boot/ready':
      return { ...s, boot: 'ready', me: a.me, app: a.app, pending: a.pending };
    case 'app/loaded':
      return { ...s, app: a.app, serverTick: s.serverTick + 1 };
    case 'pending':
      return { ...s, pending: a.pending };
    case 'save/start':
      return { ...s, save: { ...s.save, state: 'saving' } };
    case 'save/ok':
      return { ...s, app: a.app, pending: a.pending, save: { state: 'saved', at: a.at }, serverTick: s.serverTick + 1 };
    case 'save/fail':
      return { ...s, save: { state: a.offline ? 'offline' : 'error', at: s.save.at, message: a.message } };
    case 'doc/saved':
      return { ...s, app: a.app, save: { state: 'saved', at: nowIst() }, serverTick: s.serverTick + 1 };
    case 'submit/view':
      return { ...s, submit: a.view, serverTick: s.serverTick + 1 };
    case 'online':
      return { ...s, online: a.online };
    case 'live':
      return { ...s, live: a.live };
    case 'server/tick':
      return { ...s, serverTick: s.serverTick + 1 };
  }
}

type View = { app: ApplicationDto | null; pending: Pending };

/** What the form shows: the server's values with unsaved local edits on top. */
export function valueOf(s: View, field: string): string {
  return s.pending[field]?.value ?? s.app?.fields[field]?.value ?? '';
}

export function snapshotOf(s: View): FormSnapshot {
  const fields: Record<string, string> = {};
  for (const f of FIELDS) fields[f.id] = valueOf(s, f.id);
  const docs = { photo: '', incomeCert: '', casteCert: '' } as Record<DocKind, string>;
  for (const d of DOCS) docs[d.kind] = s.app?.documents[d.kind]?.sha256 ?? '';
  return { fields, docs };
}

const SAVE_DEBOUNCE_MS = 500;
const POLL_MS = 3_000;

export function useController() {
  const [state, dispatch] = useReducer(reducer, initial);
  // Synchronous sources of truth for async code. The reducer state is their
  // render mirror; reading state after an await could see a stale render.
  const appRef = useRef<ApplicationDto | null>(null);
  const pendingRef = useRef<Pending>({});
  const meRef = useRef<MeResponse | null>(null);
  const submitPhase = useRef<SubmitView['phase']>('idle');
  const flowGen = useRef(0);
  const resetting = useRef<Promise<void> | null>(null);
  const handledEpoch = useRef<number | null>(null);

  const flowRef = useRef<SubmitFlow | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);

  const persistDraft = useCallback(async (step?: number) => {
    const app = appRef.current;
    if (!app) return;
    const store = await localStore();
    const prev = await store.getDraft(app.applicationNo);
    const draft: StoredDraft = {
      applicationNo: app.applicationNo,
      epoch: app.epoch,
      pending: pendingRef.current,
      step: step ?? prev?.step ?? app.currentStep,
      updatedAt: Date.now(),
    };
    await store.putDraft(draft);
  }, []);

  /** Apply a fetched copy without letting a stale GET undo newer local state. */
  const setApp = useCallback((fetched: ApplicationDto) => {
    appRef.current = mergeApp(appRef.current, fetched);
    dispatch({ type: 'app/loaded', app: appRef.current });
    return appRef.current;
  }, []);

  const refetch = useCallback(async () => {
    try {
      const app = setApp(await api<ApplicationDto>('GET', '/api/application'));
      if (app.receipt) await flowRef.current?.applyReceipt(app.receipt);
      return app;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) dispatch({ type: 'boot/anon' });
      return null;
    }
  }, [setApp]);

  /** Send every pending edit. Resolves true when nothing is left unsaved. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    while (saving.current) await saving.current;
    const app0 = appRef.current;
    if (!app0 || app0.status === 'submitted') return true;
    const sent = { ...pendingRef.current };
    const edits = Object.entries(sent).map(([field, p]) => ({ field, value: p.value, baseVersion: p.baseVersion }));
    if (edits.length === 0) return true;
    const run = (async () => {
      dispatch({ type: 'save/start' });
      try {
        const res = await api<SaveFieldsResponse>('PATCH', '/api/application/fields', { edits });
        const app = appRef.current ?? app0;
        const nextApp = { ...app, fields: { ...app.fields, ...res.fields } };
        const pending = { ...pendingRef.current };
        for (const [field, was] of Object.entries(sent)) {
          const now = pending[field];
          if (!now) continue;
          // Typed more while saving? Keep it pending, rebased on the new version.
          if (now.value === was.value) delete pending[field];
          else pending[field] = { value: now.value, baseVersion: res.fields[field]?.version ?? now.baseVersion };
        }
        appRef.current = nextApp;
        pendingRef.current = pending;
        dispatch({ type: 'save/ok', app: nextApp, pending, at: res.savedAt.time });
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 423) {
          await refetch(); // submitted from another device: the form is locked
          return true;
        }
        if (err instanceof ApiError && err.status === 401) {
          dispatch({ type: 'boot/anon' });
          return false;
        }
        const offline = err instanceof NetworkError;
        dispatch({
          type: 'save/fail',
          offline,
          message: offline ? 'Not saved to the server yet. Kept on this device.' : (err as Error).message,
        });
        return false;
      }
    })();
    saving.current = run;
    const ok = await run;
    saving.current = null;
    await persistDraft();
    return ok && Object.keys(pendingRef.current).length === 0;
  }, [persistDraft, refetch]);

  const editField = useCallback(
    (field: string, value: string) => {
      const base = pendingRef.current[field]?.baseVersion ?? appRef.current?.fields[field]?.version ?? 0;
      pendingRef.current = { ...pendingRef.current, [field]: { value, baseVersion: base } };
      dispatch({ type: 'pending', pending: pendingRef.current });
      flowRef.current?.dismissRejection();
      void persistDraft();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
    },
    [flush, persistDraft],
  );

  const goToStep = useCallback(
    (step: StepNo) => {
      navigate(`/apply/${step}`);
      window.scrollTo(0, 0);
      void flush();
      void persistDraft(step);
      api('PUT', '/api/application/step', { step }).catch(() => {});
    },
    [flush, persistDraft],
  );

  const uploadDoc = useCallback(async (kind: DocKind, blob: Blob): Promise<string | null> => {
    try {
      const meta = await api<DocMeta>('PUT', `/api/application/documents/${kind}`, undefined, { raw: blob, timeoutMs: 30_000 });
      const app = appRef.current;
      if (app) {
        appRef.current = { ...app, documents: { ...app.documents, [kind]: meta } };
        dispatch({ type: 'doc/saved', app: appRef.current });
      }
      return null;
    } catch (err) {
      if (err instanceof NetworkError) return 'Upload failed: no connection. Try again when you are online.';
      return (err as Error).message;
    }
  }, []);

  const startFlow = useCallback((app: ApplicationDto) => {
    const gen = ++flowGen.current;
    flowRef.current?.dispose();
    flowRef.current = null;
    void localStore().then((store) => {
      if (gen !== flowGen.current) return; // a newer start superseded this one
      const flow = new SubmitFlow(browserFlowDeps(store, () => socketRef.current?.id), app.applicationNo, app.epoch, (view) => {
        submitPhase.current = view.phase;
        dispatch({ type: 'submit/view', view });
        const cur = appRef.current;
        if (view.phase === 'reached' && cur && cur.status !== 'submitted') {
          // Lock this device at once; the server already has.
          appRef.current = { ...cur, status: 'submitted', receipt: view.receipt };
          dispatch({ type: 'app/loaded', app: appRef.current });
        }
      });
      flowRef.current = flow;
      if (app.receipt) void flow.applyReceipt(app.receipt);
      else void flow.resume();
    });
  }, []);

  const finalSubmit = useCallback(async () => {
    const flow = flowRef.current;
    if (!flow) return;
    const p = submitPhase.current;
    if (p === 'sending' || p === 'checking' || p === 'reached') return;
    const saved = await flush();
    if (!saved) {
      dispatch({
        type: 'submit/view',
        view: {
          phase: 'idle',
          error: 'Your latest changes have not reached the server yet, so nothing was submitted. Final Submit again once you are back online.',
        },
      });
      return;
    }
    await flow.submit(snapshotOf({ app: appRef.current, pending: pendingRef.current }));
  }, [flush]);

  const checkNow = useCallback(() => flowRef.current?.wake(), []);

  // Runs from the Reset button AND from the 'application:reset' push; the
  // in-flight guard and the epoch check make the second call a no-op.
  const handleReset = useCallback((): Promise<void> => {
    resetting.current ??= (async () => {
      const old = appRef.current;
      const me = meRef.current;
      if (!old || !me) return;
      const app = await api<ApplicationDto>('GET', '/api/application');
      if (app.epoch === handledEpoch.current) return;
      handledEpoch.current = app.epoch;
      const store = await localStore();
      for (const i of await store.intentsFor(old.applicationNo)) await store.deleteIntent(i.intentId);
      await store.deleteDraft(old.applicationNo);
      appRef.current = app;
      pendingRef.current = {};
      submitPhase.current = 'idle';
      dispatch({ type: 'boot/ready', me, app, pending: {} });
      dispatch({ type: 'submit/view', view: { phase: 'idle' } });
      startFlow(app);
      navigate('/apply/1');
    })().finally(() => {
      resetting.current = null;
    });
    return resetting.current;
  }, [startFlow]);

  const connectLive = useCallback(() => {
    if (socketRef.current) return;
    const socket = io({ withCredentials: true });
    socketRef.current = socket;
    socket.on('connect', () => {
      dispatch({ type: 'live', live: 'live' });
      void refetch(); // catch anything missed while disconnected
    });
    socket.on('disconnect', () => dispatch({ type: 'live', live: 'polling' }));
    socket.on('connect_error', () => dispatch({ type: 'live', live: 'polling' }));
    socket.on('application:submitted', (receipt: Receipt) => {
      void flowRef.current?.applyReceipt(receipt);
      void refetch();
    });
    socket.on('application:reset', () => void handleReset());
  }, [refetch, handleReset]);

  const enter = useCallback(
    async (me: MeResponse) => {
      const app = await api<ApplicationDto>('GET', '/api/application');
      const store = await localStore();
      const draft = await store.getDraft(app.applicationNo);
      const pending = draft && draft.epoch === app.epoch && app.status === 'draft' ? draft.pending : {};
      appRef.current = app;
      pendingRef.current = pending;
      meRef.current = me;
      handledEpoch.current = app.epoch;
      dispatch({ type: 'boot/ready', me, app, pending });
      startFlow(app);
      // The server binds a socket to a sandbox at handshake, so a login
      // (possibly into a different application) always gets a fresh socket.
      socketRef.current?.close();
      socketRef.current = null;
      connectLive();
      if (Object.keys(pending).length > 0) void flush();
      return { app, draftStep: draft && draft.epoch === app.epoch ? draft.step : null };
    },
    [connectLive, flush, startFlow],
  );

  const boot = useCallback(async () => {
    try {
      const me = await api<MeResponse | null>('GET', '/api/me');
      if (!me) {
        dispatch({ type: 'boot/anon' });
        return;
      }
      await enter(me);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) dispatch({ type: 'boot/anon' });
      else dispatch({ type: 'boot/error', message: (err as Error).message });
    }
  }, [enter]);

  const logout = useCallback(async () => {
    await api('POST', '/api/auth/logout', {}).catch(() => {});
    socketRef.current?.close();
    socketRef.current = null;
    flowRef.current?.dispose();
    flowRef.current = null;
    appRef.current = null;
    pendingRef.current = {};
    meRef.current = null;
    dispatch({ type: 'boot/anon' });
    navigate('/');
  }, []);

  // Boot once.
  useEffect(() => {
    void boot();
    return () => {
      socketRef.current?.close();
      socketRef.current = null;
      flowRef.current?.dispose();
    };
  }, [boot]);

  // Online/offline: flush queued edits when the network comes back.
  useEffect(() => {
    const on = () => {
      dispatch({ type: 'online', online: true });
      void flush();
    };
    const off = () => dispatch({ type: 'online', online: false });
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [flush]);

  // Fallback when the socket is down: poll so another device's submit still shows up.
  const pollWanted = state.boot === 'ready' && state.live !== 'live' && state.app?.status === 'draft';
  useEffect(() => {
    if (!pollWanted) return;
    const t = setInterval(() => void refetch(), POLL_MS);
    return () => clearInterval(t);
  }, [pollWanted, refetch]);

  const actions = useMemo(
    () => ({ enter, editField, flush, goToStep, uploadDoc, finalSubmit, checkNow, logout, refetch, handleReset }),
    [enter, editField, flush, goToStep, uploadDoc, finalSubmit, checkNow, logout, refetch, handleReset],
  );
  return { state, actions };
}

export type Controller = ReturnType<typeof useController>;
