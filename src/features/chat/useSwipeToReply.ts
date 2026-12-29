import { useCallback, useEffect, useRef, type PointerEvent } from "react";

export const SWIPE_LOCK_PX = 8;
export const SWIPE_THRESHOLD_PX = 56;
export const SWIPE_DISARM_PX = 46;
export const SWIPE_MAX_PULL_PX = 84;

const RUBBER_BAND_FACTOR = 0.22;
const SETTLE_MS = 280;
const CLICK_SUPPRESS_MS = 350;
const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, [role="slider"]';

export function computeSwipeOffset(
  rawDelta: number,
  direction: 1 | -1,
  threshold = SWIPE_THRESHOLD_PX,
  maxPull = SWIPE_MAX_PULL_PX,
): number {
  const distance = rawDelta * direction;
  if (distance <= 0) return 0;
  if (distance <= threshold) return distance;
  return Math.min(
    maxPull,
    threshold + (distance - threshold) * RUBBER_BAND_FACTOR,
  );
}

export function nextSwipeArmed(
  currentArmed: boolean,
  distance: number,
  threshold = SWIPE_THRESHOLD_PX,
  disarm = SWIPE_DISARM_PX,
): boolean {
  if (!currentArmed && distance >= threshold) return true;
  if (currentArmed && distance < disarm) return false;
  return currentArmed;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  locked: boolean;
  armed: boolean;
  captured: boolean;
}

export interface UseSwipeToReplyOptions {
  mine: boolean;
  onReply: () => void;
}

export function useSwipeToReply({ mine, onReply }: UseSwipeToReplyOptions) {
  const clusterRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const settleTimerRef = useRef<number | undefined>(undefined);
  const suppressClickUntilRef = useRef(0);
  const direction: 1 | -1 = mine ? -1 : 1;

  useEffect(
    () => () => {
      window.clearTimeout(settleTimerRef.current);
    },
    [],
  );

  const resetVisuals = useCallback((animate: boolean) => {
    const cluster = clusterRef.current;
    const indicator = indicatorRef.current;
    window.clearTimeout(settleTimerRef.current);
    if (cluster) {
      cluster.classList.remove("is-swiping");
      if (animate) {
        cluster.classList.add("is-settling");
        cluster.style.transform = "translate3d(0, 0, 0)";
        settleTimerRef.current = window.setTimeout(() => {
          cluster.classList.remove("is-settling");
          cluster.style.removeProperty("transform");
        }, SETTLE_MS);
      } else {
        cluster.classList.remove("is-settling");
        cluster.style.removeProperty("transform");
      }
    }
    if (indicator) {
      indicator.classList.remove("armed");
      indicator.style.opacity = "0";
      indicator.style.transform = "translateY(-50%) scale(0.5)";
    }
  }, []);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch" || dragRef.current) return;
    if (
      typeof window === "undefined" ||
      !window.matchMedia("(max-width: 600px)").matches
    ) {
      return;
    }
    const target = event.target as Element | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) return;
    window.clearTimeout(settleTimerRef.current);
    clusterRef.current?.classList.remove("is-settling");
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      locked: false,
      armed: false,
      captured: false,
    };
  }, []);

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.locked) {
        if (Math.abs(dx) <= SWIPE_LOCK_PX && Math.abs(dy) <= SWIPE_LOCK_PX) {
          return;
        }
        if (Math.abs(dy) >= Math.abs(dx) || dx * direction <= 0) {
          dragRef.current = null;
          return;
        }
        drag.locked = true;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.captured = true;
        } catch {
          drag.captured = false;
        }
        clusterRef.current?.classList.add("is-swiping");
      }

      const distance = computeSwipeOffset(dx, direction);
      const cluster = clusterRef.current;
      if (cluster) {
        cluster.style.transform = `translate3d(${distance * direction}px, 0, 0)`;
      }
      const indicator = indicatorRef.current;
      if (indicator) {
        const progress = Math.min(1, distance / SWIPE_THRESHOLD_PX);
        indicator.style.opacity = progress.toFixed(3);
        indicator.style.transform = `translateY(-50%) scale(${(0.55 + 0.45 * progress).toFixed(3)}) rotate(${((1 - progress) * -28 * direction).toFixed(1)}deg)`;
      }
      const nextArmed = nextSwipeArmed(drag.armed, distance);
      if (nextArmed !== drag.armed) {
        drag.armed = nextArmed;
        indicator?.classList.toggle("armed", nextArmed);
        if (nextArmed) {
          try {
            navigator.vibrate?.(12);
          } catch {
            // Vibration is optional and unavailable on some mobile browsers.
          }
        }
      }
    },
    [direction],
  );

  const finishGesture = useCallback(
    (event: PointerEvent<HTMLDivElement>, allowReply: boolean) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      if (drag.captured) {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Pointer capture may already be released by the browser.
        }
      }
      if (!drag.locked) return;
      suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_MS;
      resetVisuals(true);
      if (allowReply && drag.armed) {
        onReply();
      }
    },
    [onReply, resetVisuals],
  );

  const onPointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => finishGesture(event, true),
    [finishGesture],
  );

  const onPointerCancel = useCallback(
    (event: PointerEvent<HTMLDivElement>) => finishGesture(event, false),
    [finishGesture],
  );

  const shouldSuppressClick = useCallback(() => {
    if (Date.now() <= suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0;
      return true;
    }
    return false;
  }, []);

  return {
    clusterRef,
    indicatorRef,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    },
    shouldSuppressClick,
  };
}
