import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { MessengerApi } from "../lib/supabase/api";
import type { Profile, Quota, Device } from "../lib/supabase/contracts";
import type { RoomKeys } from "../lib/crypto/envelope";
import { useConversation } from "../lib/sync/useConversation";
import {
  disableNotifications,
  enableNotifications,
  stateOfNotifications,
  type NotificationState,
} from "../features/notifications/push";
import {
  PARTNER_ACCENT_HEX,
  playMessageChime,
  setUnreadIndicator,
  shouldPlayMessageSound,
  unlockNotificationAudio,
} from "../features/notifications/alerts";
import { ChatView } from "../features/chat/ChatView";
import type { Theme } from "../types/chat";
import { getTheme } from "../lib/theme";

const SettingsView = lazy(() =>
  import("../features/settings/SettingsView").then((mod) => ({
    default: mod.SettingsView,
  })),
);

export function Conversation({
  api,
  profile,
  keys,
  onLock,
  onSignOut,
  onForget,
}: {
  api: MessengerApi;
  profile: Profile;
  keys: RoomKeys;
  onLock: (reason?: string) => void;
  onSignOut: () => void;
  onForget: () => void;
}) {
  const chat = useConversation(api, profile, keys, onLock);
  const [settings, setSettings] = useState(false),
    [theme, setTheme] = useState<Theme>(getTheme),
    [devices, setDevices] = useState<Device[]>([]),
    [quota, setQuota] = useState<Quota>(),
    [notification, setNotification] = useState<NotificationState>("disabled"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string>();
  const lastAlertId = useRef<string | null>(null);
  const unreadCountRef = useRef(0);
  const hadGestureRef = useRef(false);
  const notificationRef = useRef<NotificationState>("disabled");
  notificationRef.current = notification;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("message-grid-theme", theme);
  }, [theme]);
  useEffect(() => {
    let active = true;
    void stateOfNotifications(api)
      .then((state) => {
        if (!active) return;
        setNotification(state);
        if (state === "enabled" && hadGestureRef.current) {
          unlockNotificationAudio();
        }
      })
      .catch(() => undefined);
    const unlockAudio = () => {
      hadGestureRef.current = true;
      if (notificationRef.current === "enabled") unlockNotificationAudio();
    };
    const clearIfActive = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) {
        unreadCountRef.current = 0;
        setUnreadIndicator(false);
      }
    };
    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });
    window.addEventListener("focus", clearIfActive);
    document.addEventListener("visibilitychange", clearIfActive);
    return () => {
      active = false;
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
      window.removeEventListener("focus", clearIfActive);
      document.removeEventListener("visibilitychange", clearIfActive);
      // Strict SEC-05 cleanup: never leave unread indicator on lock/sign-out.
      unreadCountRef.current = 0;
      setUnreadIndicator(false);
    };
  }, [api]);
  useEffect(() => {
    const alert = chat.incomingAlert;
    if (!alert || alert.id === lastAlertId.current) return;
    lastAlertId.current = alert.id;
    const hidden = document.visibilityState !== "visible";
    const focused = document.hasFocus();
    if (!hidden && focused) return;
    // Unread title/favicon indicator works REGARDLESS of notification toggle.
    unreadCountRef.current += 1;
    setUnreadIndicator(true, PARTNER_ACCENT_HEX, unreadCountRef.current);
    // Strict gate: audio plays ONLY when notifications are ON and unfocused.
    if (
      shouldPlayMessageSound({
        notificationsEnabled: notificationRef.current === "enabled",
        isDocumentHidden: hidden,
        hasFocus: focused,
      })
    ) {
      void playMessageChime();
    }
  }, [chat.incomingAlert]);
  const reloadSettings = useCallback(async () => {
    try {
      const result = await Promise.all([
        api.devices(),
        api.quota(),
        stateOfNotifications(api),
      ]);
      setDevices(result[0]);
      setQuota(result[1]);
      setNotification(result[2]);
      setError(undefined);
    } catch {
      setError("Settings could not be loaded. Check your connection.");
    }
  }, [api]);
  const openSettings = () => {
    setSettings(true);
    void reloadSettings();
  };
  const toggleNotifications = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (notification === "enabled") {
        await disableNotifications(api);
        setNotification("disabled");
      } else {
        const next = await enableNotifications(api);
        setNotification(next);
        if (next === "enabled") unlockNotificationAudio();
      }
    } catch {
      setError("Notification settings could not be changed.");
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (id: string) => {
    setBusy(true);
    try {
      if (!(await api.revoke(id))) throw new Error();
      if (id === profile.session_id) onLock();
      else await reloadSettings();
    } catch {
      setError("Could not revoke that device.");
    } finally {
      setBusy(false);
    }
  };
  const changePin = async (
    oldPin: string,
    newPin: string,
    password: string,
  ): Promise<boolean> => {
    setBusy(true);
    try {
      await api.unlock({ action: "change", oldPin, newPin, password });
      onLock();
      return true;
    } catch (value) {
      setError(
        value instanceof Error ? value.message : "Could not change PIN.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ChatView
        partnerName={profile.partner_display_name ?? "Partner"}
        ownName={profile.display_name}
        ownSlot={chat.ownSlot}
        presence={chat.presence}
        partnerFocused={chat.partnerFocused}
        partnerTyping={chat.partnerTyping}
        onTypingChange={chat.changeTyping}
        partnerLastSeenAt={chat.partnerLastSeenAt}
        messages={chat.messages}
        connection={chat.connection}
        loading={chat.loading}
        error={chat.error}
        hasOlder={chat.hasOlder}
        loadingOlder={chat.loadingOlder}
        firstUnreadId={chat.firstUnreadId}
        onLoadOlder={chat.loadOlder}
        onSendText={chat.sendText}
        onSendVoice={chat.sendVoice}
        onLoadAudio={chat.loadAudio}
        onRetry={chat.retry}
        onDiscardFailed={chat.discardFailed}
        onVisibleMessage={chat.visible}
        onSettings={openSettings}
        onLock={() => onLock()}
        draft={chat.draft}
        onDraftChange={chat.changeDraft}
        onRefresh={chat.refresh}
      />
      {settings && (
        <Suspense fallback={null}>
          <SettingsView
            open={settings}
            accountLabel={profile.display_name}
            theme={theme}
            devices={devices.map((device) => ({
              id: device.session_id,
              label: device.label,
              lastActiveAt: device.last_active_at,
              current: device.session_id === profile.session_id,
              revoked: !!device.revoked_at,
            }))}
            notificationState={notification}
            storage={
              quota
                ? {
                    usedBytes: quota.used_bytes,
                    limitBytes: quota.budget_bytes,
                  }
                : undefined
            }
            busy={busy}
            error={error}
            onClose={() => setSettings(false)}
            onThemeChange={setTheme}
            onLock={() => onLock()}
            onSignOut={onSignOut}
            onToggleNotifications={toggleNotifications}
            onTestSound={() => void playMessageChime()}
            onRevokeDevice={revoke}
            onExport={() =>
              void chat
                .exportHistory()
                .catch(() => setError("Export could not be completed."))
            }
            onForgetDevice={onForget}
            onChangePin={changePin}
          />
        </Suspense>
      )}
    </>
  );
}
