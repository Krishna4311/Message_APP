/** Shrink-wraps multi-line text bubbles to their actual longest rendered line
 * so right-aligned outgoing text and left-aligned incoming text never leave a
 * wide empty slack margin inside a capped bubble box. Runs only on mount or
 * viewport width change — zero work during typing, scrolling, or animations. */
export function fitBubbleWidth(bubble: HTMLElement) {
  try {
    fitBubbleWidthUnsafe(bubble);
  } catch {
    bubble.style.removeProperty("width");
  }
}

function fitBubbleWidthUnsafe(bubble: HTMLElement) {
  bubble.style.removeProperty("width");
  const text = bubble.querySelector<HTMLElement>(".message-text");
  if (!text || !text.textContent) return;

  const measureLines = () => {
    const range = document.createRange();
    range.selectNodeContents(text);
    const rects = Array.from(range.getClientRects()).filter(
      (rect) => rect.width > 0.5 && rect.height > 0.5,
    );
    const count = new Set(rects.map((rect) => Math.round(rect.top / 6))).size;
    return { rects, count };
  };

  const before = measureLines();
  if (before.count <= 1) return;

  // Group inline rects per visual row, ignoring trailing wrapped space glyphs.
  const rowMinL = new Map<number, number>();
  const rowMaxR = new Map<number, number>();
  for (const rect of before.rects) {
    const key = Math.round(rect.top / 6);
    if (rect.width <= 6 && rowMaxR.has(key)) continue;
    rowMinL.set(key, Math.min(rowMinL.get(key) ?? Infinity, rect.left));
    rowMaxR.set(key, Math.max(rowMaxR.get(key) ?? -Infinity, rect.right));
  }
  let maxLineWidth = 0;
  for (const key of rowMinL.keys()) {
    maxLineWidth = Math.max(
      maxLineWidth,
      (rowMaxR.get(key) ?? 0) - (rowMinL.get(key) ?? 0),
    );
  }
  if (maxLineWidth <= 0) return;

  let metaWidth = 0;
  const meta = bubble.querySelector<HTMLElement>(".message-meta");
  if (meta) {
    const children = Array.from(meta.children);
    const gap = parseFloat(getComputedStyle(meta).columnGap) || 0;
    metaWidth =
      children.reduce(
        (sum, child) => sum + child.getBoundingClientRect().width,
        0,
      ) +
      Math.max(0, children.length - 1) * gap;
  }

  const styles = getComputedStyle(bubble);
  const horizontalExtra =
    (parseFloat(styles.paddingLeft) || 0) +
    (parseFloat(styles.paddingRight) || 0) +
    (parseFloat(styles.borderLeftWidth) || 0) +
    (parseFloat(styles.borderRightWidth) || 0);
  const targetWidth = Math.ceil(
    Math.max(maxLineWidth, metaWidth) + horizontalExtra + 1,
  );
  const currentWidth = Math.ceil(bubble.getBoundingClientRect().width);
  if (targetWidth < currentWidth - 2) {
    bubble.style.width = `${targetWidth}px`;
    if (measureLines().count > before.count) {
      bubble.style.removeProperty("width");
    }
  }
}
