import type { Theme } from "../components/uiTypes";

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
