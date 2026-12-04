// Everything this device knows, in IndexedDB, in layers:
//
//   intents   Final Submit attempts, written BEFORE the request leaves
//   drafts    the outbox (an ordered log of edits the server has not
//             acknowledged, at most 500) plus screen state: step, focused
//             field and caret, open preview, open panel
//   session   the last server copy (who is logged in, the application), so the
//             app can open with no network at all
//   photos    the photo being cropped: the working copy (written when it changes)
//   photoCrops  its crop box and size readout (small; written on every move)
//   docs      document images already seen, so previews open offline
//
// Budget: at most 10 MB per application. The outbox holds at most 500 edits.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ApplicationDto, CropBox, CropReadout, MeResponse, ScreenSnapshot } from '../../../../shared/api.ts';
import type { DocKind, FormSnapshot } from '../../../../shared/form.ts';
import { OUTBOX_CAP, fromLegacy, type OutboxOp } from '../state/outbox.ts';

export const APP_BUDGET_BYTES = 10 * 1024 * 1024;
export { OUTBOX_CAP };

/** A Final Submit attempt, written BEFORE the request leaves the device. */
export interface StoredIntent {
  intentId: string;
  applicationNo: string;
  epoch: number;
  hash: string;
  snapshot: FormSnapshot;
  createdAt: number;
  status: 'pending' | 'resolved';
  outcome?: string;
}

/** Where the student was, restored after a crash, a closed tab or a reboot,
 * and reported to the student's other devices for the resume card. */
export type ScreenState = ScreenSnapshot;

/** Edits not yet acknowledged by the server, plus where the user was. */
export interface StoredDraft {
  applicationNo: string;
  epoch: number;
  /** The outbox, oldest first. */
  ops: OutboxOp[];
  step: number;
  screen?: ScreenState;
  /** When the screen state last changed on this device. */
  screenAt?: number;
  /** The newest resume offer from another device that was answered here. */
  resumeSeenAt?: number;
  updatedAt: number;
}

/** What an M2 build stored: one entry per field instead of a log. */
type LegacyDraft = Omit<StoredDraft, 'ops'> & { ops?: OutboxOp[]; pending?: Record<string, { value: string; baseVersion: number }> };

function upgradeDraft(d: LegacyDraft | undefined): StoredDraft | undefined {
  if (!d) return undefined;
  if (Array.isArray(d.ops)) return d as StoredDraft;
  const { pending, ...rest } = d;
  // An M2 draft's screen state is as old as its last write.
  return { ...rest, ops: fromLegacy(pending ?? {}, d.updatedAt, () => crypto.randomUUID()), screenAt: d.screen ? d.updatedAt : undefined };
}

export interface StoredSession {
  key: 'current';
  me: MeResponse;
  app: ApplicationDto;
  savedAt: number;
}

/** The photo being cropped ("temporary calculations"): the working copy... */
export interface StoredPhotoWorking {
  applicationNo: string;
  epoch: number;
  working: Blob;
  workingSha256: string;
  width: number;
  height: number;
  /** The server has this working copy. */
  workingSynced: boolean;
  updatedAt: number;
}

/** ...and, in its own small record, the crop box and readout. Dragging the box
 * rewrites only this, never the ~200 KB image. */
export interface StoredPhotoCrop {
  applicationNo: string;
  epoch: number;
  workingSha256: string;
  crop: CropBox | null;
  readout: CropReadout | null;
  /** The server has this crop box. */
  cropSynced: boolean;
  updatedAt: number;
}

export type StoredPhoto = StoredPhotoWorking & Omit<StoredPhotoCrop, 'workingSha256'>;

export interface StoredDoc {
  key: string;
  applicationNo: string;
  kind: DocKind;
  sha256: string;
  blob: Blob;
}

interface FsDb extends DBSchema {
  intents: { key: string; value: StoredIntent; indexes: { byApp: string } };
  drafts: { key: string; value: StoredDraft };
  session: { key: string; value: StoredSession };
  photos: { key: string; value: StoredPhotoWorking };
  photoCrops: { key: string; value: StoredPhotoCrop };
  docs: { key: string; value: StoredDoc; indexes: { byApp: string } };
}

export class BudgetError extends Error {}

