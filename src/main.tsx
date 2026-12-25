import { createRoot } from "react-dom/client";
import "@fontsource-variable/manrope";
import "./styles/index.css";
import { App } from "./app/App";
import { getTheme } from "./lib/theme";

document.documentElement.dataset.theme = getTheme();

// Match the mobile browser chrome to the selected or system palette.
const themeColor = document.querySelector<HTMLMetaElement>(
  'meta[name="theme-color"]',
);
function updateThemeColor() {
  const surface = getComputedStyle(document.documentElement)
    .getPropertyValue("--surface")
    .trim();
  if (surface) themeColor?.setAttribute("content", surface);
}
updateThemeColor();
new MutationObserver(updateThemeColor).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});
window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", updateThemeColor);

// Pin mobile app height to visualViewport only when it changes meaningfully
// (e.g. soft keyboard open/close) to prevent browser-chrome bounce while keeping
// the composer anchored cleanly above the keyboard.
let lastViewportHeight = 0;
function syncViewportHeight() {
  const height = Math.round(
    window.visualViewport?.height ?? window.innerHeight,
  );
  if (height <= 0 || Math.abs(height - lastViewportHeight) < 2) return;
  lastViewportHeight = height;
  document.documentElement.style.setProperty("--app-height", `${height}px`);
}
syncViewportHeight();
window.visualViewport?.addEventListener("resize", syncViewportHeight);
window.addEventListener("resize", syncViewportHeight);

const root = document.getElementById("root");
if (!root) throw new Error("Application root is missing.");
createRoot(root).render(<App />);
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
