// One store for the whole app (useReducer, no state library) plus the
// side effects around it: the outbox and sync, IndexedDB capture, live push,
// heartbeats, conflicts, the resume offer, and Final Submit.
//
// Every change is written to IndexedDB at once (form edits, the step, the
// focused field and caret, an open preview or panel), so a killed tab, a
// crash or a reboot reopens exactly where the student was, with or without a
// network. Edits go to the server as an ordered log with ids made here, so a
// retry after a lost reply can never apply anything twice.

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  ApplicationChanged,
  ApplicationDto,
  DevicesResponse,
  DocMeta,
  HeartbeatRequest,
  MeResponse,
  Receipt,
  ResolveConflictResponse,
  ResumeOffer,
  SaveEditsResponse,
} from '../../../../shared/api.ts';
import { DOCS, FIELDS, fieldDef, type DocKind, type FormSnapshot, type StepNo } from '../../../../shared/form.ts';
import { ApiError, NetworkError, api } from '../lib/api.ts';
import { localStore, type ScreenState, type StoredDraft } from '../lib/idb.ts';
import { navigate } from '../lib/router.ts';
import { nowIst } from '../lib/time.ts';
import { SubmitFlow, browserFlowDeps, type SubmitView } from '../submit/flow.ts';
import { mergeApp, mergeFields } from './merge.ts';
import { addEdit, oldestMadeAt, pendingOf, takeBatch, wire, type OutboxOp } from './outbox.ts';

type Pending = Record<string, { value: string }>;

export interface SaveState {
  state: 'idle' | 'saving' | 'saved' | 'offline' | 'error';
  /** "23:39:12 IST" */
  at?: string;
  message?: string;
  /** Changes that reached the server in the last sync after being offline. */
  synced?: number;
  /** Edits of the last sync that were held because another device changed the same field. */
  held?: number;
}

export interface LocalState {
  /** "Saved on this device at 23:39:12 IST" */
  savedAt: string | null;
  durable: boolean;
  /** navigator.storage.persist() result; null until asked. */
  persisted: boolean | null;
  error: string | null;
}

export interface RestoreFocus {
  field: string;
  caret: number | null;
}

export interface State {
  boot: 'loading' | 'anon' | 'ready' | 'error';
  bootError?: string;
  /** Opened from this device's copy because the server could not be reached. */
  offlineBoot: boolean;
  me: MeResponse | null;
  app: ApplicationDto | null;
  /** Newest unsent value per field (what the form shows on top of the server's). */
  pending: Pending;
  /** Ops in the outbox (at most 500). */
  outbox: number;
  save: SaveState;
  submit: SubmitView;
  online: boolean;
  live: 'off' | 'live' | 'polling';
  /** Bumps whenever the server record may have changed (demo panel refresh). */
  serverTick: number;
  /** Bumps when a café session of this application changed (phone log). */
  handoffTick: number;
  screen: ScreenState;
  /** Set once after a restore or a resume: focus this field and scroll it into view. */
  restoreFocus: RestoreFocus | null;
  local: LocalState;
  /** Fields another device changed while this one was open: who and when. */
  remote: Record<string, { by: string; at: string }>;
  /** This application's devices, as the server last reported them. */
  devices: DevicesResponse | null;
  /** "You were on step 5 on Laptop…": shown until answered. */
  resume: ResumeOffer | null;
  /** Bumps on Resume, so screens reload what the other device left on the server (the crop). */
  resumeTick: number;
  notice: { text: string; tone: 'info' | 'warn' } | null;
}

type Action =
  | { type: 'boot/anon' }
  | { type: 'boot/error'; message: string }
  | { type: 'boot/ready'; me: MeResponse; app: ApplicationDto; pending: Pending; outbox: number; screen: ScreenState; restoreFocus: RestoreFocus | null; offline: boolean }
  | { type: 'app/loaded'; app: ApplicationDto }
  | { type: 'pending'; pending: Pending; outbox: number }
  | { type: 'save/start' }
  | { type: 'save/ok'; app: ApplicationDto; pending: Pending; outbox: number; at: string; synced: number; held: number }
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
  | { type: 'boot/online' }
  | { type: 'remote'; app: ApplicationDto; remote: State['remote'] }
  | { type: 'devices'; devices: DevicesResponse }
  | { type: 'resume/offer'; offer: ResumeOffer | null }
  | { type: 'resume/apply'; screen: ScreenState; restoreFocus: RestoreFocus | null }
  | { type: 'notice'; notice: State['notice'] };