export interface LocalStore {
  durable: boolean;
  putIntent(i: StoredIntent): Promise<void>;
  intentsFor(applicationNo: string): Promise<StoredIntent[]>;
  deleteIntent(intentId: string): Promise<void>;
  putDraft(d: StoredDraft): Promise<void>;
  getDraft(applicationNo: string): Promise<StoredDraft | undefined>;
  deleteDraft(applicationNo: string): Promise<void>;
  putSession(s: Omit<StoredSession, 'key'>): Promise<void>;
  getSession(): Promise<StoredSession | undefined>;
  deleteSession(): Promise<void>;
  /** The working image: budget-checked, written only when the image changes. */
  putPhotoWorking(p: StoredPhotoWorking): Promise<void>;
  /** The crop box and readout: tiny, written on every move. */
  putPhotoCrop(c: StoredPhotoCrop): Promise<void>;
  getPhoto(applicationNo: string): Promise<StoredPhoto | undefined>;
  deletePhoto(applicationNo: string): Promise<void>;
  putDoc(d: Omit<StoredDoc, 'key'>): Promise<void>;
  getDoc(applicationNo: string, kind: DocKind, sha256: string): Promise<Blob | undefined>;
  /** Bytes this application uses on the device (for the 10 MB budget). */
  usageFor(applicationNo: string): Promise<{ total: number; docs: number; photo: number; outbox: number }>;
  /** Logout: nothing of this application stays on a shared device. */
  clearApplication(applicationNo: string): Promise<void>;
}

const docKey = (applicationNo: string, kind: DocKind) => `${applicationNo}:${kind}`;

/** A crop only belongs to the working copy it was made on. */
function joinPhoto(w: StoredPhotoWorking, c: StoredPhotoCrop | undefined): StoredPhoto {
  const mine = c && c.workingSha256 === w.workingSha256 && c.epoch === w.epoch;
  return {
    ...w,
    crop: mine ? c.crop : null,
    readout: mine ? c.readout : null,
    cropSynced: mine ? c.cropSynced : false,
    updatedAt: Math.max(w.updatedAt, mine ? c.updatedAt : 0),
  };
}
const jsonBytes = (v: unknown) => new Blob([JSON.stringify(v ?? null)]).size;

function checkOutbox(d: StoredDraft): void {
  if (d.ops.length > OUTBOX_CAP) {
    throw new BudgetError(`More than ${OUTBOX_CAP} unsent edits are kept on this device. Reconnect to send them.`);
  }
}

function idbStore(): LocalStore {
  const store: LocalStore = {
    durable: true,
    putIntent: (i) => withDb(async (db) => void (await db.put('intents', i))),
    intentsFor: (applicationNo) => withDb((db) => db.getAllFromIndex('intents', 'byApp', applicationNo)),
    deleteIntent: (id) => withDb((db) => db.delete('intents', id)),
    putDraft(d) {
      checkOutbox(d);
      return withDb(async (db) => void (await db.put('drafts', d)));
    },
    getDraft: (applicationNo) => withDb(async (db) => upgradeDraft((await db.get('drafts', applicationNo)) as LegacyDraft | undefined)),
    deleteDraft: (applicationNo) => withDb((db) => db.delete('drafts', applicationNo)),
    putSession: (s) => withDb(async (db) => void (await db.put('session', { ...s, key: 'current' }))),
    getSession: () => withDb((db) => db.get('session', 'current')),
    deleteSession: () => withDb((db) => db.delete('session', 'current')),
    async putPhotoWorking(p) {
      const u = await store.usageFor(p.applicationNo);
      if (u.total - u.photo + p.working.size > APP_BUDGET_BYTES) throw new BudgetError('Not enough room on this device for the photo.');
      await withDb((db) => db.put('photos', p));
    },
    putPhotoCrop: (c) => withDb(async (db) => void (await db.put('photoCrops', c))),
    getPhoto: (applicationNo) =>
      withDb(async (db) => {
        const [w, c] = await Promise.all([db.get('photos', applicationNo), db.get('photoCrops', applicationNo)]);
        return w ? joinPhoto(w, c) : undefined;
      }),
    deletePhoto: (applicationNo) =>
      withDb(async (db) => {
        await db.delete('photos', applicationNo);
        await db.delete('photoCrops', applicationNo);
      }),
    async putDoc(d) {
      const key = docKey(d.applicationNo, d.kind);
      const u = await store.usageFor(d.applicationNo);
      const old = await withDb((db) => db.get('docs', key));
      if (u.total - (old?.blob.size ?? 0) + d.blob.size > APP_BUDGET_BYTES) throw new BudgetError('Document cache is full.');
      await withDb((db) => db.put('docs', { ...d, key }));
    },
    getDoc: (applicationNo, kind, sha256) =>
      withDb(async (db) => {
        const d = await db.get('docs', docKey(applicationNo, kind));
        return d && d.sha256 === sha256 ? d.blob : undefined;
      }),
    usageFor: (applicationNo) =>
      withDb(async (db) => {
        const [docs, photo, crop, draft, intents] = await Promise.all([
          db.getAllFromIndex('docs', 'byApp', applicationNo),
          db.get('photos', applicationNo),
          db.get('photoCrops', applicationNo),
          db.get('drafts', applicationNo),
          db.getAllFromIndex('intents', 'byApp', applicationNo),
        ]);
        const docBytes = docs.reduce((n, d) => n + d.blob.size, 0);
        const photoBytes = (photo?.working.size ?? 0) + jsonBytes(crop);
        const outbox = jsonBytes(draft) + jsonBytes(intents);
        return { total: docBytes + photoBytes + outbox, docs: docBytes, photo: photoBytes, outbox };
      }),
    clearApplication: (applicationNo) =>
      withDb(async (db) => {
        const tx = db.transaction(['intents', 'drafts', 'session', 'photos', 'photoCrops', 'docs'], 'readwrite');
        for (const k of await tx.objectStore('intents').index('byApp').getAllKeys(applicationNo)) await tx.objectStore('intents').delete(k);
        for (const k of await tx.objectStore('docs').index('byApp').getAllKeys(applicationNo)) await tx.objectStore('docs').delete(k);
        await tx.objectStore('drafts').delete(applicationNo);
        await tx.objectStore('photos').delete(applicationNo);
        await tx.objectStore('photoCrops').delete(applicationNo);
        const s = await tx.objectStore('session').get('current');
        if (s?.me.applicationNo === applicationNo) await tx.objectStore('session').delete('current');
        await tx.done;
      }),
  };
  return store;
}

