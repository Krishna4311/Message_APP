import type { MessengerClient } from "./client";
import { ROOM_ID } from "../crypto/envelope";

const refreshMs = 1500;
const expiryMs = 4500;
const maxTabLength = 64;
const maxTrackedTabs = 20;

export function subscribePresence(
  client: MessengerClient,
  userId: string,
  partnerId: string | null,
  onChange: (focused: boolean, typing: boolean) => void,
) {
  const channel = client.channel(`room:${ROOM_ID}:presence`, {
    config: { private: true, presence: { key: userId } },
  });
  // Scope typing to a tab so stopping on one device cannot silence another.
  const tab = crypto.randomUUID();
  const timers = new Map<string, number>();
  let subscribed = false;
  let closed = false;
  let warned = false;
  let focused = document.visibilityState === "visible" && document.hasFocus();
  let typing = false;
  let lastPulse = 0;

  function clearTab(id: string) {
    window.clearTimeout(timers.get(id));
    timers.delete(id);
  }

  function report() {
    if (closed) return;
    const entries =
      subscribed && partnerId && partnerId !== userId
        ? (channel.presenceState<{ focused?: boolean; tab?: string }>()[
            partnerId
          ] ?? [])
        : [];
    const active = entries.filter((entry) => entry?.focused === true);
    for (const id of timers.keys()) {
      if (!active.some((entry) => entry.tab === id)) clearTab(id);
    }
    onChange(active.length > 0, timers.size > 0);
  }

  function syncFocus() {
    if (!subscribed || closed) return;
    if (focused) {
      void channel.track({ focused: true, tab }).catch(() => undefined);
    } else {
      void channel.untrack().catch(() => undefined);
    }
  }

  function setTyping(next: boolean) {
    if (!subscribed || closed || !focused || !navigator.onLine) return;
    const now = performance.now();
    if (typing === next && (!next || now - lastPulse < refreshMs)) return;
    typing = next;
    lastPulse = now;
    // Broadcast is ephemeral. Never send the draft or track each edit in Presence.
    void channel
      .send({ type: "broadcast", event: "typing", payload: { tab, typing } })
      .catch(() => undefined);
  }

  channel
    .on("presence", { event: "sync" }, report)
    .on("broadcast", { event: "typing" }, ({ payload }) => {
      if (
        !subscribed ||
        closed ||
        typeof payload?.tab !== "string" ||
        payload.tab.length === 0 ||
        payload.tab.length > maxTabLength ||
        typeof payload.typing !== "boolean"
      )
        return;
      const id = payload.tab;
      if (payload.typing && !timers.has(id) && timers.size >= maxTrackedTabs)
        return;
      clearTab(id);
      if (payload.typing) {
        // A tab can disappear before sending its stop event.
        timers.set(
          id,
          window.setTimeout(() => {
            clearTab(id);
            report();
          }, expiryMs),
        );
      }
      report();
    })
    .subscribe((status) => {
      if (closed) return;
      subscribed = status === "SUBSCRIBED";
      if (subscribed) syncFocus();
      else typing = false;
      report();
      if (!warned && (status === "CHANNEL_ERROR" || status === "TIMED_OUT")) {
        warned = true;
        console.warn(
          "[presence] private channel unavailable — check private room policies",
        );
      }
    });

  return {
    setFocused(next: boolean) {
      if (focused === next) return;
      if (!next) setTyping(false);
      focused = next;
      syncFocus();
    },
    setTyping,
    close() {
      closed = true;
      for (const id of timers.keys()) clearTab(id);
      if (subscribed) void channel.untrack().catch(() => undefined);
      subscribed = false;
      void client.removeChannel(channel);
    },
  };
}
