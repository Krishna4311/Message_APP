export const ROOM_ID = "00000000-0000-4000-8000-000000000001";
const NIL_ID = "00000000-0000-0000-0000-000000000000";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHECK_TEXT = "MESSAGE_GRID/key-check/v1";
export type Purpose = "text" | "audio" | "check";
export type RoomKeys = Readonly<Record<Purpose, CryptoKey>>;
export interface Context {
  messageId: string;
  senderId: string;
  kind: "text" | "audio" | "check";
  purpose: Purpose;
}
export interface Envelope {
  version: 1;
  keyVersion: 1;
  iv: string;
  ciphertext: string;
}

export function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function decodeBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
    throw new Error("Invalid base64url");
  }
  const decoded = Uint8Array.from(
    atob(value.replaceAll("-", "+").replaceAll("_", "/")),
    (char) => char.charCodeAt(0),
  );
  if (encodeBytes(decoded) !== value) throw new Error("Noncanonical base64url");
  return decoded;
}

async function checksum(secret: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", secret);
  return encodeBytes(new Uint8Array(digest, 0, 4));
}

export async function generateRecoveryCode(): Promise<string> {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  try {
    return `MG1.${encodeBytes(secret)}.${await checksum(secret)}`;
  } finally {
    secret.fill(0);
  }
}

/** Derive independent content keys. The raw recovery secret is never sent to an API. */
export async function importRecoveryCode(code: string): Promise<RoomKeys> {
  const parts = code.trim().split(".");
  if (
    parts.length !== 3 ||
    parts[0] !== "MG1" ||
    parts[1].length !== 43 ||
    parts[2].length !== 6
  ) {
    throw new Error("Invalid recovery code");
  }
  const secret = decodeBytes(parts[1]);
  try {
    if (secret.length !== 32 || (await checksum(secret)) !== parts[2])
      throw new Error("Recovery code checksum failed");
    const material = await crypto.subtle.importKey(
      "raw",
      secret,
      "HKDF",
      false,
      ["deriveKey"],
    );
    const derive = (purpose: Purpose) =>
      crypto.subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: encoder.encode(`MESSAGE_GRID/room/v1/${ROOM_ID}`),
          info: encoder.encode(`MESSAGE_GRID/aes-gcm/${purpose}/key/1`),
        },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    const [text, audio, check] = await Promise.all([
      derive("text"),
      derive("audio"),
      derive("check"),
    ]);
    return { text, audio, check };
  } finally {
    secret.fill(0);
  }
}

function aad(context: Context): Uint8Array<ArrayBuffer> {
  const { messageId, senderId, kind, purpose } = context;
  if (!UUID.test(messageId) || !UUID.test(senderId))
    throw new Error("Invalid encryption context");
  if (kind === "check") {
    if (purpose !== "check" || messageId !== NIL_ID || senderId !== NIL_ID)
      throw new Error("Invalid key-check context");
  } else if (
    (kind !== "text" && kind !== "audio") ||
    purpose === "check" ||
    (kind === "text" && purpose !== "text")
  ) {
    throw new Error("Invalid encryption purpose");
  }
  return encoder.encode(
    JSON.stringify([
      "MESSAGE_GRID",
      1,
      1,
      ROOM_ID,
      messageId,
      senderId,
      kind,
      purpose,
    ]),
  );
}

export async function encryptBytes(
  keys: RoomKeys,
  context: Context,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Envelope> {
  const additionalData = aad(context);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData, tagLength: 128 },
    keys[context.purpose],
    bytes,
  );
  return {
    version: 1,
    keyVersion: 1,
    iv: encodeBytes(iv),
    ciphertext: encodeBytes(new Uint8Array(ciphertext)),
  };
}

export async function decryptBytes(
  keys: RoomKeys,
  context: Context,
  envelope: Envelope,
): Promise<Uint8Array<ArrayBuffer>> {
  if (envelope.version !== 1 || envelope.keyVersion !== 1)
    throw new Error("Unsupported encryption version");
  const iv = decodeBytes(envelope.iv);
  const ciphertext = decodeBytes(envelope.ciphertext);
  if (iv.length !== 12 || ciphertext.length < 16)
    throw new Error("Invalid encrypted message");
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad(context), tagLength: 128 },
      keys[context.purpose],
      ciphertext,
    ),
  );
}

export function encryptText(
  keys: RoomKeys,
  context: Context,
  text: string,
): Promise<Envelope> {
  return encryptBytes(keys, context, encoder.encode(text));
}

export async function decryptText(
  keys: RoomKeys,
  context: Context,
  envelope: Envelope,
): Promise<string> {
  return decoder.decode(await decryptBytes(keys, context, envelope));
}

const CHECK_CONTEXT: Context = {
  messageId: NIL_ID,
  senderId: NIL_ID,
  kind: "check",
  purpose: "check",
};
export function createKeyCheck(keys: RoomKeys): Promise<Envelope> {
  return encryptText(keys, CHECK_CONTEXT, CHECK_TEXT);
}

/** Only persist an enrolled key after authenticating the existing room check. */
export async function verifyKeyCheck(
  keys: RoomKeys,
  envelope: Envelope,
): Promise<boolean> {
  try {
    return (await decryptText(keys, CHECK_CONTEXT, envelope)) === CHECK_TEXT;
  } catch {
    return false;
  }
}
