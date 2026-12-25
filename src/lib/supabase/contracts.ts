import { z } from "zod";

const uuid = z.uuid();
const sequence = z.coerce
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
const checkedDate = z.iso.datetime({ offset: true });
const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/);
export const messageSchema = z.object({
  id: uuid,
  room_id: uuid,
  seq: sequence.positive(),
  sender_id: uuid,
  kind: z.enum(["text", "audio"]),
  ciphertext: base64url,
  iv: base64url.length(16),
  encryption_version: z.literal(1),
  key_version: z.literal(1),
  created_at: checkedDate,
  audio_id: uuid.nullable(),
});
export const pageSchema = z.object({
  messages: z.array(messageSchema),
  has_more: z.boolean(),
  next_cursor: sequence.nullable(),
});
export const receiptSchema = z.object({
  user_id: uuid,
  received_seq: sequence,
  read_seq: sequence,
  // Members without any committed receipts are returned with a null timestamp.
  updated_at: checkedDate.nullable(),
});
export const keyCheckSchema = z.object({
  room_id: uuid,
  ciphertext: base64url,
  iv: base64url.length(16),
  encryption_version: z.literal(1),
  key_version: z.literal(1),
});
export const profileSchema = z.object({
  user_id: uuid,
  session_id: uuid,
  display_name: z.string(),
  pin_enrolled: z.boolean(),
  unlocked: z.boolean(),
  expires_at: checkedDate.nullable(),
  partner_id: uuid.nullable(),
  partner_display_name: z.string().nullable(),
});
export const deviceSchema = z.object({
  session_id: uuid,
  label: z.string(),
  created_at: checkedDate,
  last_active_at: checkedDate,
  revoked_at: checkedDate.nullable(),
});
export const quotaSchema = z.object({
  used_bytes: sequence,
  budget_bytes: sequence.positive(),
  percentage: z.coerce.number().nonnegative(),
  state: z.enum(["normal", "warning", "maintenance", "blocked"]),
});
export const audioReservationSchema = z.object({
  id: uuid,
  object_path: z.string(),
  ciphertext_size: sequence,
  state: z.string(),
});
export const unlockSchema = z.object({
  code: z.enum(["unlocked", "pin_changed"]),
  expiresAt: checkedDate.optional(),
});
export type MessageRow = z.infer<typeof messageSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type Device = z.infer<typeof deviceSchema>;
export type Quota = z.infer<typeof quotaSchema>;
export type Page = z.infer<typeof pageSchema>;
export type KeyCheck = z.infer<typeof keyCheckSchema>;
