// One store for the whole app (useReducer, no state library) plus the
// side effects around it: autosave, IndexedDB capture, live push and submit.
//
// Every change is written to IndexedDB at once (form edits, the step, the
// focused field, an open preview or panel), so a killed tab, a crash or a
// reboot reopens exactly where the student was, with or without a network.

import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { ApplicationDto, DocMeta, MeResponse, Receipt, SaveFieldsResponse } from '../../../../shared/api.ts';
import { DOCS, FIELDS, fieldDef, type DocKind, type FormSnapshot, type StepNo } from '../../../../shared/form.ts';
import { ApiError, NetworkError, api } from '../lib/api.ts';
import { localStore, type Outbox, type ScreenState, type StoredDraft } from '../lib/idb.ts';
import { navigate } from '../lib/router.ts';
import { nowIst } from '../lib/time.ts';
import { SubmitFlow, browserFlowDeps, type SubmitView } from '../submit/flow.ts';
import { mergeApp } from './merge.ts';

type Pending = Outbox;

export interface SaveState {
  state: 'idle' | 'saving' | 'saved' | 'offline' | 'error';
  /** "23:39:12 IST" */
  at?: string;
  message?: string;
  /** Edits that reached the server in the last flush after being offline. */
  synced?: number;
}

export interface LocalState {
  /** "Saved on this device at 23:39:12 IST" */
  savedAt: string | null;
  durable: boolean;
  /** navigator.storage.persist() result; null until asked. */
  persisted: boolean | null;
  error: string | null;
}

export interface State {
  boot: 'loading' | 'anon' | 'ready' | 'error';
  bootError?: string;
  /** Opened from this device's copy because the server could not be reached. */
  offlineBoot: boolean;
  me: MeResponse | null;
  app: ApplicationDto | null;
  pending: Pending;
  save: SaveState;
  submit: SubmitView;
  online: boolean;
  live: 'off' | 'live' | 'polling';
  /** Bumps whenever the server record may have changed (demo panel refresh). */
  serverTick: number;
  /** Bumps when a café session of this application changed (phone log). */
  handoffTick: number;
  screen: ScreenState;
  /** Set once after a restore: focus this field and scroll it into view. */
  restoreFocus: string | null;
  local: LocalState;
}

type Action =
  | { type: 'boot/anon' }
  | { type: 'boot/error'; message: string }
  | { type: 'boot/ready'; me: MeResponse; app: ApplicationDto; pending: Pending; screen: ScreenState; restoreFocus: string | null; offline: boolean }
  | { type: 'app/loaded'; app: ApplicationDto }
  | { type: 'pending'; pending: Pending }
  | { type: 'save/start' }
  | { type: 'save/ok'; app: ApplicationDto; pending: Pending; at: string; synced: number }
  | { type: 'save/fail'; offline: boolean; message: string }
  | { type: 'doc/saved'; app: ApplicationDto }
  | { type: 'submit/view'; view: SubmitView }
  | { type: 'online'; online: boolean }
  | { type: 'live'; live: State['live'] }
  | { type: 'server/tick' }
  | { type: 'handoff/tick' }
  | { type: 'screen'; screen: ScreenState }
  | { type: 'restore/done' }
  | { type: 'local'; local: Partial<LocalState> }
  | { type: 'boot/online' };

const emptyScreen = (step = 1): ScreenState => ({ step, focus: null, preview: null, panel: null });

