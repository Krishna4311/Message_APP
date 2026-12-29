import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type MessengerApi } from "../supabase/api";
import type { Profile, Receipt, MessageRow } from "../supabase/contracts";
import { type RoomKeys, decryptText, encryptText } from "../crypto/envelope";
import {
  contextFor,
  decodePayload,
  decodeRecording,
  encodePayload,
  encodeRecording,
  payloadSchema,
  type Payload,
} from "../crypto/payload";
import {
  deleteDraft,
  deleteQueued,
  getClearEpoch,
  listQueued,
  readDraft,
  saveDraft,
  saveQueued,
  type QueuedMessage,
} from "../storage/outbox";
import { contiguousAfter, memberSlot, mergeCommitted } from "./reconcile";
import type { ChatMessage, VoiceRecording } from "../../types/chat";

const errorText = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : "Could not complete the request. Try again.";
type Loaded = { row: MessageRow; payload: Payload | null };
type Pending = {
  item: QueuedMessage;
  payload: Payload | null;
  status: "queued" | "sending" | "failed";
};
export function useConversation(
  api: MessengerApi,
  profile: Profile,
  keys: RoomKeys,
  onLocked: (reason?: string) => void,
) {
  const [loaded, setLoaded] = useState<Map<string, Loaded>>(new Map());
  const [pending, setPending] = useState<Map<string, Pending>>(new Map());
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [connection, setConnection] = useState<
    "online" | "connecting" | "offline"
  >("connecting");
  const [loading, setLoading] = useState(true);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState("");
  const [initialRead, setInitialRead] = useState<number | null>(null);
  const [partnerOnline, setPartnerOnline] = useState(false);
  const [partnerTyping, setPartnerTyping] = useState(false);
  const publishTyping = useRef<((value: boolean) => void) | null>(null);
  const changeTyping = useCallback(
    (value: boolean) => publishTyping.current?.(value),
    [],
  );
  const [partnerLastSeenAt, setPartnerLastSeenAt] = useState<string | null>(
    null,
  );
  const [pageFocused, setPageFocused] = useState(
    () =>
      typeof document === "undefined" ||
      (document.visibilityState === "visible" && document.hasFocus()),
  );
  const lastTouchAt = useRef(0);
  const wasPartnerFocused = useRef(false);
  const [incomingAlert, setIncomingAlert] = useState<{
    id: string;
    seq: number;
  } | null>(null);
  const rows = useRef(new Map<string, MessageRow>()),
    cursor = useRef(0),
    before = useRef<number | null>(null);
  const active = useRef(false),
    initialized = useRef(false),
    syncing = useRef(false),
    wakeAgain = useRef(false),
    flushing = useRef(false),
    reading = useRef(false),
    readCursor = useRef(0),
    receivedCursor = useRef(0),
    seen = useRef(new Set<number>());
  const draftRef = useRef(""),
    draftId = useRef<string>(crypto.randomUUID()),
    draftWork = useRef(Promise.resolve()),
    draftTimer = useRef<number | undefined>(undefined),
    draftRevision = useRef(0),
    sessionEpoch = useRef(getClearEpoch(profile.user_id)),
    decodedCache = useRef(new Map<string, Payload>());
  const channel = useRef<BroadcastChannel | null>(null),
    retryAt = useRef(0),
    delay = useRef(1000);
  const handleError = useCallback(
    (value: unknown) => {
      if (!active.current) return;
      if (value instanceof ApiError && value.code === "locked") {
        onLocked("Your unlock session ended. Enter your PIN to continue.");
        return;
      }
      setError(errorText(value));
    },
    [onLocked],
  );
  const ingest = useCallback(
    async (incoming: MessageRow[], notify = false) => {
      // Skip decrypting rows that are already decoded in memory.
      const toDecode = incoming.filter(
        (row) => !decodedCache.current.has(row.id),
      );
      const freshlyDecoded = await Promise.all(
        toDecode.map(async (row) => ({
          row,
          payload: await decodePayload(keys, row).catch(() => null),
        })),
      );
      if (!active.current) return;
      for (const item of freshlyDecoded) {
        if (item.payload) decodedCache.current.set(item.row.id, item.payload);
      }
      const additions = incoming.map((row) => ({
        row,
        payload:
          decodedCache.current.get(row.id) ??
          freshlyDecoded.find((item) => item.row.id === row.id)?.payload ??
          null,
      }));
      if (notify) {
        const newestPartner = incoming
          .filter(
            (row) =>
              row.sender_id !== profile.user_id && !rows.current.has(row.id),
          )
          .sort((a, b) => b.seq - a.seq)[0];
        if (newestPartner)
          setIncomingAlert({ id: newestPartner.id, seq: newestPartner.seq });
      }
      rows.current = mergeCommitted(rows.current, incoming);
      setLoaded((current) => {
        const next = new Map(current);
        for (const item of additions) next.set(item.row.id, item);
        return next;
      });
      setPending((current) => {
        const next = new Map(current);
        for (const row of incoming) next.delete(row.id);
        return next;
      });
      for (const row of incoming)
        if (row.sender_id === profile.user_id)
          void deleteQueued(row.id).catch(() => undefined);
    },
    [keys, profile.user_id],
  );
  const updateReceipts = useCallback(async () => {
    const next = await api.receipts();
    if (!active.current) return;
    setReceipts(next);
    const own = next.find((r) => r.user_id === profile.user_id);
    if (own) {
      readCursor.current = Math.max(readCursor.current, own.read_seq);
      receivedCursor.current = Math.max(
        receivedCursor.current,
        own.received_seq,
      );
      setInitialRead((value) => value ?? own.read_seq);
    }
  }, [api, profile.user_id]);
  const advanceRead = useCallback(async () => {
    if (!active.current || reading.current || !navigator.onLine) return;
    reading.current = true;
    try {
      while (active.current) {
        for (const seq of seen.current)
          if (seq <= readCursor.current) seen.current.delete(seq);
        let next = readCursor.current;
        while (seen.current.has(next + 1)) next++;
        if (next === readCursor.current) break;
        const receipt = await api.read(next);
        readCursor.current = Math.max(readCursor.current, receipt.read_seq);
        receivedCursor.current = Math.max(
          receivedCursor.current,
          receipt.received_seq,
        );
      }
    } catch (value) {
      handleError(value);
    } finally {
      reading.current = false;
    }
  }, [api, handleError]);
  const catchUp = useCallback(async () => {
    if (!active.current) return;
    if (syncing.current) {
      wakeAgain.current = true;
      return;
    }
    syncing.current = true;
    try {
      do {
        wakeAgain.current = false;
        if (!initialized.current) {
          const page = await api.page();
          if (!active.current) return;
          await ingest(page.messages);
          before.current = page.messages[0]?.seq ?? null;
          setHasOlder(page.has_more);
          cursor.current = page.messages.at(-1)?.seq ?? 0;
          initialized.current = true;
        }
        let more = true;
        const notifyNew = initialized.current;
        while (more && active.current) {
          const page = await api.sync(cursor.current);
          if (!active.current) return;
          await ingest(page.messages, notifyNew);
          const next = contiguousAfter(cursor.current, page.messages);
          if (page.messages.length && next === cursor.current)
            throw new ApiError(
              "sequence_gap",
              "Waiting for missing messages. Try reconnecting.",
              true,
            );
          cursor.current = next;
          more = page.has_more;
        }
        await updateReceipts();
        if (!active.current) return;
        void advanceRead();
        const received = contiguousAfter(receivedCursor.current, [
          ...rows.current.values(),
        ]);
        if (received > receivedCursor.current) {
          await api.received(received);
          receivedCursor.current = Math.max(receivedCursor.current, received);
        }
        if (active.current) {
          setLoading(false);
          setConnection(navigator.onLine ? "online" : "offline");
          setError(undefined);
          delay.current = 1000;
        }
      } while (wakeAgain.current && active.current);
    } catch (value) {
      if (active.current) {
        setConnection("offline");
        setLoading(false);
        handleError(value);
        retryAt.current = Date.now() + delay.current;
        delay.current = Math.min(30000, delay.current * 2);
      }
    } finally {
      syncing.current = false;
    }
  }, [advanceRead, api, handleError, ingest, updateReceipts]);
  const readQueue = useCallback(async () => {
    const queue = await listQueued(profile.user_id);
    const entries = await Promise.all(
      queue
        .filter((item) => !rows.current.has(item.id))
        .map(async (item) => {
          let payload: Payload | null = null;
          try {
            payload = payloadSchema.parse(
              JSON.parse(
                await decryptText(
                  keys,
                  contextFor(item.id, item.userId, item.kind),
                  item.envelope,
                ),
              ),
            );
          } catch {
            /* retained ciphertext */
          }
          return [
            item.id,
            { item, payload, status: item.failed ? "failed" : "queued" },
          ] as const;
        }),
    );
    if (active.current)
      setPending(
        (current) =>
          new Map(
            entries.map(([id, value]) => [
              id,
              {
                ...value,
                status:
                  current.get(id)?.status === "sending"
                    ? "sending"
                    : value.status,
              },
            ]),
          ),
      );
  }, [keys, profile.user_id]);
  const flush = useCallback(async () => {
    if (!active.current || flushing.current || !navigator.onLine) return;
    flushing.current = true;
    async function work() {
      const queue = await listQueued(profile.user_id);
      for (const item of queue) {
        if (!active.current || !navigator.onLine) break;
        if (item.failed) continue;
        if (rows.current.has(item.id)) {
          await deleteQueued(item.id);
          continue;
        }
        setPending((current) => {
          const value = current.get(item.id);
          return value
            ? new Map(current).set(item.id, { ...value, status: "sending" })
            : current;
        });
        try {
          let row: MessageRow;
          if (item.kind === "audio") {
            if (!item.audio || !item.assetId)
              throw new ApiError(
                "invalid",
                "Voice data could not be recovered.",
                false,
              );
            await api.uploadAudio(item.assetId, item.audio);
            if (!active.current) break;
            row = await api.sendAudio(item.id, item.assetId, item.envelope);
          } else row = await api.sendText(item.id, item.envelope);
          await deleteQueued(item.id);
          if (active.current) {
            await ingest([row]);
            channel.current?.postMessage({ type: "queue" });
            wakeAgain.current = true;
            void catchUp();
          }
        } catch (value) {
          if (value instanceof ApiError && value.code === "locked") {
            handleError(value);
            break;
          }
          const permanent = value instanceof ApiError && !value.retryable;
          if (permanent) await saveQueued({ ...item, failed: true });
          if (active.current)
            setPending((current) => {
              const entry = current.get(item.id);
              return entry
                ? new Map(current).set(item.id, {
                    ...entry,
                    status: permanent ? "failed" : "queued",
                  })
                : current;
            });
          handleError(value);
          if (!permanent) break;
        }
      }
    }
    try {
      if (navigator.locks)
        await navigator.locks.request(
          `message-grid-outbox-${profile.user_id}`,
          { ifAvailable: true },
          async (lock) => {
            if (lock && active.current) await work();
          },
        );
      else await work();
    } catch (value) {
      handleError(value);
    } finally {
      flushing.current = false;
    }
  }, [api, catchUp, handleError, ingest, profile.user_id]);
  useEffect(() => {
    active.current = true;
    initialized.current = false;
    rows.current = new Map();
    cursor.current = 0;
    before.current = null;
    const bus =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel("message-grid-queue");
    channel.current = bus;
    if (bus)
      bus.onmessage = () => {
        void readQueue().then(flush).catch(handleError);
      };
    const stop = api.subscribe(
      () => void catchUp(),
      // Receipt-only updates skip sync_after/read/received round trips.
      () => void updateReceipts().catch(handleError),
      (connected) => {
        if (connected) {
          void catchUp();
          void flush();
        }
      },
    );
    const syncOwnSeen = (force = false) => {
      if (!navigator.onLine) return;
      const now = Date.now();
      if (!force && now - lastTouchAt.current < 60_000) return;
      lastTouchAt.current = now;
      void api.touchPresence().then((seenAt) => {
        if (active.current && seenAt) setPartnerLastSeenAt(seenAt);
      });
    };
    const refreshPartnerSeen = () => {
      if (!navigator.onLine) return;
      void api.partnerLastSeen().then((seenAt) => {
        if (active.current && seenAt) setPartnerLastSeenAt(seenAt);
      });
    };
    const presenceSub = api.subscribePresence(
      profile.user_id,
      profile.partner_id,
      (isPartnerNow, typing) => {
        if (!active.current) return;
        if (wasPartnerFocused.current && !isPartnerNow) {
          // Reflect immediate blur/close locally while reconciling with server.
          setPartnerLastSeenAt(new Date().toISOString());
          refreshPartnerSeen();
        }
        wasPartnerFocused.current = isPartnerNow;
        setPartnerOnline(isPartnerNow);
        setPartnerTyping(typing);
      },
    );
    publishTyping.current = presenceSub.setTyping;
    syncOwnSeen(true);
    void readQueue().then(flush).catch(handleError);
    void readDraft(profile.user_id)
      .then(async (saved) => {
        if (saved && active.current && draftRevision.current === 0) {
          const text = await decryptText(
            keys,
            contextFor(saved.id, profile.user_id, "text"),
            saved.envelope,
          );
          if (active.current && draftRevision.current === 0) {
            draftRef.current = text;
            draftId.current = saved.id;
            setDraft(text);
          }
        }
      })
      .catch(handleError);
    void catchUp();
    const isCurrentlyFocused = () =>
      document.visibilityState === "visible" && document.hasFocus();
    const online = () => {
      const focused = isCurrentlyFocused();
      setPageFocused(focused);
      presenceSub.setFocused(focused);
      if (focused) syncOwnSeen(false);
      else refreshPartnerSeen();
      void catchUp();
      void flush();
    };
    const offline = () => {
      setPageFocused(false);
      presenceSub.setFocused(false);
      setConnection("offline");
    };
    const onFocus = () => {
      setPageFocused(isCurrentlyFocused());
      presenceSub.setFocused(isCurrentlyFocused());
      syncOwnSeen(true);
      refreshPartnerSeen();
    };
    const onBlur = () => {
      setPageFocused(false);
      presenceSub.setFocused(false);
      syncOwnSeen(true);
    };
    const visible = () => {
      const isVisible = document.visibilityState === "visible";
      const focused = isVisible && document.hasFocus();
      setPageFocused(focused);
      presenceSub.setFocused(focused);
      syncOwnSeen(true);
      if (isVisible) online();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onBlur);
    window.addEventListener("beforeunload", offline);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(() => {
      if (navigator.onLine) {
        if (Date.now() >= retryAt.current) void catchUp();
        if (document.visibilityState === "visible") {
          void flush();
          if (document.hasFocus()) syncOwnSeen(false);
          else refreshPartnerSeen();
        }
      }
    }, 12000);
    return () => {
      active.current = false;
      stop();
      publishTyping.current = null;
      presenceSub.close();
      bus?.close();
      channel.current = null;
      window.clearInterval(timer);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onBlur);
      window.removeEventListener("beforeunload", offline);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [
    api,
    catchUp,
    flush,
    handleError,
    keys,
    profile.partner_id,
    profile.user_id,
    readQueue,
    updateReceipts,
  ]);
  const flushDraft = useCallback(() => {
    window.clearTimeout(draftTimer.current);
    draftTimer.current = undefined;
    const epoch = sessionEpoch.current;
    if (getClearEpoch(profile.user_id) !== epoch) return;
    const text = draftRef.current;
    const id = draftId.current;
    draftWork.current = draftWork.current
      .catch(() => undefined)
      .then(async () => {
        if (getClearEpoch(profile.user_id) !== epoch) return;
        if (text) {
          const envelope = await encryptText(
            keys,
            contextFor(id, profile.user_id, "text"),
            text,
          );
          if (getClearEpoch(profile.user_id) !== epoch) return;
          await saveDraft({ userId: profile.user_id, id, envelope }, epoch);
        } else {
          await deleteDraft(profile.user_id);
        }
      })
      .catch(handleError);
  }, [keys, profile.user_id, handleError]);
  const changeDraft = useCallback(
    (text: string) => {
      draftRevision.current++;
      draftRef.current = text;
      // Do NOT call setDraft(text) here — typing must stay local to the composer
      // so the conversation feed and personas never re-render per keystroke.
      window.clearTimeout(draftTimer.current);
      if (!text) {
        flushDraft();
        return;
      }
      draftTimer.current = window.setTimeout(flushDraft, 250);
    },
    [flushDraft],
  );
  useEffect(() => {
    const onHide = () => {
      if (draftTimer.current !== undefined) flushDraft();
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      if (draftTimer.current !== undefined) flushDraft();
    };
  }, [flushDraft]);
  const queue = useCallback(
    async (item: QueuedMessage, payload: Payload) => {
      try {
        await saveQueued(item);
        if (!active.current) return false;
        setPending((current) =>
          new Map(current).set(item.id, { item, payload, status: "queued" }),
        );
        channel.current?.postMessage({ type: "queue" });
        void flush();
        return true;
      } catch (value) {
        handleError(value);
        return false;
      }
    },
    [flush, handleError],
  );
  const sendText = useCallback(
    async (text: string, replyTo?: string) => {
      if (!text.trim() || text.length > 16384) return false;
      const id = crypto.randomUUID();
      const payload: Payload = { type: "text", text, replyTo };
      try {
        const envelope = await encodePayload(
          keys,
          id,
          profile.user_id,
          payload,
        );
        const saved = await queue(
          {
            id,
            userId: profile.user_id,
            kind: "text",
            envelope,
            createdAt: new Date().toISOString(),
          },
          payload,
        );
        if (saved && draftRef.current === text) changeDraft("");
        return saved;
      } catch (value) {
        handleError(value);
        return false;
      }
    },
    [keys, profile.user_id, queue, changeDraft, handleError],
  );
  const sendVoice = useCallback(
    async (recording: VoiceRecording, replyTo?: string) => {
      const id = crypto.randomUUID();
      try {
        const { payload, blob, envelope } = await encodeRecording(
          keys,
          id,
          profile.user_id,
          recording,
          replyTo,
        );
        return await queue(
          {
            id,
            userId: profile.user_id,
            kind: "audio",
            envelope,
            assetId: payload.assetId,
            audio: blob,
            createdAt: new Date().toISOString(),
          },
          payload,
        );
      } catch (value) {
        handleError(value);
        return false;
      }
    },
    [keys, profile.user_id, queue, handleError],
  );
  const loadOlder = useCallback(async () => {
    if (before.current === null || loadingOlder || !hasOlder) return;
    setLoadingOlder(true);
    try {
      const page = await api.page(before.current);
      await ingest(page.messages);
      if (active.current) {
        before.current = page.messages[0]?.seq ?? before.current;
        setHasOlder(page.has_more);
        const received = contiguousAfter(receivedCursor.current, [
          ...rows.current.values(),
        ]);
        if (received > receivedCursor.current) {
          await api.received(received);
          receivedCursor.current = Math.max(receivedCursor.current, received);
        }
      }
    } catch (value) {
      handleError(value);
    } finally {
      if (active.current) setLoadingOlder(false);
    }
  }, [api, hasOlder, loadingOlder, ingest, handleError]);
  const retry = useCallback(
    (id: string) => {
      void (async () => {
        const item = (await listQueued(profile.user_id)).find(
          (value) => value.id === id,
        );
        if (item) {
          await saveQueued({ ...item, failed: false });
          await readQueue();
          await flush();
        }
      })().catch(handleError);
    },
    [profile.user_id, readQueue, flush, handleError],
  );
  const discardFailed = useCallback(
    (id: string) => {
      void (async () => {
        await deleteQueued(id);
        if (active.current) {
          setPending((current) => {
            const next = new Map(current);
            next.delete(id);
            return next;
          });
        }
      })().catch(handleError);
    },
    [handleError],
  );
  const visible = useCallback(
    (sequence: number) => {
      if (
        !active.current ||
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        sequence <= readCursor.current
      )
        return;
      seen.current.add(sequence);
      queueMicrotask(() => void advanceRead());
    },
    [advanceRead],
  );
  const loadAudio = useCallback(
    async (id: string) => {
      const item = loaded.get(id);
      const provisional = pending.get(id);
      const payload = item?.payload ?? provisional?.payload;
      if (payload?.type !== "audio")
        throw new Error("Voice message is unavailable.");
      const blob =
        provisional?.item.audio ?? (await api.downloadAudio(payload.assetId));
      return decodeRecording(
        keys,
        id,
        item?.row.sender_id ?? profile.user_id,
        payload,
        blob,
      );
    },
    [api, keys, loaded, pending, profile.user_id],
  );
  const messages = useMemo<ChatMessage[]>(() => {
    const partner = receipts.find(
      (value) => value.user_id === profile.partner_id,
    );
    const committed = [...loaded.values()]
      .sort((a, b) => a.row.seq - b.row.seq)
      .map(({ row, payload }): ChatMessage => {
        const mine = row.sender_id === profile.user_id;
        return {
          id: row.id,
          seq: row.seq,
          mine,
          senderName: mine
            ? profile.display_name
            : (profile.partner_display_name ?? "Partner"),
          createdAt: row.created_at,
          kind: payload?.type ?? "unreadable",
          text: payload?.type === "text" ? payload.text : undefined,
          durationMs:
            payload?.type === "audio" ? payload.durationMs : undefined,
          replyTo: payload?.replyTo,
          status: mine
            ? partner && partner.read_seq >= row.seq
              ? "read"
              : partner && partner.received_seq >= row.seq
                ? "delivered"
                : "sent"
            : undefined,
        };
      });
    const queued = [...pending.values()]
      .filter((value) => !loaded.has(value.item.id))
      .map(({ item, payload, status }): ChatMessage => ({
        id: item.id,
        mine: true,
        senderName: profile.display_name,
        createdAt: item.createdAt,
        kind: payload?.type ?? "unreadable",
        text: payload?.type === "text" ? payload.text : undefined,
        durationMs: payload?.type === "audio" ? payload.durationMs : undefined,
        replyTo: payload?.replyTo,
        status,
      }));
    return [...committed, ...queued];
  }, [
    loaded,
    pending,
    profile.display_name,
    profile.partner_display_name,
    profile.partner_id,
    profile.user_id,
    receipts,
  ]);
  const firstUnreadId =
    initialRead === null
      ? undefined
      : messages.find(
          (msg) => !msg.mine && msg.seq !== undefined && msg.seq > initialRead,
        )?.id;
  const exportHistory = useCallback(async () => {
    const result: {
      id: string;
      sender: string;
      createdAt: string;
      kind: string;
      text?: string;
    }[] = [];
    let after = 0;
    let more = true;
    while (more && active.current) {
      const page = await api.sync(after);
      for (const row of page.messages) {
        const payload = await decodePayload(keys, row).catch(() => null);
        result.push({
          id: row.id,
          sender:
            row.sender_id === profile.user_id
              ? profile.display_name
              : (profile.partner_display_name ?? "Partner"),
          createdAt: row.created_at,
          kind: payload?.type ?? "unreadable",
          text: payload?.type === "text" ? payload.text : undefined,
        });
      }
      const next = contiguousAfter(after, page.messages);
      if (page.messages.length && next === after)
        throw new Error("Missing history.");
      after = next;
      more = page.has_more;
    }
    if (!active.current) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "message-grid-history.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [api, keys, profile]);
  const ownSlot = memberSlot(receipts, profile.user_id, profile.partner_id);
  const ownOnline = connection === "online" && pageFocused;
  const presence = useMemo(
    () => ({
      A: ownSlot === "A" ? ownOnline : ownSlot === "B" ? partnerOnline : false,
      B: ownSlot === "B" ? ownOnline : ownSlot === "A" ? partnerOnline : false,
    }),
    [ownSlot, ownOnline, partnerOnline],
  );
  return {
    messages,
    ownSlot,
    presence,
    partnerFocused: partnerOnline,
    partnerTyping: partnerOnline && partnerTyping && connection !== "offline",
    changeTyping,
    partnerLastSeenAt,
    incomingAlert,
    connection,
    loading,
    error,
    hasOlder,
    loadingOlder,
    firstUnreadId,
    draft,
    changeDraft,
    sendText,
    sendVoice,
    loadOlder,
    loadAudio,
    retry,
    discardFailed,
    visible,
    exportHistory,
    refresh: catchUp,
  };
}
