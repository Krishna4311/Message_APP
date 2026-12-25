import type { RoomKeys } from "./envelope";

const STORE = "room-keys";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("message-grid-keys", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Secure key storage unavailable"));
    request.onblocked = () =>
      reject(new Error("Secure key storage is blocked"));
  });
}

function resultOf<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(new Error("Secure key storage request failed"));
  });
}

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(new Error("Secure key storage transaction failed"));
    transaction.onerror = () =>
      reject(new Error("Secure key storage transaction failed"));
  });
}

function isContentKey(key: unknown): key is CryptoKey {
  return (
    key instanceof CryptoKey &&
    key.type === "secret" &&
    key.algorithm.name === "AES-GCM" &&
    !key.extractable &&
    key.usages.includes("encrypt") &&
    key.usages.includes("decrypt")
  );
}

/** Call only after the participant has authenticated the room key check. Account scope prevents accidental cross-account reuse. */
export async function saveRoomKeys(
  userId: string,
  keys: RoomKeys,
): Promise<void> {
  if (!Object.values(keys).every(isContentKey))
    throw new Error("Invalid room keys");
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE, "readwrite");
    const done = completed(transaction);
    transaction.objectStore(STORE).put(keys, userId);
    await done;
  } finally {
    database.close();
  }
}

export async function loadRoomKeys(userId: string): Promise<RoomKeys | null> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE, "readonly");
    const stored: unknown = await resultOf(
      transaction.objectStore(STORE).get(userId),
    );
    if (stored === undefined) return null;
    if (
      typeof stored !== "object" ||
      stored === null ||
      !("text" in stored) ||
      !("audio" in stored) ||
      !("check" in stored) ||
      !isContentKey(stored.text) ||
      !isContentKey(stored.audio) ||
      !isContentKey(stored.check)
    ) {
      throw new Error("Stored room keys are unreadable");
    }
    return { text: stored.text, audio: stored.audio, check: stored.check };
  } finally {
    database.close();
  }
}

export async function forgetRoomKeys(userId: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE, "readwrite");
    const done = completed(transaction);
    transaction.objectStore(STORE).delete(userId);
    await done;
  } finally {
    database.close();
  }
}
