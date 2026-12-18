/**
 * @file offline/recordStore.ts
 * @module web/offline
 *
 * A tiny key-value record store with two implementations: IndexedDB (the real one, used by the
 * offline check-out queue and the offline "Inside now" copy) and an in-memory one (tests, and the
 * fallback when IndexedDB is blocked, e.g. some private-browsing modes). The queue and the copy
 * only know the {@link RecordStore} interface, so their logic is unit-tested without a browser
 * database (no fake-indexeddb dependency, ADR-031).
 *
 * Privacy: this is the ONLY place the app writes IndexedDB. Everything stored here is removed on
 * logout by `clearLocalData` (CONVENTIONS §7), which deletes the whole database.
 */

/** Name of the IndexedDB database; deleted as a whole on logout. */
export const OFFLINE_DB_NAME = 'eg-offline';

/** Object stores of the database (the `id` field of each record is its key). */
export type OfflineStoreName = 'checkout-queue' | 'inside-copy';

const STORE_NAMES: readonly OfflineStoreName[] = ['checkout-queue', 'inside-copy'];

/** A persistent set of records, each identified by a string `id`. */
export interface RecordStore<T extends { id: string }> {
  /** Every record, in no particular order. */
  getAll: () => Promise<T[]>;
  /** Inserts or replaces a record. */
  put: (record: T) => Promise<void>;
  /** Removes a record; unknown ids are ignored. */
  remove: (id: string) => Promise<void>;
  /** Removes every record. */
  clear: () => Promise<void>;
}

/** An in-memory store (tests and the no-IndexedDB fallback). */
export function createMemoryStore<T extends { id: string }>(): RecordStore<T> {
  const map = new Map<string, T>();
  return {
    getAll: () => Promise.resolve([...map.values()].map((r) => structuredClone(r))),
    put: (record) => {
      map.set(record.id, structuredClone(record));
      return Promise.resolve();
    },
    remove: (id) => {
      map.delete(id);
      return Promise.resolve();
    },
    clear: () => {
      map.clear();
      return Promise.resolve();
    },
  };
}

// ---- IndexedDB ---------------------------------------------------------------------------

let dbPromise: Promise<IDBDatabase> | null = null;

/** Opens (and on first use creates) the database. The promise is shared by all stores. */
function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      for (const name of STORE_NAMES) {
        if (!request.result.objectStoreNames.contains(name)) {
          request.result.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab deleting the database (logout) must not be blocked by this connection.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('IndexedDB open failed'));
    };
  });
  return dbPromise;
}

/** Runs one request inside a transaction and resolves with its result once the transaction commits. */
async function run<R>(
  store: OfflineStoreName,
  mode: IDBTransactionMode,
  action: (os: IDBObjectStore) => IDBRequest<R>,
): Promise<R> {
  const db = await openDb();
  return new Promise<R>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = action(tx.objectStore(store));
    // Resolve on `complete` (not request success) so a write is durable when the promise settles.
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error ?? request.error ?? new Error('IndexedDB error'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** True when this browser has a usable IndexedDB. */
export function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

/**
 * A store backed by one IndexedDB object store. Falls back to memory when IndexedDB does not
 * exist (jsdom, very old browsers), so callers never need to care.
 *
 * @param name - The object store.
 */
export function createIdbStore<T extends { id: string }>(name: OfflineStoreName): RecordStore<T> {
  if (!hasIndexedDb()) return createMemoryStore<T>();
  return {
    getAll: () => run<T[]>(name, 'readonly', (os) => os.getAll() as IDBRequest<T[]>),
    put: async (record) => {
      await run(name, 'readwrite', (os) => os.put(record));
    },
    remove: async (id) => {
      await run(name, 'readwrite', (os) => os.delete(id));
    },
    clear: async () => {
      await run(name, 'readwrite', (os) => os.clear());
    },
  };
}

/**
 * Deletes the whole offline database (logout). Safe when it never existed or IndexedDB is absent.
 * Resolves even when another tab still holds the database open (the delete then completes as soon
 * as that tab closes its connection, which `onversionchange` above makes immediate).
 */
export async function deleteOfflineDb(): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    const open = dbPromise;
    dbPromise = null;
    if (open) (await open.catch(() => null))?.close();
  } catch {
    // Nothing to close.
  }
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}
