import { useEffect, useRef, type PointerEvent, type RefObject } from "react";

const THUMB_HEIGHT = 36;
const TRACK_INSET = 12;

export function CompactScrollbar({
  feedRef,
}: {
  feedRef: RefObject<HTMLDivElement | null>;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startScroll: number;
    maxScroll: number;
    maxThumbY: number;
  } | null>(null);

  useEffect(() => {
    const feed = feedRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!feed || !track || !thumb) return;

    function sync() {
      if (!feed || !track || !thumb) return;
      const maxScroll = feed.scrollHeight - feed.clientHeight;
      if (maxScroll <= 1) {
        track.hidden = true;
        return;
      }
      track.hidden = false;
      const trackHeight = Math.max(
        THUMB_HEIGHT,
        feed.clientHeight - TRACK_INSET * 2,
      );
      const maxThumbY = Math.max(0, trackHeight - THUMB_HEIGHT);
      const ratio = Math.min(1, Math.max(0, feed.scrollTop / maxScroll));
      thumb.style.transform = `translate3d(0, ${(ratio * maxThumbY).toFixed(1)}px, 0)`;
    }

    sync();
    feed.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(feed);
    const mo = new MutationObserver(sync);
    mo.observe(feed, { childList: true, subtree: false });

    return () => {
      feed.removeEventListener("scroll", sync);
      ro.disconnect();
      mo.disconnect();
    };
  }, [feedRef]);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const feed = feedRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!feed || !track || !thumb) return;
    const maxScroll = feed.scrollHeight - feed.clientHeight;
    if (maxScroll <= 1) return;
    event.preventDefault();
    const maxThumbY = Math.max(1, track.clientHeight - THUMB_HEIGHT);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startScroll: feed.scrollTop,
      maxScroll,
      maxThumbY,
    };
    thumb.classList.add("is-dragging");
    try {
      thumb.setPointerCapture(event.pointerId);
    } catch {
      // Ignore environments that do not support pointer capture.
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const feed = feedRef.current;
    if (!drag || !feed || drag.pointerId !== event.pointerId) return;
    const dy = event.clientY - drag.startY;
    const next = drag.startScroll + (dy / drag.maxThumbY) * drag.maxScroll;
    feed.scrollTop = Math.min(drag.maxScroll, Math.max(0, next));
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const thumb = thumbRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    thumb?.classList.remove("is-dragging");
    try {
      thumb?.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be released.
    }
  }

  return (
    <div ref={trackRef} className="compact-scrollbar" aria-hidden="true" hidden>
      <div
        ref={thumbRef}
        className="compact-scrollbar-thumb"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  );
}
