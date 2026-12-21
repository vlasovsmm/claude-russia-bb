// Чистая логика перетаскивания чатов в боковой панели: зоны вставки и вложения, корневые закреплённые, проверки и план вызовов SDK.

export const TOP_INSERT_FRACTION = 0.35;
export const BOTTOM_INSERT_FRACTION = 0.65;
export const NEST_HOLD_MS = 600;
export const NEST_STILL_PX = 6;

export interface SidebarThreadInfo {
  readonly id: string;
  readonly projectId: string;
  readonly displayTitle: string;
  readonly parentThreadId: string | null;
  readonly sectionId: string | null;
  readonly isPinned: boolean;
  readonly pinnedAt: number | null;
  readonly pinSortKey: string | null;
  readonly isArchived: boolean;
  readonly isHidden: boolean;
}

export type RowBand = "before" | "center" | "after";
export type PinPlacement = "before" | "after";
export type NestRejectReason = "own-subtree" | "already-child" | "cross-project";

export interface InsertLineBox {
  readonly left: number;
  readonly width: number;
  readonly y: number;
}

export type DropTarget =
  | { readonly kind: "pin-zone" }
  | { readonly kind: "pinned-slot"; readonly anchorRootId: string; readonly placement: PinPlacement }
  | {
      readonly kind: "nest";
      readonly targetThreadId: string;
      readonly groups: boolean;
      readonly containerProjectId: string | null;
      readonly enforceProjectMatch?: boolean;
    }
  | {
      readonly kind: "section";
      readonly sectionId: string | null;
      readonly groups: boolean;
      readonly containerProjectId: string | null;
    };

export interface PinAtItem {
  readonly threadId: string;
  readonly clearParent: boolean;
  readonly needsPin: boolean;
}

export interface NestItem {
  readonly threadId: string;
  readonly needsUnpin: boolean;
  readonly sectionId?: string | null;
}

export interface MoveItem {
  readonly threadId: string;
  readonly needsUnpin: boolean;
  readonly needsUpdate: boolean;
  readonly clearParent: boolean;
  readonly sectionId?: string | null;
}

export type DragPlan =
  | { readonly kind: "noop" }
  | { readonly kind: "rejected"; readonly targetThreadId: string | null; readonly reason: NestRejectReason }
  | {
      readonly kind: "reorder-pinned";
      readonly threadIds: readonly string[];
      readonly previousThreadId: string | null;
      readonly nextThreadId: string | null;
      readonly anchorRootId: string;
      readonly placement: PinPlacement;
    }
  | {
      readonly kind: "pin-at";
      readonly items: readonly PinAtItem[];
      readonly previousThreadId: string | null;
      readonly nextThreadId: string | null;
      readonly shouldReorder: boolean;
      readonly anchorRootId: string | null;
      readonly placement: PinPlacement | null;
    }
  | {
      readonly kind: "nest";
      readonly parentThreadId: string;
      readonly items: readonly NestItem[];
    }
  | {
      readonly kind: "move";
      readonly sectionId: string | null;
      readonly items: readonly MoveItem[];
    };

