// Поиск цели перетаскивания в DOM боковой панели bb: строки чатов, корневые закреплённые, разделы и группы.
import {
  classifyRowBand,
  filterRootDraggedThreads,
  findPinnedRootAncestor,
  type DropTarget,
  type InsertLineBox,
  type PinPlacement,
  type RowBand,
  type SidebarThreadInfo,
} from "./thread-drag-plan";

export const ROW_SELECTOR = "[data-sidebar-rename-row]";
export const SECTION_GROUP_SELECTOR = "[data-sidebar-sticky-group]";
export const SECTION_HEADER_SELECTOR = "[data-sidebar-sticky-group][data-sidebar-rename-row]";
export const THREAD_ID_ATTR = "data-sidebar-thread-id";
export const SELECTED_ROW_SELECTOR = "[data-sidebar-rename-row][data-sidebar-thread-selected]";
export const SIDEBAR_SELECTOR = '[data-sidebar="sidebar"]';
export const SCROLLER_SELECTOR = '[data-sidebar="content"]';
export const SECTION_ID_SELECTOR = "[data-sidebar-section-id]";
export const VISIBILITY_GROUP_SELECTOR = "[data-sidebar-visibility-group]";
export const SPLIT_DRAG_LABEL_SELECTOR = "[data-split-drag-label]";
export const SPLIT_DRAG_GHOST_SELECTOR = "[data-split-drag-ghost]";
export const DATE_HIDDEN_ATTR = "data-vid-date-hidden";
export const CUSTOMIZE_LAUNCH_SELECTOR = "[data-sidebar-customize-launch]";

const ROW_GAP_TOLERANCE_PX = 6;
const PINNED_BLOCK_GAP_PX = 16;
const SCROLL_EDGE_PX = 56;
const SCROLL_MIN_STEP_PX = 3;
const SCROLL_MAX_STEP_PX = 14;

export interface HitRow {
  readonly kind: "row";
  readonly row: HTMLElement;
  readonly threadId: string;
  readonly rect: DOMRect;
  readonly band: RowBand;
  readonly pinnedRootId: string | null;
  readonly pinnedSubtreeBottom: number;
  readonly sectionId: string | null;
  readonly sectionContainer: Element | null;
  readonly groups: boolean;
  readonly containerProjectId: string | null;
  readonly isProjectGrouped: boolean;
}

export interface HitPinnedBlock {
  readonly kind: "pinned-block";
  readonly anchorRootId: string;
  readonly placement: PinPlacement;
  readonly lineBox: InsertLineBox;
}

export interface HitSection {
  readonly kind: "section";
  readonly sectionId: string | null;
  readonly container: Element;
  readonly groups: boolean;
  readonly containerProjectId: string | null;
}

export type SidebarHit =
  | { readonly kind: "outside-right" }
  | { readonly kind: "pin-zone" }
  | HitRow
  | HitPinnedBlock
  | HitSection
  | { readonly kind: "none" };

interface VisibleRow {
  readonly row: HTMLElement;
  readonly threadId: string;
  readonly rect: DOMRect;
  readonly pinnedRootId: string | null;
}

/** Извлекает идентификатор чата из строки списка (или null для заголовка секции / группы worktree). */
export function threadIdOfRow(row: Element): string | null {
  if (row.matches(SECTION_GROUP_SELECTOR)) return null;
  return row.querySelector(`a[${THREAD_ID_ATTR}]`)?.getAttribute(THREAD_ID_ATTR) ?? null;
}

/** Возвращает идентификатор чата под точкой нажатия, отсекая разделы, worktree и кнопки настройки. */
export function pressedChatThreadId(target: EventTarget | null): string | null {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (!element || element.closest(CUSTOMIZE_LAUNCH_SELECTOR)) return null;
  const row = element.closest(ROW_SELECTOR);
  return row ? threadIdOfRow(row) : null;
}

