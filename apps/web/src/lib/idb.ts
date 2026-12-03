// Everything this device knows, in IndexedDB, in layers:
//
//   intents   Final Submit attempts, written BEFORE the request leaves
//   drafts    the outbox (edits the server has not acknowledged) plus screen
//             state: step, focused field, open preview, open panel
//   session   the last server copy (who is logged in, the application), so the
//             app can open with no network at all
//   photos    the photo being cropped: working copy, crop box, size readout
//   docs      document images already seen, so previews open offline
//
// Budget: at most 10 MB per application. The outbox holds at most 500 edits.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ApplicationDto, CropBox, CropReadout, MeResponse } from '../../../../shared/api.ts';
import type { DocKind, FormSnapshot } from '../../../../shared/form.ts';

export const APP_BUDGET_BYTES = 10 * 1024 * 1024;
export const OUTBOX_CAP = 500;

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

/** Where the student was, restored after a crash, a closed tab or a reboot. */
export interface ScreenState {
  step: number;
  /** Field id of the last focused input (scroll goes to it, not to a pixel). */
  focus: string | null;
  /** Document whose large preview is open. */
  preview: DocKind | null;
  /** An open working panel (the photo crop editor). */
  panel: 'crop' | null;
}

export type Outbox = Record<string, { value: string; baseVersion: number }>;

/** Edits not yet acknowledged by the server, plus where the user was. */
export interface StoredDraft {
  applicationNo: string;
  epoch: number;
  pending: Outbox;
  step: number;
  screen?: ScreenState;
  updatedAt: number;
}

export interface StoredSession {
  key: 'current';
  me: MeResponse;
  app: ApplicationDto;
  savedAt: number;
}

/** The photo being cropped ("temporary calculations"). */
export interface StoredPhoto {
  applicationNo: string;
  epoch: number;
  working: Blob;
  workingSha256: string;
  width: number;
  height: number;
  crop: CropBox | null;
  readout: CropReadout | null;
  /** The server has this working copy / this crop box. */
  workingSynced: boolean;
  cropSynced: boolean;
  updatedAt: number;
}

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
  photos: { key: string; value: StoredPhoto };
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
  putPhoto(p: StoredPhoto): Promise<void>;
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
const jsonBytes = (v: unknown) => new Blob([JSON.stringify(v ?? null)]).size;

function checkOutbox(d: StoredDraft): void {
  if (Object.keys(d.pending).length > OUTBOX_CAP) {
    throw new BudgetError(`More than ${OUTBOX_CAP} unsent edits are kept on this device. Reconnect to send them.`);
  }
}

function idbStore(db: IDBPDatabase<FsDb>): LocalStore {
  const store: LocalStore = {
    durable: true,
    async putIntent(i) {
      await db.put('intents', i);
    },
    intentsFor: (applicationNo) => db.getAllFromIndex('intents', 'byApp', applicationNo),
    async deleteIntent(id) {
      await db.delete('intents', id);
    },
    async putDraft(d) {
      checkOutbox(d);
      await db.put('drafts', d);
    },
    getDraft: (applicationNo) => db.get('drafts', applicationNo),
    async deleteDraft(applicationNo) {
      await db.delete('drafts', applicationNo);
    },
    async putSession(s) {
      await db.put('session', { ...s, key: 'current' });
    },
    getSession: () => db.get('session', 'current'),
    async deleteSession() {
      await db.delete('session', 'current');
    },
    async putPhoto(p) {
      const u = await store.usageFor(p.applicationNo);
      if (u.total - u.photo + p.working.size > APP_BUDGET_BYTES) throw new BudgetError('Not enough room on this device for the photo.');
      await db.put('photos', p);
    },
    getPhoto: (applicationNo) => db.get('photos', applicationNo),
    async deletePhoto(applicationNo) {
      await db.delete('photos', applicationNo);
    },
    async putDoc(d) {
      const key = docKey(d.applicationNo, d.kind);
      const u = await store.usageFor(d.applicationNo);
      const old = await db.get('docs', key);
      if (u.total - (old?.blob.size ?? 0) + d.blob.size > APP_BUDGET_BYTES) throw new BudgetError('Document cache is full.');
      await db.put('docs', { ...d, key });
    },
    async getDoc(applicationNo, kind, sha256) {
      const d = await db.get('docs', docKey(applicationNo, kind));
      return d && d.sha256 === sha256 ? d.blob : undefined;
    },
    async usageFor(applicationNo) {
      const [docs, photo, draft, intents] = await Promise.all([
        db.getAllFromIndex('docs', 'byApp', applicationNo),
        db.get('photos', applicationNo),
        db.get('drafts', applicationNo),
        db.getAllFromIndex('intents', 'byApp', applicationNo),
      ]);
      const docBytes = docs.reduce((n, d) => n + d.blob.size, 0);
      const photoBytes = (photo?.working.size ?? 0) + jsonBytes(photo?.crop);
      const outbox = jsonBytes(draft) + jsonBytes(intents);
      return { total: docBytes + photoBytes + outbox, docs: docBytes, photo: photoBytes, outbox };
    },
    async clearApplication(applicationNo) {
      const tx = db.transaction(['intents', 'drafts', 'session', 'photos', 'docs'], 'readwrite');
      for (const k of await tx.objectStore('intents').index('byApp').getAllKeys(applicationNo)) await tx.objectStore('intents').delete(k);
      for (const k of await tx.objectStore('docs').index('byApp').getAllKeys(applicationNo)) await tx.objectStore('docs').delete(k);
      await tx.objectStore('drafts').delete(applicationNo);
      await tx.objectStore('photos').delete(applicationNo);
      const s = await tx.objectStore('session').get('current');
      if (s?.me.applicationNo === applicationNo) await tx.objectStore('session').delete('current');
      await tx.done;
    },
  };
  return store;
}

/** Fallback when IndexedDB is unavailable: works, but does not survive a reload. */
export function memoryStore(): LocalStore {
  const intents = new Map<string, StoredIntent>();
  const drafts = new Map<string, StoredDraft>();
  const photos = new Map<string, StoredPhoto>();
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
      return drafts.get(no);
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
    async putPhoto(p) {
      photos.set(p.applicationNo, p);
    },
    async getPhoto(no) {
      return photos.get(no);
    },
    async deletePhoto(no) {
      photos.delete(no);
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
      if (session?.me.applicationNo === no) session = undefined;
    },
  };
}

let storePromise: Promise<LocalStore> | null = null;

export function localStore(): Promise<LocalStore> {
  storePromise ??= openDB<FsDb>('final-submit', 2, {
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
    },
  })
    .then(idbStore)
    .catch(() => memoryStore());
  return storePromise;
}