const emptyScreen = (step = 1): ScreenState => ({ step, focus: null, caret: null, preview: null, panel: null });
const sameScreen = (a: ScreenState, b: ScreenState) =>
  a.step === b.step && a.focus === b.focus && a.caret === b.caret && a.preview === b.preview && a.panel === b.panel;

const initial: State = {
  boot: 'loading',
  offlineBoot: false,
  me: null,
  app: null,
  pending: {},
  outbox: 0,
  save: { state: 'idle' },
  submit: { phase: 'idle' },
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  live: 'off',
  serverTick: 0,
  handoffTick: 0,
  screen: emptyScreen(),
  restoreFocus: null,
  local: { savedAt: null, durable: true, persisted: null, error: null },
  remote: {},
  devices: null,
  resume: null,
  resumeTick: 0,
  notice: null,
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
        outbox: a.outbox,
        screen: a.screen,
        restoreFocus: a.restoreFocus,
        remote: {},
        resume: null,
      };
    case 'app/loaded':
      return { ...s, app: a.app, serverTick: s.serverTick + 1 };
    case 'pending':
      return { ...s, pending: a.pending, outbox: a.outbox };
    case 'save/start':
      return { ...s, save: { ...s.save, state: 'saving' } };
    case 'save/ok':
      return {
        ...s,
        app: a.app,
        pending: a.pending,
        outbox: a.outbox,
        save: { state: 'saved', at: a.at, synced: a.synced || undefined, held: a.held || undefined },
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
    case 'remote':
      return { ...s, app: a.app, remote: a.remote, serverTick: s.serverTick + 1 };
    case 'devices':
      return { ...s, devices: a.devices };
    case 'resume/offer':
      return { ...s, resume: a.offer };
    case 'resume/apply':
      return { ...s, resume: null, screen: a.screen, restoreFocus: a.restoreFocus, resumeTick: s.resumeTick + 1 };
    case 'notice':
      return { ...s, notice: a.notice };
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
/** Small "I am here, N changes are waiting, I am on step 5" messages. */
const HEARTBEAT_MS = 10_000;
/** After a screen or outbox change, tell the other devices soon (not on every keystroke). */
const HEARTBEAT_SOON_MS = 800;
/** A caret-only move (typing, arrow keys) is reported more lazily. */
const HEARTBEAT_CARET_MS = 2_500;
/** Sends that failed while the browser says online (flaky network, server down): try again. */
const RETRY_MS = 5_000;
/** With a copy on this device, do not keep the student waiting on a slow network. */
const ME_TIMEOUT_WITH_CACHE_MS = 4_000;

const distinct = (xs: string[]) => new Set(xs).size;

export function useController() {
  const [state, dispatch] = useReducer(reducer, initial);
  // Synchronous sources of truth for async code. The reducer state is their
  // render mirror; reading state after an await could see a stale render.
  const appRef = useRef<ApplicationDto | null>(null);
  const opsRef = useRef<OutboxOp[]>([]);
  const pendingRef = useRef<Pending>({});
  /** Ops sent and not yet answered: never changed or merged. */
  const inFlight = useRef<Set<string>>(new Set());
  const screenRef = useRef<ScreenState>(emptyScreen());
  /** When this device's screen state last changed (0: never, e.g. a fresh login). */
  const screenAtRef = useRef(0);
  /** The newest resume offer answered on this device (Resume or Stay here). */
  const resumeSeenRef = useRef(0);
  const resumeRef = useRef<ResumeOffer | null>(null);
  /** Look at the resume offer in the next devices reply (after open, return to the tab, reconnect). */
  const resumeCheck = useRef(false);
  const remoteRef = useRef<State['remote']>({});
  const meRef = useRef<MeResponse | null>(null);
  const submitPhase = useRef<SubmitView['phase']>('idle');
  const flowGen = useRef(0);
  const resetting = useRef<Promise<void> | null>(null);
  const handledEpoch = useRef<number | null>(null);
  const offlineBootRef = useRef(false);
  /** Edits were queued because the network was down: say "Synced N changes" once they land. */
  const queuedOffline = useRef(false);
  /** Conflict ids known to be settled (here or anywhere): a late, older list
   * (a push after a newer reply, a slow GET) must not bring them back. */
  const closedIds = useRef<Set<string>>(new Set());

  const flowRef = useRef<SubmitFlow | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hbTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  /** IndexedDB writes run one at a time, in order, so the last write is the latest state. */
  const writeChain = useRef<Promise<void>>(Promise.resolve());

  const socketHeader = (): Record<string, string> => {
    const id = socketRef.current?.id;
    return id ? { 'X-Socket-Id': id } : {};
  };
  /** Take the server's conflict list, minus anything already known settled. */
  const withConflicts = (app: ApplicationDto, list: { conflicts: ApplicationDto['conflicts']; closedConflicts?: string[] }): ApplicationDto => {
    for (const id of list.closedConflicts ?? []) closedIds.current.add(id);
    return { ...app, conflicts: list.conflicts.filter((c) => !closedIds.current.has(c.id)) };
  };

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
          ops: opsRef.current,
          step: screenRef.current.step,
          screen: screenRef.current,
          screenAt: screenAtRef.current || undefined,
          resumeSeenAt: resumeSeenRef.current || undefined,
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

  const setOps = useCallback((ops: OutboxOp[]) => {
    opsRef.current = ops;
    pendingRef.current = pendingOf(ops);
    dispatch({ type: 'pending', pending: pendingRef.current, outbox: ops.length });
  }, []);

  // --- Devices: heartbeat, presence, the resume offer -------------------------

  const gotDevices = useCallback((res: DevicesResponse) => {
    dispatch({ type: 'devices', devices: res });
    if (!resumeCheck.current) return;
    resumeCheck.current = false;
    // The server only offers a screen newer than this device's own last move
    // (both on its clock). Skip one already answered here, or one that would
    // change nothing.
    const offer = res.resume;
    if (!offer || appRef.current?.status === 'submitted') return;
    if (Date.parse(offer.at.iso) <= resumeSeenRef.current) return;
    if (sameScreen({ ...offer.screen }, screenRef.current)) return;
    resumeRef.current = offer;
    dispatch({ type: 'resume/offer', offer });
  }, []);

  const heartbeatNow = useCallback(async () => {
    const app = appRef.current;
    if (!app || !meRef.current || offlineBootRef.current || navigator.onLine === false) return;
    const store = await localStore();
    const photo = await store.getPhoto(app.applicationNo).catch(() => undefined);
    const photoWaiting = !!photo && photo.epoch === app.epoch && (!photo.workingSynced || !photo.cropSynced);
    const fields = Object.keys(pendingRef.current).length;
    const times = [oldestMadeAt(opsRef.current), photoWaiting ? photo.updatedAt : null].filter((t): t is number => t !== null);
    const body: HeartbeatRequest = {
      pending: fields + (photoWaiting ? 1 : 0),
      pendingSince: times.length ? Math.min(...times) : null,
      note: photoWaiting ? 'photo' : null,
      // A device that has not moved yet has nothing to offer the others.
      screen: screenAtRef.current ? screenRef.current : null,
      screenAt: screenAtRef.current || null,
      sentAt: Date.now(),
    };
    try {
      gotDevices(await api<DevicesResponse>('POST', '/api/devices/heartbeat', body, { headers: socketHeader(), timeoutMs: 8_000 }));
    } catch {
      // Silent for now: the other devices will say "may have", which is the truth.
    }
  }, [gotDevices]);

  const heartbeatSoon = useCallback(
    (delay: number = HEARTBEAT_SOON_MS) => {
      if (hbTimer.current) clearTimeout(hbTimer.current);
      hbTimer.current = setTimeout(() => void heartbeatNow(), delay);
    },
    [heartbeatNow],
  );

  const fetchDevices = useCallback(async () => {
    try {
      gotDevices(await api<DevicesResponse>('GET', '/api/devices', undefined, { timeoutMs: 8_000 }));
    } catch {
      // The next heartbeat tries again.
    }
  }, [gotDevices]);

  const setScreen = useCallback(
    (patch: Partial<ScreenState>) => {
      const next = { ...screenRef.current, ...patch };
      if (next.focus === null) next.caret = null;
      const prev = screenRef.current;
      if (sameScreen(next, prev)) return;
      screenRef.current = next;
      screenAtRef.current = Date.now();
      dispatch({ type: 'screen', screen: next });
      void persistDraft();
      heartbeatSoon(sameScreen({ ...next, caret: prev.caret }, prev) ? HEARTBEAT_CARET_MS : HEARTBEAT_SOON_MS);
    },
    [persistDraft, heartbeatSoon],
  );

  /** Apply a fetched copy without letting a stale GET undo newer local state. */
  const setApp = useCallback(
    (fetched: ApplicationDto) => {
      const merged = mergeApp(appRef.current, fetched);
      appRef.current = withConflicts(merged, { conflicts: merged.conflicts, closedConflicts: fetched.closedConflicts });
      dispatch({ type: 'app/loaded', app: appRef.current });
      persistSession();
      return appRef.current;
    },
    [persistSession],
  );

  const handleResetRef = useRef<() => Promise<void>>(async () => {});

  const refetch = useCallback(async () => {
    try {
      const app = setApp(await api<ApplicationDto>('GET', '/api/application'));
      // A demo reset this device did not hear about (no socket at the time):
      // start the new take properly, so old-take edits are dropped, not sent.
      if (handledEpoch.current !== null && app.epoch !== handledEpoch.current) void handleResetRef.current();
      if (app.receipt) await flowRef.current?.applyReceipt(app.receipt);
      return app;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) dispatch({ type: 'boot/anon' });
      return null;
    }
  }, [setApp]);

  // --- The outbox -----------------------------------------------------------

  /** The latest flush, for the next round of a big outbox. */
  const flushRef = useRef<() => Promise<boolean>>(async () => false);

  /** Send the outbox. Resolves true when nothing is left unsent. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    while (saving.current) await saving.current;
    const app0 = appRef.current;
    if (!app0 || app0.status === 'submitted') return opsRef.current.length === 0;
    // The oldest ops that fit in one request; the rest follow in the next round.
    const batch = takeBatch(opsRef.current);
    if (batch.length === 0) return true;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      queuedOffline.current = true;
      dispatch({ type: 'save/fail', offline: true, message: 'Offline. Kept on this device.' });
      return false;
    }
    const sent = new Set(batch.map((o) => o.id));
    const more = batch.length < opsRef.current.length;
    const wasOffline = queuedOffline.current || batch.some((o) => o.offline);
    // The take these edits were made in (not whatever a GET just brought in).
    const epoch = handledEpoch.current ?? app0.epoch;
    const run = (async () => {
      dispatch({ type: 'save/start' });
      for (const id of sent) inFlight.current.add(id);
      // From now on these ids may exist on the server: never change them
      // (kept in IndexedDB too, in case this tab dies before the answer).
      opsRef.current = opsRef.current.map((o) => (sent.has(o.id) && !o.sent ? { ...o, sent: true } : o));
      void persistDraft();
      try {
        const res = await api<SaveEditsResponse>(
          'POST',
          '/api/application/edits',
          { epoch, edits: batch.map(wire), sentAt: Date.now() },
          { headers: socketHeader(), timeoutMs: 20_000 },
        );
        const app = appRef.current ?? app0;
        const nextApp = withConflicts(mergeFields(app, res.fields), res);
        appRef.current = nextApp;
        // Every op of the batch has an answer now (applied, same, held, or
        // invalid): the server owns them. Newer edits stay in the outbox.
        const rest = opsRef.current.filter((o) => !sent.has(o.id));
        opsRef.current = rest;
        pendingRef.current = pendingOf(rest);
        const went = res.results.filter((r) => r.outcome === 'applied' || r.outcome === 'same').map((r) => r.field);
        const held = res.results.filter((r) => r.outcome === 'conflict' && !r.replay).length;
        const refused = [...new Set(res.results.filter((r) => r.outcome === 'invalid' && !r.replay).map((r) => fieldDef(r.field)?.label ?? 'an unknown field'))];
        dispatch({
          type: 'save/ok',
          app: nextApp,
          pending: pendingRef.current,
          outbox: rest.length,
          at: res.savedAt.time,
          synced: wasOffline ? distinct(went) : 0,
          held,
        });
        if (refused.length > 0) {
          // The field goes back to its last saved value, so say which and why.
          dispatch({
            type: 'notice',
            notice: {
              tone: 'warn',
              text: `Not saved: the server refused the value for ${refused.join(', ')}: wrong format or too long. The form shows the last saved value.`,
            },
          });
        }
        queuedOffline.current = false;
        persistSession();
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 423) {
          // Submitted from another device: the form is locked. The server
          // logged these edits; they leave the outbox and the student is told.
          setOps(opsRef.current.filter((o) => !sent.has(o.id)));
          dispatch({ type: 'notice', notice: { tone: 'warn', text: `${err.message} ${distinct(batch.map((o) => o.field))} change(s) made on this device were not applied; they are kept in the server log.` } });
          await refetch();
          return true;
        }
        if (err instanceof ApiError && err.code === 'stale_epoch') {
          await handleResetRef.current();
          return true;
        }
        if (err instanceof ApiError && err.status === 401) {
          dispatch({ type: 'boot/anon' });
          return false;
        }
        if (err instanceof ApiError && err.status === 400) {
          // A malformed batch would block every later edit: drop it, say so.
          setOps(opsRef.current.filter((o) => !sent.has(o.id)));
          dispatch({ type: 'save/fail', offline: false, message: `Some changes could not be saved: ${err.message}` });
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
      } finally {
        for (const id of sent) inFlight.current.delete(id);
      }
    })();
    saving.current = run;
    const ok = await run;
    saving.current = null;
    await persistDraft();
    heartbeatSoon();
    // A big outbox goes in several requests.
    if (ok && more && opsRef.current.length > 0) return flushRef.current();
    return ok && opsRef.current.length === 0;
  }, [persistDraft, persistSession, refetch, setOps, heartbeatSoon]);
  useLayoutEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  const editField = useCallback(
    (field: string, value: string) => {
      const offline = navigator.onLine === false || offlineBootRef.current || queuedOffline.current;
      setOps(
        addEdit(
          opsRef.current,
          {
            field,
            value,
            knownVersion: appRef.current?.fields[field]?.version ?? 0,
            now: Date.now(),
            offline,
            newId: () => crypto.randomUUID(),
          },
          inFlight.current,
        ),
      );
      if (remoteRef.current[field]) {
        const rest = { ...remoteRef.current };
        delete rest[field];
        remoteRef.current = rest;
        if (appRef.current) dispatch({ type: 'remote', app: appRef.current, remote: rest });
      }
      flowRef.current?.dismissRejection();
      if (fieldDef(field)) {
        screenRef.current = { ...screenRef.current, focus: field };
        screenAtRef.current = Date.now();
      }
      void persistDraft();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
    },
    [flush, persistDraft, setOps],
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
  const syncStep = useCallback(
    (step: StepNo) => {
      if (screenRef.current.step === step) return; // e.g. a Resume moved the screen first
      setScreen({ step, focus: null, preview: null });
    },
    [setScreen],
  );
  const setFocus = useCallback((field: string, caret: number | null = null) => setScreen({ focus: field, caret }), [setScreen]);
  const setPreview = useCallback((preview: DocKind | null) => setScreen({ preview }), [setScreen]);
  const setPanel = useCallback((panel: ScreenState['panel']) => setScreen({ panel }), [setScreen]);
  const restoreDone = useCallback(() => dispatch({ type: 'restore/done' }), []);
  const dismissNotice = useCallback(() => dispatch({ type: 'notice', notice: null }), []);

  /** "Resume where you were on Laptop": take that device's screen state. */
  const resume = useCallback(() => {
    const offer = resumeRef.current;
    if (!offer) return;
    resumeRef.current = null;
    resumeSeenRef.current = Date.parse(offer.at.iso);
    const screen: ScreenState = { ...offer.screen };
    screenRef.current = screen;
    screenAtRef.current = Date.now();
    dispatch({ type: 'resume/apply', screen, restoreFocus: screen.focus ? { field: screen.focus, caret: screen.caret } : null });
    navigate(`/apply/${screen.step}`);
    void persistDraft();
    heartbeatSoon();
  }, [persistDraft, heartbeatSoon]);

  const dismissResume = useCallback(() => {
    const offer = resumeRef.current;
    resumeRef.current = null;
    if (offer) resumeSeenRef.current = Date.parse(offer.at.iso);
    dispatch({ type: 'resume/offer', offer: null });
    void persistDraft();
  }, [persistDraft]);

  /** The student chose one of the two values of a conflict. */
  const resolveConflict = useCallback(
    async (id: string, keep: 'held' | 'current', currentVersion: number): Promise<string | null> => {
      try {
        const res = await api<ResolveConflictResponse>(
          'POST',
          `/api/application/conflicts/${id}/resolve`,
          { keep, currentVersion },
          { headers: socketHeader() },
        );
        closedIds.current.add(id);
        const app = appRef.current;
        if (app) {
          appRef.current = withConflicts(mergeFields(app, res.fields), res);
          dispatch({ type: 'app/loaded', app: appRef.current });
          persistSession();
        }
        dispatch({ type: 'notice', notice: { tone: 'info', text: res.message } });
        return null;
      } catch (err) {
        // Already settled elsewhere, or the value moved: show the server's truth.
        if (err instanceof ApiError && err.status === 409) {
          if (err.code === 'already_resolved') closedIds.current.add(id);
          await refetch();
        }
        return (err as Error).message;
      }
    },
    [persistSession, refetch],
  );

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
    // The Final Submit state belongs to ONE application's flow, so it starts
    // over with every flow: the new flow says "reached" or "checking" itself
    // (a receipt, a pending attempt). A previous application's "reached" kept
    // here made the guard in finalSubmit ignore every click after Log out and a
    // new login in the same page, and showed the old receipt on an application
    // opened without logging out (brief 09, e2e/qa08-step6-first-click.spec.ts).
    submitPhase.current = 'idle';
    dispatch({ type: 'submit/view', view: { phase: 'idle' } });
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
      opsRef.current = [];
      pendingRef.current = {};
      remoteRef.current = {};
      closedIds.current.clear();
      screenRef.current = emptyScreen(1);
      screenAtRef.current = 0;
      resumeRef.current = null;
      dispatch({ type: 'boot/ready', me, app, pending: {}, outbox: 0, screen: screenRef.current, restoreFocus: null, offline: false });
      persistSession();
      void persistDraft();
      startFlow(app); // also starts the Final Submit state over (idle)
      navigate('/apply/1');
    })().finally(() => {
      resetting.current = null;
    });
    return resetting.current;
  }, [startFlow, persistDraft, persistSession]);
  useLayoutEffect(() => {
    handleResetRef.current = handleReset;
  }, [handleReset]);

  /** Another device saved: show its values live, except where this device has unsent edits of its own. */
  const applyRemote = useCallback(
    (p: ApplicationChanged) => {
      const app = appRef.current;
      if (!app) return;
      const merged = withConflicts(mergeFields(app, p.fields), p);
      const remote = { ...remoteRef.current };
      const mine = p.byDeviceId === meRef.current?.device.id;
      for (const [field, st] of Object.entries(p.fields)) {
        if (mine || field in pendingRef.current || merged.fields[field]?.version !== st.version) continue;
        remote[field] = { by: p.by, at: p.at.time };
      }
      appRef.current = merged;
      remoteRef.current = remote;
      dispatch({ type: 'remote', app: merged, remote });
      persistSession();
    },
    [persistSession],
  );

  const connectLive = useCallback(() => {
    if (socketRef.current) return;
    const socket = io({ withCredentials: true });
    socketRef.current = socket;
    socket.on('connect', () => {
      dispatch({ type: 'live', live: 'live' });
      void refetch(); // catch anything missed while disconnected
      void fetchDevices();
    });
    socket.on('disconnect', () => dispatch({ type: 'live', live: 'polling' }));
    socket.on('connect_error', () => dispatch({ type: 'live', live: 'polling' }));
    socket.on('application:submitted', (receipt: Receipt) => {
      void flowRef.current?.applyReceipt(receipt);
      void refetch();
    });
    socket.on('application:changed', (p: ApplicationChanged) => applyRemote(p));
    socket.on('devices:changed', () => void fetchDevices());
    socket.on('application:reset', () => void handleReset());
    socket.on('handoff:changed', () => dispatch({ type: 'handoff/tick' }));
  }, [refetch, handleReset, applyRemote, fetchDevices]);

  /** Open the application: the server's copy (or this device's, when offline)
   * with this device's unsent edits and screen state on top. */
  const open = useCallback(
    async (me: MeResponse, fetched: ApplicationDto, offline: boolean) => {
      const app: ApplicationDto = { ...fetched, conflicts: fetched.conflicts ?? [] };
      const store = await localStore();
      const draft = await store.getDraft(app.applicationNo);
      const sameTake = draft !== undefined && draft.epoch === app.epoch;
      const ops = sameTake && app.status === 'draft' ? draft.ops : [];
      const screen: ScreenState = sameTake
        ? { ...emptyScreen(draft.step), ...draft.screen }
        : emptyScreen(app.currentStep);
      appRef.current = app;
      opsRef.current = ops;
      pendingRef.current = pendingOf(ops);
      inFlight.current.clear();
      remoteRef.current = {};
      screenRef.current = screen;
      // When the student last moved HERE (0: not yet). Opening or reloading is not moving.
      screenAtRef.current = sameTake ? (draft.screenAt ?? 0) : 0;
      resumeSeenRef.current = sameTake ? (draft.resumeSeenAt ?? 0) : 0;
      resumeRef.current = null;
      resumeCheck.current = true;
      meRef.current = me;
      handledEpoch.current = app.epoch;
      offlineBootRef.current = offline;
      if (offline) queuedOffline.current = true;
      dispatch({
        type: 'boot/ready',
        me,
        app,
        pending: pendingRef.current,
        outbox: ops.length,
        screen,
        restoreFocus: sameTake && screen.focus ? { field: screen.focus, caret: screen.caret } : null,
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
      if (opsRef.current.length > 0) void flush();
      void heartbeatNow();
      // Ask the browser not to evict this device's copy under storage pressure.
      void navigator.storage?.persist?.().then(
        (persisted) => dispatch({ type: 'local', local: { persisted } }),
        () => {},
      );
      return { app: out.app, draftStep: out.restored ? out.screen.step : null };
    },
    [connectLive, flush, open, persistSession, heartbeatNow],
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
      resumeCheck.current = true;
      void heartbeatNow();
      return true;
    })().finally(() => {
      reconnecting.current = null;
    });
    return reconnecting.current;
  }, [connectLive, enter, flush, handleReset, refetch, heartbeatNow]);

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
    opsRef.current = [];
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
      if (hbTimer.current) clearTimeout(hbTimer.current);
    };
  }, [boot]);

  // Online/offline: send queued edits when the network comes back. If the app
  // was opened offline, open it properly now (session check, socket, flush).
  useEffect(() => {
    const on = () => {
      dispatch({ type: 'online', online: true });
      if (offlineBootRef.current) void reconnect();
      else {
        void flush();
        resumeCheck.current = true;
        void heartbeatNow();
      }
    };
    const off = () => dispatch({ type: 'online', online: false });
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [reconnect, flush, heartbeatNow]);

  // Back to this tab after a while (another device may have moved on): look
  // at the resume offer again.
  useEffect(() => {
    const vis = () => {
      if (document.visibilityState !== 'visible' || !appRef.current) return;
      resumeCheck.current = true;
      void heartbeatNow();
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [heartbeatNow]);

  // Opened from this device's copy while the browser says it is ONLINE (a slow
  // or broken network, a 502): no 'online' event will come, so keep trying.
  const retryWanted = state.boot === 'ready' && state.offlineBoot && state.online;
  useEffect(() => {
    if (!retryWanted) return;
    const t = setInterval(() => void reconnect(), 5_000);
    return () => clearInterval(t);
  }, [retryWanted, reconnect]);

  // Edits that did not get through while the browser says online (a flaky
  // network, a timeout): try again every few seconds.
  const resendWanted = state.boot === 'ready' && !state.offlineBoot && state.online && state.outbox > 0 && (state.save.state === 'offline' || state.save.state === 'error');
  useEffect(() => {
    if (!resendWanted) return;
    const t = setInterval(() => void flush(), RETRY_MS);
    return () => clearInterval(t);
  }, [resendWanted, flush]);

  // Heartbeat: presence, the unsynced count, the screen state.
  const beating = state.boot === 'ready' && !state.offlineBoot && state.online;
  useEffect(() => {
    if (!beating) return;
    const t = setInterval(() => void heartbeatNow(), HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [beating, heartbeatNow]);

  // Fallback when the socket is down: poll so another device's edits, conflicts and submit still show up.
  const pollWanted = state.boot === 'ready' && state.live !== 'live' && state.app?.status === 'draft' && state.online && !state.offlineBoot;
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
      resume,
      dismissResume,
      resolveConflict,
      dismissNotice,
      /** The photo draft changed or synced: report it with the next heartbeat. */
      photoChanged: () => heartbeatSoon(),
    }),
    [enter, editField, flush, goToStep, syncStep, setFocus, setPreview, setPanel, restoreDone, uploadDoc, finalSubmit, checkNow, logout, refetch, handleReset, resume, dismissResume, resolveConflict, dismissNotice, heartbeatSoon],
  );
  return { state, actions };
}

export type Controller = ReturnType<typeof useController>;