/** Fallback when IndexedDB is unavailable: works, but does not survive a reload. */
export function memoryStore(): LocalStore {
  const intents = new Map<string, StoredIntent>();
  const drafts = new Map<string, StoredDraft>();
  const photos = new Map<string, StoredPhotoWorking>();
  const crops = new Map<string, StoredPhotoCrop>();
  const docs = new Map<string, StoredDoc>();
  let session: StoredSession | undefined;
  return {
    durable: false,
    async putIntent(i) {
      intents.set(i.intentId, structuredClone(i));
    },
    async intentsFor(no) {
      return [...intents.values()].filter((i) => i.applicationNo === no);
    },
    async deleteIntent(id) {
      intents.delete(id);
    },
    async putDraft(d) {
      checkOutbox(d);
      drafts.set(d.applicationNo, structuredClone(d));
    },
    async getDraft(no) {
      return upgradeDraft(drafts.get(no));
    },
    async deleteDraft(no) {
      drafts.delete(no);
    },
    async putSession(s) {
      session = { ...s, key: 'current' };
    },
    async getSession() {
      return session;
    },
    async deleteSession() {
      session = undefined;
    },
    async putPhotoWorking(p) {
      photos.set(p.applicationNo, p);
    },
    async putPhotoCrop(c) {
      crops.set(c.applicationNo, c);
    },
    async getPhoto(no) {
      const w = photos.get(no);
      return w ? joinPhoto(w, crops.get(no)) : undefined;
    },
    async deletePhoto(no) {
      photos.delete(no);
      crops.delete(no);
    },
    async putDoc(d) {
      docs.set(docKey(d.applicationNo, d.kind), { ...d, key: docKey(d.applicationNo, d.kind) });
    },
    async getDoc(no, kind, sha256) {
      const d = docs.get(docKey(no, kind));
      return d && d.sha256 === sha256 ? d.blob : undefined;
    },
    async usageFor(no) {
      const docBytes = [...docs.values()].filter((d) => d.applicationNo === no).reduce((n, d) => n + d.blob.size, 0);
      const photoBytes = photos.get(no)?.working.size ?? 0;
      const outbox = jsonBytes(drafts.get(no));
      return { total: docBytes + photoBytes + outbox, docs: docBytes, photo: photoBytes, outbox };
    },
    async clearApplication(no) {
      for (const [k, i] of intents) if (i.applicationNo === no) intents.delete(k);
      for (const [k, d] of docs) if (d.applicationNo === no) docs.delete(k);
      drafts.delete(no);
      photos.delete(no);
      crops.delete(no);
      if (session?.me.applicationNo === no) session = undefined;
    },
  };
}

