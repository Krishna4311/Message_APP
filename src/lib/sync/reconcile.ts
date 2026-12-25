import type { MessageRow } from "../supabase/contracts";

/** get_receipts returns exactly two rows ordered by private.members.slot. */
export function memberSlot(
  members: readonly { user_id: string }[],
  userId: string,
  partnerId: string | null,
): "A" | "B" | undefined {
  if (members.length !== 2 || !partnerId || userId === partnerId)
    return undefined;
  if (members[0].user_id === userId && members[1].user_id === partnerId)
    return "A";
  if (members[0].user_id === partnerId && members[1].user_id === userId)
    return "B";
  return undefined;
}

/** Never advance past a gap. Committed row IDs are canonical and sequence never changes. */
export function contiguousAfter(
  cursor: number,
  rows: readonly MessageRow[],
): number {
  for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
    if (row.seq <= cursor) continue;
    if (row.seq !== cursor + 1) break;
    cursor = row.seq;
  }
  return cursor;
}
export function mergeCommitted(
  current: Map<string, MessageRow>,
  rows: readonly MessageRow[],
): Map<string, MessageRow> {
  const next = new Map(current);
  for (const row of rows) next.set(row.id, row);
  return next;
}
