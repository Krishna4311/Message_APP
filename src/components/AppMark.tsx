import { mark } from "../lib/brand";

export function AppMark({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`app-mark ${className}`}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      strokeWidth={mark.weight}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="48" height="48" rx="14" fill={mark.tile} />
      <path d={mark.innerPath} pathLength="1" stroke={mark.inner} />
      <path d={mark.outerPath} pathLength="1" stroke={mark.outer} />
    </svg>
  );
}