const initial: State = {
  boot: 'loading',
  offlineBoot: false,
  me: null,
  app: null,
  pending: {},
  save: { state: 'idle' },
  submit: { phase: 'idle' },
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  live: 'off',
  serverTick: 0,
  handoffTick: 0,
  screen: emptyScreen(),
  restoreFocus: null,
  local: { savedAt: null, durable: true, persisted: null, error: null },
};

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'boot/anon':
      return { ...initial, boot: 'anon', online: s.online };
    case 'boot/error':
      return { ...s, boot: 'error', bootError: a.message };
    case 'boot/ready':
      return {
        ...s,
        boot: 'ready',
        offlineBoot: a.offline,
        me: a.me,
        app: a.app,
        pending: a.pending,
        screen: a.screen,
        restoreFocus: a.restoreFocus,
      };
    case 'app/loaded':
      return { ...s, app: a.app, serverTick: s.serverTick + 1 };
    case 'pending':
      return { ...s, pending: a.pending };
    case 'save/start':
      return { ...s, save: { ...s.save, state: 'saving' } };
    case 'save/ok':
      return {
        ...s,
        app: a.app,
        pending: a.pending,
        save: { state: 'saved', at: a.at, synced: a.synced || undefined },
        serverTick: s.serverTick + 1,
      };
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
    case 'handoff/tick':
      return { ...s, handoffTick: s.handoffTick + 1, serverTick: s.serverTick + 1 };
    case 'screen':
      return { ...s, screen: a.screen };
    case 'restore/done':
      return { ...s, restoreFocus: null };
    case 'local':
      return { ...s, local: { ...s.local, ...a.local } };
    case 'boot/online':
      return { ...s, offlineBoot: false };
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
/** With a copy on this device, do not keep the student waiting on a slow network. */
const ME_TIMEOUT_WITH_CACHE_MS = 4_000;

