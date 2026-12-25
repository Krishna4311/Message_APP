import { decodeBytes } from "../../lib/crypto/envelope";
import type { MessengerApi } from "../../lib/supabase/api";
export type NotificationState =
  "enabled" | "disabled" | "denied" | "unsupported";
export function supportedNotifications() {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window &&
    window.isSecureContext &&
    Boolean(import.meta.env.VITE_VAPID_PUBLIC_KEY)
  );
}
export async function stateOfNotifications(
  api: MessengerApi,
): Promise<NotificationState> {
  if (!supportedNotifications()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return Notification.permission === "granted" && (await api.pushEnabled())
    ? "enabled"
    : "disabled";
}
export async function enableNotifications(
  api: MessengerApi,
): Promise<NotificationState> {
  if (!supportedNotifications()) return "unsupported";
  if ((await Notification.requestPermission()) !== "granted")
    return Notification.permission === "denied" ? "denied" : "disabled";
  const key = import.meta.env.VITE_VAPID_PUBLIC_KEY;
  if (!key) throw new Error("Notifications are not configured.");
  const registration = await navigator.serviceWorker.ready;
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeBytes(key),
    }));
  if (!(await api.subscribePush(subscription.toJSON())))
    throw new Error("Could not enable notifications.");
  return "enabled";
}
export async function disableNotifications(api: MessengerApi) {
  await api.unsubscribePush();
  if ("serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  }
}
