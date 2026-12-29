import type { Theme } from "../types/chat";

export const THEME_OPTIONS = [
  { value: "system", label: "System" },
  { value: "light", label: "Warm" },
  { value: "dark", label: "Mono" },
  { value: "asura", label: "Asura" },
  { value: "azure", label: "Azure" },
] as const satisfies readonly { value: Theme; label: string }[];

export function getTheme(): Theme {
  const saved = localStorage.getItem("message-grid-theme");
  return THEME_OPTIONS.find(({ value }) => value === saved)?.value ?? "system";
}

export function watchThemeColor(root: HTMLElement) {
  // Match the mobile browser chrome to the selected or system palette.
  const themeColor = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  function updateThemeColor() {
    const loading = root.firstElementChild?.classList.contains("app-loading");
    const surface = getComputedStyle(document.documentElement)
      .getPropertyValue(loading ? "--launch-canvas" : "--surface")
      .trim();
    if (surface) themeColor?.setAttribute("content", surface);
  }
  updateThemeColor();
  const observer = new MutationObserver(updateThemeColor);
  observer.observe(root, { childList: true });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", updateThemeColor);
}