/** Собирает переносимые чаты с учётом мультивыделения и отсечением вложенных потомков. */
export function collectDraggedThreadIds(
  root: HTMLElement,
  pressedId: string,
  byId: ReadonlyMap<string, SidebarThreadInfo>,
): string[] {
  const selected = [...root.querySelectorAll(SELECTED_ROW_SELECTOR)]
    .map((row) => threadIdOfRow(row))
    .filter((id): id is string => id !== null);
  const raw = selected.includes(pressedId) ? selected : [pressedId];
  return filterRootDraggedThreads(raw, byId);
}

/** Находит DOM-строки для переносимых чатов, чтобы визуально ослабить их на время переноса. */
export function findThreadRows(root: HTMLElement, threadIds: readonly string[]): Element[] {
  const wanted = new Set(threadIds);
  const found: Element[] = [];
  for (const link of root.querySelectorAll(`a[${THREAD_ID_ATTR}]`)) {
    const id = link.getAttribute(THREAD_ID_ATTR);
    if (!id || !wanted.has(id)) continue;
    const row = link.closest(ROW_SELECTOR);
    if (row && !row.matches(SECTION_GROUP_SELECTOR)) found.push(row);
  }
  return found;
}

function containsRect(rect: DOMRect, x: number, y: number, extraBottom = 0): boolean {
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom + extraBottom;
}

function normalizeSectionId(raw: string | null): string | null {
  if (!raw || raw === "pinned" || raw === "threads") return null;
  return raw.startsWith("section:") ? raw.slice("section:".length) : raw;
}

function parseVisibilityGroup(el: Element): {
  sectionId: string | null;
  groups: boolean;
  containerProjectId: string | null;
} | null {
  const group = el.getAttribute("data-sidebar-visibility-group");
  if (!group) return null;
  if (group === "threads") return { sectionId: null, groups: false, containerProjectId: null };
  if (group.startsWith("section:")) return { sectionId: group.slice("section:".length), groups: false, containerProjectId: null };
  if (group.startsWith("project:")) return { sectionId: null, groups: true, containerProjectId: group.slice("project:".length) };
  if (group.startsWith("machine:")) return { sectionId: null, groups: true, containerProjectId: null };
  return null;
}

function isSplitDragActive(root: HTMLElement): boolean {
  if (root.querySelector(SPLIT_DRAG_GHOST_SELECTOR)) return true;
  const label = root.querySelector<HTMLElement>(SPLIT_DRAG_LABEL_SELECTOR);
  if (!label) return false;
  const parent = label.parentElement;
  return parent ? parent.style.display !== "none" : true;
}

function visibleChatRows(
  root: HTMLElement,
  scrollerRect: DOMRect | null,
  byId: ReadonlyMap<string, SidebarThreadInfo>,
  pinnedRootIds: ReadonlySet<string>,
): VisibleRow[] {
  const result: VisibleRow[] = [];
  for (const row of root.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
    if (row.closest(`[${DATE_HIDDEN_ATTR}]`)) continue;
    const threadId = threadIdOfRow(row);
    if (!threadId) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height <= 0 || rect.width <= 0) continue;
    if (scrollerRect && scrollerRect.height > 0 && (rect.bottom <= scrollerRect.top || rect.top >= scrollerRect.bottom)) {
      continue;
    }
    result.push({
      row,
      threadId,
      rect,
      pinnedRootId: findPinnedRootAncestor(threadId, byId, pinnedRootIds),
    });
  }
  return result;
}

function subtreeBottomOf(rows: readonly VisibleRow[], pinnedRootId: string): number {
  let bottom = 0;
  for (const item of rows) {
    if (item.pinnedRootId === pinnedRootId && item.rect.bottom > bottom) bottom = item.rect.bottom;
  }
  return bottom;
}

export interface HitTestArgs {
  readonly root: HTMLElement;
  readonly x: number;
  readonly y: number;
  readonly isTouch: boolean;
  readonly pinZone: HTMLElement;
  readonly byId: ReadonlyMap<string, SidebarThreadInfo>;
  readonly pinnedRootIds: ReadonlySet<string>;
}

