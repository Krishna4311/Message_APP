import { describe, expect, it } from "vitest";
import { cursorPose } from "../../src/features/chat/characters/cursorMotion";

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
});