// --- The connection ------------------------------------------------------------
//
// The browser can close an open connection under a running page: site data
// cleared (settings, DevTools, an automation tool, a Clear-Site-Data header),
// storage evicted, a storage error, or another tab that needs a newer version.
// After that every transaction on it throws "The database connection is
// closing" until the page reloads. So the connection is never kept for the
// page's life: a closed one is dropped and the next call opens a new one, and
// a call that meets a closed connection is retried once on a fresh one (every
// operation here is a plain put/get/delete, so running it again is harmless).
// If IndexedDB cannot be opened at all any more, the page carries on with an
// in-memory store (not durable, which the UI says), never stuck on an error.

/** IndexedDB could not be opened. */
class StorageUnavailable extends Error {}

let conn: Promise<IDBPDatabase<FsDb>> | null = null;

function connect(): Promise<IDBPDatabase<FsDb>> {
  if (conn) return conn;
  const p: Promise<IDBPDatabase<FsDb>> = openDB<FsDb>('final-submit', 3, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const intents = db.createObjectStore('intents', { keyPath: 'intentId' });
        intents.createIndex('byApp', 'applicationNo');
        db.createObjectStore('drafts', { keyPath: 'applicationNo' });
      }
      if (oldVersion < 2) {
        db.createObjectStore('session', { keyPath: 'key' });
        db.createObjectStore('photos', { keyPath: 'applicationNo' });
        const docs = db.createObjectStore('docs', { keyPath: 'key' });
        docs.createIndex('byApp', 'applicationNo');
      }
      if (oldVersion < 3) db.createObjectStore('photoCrops', { keyPath: 'applicationNo' });
    },
    // Another tab needs a newer version: let it upgrade (this tab's next call
    // reopens, and falls back to memory if its version is now too old).
    blocking() {
      if (conn === p) conn = null;
      void p.then((db) => db.close());
    },
    // The browser closed it (not db.close()): open a new one next time.
    terminated() {
      if (conn === p) conn = null;
    },
  });
  conn = p;
  p.catch(() => {
    if (conn === p) conn = null;
  });
  return p;
}

/** Thrown by a transaction on a connection the browser has closed (or while it closes). */
function connectionLost(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'InvalidStateError' || err.name === 'AbortError');
}

async function getDb(): Promise<IDBPDatabase<FsDb>> {
  try {
    return await connect();
  } catch (err) {
    throw new StorageUnavailable((err as Error)?.message ?? 'IndexedDB is not available.');
  }
}

async function withDb<T>(fn: (db: IDBPDatabase<FsDb>) => Promise<T>): Promise<T> {
  const db = await getDb();
  try {
    return await fn(db);
  } catch (err) {
    if (!connectionLost(err)) throw err;
    // Closed under us: drop it (unless a newer one already replaced it) and
    // run the operation once more on a fresh connection.
    if (conn && (await conn.catch(() => null)) === db) conn = null;
    try {
      db.close();
    } catch {
      // already closed
    }
    return fn(await getDb());
  }
}

/** IndexedDB while it can be opened; this page's memory once it cannot. */
function resilientStore(): LocalStore {
  const disk = idbStore();
  let memory: LocalStore | null = null;
  const pick = <K extends keyof LocalStore>(name: K) =>
    (async (...args: unknown[]) => {
      if (!memory) {
        try {
          return await (disk[name] as (...a: unknown[]) => Promise<unknown>)(...args);
        } catch (err) {
          if (!(err instanceof StorageUnavailable)) throw err;
          memory = memoryStore();
        }
      }
      return (memory[name] as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as LocalStore[K];
  return {
    get durable() {
      return memory === null;
    },
    putIntent: pick('putIntent'),
    intentsFor: pick('intentsFor'),
    deleteIntent: pick('deleteIntent'),
    putDraft: pick('putDraft'),
    getDraft: pick('getDraft'),
    deleteDraft: pick('deleteDraft'),
    putSession: pick('putSession'),
    getSession: pick('getSession'),
    deleteSession: pick('deleteSession'),
    putPhotoWorking: pick('putPhotoWorking'),
    putPhotoCrop: pick('putPhotoCrop'),
    getPhoto: pick('getPhoto'),
    deletePhoto: pick('deletePhoto'),
    putDoc: pick('putDoc'),
    getDoc: pick('getDoc'),
    usageFor: pick('usageFor'),
    clearApplication: pick('clearApplication'),
  };
}

let storePromise: Promise<LocalStore> | null = null;

export function localStore(): Promise<LocalStore> {
  storePromise ??= connect().then(
    () => resilientStore(),
    () => memoryStore(),
  );
  return storePromise;
}
