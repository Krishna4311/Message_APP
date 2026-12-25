export interface Point {
  x: number;
  y: number;
}

export interface SceneBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type IdleSlot = "A" | "B";

export interface SpringState {
  value: number;
  velocity: number;
}

export interface ArmPose {
  leftZ: number;
  leftX: number;
  rightZ: number;
  rightX: number;
}

export const REST_ARMS: ArmPose = { leftZ: 3, leftX: 0, rightZ: -3, rightX: 0 };
export const TYPING_ARMS: ArmPose = {
  leftZ: 4,
  leftX: 11,
  rightZ: -4,
  rightX: 11,
};

/** Forward-kinematic shoulder-pivot pose for each inner arm waving across the chat.
 * Clockwise is +rotateZ (moves hand left); counter-clockwise is -rotateZ (moves hand right). */
export function waveArmPose(slot: IdleSlot, stroke: "tuck" | "high" | "low") {
  if (slot === "A") {
    const z = stroke === "tuck" ? -6 : stroke === "high" ? -146 : -122;
    const x = stroke === "tuck" ? 6 : 10;
    return { arm: "right" as const, z, x };
  }
  const z = stroke === "tuck" ? 6 : stroke === "high" ? 146 : 122;
  const x = stroke === "tuck" ? 6 : 10;
  return { arm: "left" as const, z, x };
}

export function typingArmPose(): ArmPose {
  return { ...TYPING_ARMS };
}

/** Exact analytical critically-damped spring (Thomas Lowe / Game Programming
 * Gems 4). Frame-rate independent, zero overshoot, and velocity-continuous when
 * interrupted mid-motion. */
export function smoothDamp(
  state: SpringState,
  target: number,
  lambda: number,
  dt: number,
): boolean {
  if (dt <= 0) return false;
  const clampedDt = Math.min(dt, 0.05);
  const offset = state.value - target;
  const temp = (state.velocity + lambda * offset) * clampedDt;
  const decay = Math.exp(-lambda * clampedDt);
  state.velocity = (state.velocity - lambda * temp) * decay;
  state.value = target + (offset + temp) * decay;
  if (
    Math.abs(state.value - target) < 0.04 &&
    Math.abs(state.velocity) < 0.04
  ) {
    state.value = target;
    state.velocity = 0;
    return true;
  }
  return false;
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
