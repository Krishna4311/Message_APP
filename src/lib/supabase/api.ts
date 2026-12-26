import { z } from "zod";
import type { MessengerClient } from "./client";
import {
  audioReservationSchema,
  deviceSchema,
  keyCheckSchema,
  messageSchema,
  pageSchema,
  profileSchema,
  quotaSchema,
  receiptSchema,
  unlockSchema,
} from "./contracts";
import { ROOM_ID, type Envelope } from "../crypto/envelope";

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}
function safeError(code?: string, status?: number): ApiError {
  if (code === "42501" || status === 401 || status === 403)
    return new ApiError("locked", "Unlock the conversation again.", false);
  if (code === "23505" || status === 409)
    return new ApiError(
      "conflict",
      "This item conflicts with a saved message.",
      false,
    );
  if (code === "22023" || status === 400 || status === 413)
    return new ApiError("invalid", "The request could not be accepted.", false);
  if (status === 429 || code === "57014")
    return new ApiError(
      "try_later",
      "Too many requests. Try again later.",
      true,
    );
  return new ApiError(
    "connection",
    "Could not reach the conversation. Try again.",
    true,
  );
}
function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success)
    throw new ApiError(
      "invalid_response",
      "The conversation returned an unexpected response.",
      false,
    );
  return parsed.data;
}
function envelopeArgs(envelope: Envelope) {
  return {
    p_ciphertext: envelope.ciphertext,
    p_iv: envelope.iv,
    p_encryption_version: envelope.version,
    p_key_version: envelope.keyVersion,
  };
}
export function makeApi(client: MessengerClient) {
  async function rpc<T>(
    name: string,
    args: Record<string, unknown>,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const { data, error, status } = await client.rpc(name, args);
    if (error) throw safeError(error.code, status);
    return parse(schema, data);
  }
  return {
    client,
    profile: () => rpc("get_profile", {}, profileSchema),
    async unlock(
      input:
        | { action: "unlock"; pin: string }
        | { action: "enroll"; pin: string; password: string }
        | {
            action: "change";
            oldPin: string;
            newPin: string;
            password: string;
          },
    ) {
      const { data, error } = await client.functions.invoke("unlock", {
        body: input,
      });
      if (error) {
        const response =
          "context" in error && error.context instanceof Response
            ? error.context
            : undefined;
        if (response) {
          let code: string | undefined;
          let retryAfter: number | undefined;
          try {
            const body = z
              .object({ code: z.string(), retryAfter: z.number().optional() })
              .parse(await response.json());
            code = body.code;
            retryAfter = body.retryAfter;
          } catch {
            /* sanitized below */
          }
          if (code === "wrong_pin")
            throw new ApiError(code, "Incorrect PIN. Try again.", false);
          if (code === "rate_limited")
            throw new ApiError(
              code,
              `Too many attempts. Try again in ${Math.max(1, Math.ceil((retryAfter ?? 300) / 60))} minutes.`,
              false,
            );
          if (code === "reauth_failed")
            throw new ApiError(
              code,
              "Check your account password and try again.",
              false,
            );
          throw safeError(code, response.status);
        }
        throw safeError();
      }
      return parse(unlockSchema, data);
    },
    lock: () => rpc("lock_session", {}, z.boolean()),
    renew: () =>
      rpc("renew_session", {}, z.iso.datetime({ offset: true }).nullable()),
    devices: () => rpc("list_devices", {}, z.array(deviceSchema)),
    revoke: (sessionId: string) =>
      rpc("revoke_device", { p_session_id: sessionId }, z.boolean()),
    keyCheck: () => rpc("get_room_key_check", {}, keyCheckSchema.nullable()),
    enrollKey: (envelope: Envelope) =>
      rpc("enroll_room_key_check", envelopeArgs(envelope), keyCheckSchema),
    page: (before: number | null = null, limit = 50) =>
      rpc(
        "page_messages",
        { p_before_seq: before, p_limit: limit },
        pageSchema,
      ),
    sync: (after: number, limit = 100) =>
      rpc("sync_after", { p_after_seq: after, p_limit: limit }, pageSchema),
    receipts: () => rpc("get_receipts", {}, z.array(receiptSchema)),
    received: (seq: number) =>
      rpc("ack_received", { p_seq: seq }, receiptSchema),
    read: (seq: number) => rpc("mark_read", { p_seq: seq }, receiptSchema),
    sendText: (id: string, envelope: Envelope) =>
      rpc(
        "send_message",
        { p_id: id, ...envelopeArgs(envelope) },
        messageSchema,
      ),
    quota: () => rpc("voice_quota", {}, quotaSchema),
    reserveAudio: (id: string, size: number) =>
      rpc("reserve_audio", { p_id: id, p_size: size }, audioReservationSchema),
    async uploadAudio(assetId: string, blob: Blob) {
      const reservation = await this.reserveAudio(assetId, blob.size);
      if (
        reservation.object_path !== `${ROOM_ID}/${assetId}` ||
        reservation.ciphertext_size !== blob.size
      )
        throw new ApiError("conflict", "Voice reservation changed.", false);
      if (reservation.state === "ready") return;
      const { error } = await client.storage
        .from("voice")
        .upload(reservation.object_path, blob, {
          contentType: "application/octet-stream",
          upsert: false,
        });
      // If an earlier attempt uploaded but lost its response, finalize verifies existing bytes and size.
      if (
        error &&
        !["Duplicate", "409", "ResourceAlreadyExists"].some(
          (value) =>
            error.message.includes(value) ||
            ("statusCode" in error && String(error.statusCode) === value),
        )
      )
        throw safeError();
    },
    sendAudio: (id: string, assetId: string, envelope: Envelope) =>
      rpc(
        "send_audio",
        { p_id: id, p_audio_id: assetId, ...envelopeArgs(envelope) },
        messageSchema,
      ),
    async downloadAudio(assetId: string) {
      const { data, error } = await client.storage
        .from("voice")
        .download(`${ROOM_ID}/${assetId}`);
      if (error || !data) throw safeError();
      return data;
    },
    pushEnabled: () => rpc("push_enabled", {}, z.boolean()),
    subscribePush: (subscription: PushSubscriptionJSON) =>
      rpc(
        "register_push",
        {
          p_endpoint: subscription.endpoint,
          p_p256dh: subscription.keys?.p256dh,
          p_auth: subscription.keys?.auth,
          p_expiration_at: subscription.expirationTime
            ? new Date(subscription.expirationTime).toISOString()
            : null,
        },
        z.boolean(),
      ),
    unsubscribePush: () => rpc("unsubscribe_push", {}, z.boolean()),
    touchPresence: () =>
      rpc(
        "touch_presence",
        {},
        z.iso.datetime({ offset: true }).nullable(),
      ).catch(() => null),
    partnerLastSeen: () =>
      rpc(
        "get_partner_last_seen",
        {},
        z.iso.datetime({ offset: true }).nullable(),
      ).catch(() => null),
    subscribe(
      onMessageWake: () => void,
      onReceiptWake: () => void,
      onConnection: (connected: boolean) => void,
    ) {
      const channel = client
        .channel(`conversation-${crypto.randomUUID()}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "messages" },
          onMessageWake,
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "receipts" },
          onReceiptWake,
        )
        .subscribe((status) => onConnection(status === "SUBSCRIBED"));
      return () => {
        void client.removeChannel(channel);
      };
    },
    subscribePresence(
      userId: string,
      onChange: (focusedUserIds: string[]) => void,
    ) {
      const channel = client.channel(`room:${ROOM_ID}:presence`, {
        config: { private: true, presence: { key: userId } },
      });
      let subscribed = false;
      let warned = false;
      let focused =
        document.visibilityState === "visible" && document.hasFocus();
      const report = () => {
        const state = channel.presenceState<{ focused?: boolean }>();
        const activeIds: string[] = [];
        for (const [key, entries] of Object.entries(state)) {
          if (
            Array.isArray(entries) &&
            entries.some((entry) => entry?.focused === true)
          ) {
            activeIds.push(key);
          }
        }
        onChange(activeIds);
      };
      const syncTrack = () => {
        if (!subscribed) return;
        if (focused) {
          void channel.track({ focused: true }).catch(() => undefined);
        } else {
          void channel.untrack().catch(() => undefined);
        }
      };
      channel
        .on("presence", { event: "sync" }, report)
        .on("presence", { event: "join" }, report)
        .on("presence", { event: "leave" }, report)
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            subscribed = true;
            syncTrack();
            report();
            return;
          }
          // Fail closed without disrupting the live conversation if the optional
          // private presence policy is not yet enabled on the backend.
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            subscribed = false;
            if (!warned) {
              warned = true;
              console.warn(
                "[presence] private channel unavailable — apply supabase/migrations/20261225000100_presence.sql",
              );
            }
            onChange([]);
          }
        });
      return {
        setFocused(next: boolean) {
          focused = next;
          syncTrack();
        },
        close() {
          if (subscribed) void channel.untrack().catch(() => undefined);
          subscribed = false;
          void client.removeChannel(channel);
        },
      };
    },
  };
}
export type MessengerApi = ReturnType<typeof makeApi>;
