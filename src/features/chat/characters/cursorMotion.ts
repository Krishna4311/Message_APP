import { useEffect, type RefObject } from "react";

interface Point {
  x: number;
  y: number;
}

interface SceneBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

function boundedAngle(delta: number, distance: number, limit: number) {
  const angle = (Math.atan2(delta, Math.max(distance, 1)) * 180) / Math.PI;
  return Math.max(-limit, Math.min(limit, angle));
}

/** The torso turns partway; the neck follows the remaining angle. All angles
 * are bounded so the skin keeps a natural, stationary inventory-preview pose. */
export function cursorPose(pointer: Point, bounds: SceneBounds) {
  const centerX = bounds.left + bounds.width / 2;
  const headY = bounds.top + (bounds.height * 5) / 34;
  const yaw = boundedAngle(pointer.x - centerX, bounds.width * 0.9, 65);
  const pitch = boundedAngle(headY - pointer.y, bounds.height * 0.58, 28);
  const round = (angle: number) => Math.round(angle * 2) / 2;
  return {
    bodyYaw: round(yaw * 0.58),
    bodyPitch: round(-7 + pitch * 0.12),
    headYaw: round(yaw * 0.42),
    headPitch: round(pitch * 0.88),
  };
}

interface Target {
  scene: HTMLDivElement;
  body: HTMLDivElement;
  head: HTMLDivElement;
  bounds: DOMRect;
}

function trackingTarget(scene: HTMLDivElement | null): Target | undefined {
  const body = scene?.querySelector<HTMLDivElement>(".skin-model");
  const head = scene?.querySelector<HTMLDivElement>(".skin-head");
  if (!scene || !body || !head) return undefined;
  return { scene, body, head, bounds: scene.getBoundingClientRect() };
}

/** A single passive listener controls both models. Pointer events never set
 * React state, measure layout, or call the backend. When unfocused or hidden,
 * `.skin-paused` stops ALL CSS animations so zero frames are drawn. */
export function useCursorTracking(
  left: RefObject<HTMLDivElement | null>,
  right: RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    const targets = [
      trackingTarget(left.current),
      trackingTarget(right.current),
    ].filter((target): target is Target => target !== undefined);
    if (!targets.length) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const idleAfterMs = 6000;
    let pointer: Point | undefined;
    let frame: number | undefined;
    let idleTimer: number | undefined;

    function clearIdleTimer() {
      if (idleTimer !== undefined) {
        window.clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    }

    function enterHeadIdle() {
      clearIdleTimer();
      for (const target of targets) {
        target.head.style.removeProperty("transform");
        target.scene.classList.add("skin-idle");
      }
    }

    function restartIdleTimer() {
      clearIdleTimer();
      if (reducedMotion.matches || document.hidden || !document.hasFocus()) {
        return;
      }
      idleTimer = window.setTimeout(enterHeadIdle, idleAfterMs);
    }

    function setSceneClasses(idle: boolean, paused: boolean) {
      for (const target of targets) {
        target.scene.classList.toggle("skin-idle", idle);
        target.scene.classList.toggle("skin-paused", paused);
      }
    }

    function syncPaused() {
      const paused =
        document.hidden || !document.hasFocus() || reducedMotion.matches;
      for (const target of targets) {
        target.scene.classList.toggle("skin-paused", paused);
      }
      if (paused) reset();
    }

    function reset() {
      pointer = undefined;
      clearIdleTimer();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      for (const target of targets) {
        target.body.style.removeProperty("transform");
        target.head.style.removeProperty("transform");
        target.scene.classList.add("skin-idle");
      }
    }

    function render() {
      frame = undefined;
      if (
        !pointer ||
        reducedMotion.matches ||
        document.hidden ||
        !document.hasFocus()
      )
        return;
      for (const target of targets) {
        target.scene.classList.remove("skin-idle");
        const pose = cursorPose(pointer, target.bounds);
        const body = `rotateX(${pose.bodyPitch}deg) rotateY(${pose.bodyYaw}deg)`;
        const head = `rotateY(${pose.headYaw}deg) rotateX(${pose.headPitch}deg)`;
        if (target.body.style.transform !== body)
          target.body.style.transform = body;
        if (target.head.style.transform !== head)
          target.head.style.transform = head;
      }
    }

    function schedule() {
      if (
        frame === undefined &&
        pointer &&
        !reducedMotion.matches &&
        !document.hidden &&
        document.hasFocus()
      ) {
        frame = window.requestAnimationFrame(render);
      }
    }

    // Recalculate stable scene coordinates only when layout/viewport changes.
    function measure() {
      for (const target of targets)
        target.bounds = target.scene.getBoundingClientRect();
      schedule();
    }

    function move(event: PointerEvent) {
      if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
      if (reducedMotion.matches || document.hidden || !document.hasFocus())
        return;
      pointer = { x: event.clientX, y: event.clientY };
      restartIdleTimer();
      schedule();
    }

    function onFocus() {
      syncPaused();
      measure();
    }

    function onBlur() {
      syncPaused();
    }

    function onVisibility() {
      syncPaused();
      if (!document.hidden && document.hasFocus()) measure();
    }

    function onMotionPreference() {
      syncPaused();
    }

    // Start in gentle idle until the pointer enters, and paused if unfocused.
    setSceneClasses(
      true,
      document.hidden || !document.hasFocus() || reducedMotion.matches,
    );

    const observer = new ResizeObserver(measure);
    for (const target of targets)
      observer.observe(target.scene.parentElement ?? target.scene);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("resize", measure, { passive: true });
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.documentElement.addEventListener("pointerleave", reset);
    document.addEventListener("visibilitychange", onVisibility);
    reducedMotion.addEventListener("change", onMotionPreference);
    return () => {
      reset();
      observer.disconnect();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("resize", measure);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.documentElement.removeEventListener("pointerleave", reset);
      document.removeEventListener("visibilitychange", onVisibility);
      reducedMotion.removeEventListener("change", onMotionPreference);
    };
  }, [left, right]);
}