export function useController() {
  const [state, dispatch] = useReducer(reducer, initial);
  // Synchronous sources of truth for async code. The reducer state is their
  // render mirror; reading state after an await could see a stale render.
  const appRef = useRef<ApplicationDto | null>(null);
  const pendingRef = useRef<Pending>({});
  const screenRef = useRef<ScreenState>(emptyScreen());
  const meRef = useRef<MeResponse | null>(null);
  const submitPhase = useRef<SubmitView['phase']>('idle');
  const flowGen = useRef(0);
  const resetting = useRef<Promise<void> | null>(null);
  const handledEpoch = useRef<number | null>(null);
  const offlineBootRef = useRef(false);
  /** Edits were queued because the network was down: say "Synced N changes" once they land. */
  const queuedOffline = useRef(false);

  const flowRef = useRef<SubmitFlow | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  /** IndexedDB writes run one at a time, in order, so the last write is the latest state. */
  const writeChain = useRef<Promise<void>>(Promise.resolve());

  /** Write the outbox + screen state now: never debounced, one write in
   * flight at a time, and each write takes the latest state from the refs, so
   * a burst of keystrokes costs at most one extra write. */
  const draftWriter = useRef<{ dirty: boolean; run: Promise<void> | null }>({ dirty: false, run: null });
  const persistDraft = useCallback((): Promise<void> => {
    const w = draftWriter.current;
    w.dirty = true;
    w.run ??= (async () => {
      const store = await localStore();
      while (w.dirty) {
        w.dirty = false;
        const app = appRef.current;
        if (!app) break;
        const draft: StoredDraft = {
          applicationNo: app.applicationNo,
          epoch: app.epoch,
          pending: pendingRef.current,
          step: screenRef.current.step,
          screen: screenRef.current,
          updatedAt: Date.now(),
        };
        try {
          await store.putDraft(draft);
          dispatch({ type: 'local', local: { savedAt: nowIst(), durable: store.durable, error: null } });
        } catch (err) {
          dispatch({ type: 'local', local: { error: (err as Error).message } });
        }
      }
    })().finally(() => {
      w.run = null;
    });
    return w.run;
  }, []);

  /** Keep this device's copy of the server state, so the app opens offline. */
  const persistSession = useCallback(() => {
    const app = appRef.current;
    const me = meRef.current;
    if (!app || !me) return;
    writeChain.current = writeChain.current
      .then(async () => (await localStore()).putSession({ me, app, savedAt: Date.now() }))
      .catch(() => {});
  }, []);

  const setScreen = useCallback(
    (patch: Partial<ScreenState>) => {
      const next = { ...screenRef.current, ...patch };
      const cur = screenRef.current;
      if (next.step === cur.step && next.focus === cur.focus && next.preview === cur.preview && next.panel === cur.panel) return;
      screenRef.current = next;
      dispatch({ type: 'screen', screen: next });
      void persistDraft();
    },
    [persistDraft],
  );

  /** Apply a fetched copy without letting a stale GET undo newer local state. */
  const setApp = useCallback(
    (fetched: ApplicationDto) => {
      appRef.current = mergeApp(appRef.current, fetched);
      dispatch({ type: 'app/loaded', app: appRef.current });
      persistSession();
      return appRef.current;
    },
    [persistSession],
  );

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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      queuedOffline.current = true;
      dispatch({ type: 'save/fail', offline: true, message: 'Offline. Kept on this device.' });
      return false;
    }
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
        dispatch({ type: 'save/ok', app: nextApp, pending, at: res.savedAt.time, synced: queuedOffline.current ? edits.length : 0 });
        queuedOffline.current = false;
        persistSession();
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
        if (offline) queuedOffline.current = true;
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
  }, [persistDraft, persistSession, refetch]);

  const editField = useCallback(
    (field: string, value: string) => {
      const base = pendingRef.current[field]?.baseVersion ?? appRef.current?.fields[field]?.version ?? 0;
      pendingRef.current = { ...pendingRef.current, [field]: { value, baseVersion: base } };
      dispatch({ type: 'pending', pending: pendingRef.current });
      flowRef.current?.dismissRejection();
      if (fieldDef(field)) screenRef.current = { ...screenRef.current, focus: field };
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
      setScreen({ step, focus: null, preview: null });
      void flush();
      if (navigator.onLine) api('PUT', '/api/application/step', { step }).catch(() => {});
    },
    [flush, setScreen],
  );

  /** The URL changed the step by itself (back button, typed URL). */
  const syncStep = useCallback((step: StepNo) => setScreen({ step, focus: null, preview: null }), [setScreen]);
  const setFocus = useCallback((field: string) => setScreen({ focus: field }), [setScreen]);
  const setPreview = useCallback((preview: DocKind | null) => setScreen({ preview }), [setScreen]);
  const setPanel = useCallback((panel: ScreenState['panel']) => setScreen({ panel }), [setScreen]);
  const restoreDone = useCallback(() => dispatch({ type: 'restore/done' }), []);

  const uploadDoc = useCallback(
    async (kind: DocKind, blob: Blob): Promise<string | null> => {
      try {
        const meta = await api<DocMeta>('PUT', `/api/application/documents/${kind}`, undefined, { raw: blob, timeoutMs: 30_000 });
        const app = appRef.current;
        if (app) {
          appRef.current = { ...app, documents: { ...app.documents, [kind]: meta } };
          dispatch({ type: 'doc/saved', app: appRef.current });
          persistSession();
          // Keep the image on this device too, so its preview opens offline.
          const store = await localStore();
          await store.putDoc({ applicationNo: app.applicationNo, kind, sha256: meta.sha256, blob }).catch(() => {});
        }
        return null;
      } catch (err) {
        if (err instanceof NetworkError) return 'Upload failed: no connection. Nothing was changed; choose the image again when you are back online.';
        return (err as Error).message;
      }
    },
    [persistSession],
  );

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
          persistSession();
        }
      });
      flowRef.current = flow;
      if (app.receipt) void flow.applyReceipt(app.receipt);
      else void flow.resume();
    });
  }, [persistSession]);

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
      await store.deletePhoto(old.applicationNo);
      appRef.current = app;
      pendingRef.current = {};
      screenRef.current = emptyScreen(1);
      submitPhase.current = 'idle';
      dispatch({ type: 'boot/ready', me, app, pending: {}, screen: screenRef.current, restoreFocus: null, offline: false });
      dispatch({ type: 'submit/view', view: { phase: 'idle' } });
      persistSession();
      void persistDraft();
      startFlow(app);
      navigate('/apply/1');
    })().finally(() => {
      resetting.current = null;
    });
    return resetting.current;
  }, [startFlow, persistDraft, persistSession]);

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
    socket.on('handoff:changed', () => dispatch({ type: 'handoff/tick' }));
  }, [refetch, handleReset]);

  /** Open the application: the server's copy (or this device's, when offline)
   * with this device's unsent edits and screen state on top. */
  const open = useCallback(
    async (me: MeResponse, app: ApplicationDto, offline: boolean) => {
      const store = await localStore();
      const draft = await store.getDraft(app.applicationNo);
      const sameTake = draft !== undefined && draft.epoch === app.epoch;
      const pending = sameTake && app.status === 'draft' ? draft.pending : {};
      const screen: ScreenState = sameTake
        ? { ...emptyScreen(draft.step), ...draft.screen }
        : emptyScreen(app.currentStep);
      appRef.current = app;
      pendingRef.current = pending;
      screenRef.current = screen;
      meRef.current = me;
      handledEpoch.current = app.epoch;
      offlineBootRef.current = offline;
      if (offline) queuedOffline.current = true;
      dispatch({
        type: 'boot/ready',
        me,
        app,
        pending,
        screen,
        restoreFocus: sameTake ? screen.focus : null,
        offline,
      });
      dispatch({
        type: 'local',
        local: { durable: store.durable, savedAt: sameTake ? nowIst(new Date(draft.updatedAt)) : null },
      });
      startFlow(app);
      return { app, screen, restored: sameTake };
    },
    [startFlow],
  );

  const enter = useCallback(
    async (me: MeResponse) => {
      const app = await api<ApplicationDto>('GET', '/api/application');
      const out = await open(me, app, false);
      persistSession();
      // The server binds a socket to a sandbox at handshake, so a login
      // (possibly into a different application) always gets a fresh socket.
      socketRef.current?.close();
      socketRef.current = null;
      connectLive();
      if (Object.keys(pendingRef.current).length > 0) void flush();
      // Ask the browser not to evict this device's copy under storage pressure.
      void navigator.storage?.persist?.().then(
        (persisted) => dispatch({ type: 'local', local: { persisted } }),
        () => {},
      );
      return { app: out.app, draftStep: out.restored ? out.screen.step : null };
    },
    [connectLive, flush, open, persistSession],
  );

  /**
   * The app was opened from this device's copy; the server answers again.
   * Not a fresh open: field values merge by version (a stale GET never undoes
   * newer edits), the outbox and screen state stay as they are, and the
   * running Final Submit flow is kept unless the server's take changed.
   */
  const reconnecting = useRef<Promise<boolean> | null>(null);
  const reconnect = useCallback((): Promise<boolean> => {
    reconnecting.current ??= (async () => {
      let me: MeResponse | null;
      try {
        me = await api<MeResponse | null>('GET', '/api/me', undefined, { timeoutMs: 8_000 });
      } catch {
        return false; // still unreachable: try again later
      }
      offlineBootRef.current = false;
      dispatch({ type: 'boot/online' });
      if (!me) {
        await (await localStore()).deleteSession().catch(() => {});
        dispatch({ type: 'boot/anon' });
        return true;
      }
      if (me.applicationNo !== meRef.current?.applicationNo) {
        await enter(me); // a different login on the server: open that one properly
        return true;
      }
      meRef.current = me;
      const app = await refetch();
      if (app && app.epoch !== handledEpoch.current) await handleReset();
      connectLive();
      void flush();
      return true;
    })().finally(() => {
      reconnecting.current = null;
    });
    return reconnecting.current;
  }, [connectLive, enter, flush, handleReset, refetch]);

  const boot = useCallback(async () => {
    const store = await localStore();
    const cached = await store.getSession();
    try {
      const me = await api<MeResponse | null>('GET', '/api/me', undefined, cached ? { timeoutMs: ME_TIMEOUT_WITH_CACHE_MS } : {});
      if (!me) {
        // Logged out on the server: drop this device's copy of the session.
        if (cached) await store.deleteSession();
        dispatch({ type: 'boot/anon' });
        return;
      }
      await enter(me);
    } catch (err) {
      if (err instanceof NetworkError && cached) {
        // No network: open from this device's copy. Edits queue in the outbox.
        await open(cached.me, cached.app, true);
        return;
      }
      if (err instanceof ApiError && err.status === 401) dispatch({ type: 'boot/anon' });
      else dispatch({ type: 'boot/error', message: (err as Error).message });
    }
  }, [enter, open]);

  const logout = useCallback(async () => {
    const saved = await flush().catch(() => false);
    const unsent = Object.keys(pendingRef.current).length;
    const no = appRef.current?.applicationNo;
    const open = no ? (await (await localStore()).intentsFor(no)).filter((i) => i.status === 'pending').length : 0;
    // Logging out clears this device (it may be shared), so never drop unsent
    // work, or a Final Submit whose answer is not known yet, silently.
    const warnings: string[] = [];
    if (!saved && unsent > 0) warnings.push(`${unsent === 1 ? '1 change has' : `${unsent} changes have`} not reached the server yet`);
    if (open > 0) warnings.push('a Final Submit attempt has not been confirmed yet (log in again on any device to see its outcome)');
    if (warnings.length > 0 && !confirm(`${warnings.join(', and ')}. Logging out deletes this from this device. Log out anyway?`)) return;
    await api('POST', '/api/auth/logout', {}).catch(() => {});
    if (no) await (await localStore()).clearApplication(no).catch(() => {});
    socketRef.current?.close();
    socketRef.current = null;
    flowRef.current?.dispose();
    flowRef.current = null;
    appRef.current = null;
    pendingRef.current = {};
    meRef.current = null;
    dispatch({ type: 'boot/anon' });
    navigate('/');
  }, [flush]);

  // Boot once.
  useEffect(() => {
    void boot();
    return () => {
      socketRef.current?.close();
      socketRef.current = null;
      flowRef.current?.dispose();
    };
  }, [boot]);

  // Online/offline: send queued edits when the network comes back. If the app
  // was opened offline, open it properly now (session check, socket, flush).
  useEffect(() => {
    const on = () => {
      dispatch({ type: 'online', online: true });
      if (offlineBootRef.current) void reconnect();
      else void flush();
    };
    const off = () => dispatch({ type: 'online', online: false });
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [reconnect, flush]);

  // Opened from this device's copy while the browser says it is ONLINE (a slow
  // or broken network, a 502): no 'online' event will come, so keep trying.
  const retryWanted = state.boot === 'ready' && state.offlineBoot && state.online;
  useEffect(() => {
    if (!retryWanted) return;
    const t = setInterval(() => void reconnect(), 5_000);
    return () => clearInterval(t);
  }, [retryWanted, reconnect]);

  // Fallback when the socket is down: poll so another device's submit still shows up.
  const pollWanted = state.boot === 'ready' && state.live !== 'live' && state.app?.status === 'draft' && state.online;
  useEffect(() => {
    if (!pollWanted) return;
    const t = setInterval(() => void refetch(), POLL_MS);
    return () => clearInterval(t);
  }, [pollWanted, refetch]);

  const actions = useMemo(
    () => ({
      enter,
      editField,
      flush,
      goToStep,
      syncStep,
      setFocus,
      setPreview,
      setPanel,
      restoreDone,
      uploadDoc,
      finalSubmit,
      checkNow,
      logout,
      refetch,
      handleReset,
    }),
    [enter, editField, flush, goToStep, syncStep, setFocus, setPreview, setPanel, restoreDone, uploadDoc, finalSubmit, checkNow, logout, refetch, handleReset],
  );
  return { state, actions };
}

export type Controller = ReturnType<typeof useController>;
