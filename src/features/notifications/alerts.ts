import { mark } from "../../lib/brand";

/** Her skin (Slot B / Azure) accent color for the subtle unread indicator. */
export const PARTNER_ACCENT_HEX = "#96c3cf";
export const DEFAULT_TITLE = "MESSAGE_GRID";
export const UNREAD_TITLE = "● MESSAGE_GRID";
const DEFAULT_ICON = "/icon-192.png";

let sharedAudioContext: AudioContext | null = null;

export interface SoundGateInput {
  notificationsEnabled: boolean;
  isDocumentHidden: boolean;
  hasFocus: boolean;
}

/** Strict audio gate: plays ONLY when notifications are enabled AND the user
 * is not actively focused inside the page. Strictly silent otherwise. */
export function shouldPlayMessageSound({
  notificationsEnabled,
  isDocumentHidden,
  hasFocus,
}: SoundGateInput): boolean {
  return notificationsEnabled && (isDocumentHidden || !hasFocus);
}

/** Discreet title badge with zero sender or message content. */
export function formatUnreadTitle(count = 1): string {
  const safeCount = Number.isFinite(count) ? Math.floor(count) : 1;
  return safeCount > 1 ? `● (${safeCount}) ${DEFAULT_TITLE}` : UNREAD_TITLE;
}

/** Generates an inline SVG favicon matching the paired-line app mark with a
 * subtle dot in her skin accent color. No conversation text or sender data. */
export function buildFaviconDataUrl(accentHex = PARTNER_ACCENT_HEX): string {
  const safeColor = /^#[0-9a-f]{6}$/i.test(accentHex)
    ? accentHex
    : PARTNER_ACCENT_HEX;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" rx="18" fill="${mark.tile}"/>` +
    `<g transform="scale(1.333333)" fill="none" stroke-width="${mark.weight}" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="${mark.innerPath}" stroke="${mark.inner}"/>` +
    `<path d="${mark.outerPath}" stroke="${mark.outer}"/></g>` +
    `<circle cx="52" cy="12" r="10" fill="${safeColor}"/>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Updates the browser tab title and favicon dot subtly when unread. Works
 * whether notifications are enabled or disabled, and leaks zero content. */
export function setUnreadIndicator(
  unread: boolean,
  accentHex = PARTNER_ACCENT_HEX,
  unreadCount = 1,
): void {
  if (typeof document === "undefined") return;
  document.title = unread ? formatUnreadTitle(unreadCount) : DEFAULT_TITLE;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link) {
    link.type = unread ? "image/svg+xml" : "image/png";
    link.href = unread ? buildFaviconDataUrl(accentHex) : DEFAULT_ICON;
  }
}

/** Must be called from a user gesture so browsers allow later chimes. */
export function unlockNotificationAudio(): void {
  if (typeof window === "undefined") return;
  const AudioCtor = window.AudioContext;
  if (!AudioCtor) return;
  if (!sharedAudioContext) sharedAudioContext = new AudioCtor();
  if (sharedAudioContext.state === "suspended") {
    void sharedAudioContext.resume().catch(() => undefined);
  }
}

/** Plays a soft two-note chime via Web Audio API. Zero external audio assets.
 * Awaits AudioContext.resume() when suspended so notes are never silently
 * dropped before browser audio hardware wakes. */
export async function playMessageChime(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const AudioCtor = window.AudioContext;
  if (!AudioCtor) return false;
  try {
    const context = sharedAudioContext ?? new AudioCtor();
    sharedAudioContext = context;
    if (context.state === "suspended") {
      await context.resume();
    }
    const now = context.currentTime;
    const notes: [number, number][] = [
      [523.25, 0], // C5
      [659.25, 0.09], // E5
    ];
    for (const [frequency, offset] of notes) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.08, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.3);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now + offset);
      oscillator.stop(now + offset + 0.32);
    }
    return true;
  } catch {
    return false;
  }
}
