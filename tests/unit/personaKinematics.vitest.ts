import { describe, expect, it } from "vitest";
import {
  cursorPose,
  smoothDamp,
  typingArmPose,
  waveArmPose,
} from "../../src/features/personas/kinematics";
import {
  shuffleIdleCycle,
  type IdleStage,
} from "../../src/features/personas/idleChoreography";

const bounds = { left: 100, top: 200, width: 180, height: 340 };
const center = { x: 190, y: 250 };

describe("inventory-style cursor pose", () => {
  it("faces forward at the head's screen position", () => {
    expect(cursorPose(center, bounds)).toEqual({
      bodyYaw: 0,
      bodyPitch: -7,
      headYaw: 0,
      headPitch: 0,
    });
  });
  it("turns body and head toward the pointer with bounded angles", () => {
    const right = cursorPose({ x: 10000, y: center.y }, bounds);
    const left = cursorPose({ x: -10000, y: center.y }, bounds);
    expect(right.bodyYaw).toBeGreaterThan(0);
    expect(right.headYaw).toBeGreaterThan(0);
    expect(left.bodyYaw).toBe(-right.bodyYaw);
    expect(left.headYaw).toBe(-right.headYaw);
    expect(right.bodyYaw + right.headYaw).toBe(65);
  });
  it("looks up and down independently without extreme neck motion", () => {
    const above = cursorPose({ x: center.x, y: -10000 }, bounds);
    const below = cursorPose({ x: center.x, y: 10000 }, bounds);
    expect(above.headPitch).toBeGreaterThan(0);
    expect(below.headPitch).toBeLessThan(0);
    expect(Math.abs(above.headPitch)).toBeLessThanOrEqual(28);
    expect(Math.abs(below.headPitch)).toBeLessThanOrEqual(28);
  });
  it("critically-damped spring settles smoothly to target with zero overshoot", () => {
    const state = { value: 28, velocity: 0 };
    let settled = false;
    for (let i = 0; i < 240; i++) {
      settled = smoothDamp(state, 0, 3.8, 1 / 60);
      expect(state.value).toBeGreaterThanOrEqual(0);
      if (settled) break;
    }
    expect(settled).toBe(true);
    expect(state.value).toBe(0);
    expect(state.velocity).toBe(0);
  });
  it("settles FK wave arm angle back to rest with zero overshoot", () => {
    const state = { value: -134, velocity: 0 };
    let settled = false;
    for (let i = 0; i < 300; i++) {
      settled = smoothDamp(state, -3, 7.6, 1 / 60);
      expect(state.value).toBeLessThanOrEqual(-3);
      if (settled) break;
    }
    expect(settled).toBe(true);
    expect(state.value).toBe(-3);
    expect(state.velocity).toBe(0);
  });
  it("shuffles idle cycles without losing stages or repeating boundary stages", () => {
    let previousLast: IdleStage | undefined;
    const seenInitiators = new Set<string>();
    let seed = 1;
    const nextRand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 24; i++) {
      const cycle = shuffleIdleCycle(previousLast, nextRand);
      expect([...cycle.stages].sort()).toEqual(["glance", "shrug", "wave"]);
      if (previousLast) expect(cycle.stages[0]).not.toBe(previousLast);
      seenInitiators.add(cycle.waveInitiator);
      previousLast = cycle.stages[cycle.stages.length - 1];
    }
    expect(seenInitiators.has("A")).toBe(true);
    expect(seenInitiators.has("B")).toBe(true);
  });
  it("uses opposing inner arms for bidirectional waves and forward pose for typing", () => {
    expect(waveArmPose("A", "high")).toEqual({
      arm: "right",
      z: -146,
      x: 10,
    });
    expect(waveArmPose("B", "high")).toEqual({
      arm: "left",
      z: 146,
      x: 10,
    });
    expect(typingArmPose()).toEqual({
      leftZ: 4,
      leftX: 11,
      rightZ: -4,
      rightX: 11,
    });
  });
});
