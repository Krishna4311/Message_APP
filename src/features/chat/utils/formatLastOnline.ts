const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const dateWithYearFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** Formats partner presence text beside their name:
 * - Focused & online: "online" (no time or date)
 * - Unfocused / closed with known timestamp: "last online - <time>, <date>"
 * - Unknown (e.g. optional presence migration not yet applied): null */
export function formatPartnerStatus(
  partnerFocused: boolean,
  lastSeenAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (partnerFocused) return "online";
  if (!lastSeenAt) return null;
  const parsed = new Date(lastSeenAt);
  if (Number.isNaN(parsed.getTime())) return null;
  const dateFormatter =
    parsed.getFullYear() === now.getFullYear()
      ? dateFormat
      : dateWithYearFormat;
  return `last online - ${timeFormat.format(parsed)}, ${dateFormatter.format(parsed)}`;
}