export interface DragSdk {
  threads: {
    pin(args: { threadId: string }): Promise<unknown>;
    unpin(args: { threadId: string }): Promise<unknown>;
    reorderPinned(args: {
      threadId: string;
      previousThreadId: string | null;
      nextThreadId: string | null;
    }): Promise<unknown>;
    update(args: {
      threadId: string;
      parentThreadId?: string | null;
      sectionId?: string | null;
    }): Promise<unknown>;
  };
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePinned(a: SidebarThreadInfo, b: SidebarThreadInfo): number {
  if (a.pinSortKey !== null && b.pinSortKey !== null) {
    const byKey = compareStrings(a.pinSortKey, b.pinSortKey);
    if (byKey !== 0) return byKey;
  } else if (a.pinSortKey !== null || b.pinSortKey !== null) {
    return a.pinSortKey !== null ? -1 : 1;
  }
  const byTime = (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
  return byTime !== 0 ? byTime : compareStrings(a.id, b.id);
}

/** Определяет зону строки по вертикали: верх 35% (before), центр 30% (center), низ 35% (after). */
export function classifyRowBand(clientY: number, top: number, height: number): RowBand {
  if (height <= 0) return "before";
  const ratio = (clientY - top) / height;
  if (ratio < TOP_INSERT_FRACTION) return "before";
  if (ratio > BOTTOM_INSERT_FRACTION) return "after";
  return "center";
}

/** Повторяет серверный фильтр filterVisiblePinnedThreadRoots и порядок закреплённых корней bb. */
export function filterPinnedRoots(threads: readonly SidebarThreadInfo[]): SidebarThreadInfo[] {
  const activePinned = threads.filter((thread) => thread.isPinned && !thread.isArchived && !thread.isHidden);
  const pinnedIds = new Set(activePinned.map((thread) => thread.id));
  return activePinned
    .filter((thread) => thread.parentThreadId === null || !pinnedIds.has(thread.parentThreadId))
    .sort(comparePinned);
}

/** Возвращает корневой закреплённый чат, внутри ветки которого находится указанный чат (или null). */
export function findPinnedRootAncestor(
  threadId: string,
  byId: ReadonlyMap<string, SidebarThreadInfo>,
  pinnedRootIds: ReadonlySet<string>,
): string | null {
  let current: string | null = threadId;
  const visited = new Set<string>();
  while (current !== null && !visited.has(current)) {
    if (pinnedRootIds.has(current)) return current;
    visited.add(current);
    current = byId.get(current)?.parentThreadId ?? null;
  }
  return null;
}

/** Отсекает потомков при мультивыделении, если их предок тоже переносится, чтобы ветка ехала целиком. */
export function filterRootDraggedThreads(
  ids: readonly string[],
  byId: ReadonlyMap<string, SidebarThreadInfo>,
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique.filter((id) => {
    let parent = byId.get(id)?.parentThreadId ?? null;
    const visited = new Set<string>([id]);
    while (parent !== null && !visited.has(parent)) {
      if (seen.has(parent)) return false;
      visited.add(parent);
      parent = byId.get(parent)?.parentThreadId ?? null;
    }
    return true;
  });
}

function isAncestorOrSelf(
  ancestorId: string,
  candidateId: string,
  byId: ReadonlyMap<string, SidebarThreadInfo>,
): boolean {
  let current: string | null = candidateId;
  const visited = new Set<string>();
  while (current !== null && !visited.has(current)) {
    if (current === ancestorId) return true;
    visited.add(current);
    current = byId.get(current)?.parentThreadId ?? null;
  }
  return false;
}

/** Проверяет, попадает ли целевой чат в поддерево любого из переносимых чатов (защита от цикла). */
export function isOwnSubtree(
  draggedIds: readonly string[],
  targetId: string,
  byId: ReadonlyMap<string, SidebarThreadInfo>,
): boolean {
  return draggedIds.some((id) => isAncestorOrSelf(id, targetId, byId));
}

export interface PinnedNeighborsResult {
  readonly previousThreadId: string | null;
  readonly nextThreadId: string | null;
  readonly unchangedOrder: boolean;
}

/** Вычисляет корневых соседей для reorderPinned без участия переносимых и дочерних строк. */
export function resolvePinnedNeighbors(
  pinnedRootIds: readonly string[],
  draggedIds: readonly string[],
  anchorRootId: string,
  placement: PinPlacement,
): PinnedNeighborsResult | null {
  const anchorOrigIdx = pinnedRootIds.indexOf(anchorRootId);
  if (anchorOrigIdx === -1) return null;
  const draggedSet = new Set(draggedIds);
  const remaining = pinnedRootIds.filter((id) => !draggedSet.has(id));
  let insertIndex: number;
  if (draggedSet.has(anchorRootId)) {
    insertIndex = 0;
    for (let i = 0; i < anchorOrigIdx; i += 1) {
      if (!draggedSet.has(pinnedRootIds[i])) insertIndex += 1;
    }
  } else {
    const remainingIdx = remaining.indexOf(anchorRootId);
    insertIndex = placement === "before" ? remainingIdx : remainingIdx + 1;
  }
  const previousThreadId = insertIndex > 0 ? remaining[insertIndex - 1] : null;
  const nextThreadId = insertIndex < remaining.length ? remaining[insertIndex] : null;
  const merged = [...remaining.slice(0, insertIndex), ...draggedIds, ...remaining.slice(insertIndex)];
  const unchangedOrder =
    merged.length === pinnedRootIds.length && merged.every((id, index) => id === pinnedRootIds[index]);
  return { previousThreadId, nextThreadId, unchangedOrder };
}

export interface BuildDropPlanArgs {
  readonly draggedIds: readonly string[];
  readonly byId: ReadonlyMap<string, SidebarThreadInfo>;
  readonly pinnedRootIds: readonly string[];
  readonly target: DropTarget | null;
}

/** Строит детерминированный план мутаций для выбранной цели перетаскивания. */
export function buildDropPlan(args: BuildDropPlanArgs): DragPlan {
  const { byId, pinnedRootIds, target } = args;
  if (!target) return { kind: "noop" };
  const rootIds = filterRootDraggedThreads(args.draggedIds, byId);
  const dragged = rootIds.map((id) => byId.get(id)).filter((item): item is SidebarThreadInfo => item !== undefined);
  if (dragged.length === 0) return { kind: "noop" };

  const pinnedRootSet = new Set(pinnedRootIds);

  if (target.kind === "pin-zone") {
    const items: PinAtItem[] = dragged
      .filter((thread) => !pinnedRootSet.has(thread.id))
      .map((thread) => ({
        threadId: thread.id,
        clearParent: thread.parentThreadId !== null,
        needsPin: !thread.isPinned,
      }));
    if (items.length === 0) return { kind: "noop" };
    return {
      kind: "pin-at",
      items,
      previousThreadId: null,
      nextThreadId: null,
      shouldReorder: false,
      anchorRootId: null,
      placement: null,
    };
  }

  if (target.kind === "pinned-slot") {
    const neighbors = resolvePinnedNeighbors(pinnedRootIds, rootIds, target.anchorRootId, target.placement);
    if (!neighbors) return { kind: "noop" };
    const allPinnedRoots = dragged.every((thread) => pinnedRootSet.has(thread.id));
    if (allPinnedRoots) {
      if (neighbors.unchangedOrder) return { kind: "noop" };
      return {
        kind: "reorder-pinned",
        threadIds: rootIds,
        previousThreadId: neighbors.previousThreadId,
        nextThreadId: neighbors.nextThreadId,
        anchorRootId: target.anchorRootId,
        placement: target.placement,
      };
    }
    const items: PinAtItem[] = dragged.map((thread) => ({
      threadId: thread.id,
      clearParent: thread.parentThreadId !== null,
      needsPin: !thread.isPinned,
    }));
    return {
      kind: "pin-at",
      items,
      previousThreadId: neighbors.previousThreadId,
      nextThreadId: neighbors.nextThreadId,
      shouldReorder: true,
      anchorRootId: target.anchorRootId,
      placement: target.placement,
    };
  }

  if (target.kind === "nest") {
    const parent = byId.get(target.targetThreadId);
    if (!parent) return { kind: "noop" };
    if (isOwnSubtree(rootIds, parent.id, byId)) {
      return { kind: "rejected", targetThreadId: parent.id, reason: "own-subtree" };
    }
    if (target.containerProjectId !== null || target.enforceProjectMatch) {
      const requiredProject = target.containerProjectId ?? parent.projectId;
      if (parent.projectId !== requiredProject || dragged.some((thread) => thread.projectId !== requiredProject)) {
        return { kind: "rejected", targetThreadId: parent.id, reason: "cross-project" };
      }
    }
    if (dragged.every((thread) => thread.parentThreadId === parent.id)) {
      return { kind: "rejected", targetThreadId: parent.id, reason: "already-child" };
    }
    const sectionId = target.groups ? undefined : (parent.sectionId ?? null);
    const items: NestItem[] = dragged.map((thread) => ({
      threadId: thread.id,
      needsUnpin: thread.isPinned,
      ...(sectionId !== undefined ? { sectionId } : {}),
    }));
    return { kind: "nest", parentThreadId: parent.id, items };
  }

  // target.kind === "section"
  if (target.containerProjectId !== null && dragged.some((thread) => thread.projectId !== target.containerProjectId)) {
    return { kind: "rejected", targetThreadId: null, reason: "cross-project" };
  }
  const targetSectionId = target.groups ? undefined : target.sectionId;
  const items: MoveItem[] = [];
  for (const thread of dragged) {
    const needsUnpin = thread.isPinned;
    const clearParent = thread.parentThreadId !== null;
    const sectionChanged = targetSectionId !== undefined && thread.sectionId !== targetSectionId;
    const needsUpdate = clearParent || sectionChanged;
    if (!needsUnpin && !needsUpdate) continue;
    items.push({
      threadId: thread.id,
      needsUnpin,
      needsUpdate,
      clearParent,
      ...(targetSectionId !== undefined && needsUpdate ? { sectionId: targetSectionId } : {}),
    });
  }
  if (items.length === 0) return { kind: "noop" };
  return { kind: "move", sectionId: target.sectionId, items };
}

/** Выполняет план мутаций строго последовательно, соблюдая серверный контракт reorderPinned bb. */
export async function executeDropPlan(plan: DragPlan, sdk: DragSdk): Promise<void> {
  if (plan.kind === "noop" || plan.kind === "rejected") return;
  if (plan.kind === "reorder-pinned") {
    let previous = plan.previousThreadId;
    for (const threadId of plan.threadIds) {
      await sdk.threads.reorderPinned({ threadId, previousThreadId: previous, nextThreadId: plan.nextThreadId });
      previous = threadId;
    }
    return;
  }
  if (plan.kind === "pin-at") {
    let previous = plan.previousThreadId;
    for (const item of plan.items) {
      if (item.clearParent) {
        await sdk.threads.update({ threadId: item.threadId, parentThreadId: null });
      }
      if (item.needsPin) {
        await sdk.threads.pin({ threadId: item.threadId });
      }
      if (plan.shouldReorder) {
        await sdk.threads.reorderPinned({
          threadId: item.threadId,
          previousThreadId: previous,
          nextThreadId: plan.nextThreadId,
        });
        previous = item.threadId;
      }
    }
    return;
  }
  if (plan.kind === "nest") {
    for (const item of plan.items) {
      if (item.needsUnpin) {
        await sdk.threads.unpin({ threadId: item.threadId });
      }
      await sdk.threads.update({
        threadId: item.threadId,
        parentThreadId: plan.parentThreadId,
        ...(item.sectionId !== undefined ? { sectionId: item.sectionId } : {}),
      });
    }
    return;
  }
  for (const item of plan.items) {
    if (item.needsUnpin) {
      await sdk.threads.unpin({ threadId: item.threadId });
    }
    if (item.needsUpdate) {
      await sdk.threads.update({
        threadId: item.threadId,
        ...(item.clearParent ? { parentThreadId: null } : {}),
        ...(item.sectionId !== undefined ? { sectionId: item.sectionId } : {}),
      });
    }
  }
}
