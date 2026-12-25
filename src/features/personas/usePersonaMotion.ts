import { useEffect, useRef, type RefObject } from "react";
import {
  REST_ARMS,
  TYPING_ARMS,
  cursorPose,
  smoothDamp,
  waveArmPose,
  type ArmPose,
  type IdleSlot,
  type Point,
  type SpringState,
} from "./kinematics";
import {
  IDLE_RESUME_MS,
  IDLE_START_MS,
  nextRestPauseMs,
  shuffleIdleCycle,
  waveTiming,
  type IdleCycle,
  type IdleStage,
} from "./idleChoreography";

export interface PersonaMotionOptions {
  ownSlot?: IdleSlot;
  typing?: boolean;
}

interface Target {
  slot: IdleSlot;
  scene: HTMLDivElement;
  body: HTMLDivElement;
  head: HTMLDivElement;
  armLeft: HTMLDivElement;
  armRight: HTMLDivElement;
  bounds: DOMRect;
  restBodyYaw: number;
  headLambda: number;
  bodyLambda: number;
  armLambda: number;
  bodyYaw: SpringState;
  bodyPitch: SpringState;
  headYaw: SpringState;
  headPitch: SpringState;
  armLeftZ: SpringState;
  armLeftX: SpringState;
  armRightZ: SpringState;
  armRightX: SpringState;
  targetBodyYaw: number;
  targetBodyPitch: number;
  targetHeadYaw: number;
  targetHeadPitch: number;
  targetArmLeftZ: number;
  targetArmLeftX: number;
  targetArmRightZ: number;
  targetArmRightX: number;
}

