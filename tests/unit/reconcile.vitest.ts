import { describe, expect, it } from "vitest";
import {
  contiguousAfter,
  memberSlot,
  mergeCommitted,
} from "../../src/lib/sync/reconcile";
import {
  receiptSchema,
  type MessageRow,
} from "../../src/lib/supabase/contracts";
const row = (seq: number, id = String(seq)): MessageRow => ({
  id,
  room_id: "room",
  seq,
  sender_id: "sender",
  kind: "text",
  ciphertext: "fixture",
  iv: "fixture",
  encryption_version: 1,
  key_version: 1,
  created_at: "2026-01-01T00:00:00Z",
  audio_id: null,
});

describe("fixed character assignment", () => {
  const alice = "11111111-1111-4111-8111-111111111111";
  const bob = "22222222-2222-4222-8222-222222222222";
  const members = [alice, bob].map((user_id) =>
    receiptSchema.parse({
      user_id,
      received_seq: 0,
      read_seq: 0,
      updated_at: null,
    }),
  );

  it("assigns the same left and right characters on both accounts even before a message is sent", () => {
    expect(memberSlot(members, alice, bob)).toBe("A");
    expect(memberSlot(members, bob, alice)).toBe("B");
  });
  it("does not guess identity if the roster is incomplete or mismatched", () => {
    expect(memberSlot(members.slice(0, 1), alice, bob)).toBeUndefined();
    expect(memberSlot(members, alice, null)).toBeUndefined();
    expect(memberSlot(members, alice, "other")).toBeUndefined();
  });
});
describe("committed reconciliation", () => {
  it("deduplicates by stable ID and preserves earlier history", () => {
    const current = new Map([
      ["1", row(1)],
      ["2", row(2)],
    ]);
    const next = mergeCommitted(current, [row(2), row(3)]);
    expect([...next.values()].map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(current.size).toBe(2);
  });
  it("advances only over contiguous committed sequence in reordered responses", () => {
    expect(contiguousAfter(10, [row(13), row(11), row(11)])).toBe(11);
    expect(contiguousAfter(11, [row(13), row(12)])).toBe(13);
  });
  it("replays duplicate already committed rows without moving backward", () => {
    expect(contiguousAfter(50, [row(48), row(50)])).toBe(50);
  });
});
