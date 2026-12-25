export function AppMark({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`app-mark ${className}`}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      <rect x="1" y="1" width="46" height="46" rx="14" fill="currentColor" />
      <path
        d="M12 17.5h17a5 5 0 0 1 0 10H20l-5 5v-5h-3"
        stroke="var(--accent-contrast)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17 12h12a10 10 0 0 1 0 20h-5"
        stroke="var(--accent-contrast)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
