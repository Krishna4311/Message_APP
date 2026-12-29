import type { Theme } from "../../types/chat";
import { THEME_OPTIONS } from "../../lib/theme";

interface ThemePickerProps {
  theme: Theme;
  onChange: (value: Theme) => void;
}

export function ThemePicker({ theme, onChange }: ThemePickerProps) {
  return (
    <fieldset className="theme-fieldset">
      <legend className="sr-only">Color theme</legend>
      {THEME_OPTIONS.map(({ value: option, label }) => (
        <label
          key={option}
          className={`theme-option ${theme === option ? "selected" : ""}`}
        >
          <input
            type="radio"
            name="theme"
            value={option}
            checked={theme === option}
            onChange={() => onChange(option)}
          />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}
