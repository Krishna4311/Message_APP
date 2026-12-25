import { z } from "zod";
import {
  decodeBytes,
  encodeBytes,
  decryptBytes,
  decryptText,
  encryptBytes,
  encryptText,
  type Context,
  type Envelope,
  type RoomKeys,
} from "./envelope";
import type { MessageRow } from "../supabase/contracts";

const reply = z.uuid().optional();
export const textPayload = z.object({
  type: z.literal("text"),
  text: z.string().min(1).max(16_384),
  replyTo: reply,
});
export const audioPayload = z.object({
  type: z.literal("audio"),
  assetId: z.uuid(),
  iv: z.string().length(16),
  mime: z.string().max(100),
  durationMs: z.number().int().positive().max(121_000),
  bytes: z
    .number()
    .int()
    .positive()
    .max(2 * 1024 * 1024 - 16),
  replyTo: reply,
});
export const payloadSchema = z.discriminatedUnion("type", [
  textPayload,
  audioPayload,
]);
export type Payload = z.infer<typeof payloadSchema>;
export type AudioPayload = z.infer<typeof audioPayload>;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export function allowedAudio(mime: string) {
  return /^(audio\/(webm|ogg|mp4|aac|mpeg|wav))(;\s*codecs=[a-zA-Z0-9.," -]+)?$/i.test(
    mime,
  );
}
export function contextFor(
  id: string,
  senderId: string,
  kind: "text" | "audio",
  purpose: "text" | "audio" = "text",
): Context {
  return { messageId: id, senderId, kind, purpose };
}
export function rowEnvelope(row: MessageRow): Envelope {
  return {
    version: row.encryption_version,
    keyVersion: row.key_version,
    iv: row.iv,
    ciphertext: row.ciphertext,
  };
}
export async function encodePayload(
  keys: RoomKeys,
  id: string,
  senderId: string,
  payload: Payload,
): Promise<Envelope> {
  return encryptText(
    keys,
    contextFor(id, senderId, payload.type),
    JSON.stringify(payload),
  );
}
export async function decodePayload(
  keys: RoomKeys,
  row: MessageRow,
): Promise<Payload> {
  const decoded = payloadSchema.parse(
    JSON.parse(
      await decryptText(
        keys,
        contextFor(row.id, row.sender_id, row.kind),
        rowEnvelope(row),
      ),
    ),
  );
  if (
    decoded.type !== row.kind ||
    (decoded.type === "audio" &&
      (decoded.assetId !== row.audio_id || !allowedAudio(decoded.mime)))
  )
    throw new Error("Invalid message metadata");
  return decoded;
}
export async function encodeRecording(
  keys: RoomKeys,
  id: string,
  senderId: string,
  recording: { blob: Blob; durationMs: number; mimeType: string },
  replyTo?: string,
) {
  if (
    !allowedAudio(recording.mimeType) ||
    recording.blob.size <= 0 ||
    recording.blob.size + 16 > MAX_AUDIO_BYTES
  )
    throw new Error("Voice recording unavailable or too large.");
  const assetId = crypto.randomUUID();
  const encrypted = await encryptBytes(
    keys,
    contextFor(id, senderId, "audio", "audio"),
    new Uint8Array(await recording.blob.arrayBuffer()),
  );
  const payload: AudioPayload = audioPayload.parse({
    type: "audio",
    assetId,
    iv: encrypted.iv,
    mime: recording.mimeType,
    durationMs: Math.round(recording.durationMs),
    bytes: recording.blob.size,
    replyTo,
  });
  const blob = new Blob([decodeBytes(encrypted.ciphertext)], {
    type: "application/octet-stream",
  });
  return {
    payload,
    blob,
    envelope: await encodePayload(keys, id, senderId, payload),
  };
}
export async function decodeRecording(
  keys: RoomKeys,
  id: string,
  senderId: string,
  payload: AudioPayload,
  blob: Blob,
) {
  if (blob.size !== payload.bytes + 16 || !allowedAudio(payload.mime))
    throw new Error("Voice recording is damaged or unsupported.");
  const raw = new Uint8Array(await blob.arrayBuffer());
  const bytes = await decryptBytes(
    keys,
    contextFor(id, senderId, "audio", "audio"),
    { version: 1, keyVersion: 1, iv: payload.iv, ciphertext: encodeBytes(raw) },
  );
  if (bytes.length !== payload.bytes)
    throw new Error("Voice recording is damaged.");
  return new Blob([bytes], { type: payload.mime });
}