function trackingTarget(
  slot: IdleSlot,
  scene: HTMLDivElement | null,
  restBodyYaw: number,
  headLambda: number,
  bodyLambda: number,
  armLambda: number,
): Target | undefined {
  const body = scene?.querySelector<HTMLDivElement>(".skin-model");
  const head = scene?.querySelector<HTMLDivElement>(".skin-head");
  const armLeft = scene?.querySelector<HTMLDivElement>(".skin-arm-left");
  const armRight = scene?.querySelector<HTMLDivElement>(".skin-arm-right");
  if (!scene || !body || !head || !armLeft || !armRight) return undefined;
  return {
    slot,
    scene,
    body,
    head,
    armLeft,
    armRight,
    bounds: scene.getBoundingClientRect(),
    restBodyYaw,
    headLambda,
    bodyLambda,
    armLambda,
    bodyYaw: { value: restBodyYaw, velocity: 0 },
    bodyPitch: { value: -7, velocity: 0 },
    headYaw: { value: 0, velocity: 0 },
    headPitch: { value: 0, velocity: 0 },
    armLeftZ: { value: REST_ARMS.leftZ, velocity: 0 },
    armLeftX: { value: REST_ARMS.leftX, velocity: 0 },
    armRightZ: { value: REST_ARMS.rightZ, velocity: 0 },
    armRightX: { value: REST_ARMS.rightX, velocity: 0 },
    targetBodyYaw: restBodyYaw,
    targetBodyPitch: -7,
    targetHeadYaw: 0,
    targetHeadPitch: 0,
    targetArmLeftZ: REST_ARMS.leftZ,
    targetArmLeftX: REST_ARMS.leftX,
    targetArmRightZ: REST_ARMS.rightZ,
    targetArmRightX: REST_ARMS.rightX,
  };
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

/** Single passive listener driving body, head, and FK shoulder-pivot arms
 * with critically-damped springs. Infinite idle choreography cycles through
 * shuffled stages with natural 0 fps rest pauses between stages/cycles so
 * integrated-GPU laptops rest cool while characters remain alive. */
export function usePersonaMotion(
  left: RefObject<HTMLDivElement | null>,
  right: RefObject<HTMLDivElement | null>,
  options: PersonaMotionOptions = {},
) {
  const typingRef = useRef(Boolean(options.typing));
  const ownSlotRef = useRef<IdleSlot | undefined>(options.ownSlot);
  const onTypingChangeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const prevTyping = typingRef.current;
    const prevSlot = ownSlotRef.current;
    typingRef.current = Boolean(options.typing);
    ownSlotRef.current = options.ownSlot;
    if (prevTyping !== typingRef.current || prevSlot !== ownSlotRef.current) {
      onTypingChangeRef.current?.();
    }
  }, [options.typing, options.ownSlot]);

  useEffect(() => {
    const targets = [
      trackingTarget("A", left.current, 22, 4.2, 2.8, 7.6),
      trackingTarget("B", right.current, -22, 3.5, 2.3, 8.2),
    ].filter((target): target is Target => target !== undefined);
    if (!targets.length) return;

    const targetBySlot = (slot: IdleSlot) =>
      targets.find((item) => item.slot === slot);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let pointer: Point | undefined;
    let tracking = false;
    let frame: number | undefined;
    let lastTime = 0;
    let stageTimers: number[] = [];
    let currentCycle: IdleCycle | undefined;
    let stageIndex = 0;
    let lastPlayedStage: IdleStage | undefined;
    let waveActive = false;

    function canAnimate() {
      return (
        !document.hidden && document.hasFocus() && !reducedMotion.matches
      );
    }

    function stopLoop() {
      if (frame !== undefined) {
        window.cancelAnimationFrame(frame);
        frame = undefined;
      }
      lastTime = 0;
    }

    function clearTimers() {
      for (const id of stageTimers) window.clearTimeout(id);
      stageTimers = [];
      waveActive = false;
    }

    function scheduleStage(fn: () => void, delayMs: number) {
      const id = window.setTimeout(() => {
        stageTimers = stageTimers.filter((entry) => entry !== id);
        if (!canAnimate()) return;
        fn();
      }, delayMs);
      stageTimers.push(id);
    }

    function applyTransform(target: Target) {
      target.body.style.transform = `rotateX(${round2(target.bodyPitch.value)}deg) rotateY(${round2(target.bodyYaw.value)}deg)`;
      target.head.style.transform = `rotateY(${round2(target.headYaw.value)}deg) rotateX(${round2(target.headPitch.value)}deg)`;
      target.armLeft.style.transform = `rotateZ(${round2(target.armLeftZ.value)}deg) rotateX(${round2(target.armLeftX.value)}deg)`;
      target.armRight.style.transform = `rotateZ(${round2(target.armRightZ.value)}deg) rotateX(${round2(target.armRightX.value)}deg)`;
    }

    function setPaused(paused: boolean) {
      for (const target of targets) {
        target.scene.classList.toggle("skin-paused", paused);
      }
    }

    function setArmsTarget(target: Target, pose: ArmPose) {
      target.targetArmLeftZ = pose.leftZ;
      target.targetArmLeftX = pose.leftX;
      target.targetArmRightZ = pose.rightZ;
      target.targetArmRightX = pose.rightX;
    }

    function applyOwnTypingPose(target: Target) {
      const isOwnTyping =
        typingRef.current && ownSlotRef.current === target.slot;
      setArmsTarget(target, isOwnTyping ? TYPING_ARMS : REST_ARMS);
    }

    function setRestTargets(respectTyping = true) {
      for (const target of targets) {
        target.targetBodyYaw = target.restBodyYaw;
        target.targetBodyPitch = -7;
        target.targetHeadYaw = 0;
        target.targetHeadPitch = 0;
        if (respectTyping) applyOwnTypingPose(target);
        else setArmsTarget(target, REST_ARMS);
      }
    }

    function scheduleLoop() {
      if (frame !== undefined || document.hidden || reducedMotion.matches) {
        return;
      }
      lastTime = performance.now();
      frame = window.requestAnimationFrame(step);
    }

    function step(now: number) {
      frame = undefined;
      if (document.hidden || reducedMotion.matches) return;
      const dt = Math.max(0.001, (now - lastTime) / 1000);
      lastTime = now;
      let settled = true;
      for (const target of targets) {
        const isOwnTyping =
          typingRef.current && ownSlotRef.current === target.slot;
        const hLam = tracking ? 11 : target.headLambda;
        const bLam = tracking ? 7 : target.bodyLambda;
        const aLam = isOwnTyping ? 5.4 : waveActive ? target.armLambda : 4.8;
        const s1 = smoothDamp(target.bodyYaw, target.targetBodyYaw, bLam, dt);
        const s2 = smoothDamp(
          target.bodyPitch,
          target.targetBodyPitch,
          bLam,
          dt,
        );
        const s3 = smoothDamp(target.headYaw, target.targetHeadYaw, hLam, dt);
        const s4 = smoothDamp(
          target.headPitch,
          target.targetHeadPitch,
          hLam,
          dt,
        );
        const s5 = smoothDamp(
          target.armLeftZ,
          target.targetArmLeftZ,
          aLam,
          dt,
        );
        const s6 = smoothDamp(
          target.armLeftX,
          target.targetArmLeftX,
          aLam,
          dt,
        );
        const s7 = smoothDamp(
          target.armRightZ,
          target.targetArmRightZ,
          aLam,
          dt,
        );
        const s8 = smoothDamp(
          target.armRightX,
          target.targetArmRightX,
          aLam,
          dt,
        );
        applyTransform(target);
        if (!s1 || !s2 || !s3 || !s4 || !s5 || !s6 || !s7 || !s8) {
          settled = false;
        }
      }
      if (!settled) {
        frame = window.requestAnimationFrame(step);
      } else {
        lastTime = 0;
      }
    }

    function setInnerArm(target: Target, stroke: "tuck" | "high" | "low") {
      const wave = waveArmPose(target.slot, stroke);
      if (wave.arm === "right") {
        target.targetArmRightZ = wave.z;
        target.targetArmRightX = wave.x;
      } else {
        target.targetArmLeftZ = wave.z;
        target.targetArmLeftX = wave.x;
      }
    }

    function scheduleNextRest(longerCyclePause: boolean) {
      if (!canAnimate() || typingRef.current) return;
      scheduleStage(runNextIdleStage, nextRestPauseMs(longerCyclePause));
    }

    function finishStage() {
      waveActive = false;
      setRestTargets(true);
      scheduleLoop();
      const finishedCycle =
        currentCycle !== undefined && stageIndex >= currentCycle.stages.length;
      if (finishedCycle) currentCycle = undefined;
      scheduleNextRest(finishedCycle);
    }

    function playGlanceStage() {
      tracking = false;
      const slotA = targetBySlot("A");
      const slotB = targetBySlot("B");
      if (slotA) {
        slotA.targetHeadYaw = 9;
        slotA.targetHeadPitch = 2.5;
        slotA.targetBodyYaw = 24;
      }
      if (slotB) {
        scheduleStage(() => {
          slotB.targetHeadYaw = -11;
          slotB.targetHeadPitch = 2;
          scheduleLoop();
        }, 280);
        scheduleStage(() => {
          slotB.targetHeadYaw = -5;
          slotB.targetHeadPitch = -3.5;
          scheduleLoop();
        }, 1250);
        scheduleStage(() => {
          slotB.targetHeadYaw = -9;
          slotB.targetHeadPitch = 1.5;
          scheduleLoop();
        }, 1900);
      }
      scheduleLoop();
      scheduleStage(finishStage, 2750);
    }

    function playShrugStage() {
      tracking = false;
      const slotA = targetBySlot("A");
      const slotB = targetBySlot("B");
      if (slotA) {
        slotA.targetBodyPitch = -4;
        slotA.targetHeadPitch = 2;
        setArmsTarget(slotA, { leftZ: 9, leftX: -2, rightZ: -9, rightX: -2 });
      }
      if (slotB) {
        scheduleStage(() => {
          slotB.targetBodyPitch = -4;
          slotB.targetHeadYaw = -7;
          setArmsTarget(slotB, { leftZ: 11, leftX: -3, rightZ: -6, rightX: 2 });
          scheduleLoop();
        }, 220);
        scheduleStage(() => {
          slotB.targetHeadYaw = 5;
          setArmsTarget(slotB, { leftZ: 6, leftX: 2, rightZ: -11, rightX: -3 });
          scheduleLoop();
        }, 1250);
      }
      scheduleLoop();
      scheduleStage(finishStage, 2400);
    }

    function runWaveFor(target: Target, startMs: number, stepMs: number) {
      const turnBody = target.slot === "A" ? 36 : -36;
      const turnHead = target.slot === "A" ? 16 : -16;
      const lookPitch = target.slot === "A" ? 3 : 4;
      scheduleStage(() => {
        waveActive = true;
        target.targetBodyYaw = turnBody;
        target.targetHeadYaw = turnHead;
        target.targetHeadPitch = lookPitch;
        setInnerArm(target, "tuck");
        scheduleLoop();
      }, startMs);
      scheduleStage(() => {
        setInnerArm(target, "high");
        scheduleLoop();
      }, startMs + 140);
      scheduleStage(() => {
        setInnerArm(target, "low");
        scheduleLoop();
      }, startMs + 140 + stepMs);
      scheduleStage(() => {
        setInnerArm(target, "high");
        scheduleLoop();
      }, startMs + 140 + stepMs * 2);
      scheduleStage(() => {
        setInnerArm(target, "low");
        scheduleLoop();
      }, startMs + 140 + stepMs * 3);
      scheduleStage(() => {
        target.targetBodyYaw = target.restBodyYaw;
        target.targetHeadYaw = 0;
        target.targetHeadPitch = 0;
        setArmsTarget(target, REST_ARMS);
        scheduleLoop();
      }, startMs + 140 + stepMs * 4);
    }

    function playWaveStage(initiator: IdleSlot) {
      tracking = false;
      const first = targetBySlot(initiator);
      const second = targetBySlot(initiator === "A" ? "B" : "A");
      if (!first || !second) {
        finishStage();
        return;
      }
      const { replyDelay, firstStep, secondStep } = waveTiming(initiator);
      runWaveFor(first, 0, firstStep);
      runWaveFor(second, replyDelay, secondStep);
      const totalMs =
        Math.max(firstStep * 4, replyDelay + secondStep * 4) + 520;
      scheduleStage(finishStage, totalMs);
    }

    function runNextIdleStage() {
      if (!canAnimate() || typingRef.current) return;
      if (!currentCycle) {
        currentCycle = shuffleIdleCycle(lastPlayedStage);
        stageIndex = 0;
      }
      const stage = currentCycle.stages[stageIndex++];
      lastPlayedStage = stage;
      if (stage === "glance") playGlanceStage();
      else if (stage === "shrug") playShrugStage();
      else playWaveStage(currentCycle.waveInitiator);
    }

    function armIdleCountdown(delayMs = IDLE_START_MS) {
      clearTimers();
      if (!canAnimate() || typingRef.current) return;
      scheduleStage(runNextIdleStage, delayMs);
    }

    function updateCursorTargets() {
      if (!pointer) return;
      for (const target of targets) {
        const pose = cursorPose(pointer, target.bounds);
        target.targetBodyYaw = pose.bodyYaw;
        target.targetBodyPitch = pose.bodyPitch;
        target.targetHeadYaw = pose.headYaw;
        target.targetHeadPitch = pose.headPitch;
      }
    }

    function measure() {
      for (const target of targets) {
        target.bounds = target.scene.getBoundingClientRect();
      }
      if (tracking && pointer) {
        updateCursorTargets();
        scheduleLoop();
      }
    }

    function onTypingChange() {
      if (reducedMotion.matches || document.hidden) return;
      if (typingRef.current) {
        clearTimers();
        for (const target of targets) applyOwnTypingPose(target);
        scheduleLoop();
      } else {
        for (const target of targets) setArmsTarget(target, REST_ARMS);
        scheduleLoop();
        armIdleCountdown(IDLE_START_MS);
      }
    }
    onTypingChangeRef.current = onTypingChange;

    function move(event: PointerEvent) {
      if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
      if (!canAnimate()) return;
      pointer = { x: event.clientX, y: event.clientY };
      tracking = true;
      clearTimers();
      setPaused(false);
      updateCursorTargets();
      for (const target of targets) applyOwnTypingPose(target);
      scheduleLoop();
      if (!typingRef.current) armIdleCountdown(IDLE_START_MS);
    }

    function onPointerLeave() {
      pointer = undefined;
      tracking = false;
      clearTimers();
      setRestTargets(true);
      scheduleLoop();
    }

    function onBlur() {
      pointer = undefined;
      tracking = false;
      clearTimers();
      setPaused(true);
      setRestTargets(true);
      scheduleLoop();
    }

    function onFocus() {
      setPaused(document.hidden || reducedMotion.matches);
      measure();
      if (canAnimate()) armIdleCountdown(IDLE_RESUME_MS);
    }

    function onVisibility() {
      clearTimers();
      if (document.hidden) {
        stopLoop();
        setPaused(true);
      } else {
        setPaused(!document.hasFocus() || reducedMotion.matches);
        measure();
        if (canAnimate()) armIdleCountdown(IDLE_RESUME_MS);
      }
    }

    function onMotionPreference() {
      clearTimers();
      stopLoop();
      setPaused(
        document.hidden || !document.hasFocus() || reducedMotion.matches,
      );
      if (reducedMotion.matches) {
        for (const target of targets) {
          target.body.style.removeProperty("transform");
          target.head.style.removeProperty("transform");
          target.armLeft.style.removeProperty("transform");
          target.armRight.style.removeProperty("transform");
        }
      } else if (canAnimate()) {
        armIdleCountdown(IDLE_RESUME_MS);
      }
    }

    setPaused(!canAnimate());
    if (!reducedMotion.matches) {
      for (const target of targets) {
        applyOwnTypingPose(target);
        applyTransform(target);
      }
    }
    if (canAnimate()) armIdleCountdown(IDLE_RESUME_MS);

    const observer = new ResizeObserver(measure);
    for (const target of targets) {
      observer.observe(target.scene.parentElement ?? target.scene);
    }
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("resize", measure, { passive: true });
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.documentElement.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("visibilitychange", onVisibility);
    reducedMotion.addEventListener("change", onMotionPreference);
    return () => {
      onTypingChangeRef.current = null;
      clearTimers();
      stopLoop();
      observer.disconnect();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("resize", measure);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.documentElement.removeEventListener(
        "pointerleave",
        onPointerLeave,
      );
      document.removeEventListener("visibilitychange", onVisibility);
      reducedMotion.removeEventListener("change", onMotionPreference);
    };
  }, [left, right]);
}
