import { describe, expect, it } from "vitest";
import {
  buildFaviconDataUrl,
  PARTNER_ACCENT_HEX,
  shouldPlayMessageSound,
} from "../../src/features/notifications/alerts";

describe("notification alerts", () => {
  it("uses her Azure skin accent color for the subtle unread indicator", () => {
    expect(PARTNER_ACCENT_HEX).toBe("#96c3cf");
    const svg = decodeURIComponent(buildFaviconDataUrl());
    expect(svg).toContain('fill="#96c3cf"');
  });

  it("rejects invalid colors in favicon SVG", () => {
    const svg = decodeURIComponent(buildFaviconDataUrl('"><script>'));
    expect(svg).toContain(`fill="${PARTNER_ACCENT_HEX}"`);
    expect(svg).not.toContain("<script>");
  });

  it("strictly gates audio on notifications enabled AND page not focused", () => {
    // Strictly silent when notifications are OFF
    expect(
      shouldPlayMessageSound({
        notificationsEnabled: false,
        isDocumentHidden: true,
        hasFocus: false,
      }),
    ).toBe(false);
    expect(
      shouldPlayMessageSound({
        notificationsEnabled: false,
        isDocumentHidden: false,
        hasFocus: false,
      }),
    ).toBe(false);

    // Silent when user is already focused inside the visible page
    expect(
      shouldPlayMessageSound({
        notificationsEnabled: true,
        isDocumentHidden: false,
        hasFocus: true,
      }),
    ).toBe(false);

    // Plays when enabled AND hidden or unfocused
    expect(
      shouldPlayMessageSound({
        notificationsEnabled: true,
        isDocumentHidden: true,
        hasFocus: true,
      }),
    ).toBe(true);
    expect(
      shouldPlayMessageSound({
        notificationsEnabled: true,
        isDocumentHidden: false,
        hasFocus: false,
      }),
    ).toBe(true);
  });
});
