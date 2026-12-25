export type TextSegment =
  | { type: "text"; value: string }
  | { type: "link"; value: string; href: string };

const HTTPS_URL_PATTERN = /https:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

/** Splits plain message text into safe text and verified https:// link tokens.
 * Strictly rejects http:, javascript:, data:, credentials, and malformed URLs. */
export function splitMessageLinks(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let lastIndex = 0;
  HTTPS_URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTTPS_URL_PATTERN.exec(text)) !== null) {
    const start = match.index;
    let raw = match[0];
    // Strip trailing sentence punctuation that isn't part of the URL.
    const trailing = raw.match(TRAILING_PUNCTUATION)?.[0] ?? "";
    if (trailing) raw = raw.slice(0, -trailing.length);
    let validHref: string | null = null;
    try {
      const parsed = new URL(raw);
      if (
        parsed.protocol === "https:" &&
        !parsed.username &&
        !parsed.password &&
        parsed.hostname.includes(".")
      ) {
        validHref = parsed.href;
      }
    } catch {
      validHref = null;
    }
    if (start > lastIndex) {
      segments.push({ type: "text", value: text.slice(lastIndex, start) });
    }
    if (validHref) {
      segments.push({ type: "link", value: raw, href: validHref });
      if (trailing) segments.push({ type: "text", value: trailing });
    } else {
      segments.push({ type: "text", value: match[0] });
    }
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) });
  }
  return segments.length ? segments : [{ type: "text", value: text }];
}