/** Определяет цель под координатами пальца или курсора внутри боковой панели bb. */
export function hitTestSidebar(args: HitTestArgs): SidebarHit {
  const { root, x, y, isTouch, pinZone, byId, pinnedRootIds } = args;
  const sidebar = root.querySelector<HTMLElement>(SIDEBAR_SELECTOR);
  if (!isTouch) {
    if (isSplitDragActive(root)) return { kind: "outside-right" };
    if (sidebar) {
      const box = sidebar.getBoundingClientRect();
      if (box.width > 0 && x > box.right) return { kind: "outside-right" };
    }
  }
  if (pinZone.isConnected && containsRect(pinZone.getBoundingClientRect(), x, y)) {
    return { kind: "pin-zone" };
  }

  const scroller = root.querySelector<HTMLElement>(SCROLLER_SELECTOR);
  const scrollerRect = scroller ? scroller.getBoundingClientRect() : null;
  if (scrollerRect && scrollerRect.height > 0 && (y < scrollerRect.top || y > scrollerRect.bottom)) {
    return { kind: "none" };
  }
  const isProjectGrouped = root.querySelector('[data-sidebar-visibility-group^="project:"]') !== null;
  const rows = visibleChatRows(root, scrollerRect, byId, pinnedRootIds);

  let matched: VisibleRow | null = null;
  let band: RowBand = "before";
  for (const item of rows) {
    if (containsRect(item.rect, x, y)) {
      matched = item;
      band = classifyRowBand(y, item.rect.top, item.rect.height);
      break;
    }
  }
  // В 1-2 px зазоре между соседними строками держим ближайший край, чтобы линия не мигала.
  if (!matched) {
    let bestDist = ROW_GAP_TOLERANCE_PX + 1;
    for (const item of rows) {
      if (x < item.rect.left || x > item.rect.right) continue;
      const distTop = Math.abs(y - item.rect.top);
      const distBottom = Math.abs(y - item.rect.bottom);
      if (distTop < bestDist) {
        bestDist = distTop;
        matched = item;
        band = "before";
      }
      if (distBottom < bestDist) {
        bestDist = distBottom;
        matched = item;
        band = "after";
      }
    }
  }

  if (matched) {
    const sectionEl = matched.row.closest(SECTION_ID_SELECTOR);
    const sectionIdFromAttr = sectionEl ? normalizeSectionId(sectionEl.getAttribute("data-sidebar-section-id")) : null;
    const groupEl = matched.row.closest(VISIBILITY_GROUP_SELECTOR);
    const parsedGroup = groupEl ? parseVisibilityGroup(groupEl) : null;
    const sectionId = sectionIdFromAttr ?? parsedGroup?.sectionId ?? null;
    const sectionContainer = sectionIdFromAttr ? sectionEl : groupEl;
    return {
      kind: "row",
      row: matched.row,
      threadId: matched.threadId,
      rect: matched.rect,
      band,
      pinnedRootId: matched.pinnedRootId,
      pinnedSubtreeBottom: matched.pinnedRootId ? subtreeBottomOf(rows, matched.pinnedRootId) : matched.rect.bottom,
      sectionId,
      sectionContainer,
      groups: parsedGroup?.groups ?? false,
      containerProjectId: parsedGroup?.containerProjectId ?? null,
      isProjectGrouped,
    };
  }

  // Пользовательские разделы (включая свёрнутые заголовки вроде «Приёмной»).
  for (const el of root.querySelectorAll<HTMLElement>(SECTION_ID_SELECTOR)) {
    const sectionId = normalizeSectionId(el.getAttribute("data-sidebar-section-id"));
    if (!sectionId) continue;
    if (containsRect(el.getBoundingClientRect(), x, y)) {
      return { kind: "section", sectionId, container: el, groups: false, containerProjectId: null };
    }
  }

  // Шапка и просвет под блоком закреплённых.
  const pinnedRows = rows.filter((item) => item.pinnedRootId !== null);
  if (pinnedRows.length > 0) {
    const block = pinnedRows[0].row.closest(SECTION_HEADER_SELECTOR);
    if (block && containsRect(block.getBoundingClientRect(), x, y, PINNED_BLOCK_GAP_PX)) {
      const first = pinnedRows[0];
      const last = pinnedRows[pinnedRows.length - 1];
      if (y <= first.rect.top) {
        return {
          kind: "pinned-block",
          anchorRootId: first.pinnedRootId!,
          placement: "before",
          lineBox: { left: first.rect.left, width: first.rect.width, y: first.rect.top },
        };
      }
      const lastRoot = last.pinnedRootId!;
      return {
        kind: "pinned-block",
        anchorRootId: lastRoot,
        placement: "after",
        lineBox: { left: last.rect.left, width: last.rect.width, y: subtreeBottomOf(rows, lastRoot) },
      };
    }
  }

  // Пустые области «Чатов», разделов и групп проектов/машин (в том числе над заголовками дат).
  for (const el of root.querySelectorAll<HTMLElement>(VISIBILITY_GROUP_SELECTOR)) {
    const parsed = parseVisibilityGroup(el);
    if (!parsed) continue;
    if (containsRect(el.getBoundingClientRect(), x, y)) {
      return { kind: "section", sectionId: parsed.sectionId, container: el, groups: parsed.groups, containerProjectId: parsed.containerProjectId };
    }
  }

  return { kind: "none" };
}

