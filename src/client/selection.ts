import type { TextBox } from "../shared/types";

/** Add group mates for every ID, keep the order, and make the primary ID last. */
export function expandSelectionWithGroups(
  boxes: TextBox[],
  ids: string[],
  primaryId?: string,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (seen.has(id)) return;
    if (!boxes.some((item) => item.id === id)) return;
    seen.add(id);
    result.push(id);
  };
  for (const id of ids) {
    const box = boxes.find((item) => item.id === id);
    add(id);
    if (!box?.groupId) continue;
    for (const member of boxes) {
      if (member.groupId === box.groupId) add(member.id);
    }
  }
  if (primaryId && seen.has(primaryId)) {
    const index = result.indexOf(primaryId);
    if (index !== -1) {
      result.splice(index, 1);
      result.push(primaryId);
    }
  }
  return result;
}

/** Selection after clicking one object, with Shift toggling the whole group. */
export function selectionAfterClick(
  boxes: TextBox[],
  current: string[],
  boxId: string,
  shift: boolean,
): string[] {
  const targets = expandSelectionWithGroups(boxes, [boxId], boxId);
  if (!shift) return targets;
  const targetSet = new Set(targets);
  if (targets.length > 0 && targets.every((id) => current.includes(id))) {
    return current.filter((id) => !targetSet.has(id));
  }
  const next = current.filter((id) => !targetSet.has(id));
  return [...next, ...targets];
}

/** Selection after Shift-clicking a range in the Layers panel. */
export function selectionAfterRange(boxes: TextBox[], boxIds: string[]): string[] {
  if (!boxIds.length) return [];
  return expandSelectionWithGroups(boxes, boxIds, boxIds[boxIds.length - 1]);
}
