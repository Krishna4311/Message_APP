export const RENEW_INTERVAL_MS = 10 * 60_000;

/** Returns true once the server-issued unlock grant expiry has been reached. */
export function isSessionExpired(nowMs: number, expiresAtMs: number): boolean {
  return !Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs;
}

/**
 * Only treat pagehide as an app/tab close when the browser is not placing
 * the page into bfcache (mobile app switches often set persisted = true).
 */
export function shouldCloseLock(event: { persisted?: boolean }): boolean {
  return !event.persisted;
}

/** Periodic fallback renewal while the tab is open and visible. */
export function shouldRenewSession(
  nowMs: number,
  lastRenewMs: number,
  hidden: boolean,
): boolean {
  return !hidden && nowMs - lastRenewMs >= RENEW_INTERVAL_MS;
}