/** Вычисляет шаг автопрокрутки списка чатов у верхнего или нижнего края контейнера прокрутки. */
export function scrollVelocityAt(root: HTMLElement, y: number): number {
  const scroller = root.querySelector<HTMLElement>(SCROLLER_SELECTOR);
  if (!scroller) return 0;
  const rect = scroller.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  const distTop = y - rect.top;
  if (distTop < SCROLL_EDGE_PX) {
    const share = Math.min(1, Math.max(0, (SCROLL_EDGE_PX - distTop) / SCROLL_EDGE_PX));
    return -(SCROLL_MIN_STEP_PX + share * (SCROLL_MAX_STEP_PX - SCROLL_MIN_STEP_PX));
  }
  const distBottom = rect.bottom - y;
  if (distBottom < SCROLL_EDGE_PX) {
    const share = Math.min(1, Math.max(0, (SCROLL_EDGE_PX - distBottom) / SCROLL_EDGE_PX));
    return SCROLL_MIN_STEP_PX + share * (SCROLL_MAX_STEP_PX - SCROLL_MIN_STEP_PX);
  }
  return 0;
}

/** Преобразует DOM-попадание в логическую цель переноса и координаты линии вставки. */
export function resolveTargetFromHit(
  hit: SidebarHit,
  y: number,
  nestArmedRowId: string | null,
): { target: DropTarget | null; lineBox: InsertLineBox | null } {
  if (hit.kind === "pin-zone") return { target: { kind: "pin-zone" }, lineBox: null };
  if (hit.kind === "pinned-block") {
    return {
      target: { kind: "pinned-slot", anchorRootId: hit.anchorRootId, placement: hit.placement },
      lineBox: hit.lineBox,
    };
  }
  if (hit.kind === "section") {
    return {
      target: {
        kind: "section",
        sectionId: hit.sectionId,
        groups: hit.groups,
        containerProjectId: hit.containerProjectId,
      },
      lineBox: null,
    };
  }
  if (hit.kind !== "row") return { target: null, lineBox: null };
  if (nestArmedRowId === hit.threadId) {
    return {
      target: {
        kind: "nest",
        targetThreadId: hit.threadId,
        groups: hit.groups,
        containerProjectId: hit.containerProjectId,
        enforceProjectMatch: hit.isProjectGrouped,
      },
      lineBox: null,
    };
  }
  if (hit.pinnedRootId !== null) {
    const isRoot = hit.threadId === hit.pinnedRootId;
    const placement: PinPlacement = isRoot && y < hit.rect.top + hit.rect.height / 2 ? "before" : "after";
    const lineY = placement === "before" ? hit.rect.top : hit.pinnedSubtreeBottom;
    return {
      target: { kind: "pinned-slot", anchorRootId: hit.pinnedRootId, placement },
      lineBox: { left: hit.rect.left, width: hit.rect.width, y: lineY },
    };
  }
  return {
    target: {
      kind: "section",
      sectionId: hit.sectionId,
      groups: hit.groups,
      containerProjectId: hit.containerProjectId,
    },
    lineBox: null,
  };
}
