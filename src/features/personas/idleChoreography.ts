import type { IdleSlot } from "./kinematics";

export type IdleStage = "glance" | "shrug" | "wave";

export interface IdleCycle {
  stages: IdleStage[];
  waveInitiator: IdleSlot;
}

export const IDLE_START_MS = 4500;
export const IDLE_RESUME_MS = 2500;

export function nextRestPauseMs(longerCyclePause: boolean) {
  return longerCyclePause
    ? 7000 + Math.random() * 4000
    : 4000 + Math.random() * 3500;
}

export function waveTiming(initiator: IdleSlot) {
  return {
    replyDelay: 420 + Math.round(Math.random() * 200),
    firstStep: initiator === "A" ? 320 : 290,
    secondStep: initiator === "A" ? 290 : 320,
  };
}

/** Fisher-Yates shuffle of the three idle personality stages, preventing the
 * previous cycle's final stage from repeating immediately at the boundary. */
export function shuffleIdleCycle(
  previousLast?: IdleStage,
  random: () => number = Math.random,
): IdleCycle {
  const stages: IdleStage[] = ["glance", "shrug", "wave"];
  for (let i = stages.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [stages[i], stages[j]] = [stages[j], stages[i]];
  }
  if (previousLast && stages[0] === previousLast) {
    [stages[0], stages[1]] = [stages[1], stages[0]];
  }
  return {
    stages,
    waveInitiator: random() < 0.5 ? "A" : "B",
  };
}
