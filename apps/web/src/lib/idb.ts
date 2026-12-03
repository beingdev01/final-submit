import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { FormSnapshot } from '../../../../shared/form.ts';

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

/** Edits not yet acknowledged by the server, plus where the user was. */
export interface StoredDraft {
  applicationNo: string;
  epoch: number;
  pending: Record<string, { value: string; baseVersion: number }>;
  step: number;
  updatedAt: number;
}

interface FsDb extends DBSchema {
  intents: { key: string; value: StoredIntent; indexes: { byApp: string } };
  drafts: { key: string; value: StoredDraft };
}

export interface LocalStore {
  durable: boolean;
  putIntent(i: StoredIntent): Promise<void>;
  intentsFor(applicationNo: string): Promise<StoredIntent[]>;
  deleteIntent(intentId: string): Promise<void>;
  putDraft(d: StoredDraft): Promise<void>;
  getDraft(applicationNo: string): Promise<StoredDraft | undefined>;
  deleteDraft(applicationNo: string): Promise<void>;
}

function idbStore(db: IDBPDatabase<FsDb>): LocalStore {
  return {
    durable: true,
    async putIntent(i) {
      await db.put('intents', i);
    },
    intentsFor: (applicationNo) => db.getAllFromIndex('intents', 'byApp', applicationNo),
    async deleteIntent(id) {
      await db.delete('intents', id);
    },
    async putDraft(d) {
      await db.put('drafts', d);
    },
    getDraft: (applicationNo) => db.get('drafts', applicationNo),
    async deleteDraft(applicationNo) {
      await db.delete('drafts', applicationNo);
    },
  };
}

/** Fallback when IndexedDB is unavailable: works, but does not survive a reload. */
export function memoryStore(): LocalStore {
  const intents = new Map<string, StoredIntent>();
  const drafts = new Map<string, StoredDraft>();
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
      drafts.set(d.applicationNo, structuredClone(d));
    },
    async getDraft(no) {
      return drafts.get(no);
    },
    async deleteDraft(no) {
      drafts.delete(no);
    },
  };
}

let storePromise: Promise<LocalStore> | null = null;

export function localStore(): Promise<LocalStore> {
  storePromise ??= openDB<FsDb>('final-submit', 1, {
    upgrade(db) {
      const intents = db.createObjectStore('intents', { keyPath: 'intentId' });
      intents.createIndex('byApp', 'applicationNo');
      db.createObjectStore('drafts', { keyPath: 'applicationNo' });
    },
  })
    .then(idbStore)
    .catch(() => memoryStore());
  return storePromise;
}
