import type { Envelope } from "../crypto/envelope";

export type QueuedMessage = {
  id: string;
  userId: string;
  kind: "text" | "audio";
  envelope: Envelope;
  createdAt: string;
  assetId?: string;
  audio?: Blob;
  failed?: boolean;
};
export type EncryptedDraft = { userId: string; id: string; envelope: Envelope };

let cachedDatabase: Promise<IDBDatabase> | null = null;
const clearEpochs = new Map<string, number>();

export function getClearEpoch(userId: string): number {
  return clearEpochs.get(userId) ?? 0;
}

/** Synchronously invalidates pending draft saves before unmounting on forget-device sign-out. */
export function beginClearUserOutbox(userId: string): number {
  const next = getClearEpoch(userId) + 1;
  clearEpochs.set(userId, next);
  return next;
}

function openDatabase(): Promise<IDBDatabase> {
  if (cachedDatabase) return cachedDatabase;
  cachedDatabase = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("message-grid-outbox", 1);
    req.onupgradeneeded = () => {
      req.result
        .createObjectStore("messages", { keyPath: "id" })
        .createIndex("userId", "userId");
      req.result.createObjectStore("drafts", { keyPath: "userId" });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedDatabase = null;
      };
      db.onversionchange = () => {
        db.close();
        cachedDatabase = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDatabase = null;
      reject(new Error("Local message storage unavailable."));
    };
    req.onblocked = () => {
      cachedDatabase = null;
      reject(new Error("Local message storage is blocked."));
    };
  });
  return cachedDatabase;
}

async function transaction<T>(
  store: "messages" | "drafts",
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = database.transaction(store, mode);
    const request = run(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(new Error("Local message storage failed."));
    tx.onabort = () => reject(new Error("Local message storage interrupted."));
  });
}

export async function saveQueued(item: QueuedMessage) {
  await transaction("messages", "readwrite", (store) => store.put(item));
}
export async function deleteQueued(id: string) {
  await transaction("messages", "readwrite", (store) => store.delete(id));
}
export async function listQueued(userId: string): Promise<QueuedMessage[]> {
  return transaction("messages", "readonly", (store) =>
    store.index("userId").getAll(userId),
  );
}
export async function saveDraft(draft: EncryptedDraft, expectedEpoch?: number) {
  if (
    expectedEpoch !== undefined &&
    getClearEpoch(draft.userId) !== expectedEpoch
  ) {
    return;
  }
  await transaction("drafts", "readwrite", (store) => store.put(draft));
}
export async function readDraft(
  userId: string,
): Promise<EncryptedDraft | undefined> {
  return transaction("drafts", "readonly", (store) => store.get(userId));
}
export async function deleteDraft(userId: string) {
  await transaction("drafts", "readwrite", (store) => store.delete(userId));
}

/** Removes all pending encrypted outbox items and drafts for one user. */
export async function clearUserOutbox(userId: string): Promise<void> {
  beginClearUserOutbox(userId);
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(["messages", "drafts"], "readwrite");
    const index = tx.objectStore("messages").index("userId");
    const cursorReq = index.openKeyCursor(IDBKeyRange.only(userId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        tx.objectStore("messages").delete(cursor.primaryKey);
        cursor.continue();
      }
    };
    tx.objectStore("drafts").delete(userId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error("Could not clear local storage."));
    tx.onabort = () => reject(new Error("Could not clear local storage."));
  });
}
