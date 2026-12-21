// Визуальный слой перетаскивания чатов: плавающий ярлык, линия вставки, рамка и плашка вложения, подсветка раздела и зона «Закрепить здесь».
import type { DragPlan, InsertLineBox, NestRejectReason, SidebarThreadInfo } from "./thread-drag-plan";
import { SCROLLER_SELECTOR, scrollVelocityAt, SIDEBAR_SELECTOR, type SidebarHit } from "./thread-drag-hit";

const THREADS_GROUP = '[data-sidebar-visibility-group="threads"]';
const PIN_ZONE_LABEL = "Закрепить здесь";
const ATTR_DRAGGING = "data-vid-dragging";
const ATTR_SOURCE = "data-vid-drag-source";
const ATTR_PIN_OVER = "data-vid-pin-over";
const ATTR_NEST_TARGET = "data-vid-nest-target";
const BOUNDS_PAD_PX = 8;
const SECTION_PAD_X_PX = 4;
const SECTION_PAD_Y_PX = 2;

export type NestVisualState = "valid" | "blocked" | "unchanged";

function shortTitle(text: string, maxLen = 26): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function pluralThreads(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} чат`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} чата`;
  return `${count} чатов`;
}

function rejectLabel(reason: NestRejectReason): string {
  if (reason === "own-subtree") return "Нельзя вложить в себя";
  if (reason === "already-child") return "Уже внутри";
  return "Другой проект";
}

/** Управляет временными визуальными индикаторами перетаскивания поверх боковой панели. */
export class ThreadDragView {
  readonly pinZone = document.createElement("div");
  readonly chip = document.createElement("div");
  readonly insertLine = document.createElement("div");
  readonly nestBadge = document.createElement("div");
  readonly sectionBox = document.createElement("div");

  private nestRow: Element | null = null;
  private sourceRows: Element[] = [];

  constructor(private readonly root: HTMLElement) {
    this.pinZone.setAttribute("data-vid-pin-zone", "");
    this.pinZone.textContent = PIN_ZONE_LABEL;
    this.chip.setAttribute("data-vid-drag-chip", "");
    this.insertLine.setAttribute("data-vid-insert-line", "");
    this.nestBadge.setAttribute("data-vid-nest-badge", "");
    this.sectionBox.setAttribute("data-vid-section-box", "");
  }

  /** Включает режим активного перетаскивания, помечает исходные строки и показывает плавающий ярлык. */
  start(titles: readonly string[], sourceRows: readonly Element[], x: number, y: number, isTouch: boolean): void {
    this.root.setAttribute(ATTR_DRAGGING, "true");
    this.sourceRows = [...sourceRows];
    for (const row of this.sourceRows) row.setAttribute(ATTR_SOURCE, "true");
    const label = titles.length > 1 ? pluralThreads(titles.length) : shortTitle(titles[0] ?? "Чат", 30);
    this.chip.textContent = label;
    this.chip.hidden = false;
    this.chip.setAttribute("data-vid-drag-input", isTouch ? "touch" : "mouse");
    if (!this.chip.isConnected) this.root.append(this.chip);
    this.moveChip(x, y, isTouch);
  }

  /** Двигает плавающий ярлык вслед за пальцем или курсором, не выходя за границы списка чатов. */
  moveChip(x: number, y: number, isTouch: boolean): void {
    if (!this.chip.isConnected) return;
    const bounds = this.horizontalBounds();
    const maxWidth = Math.max(120, Math.floor(bounds.right - bounds.left - BOUNDS_PAD_PX * 2));
    this.chip.style.maxWidth = `${maxWidth}px`;
    const measured = this.chip.getBoundingClientRect().width;
    const width = measured > 0 ? Math.min(maxWidth, measured) : maxWidth;
    const minLeft = bounds.left + BOUNDS_PAD_PX;
    const maxLeft = Math.max(minLeft, bounds.right - BOUNDS_PAD_PX - width);
    const desiredLeft = isTouch ? x - width / 2 : x + 14;
    const left = Math.min(maxLeft, Math.max(minLeft, desiredLeft));
    this.chip.style.left = `${Math.round(left)}px`;
    this.chip.style.top = `${Math.round(isTouch ? Math.max(12, y - 34) : y + 10)}px`;
  }

  /** Показывает или скрывает зону «Закрепить здесь» над списком «Чаты» при отсутствии закреплённых. */
  setPinZoneVisible(visible: boolean): void {
    if (!visible) {
      this.pinZone.removeAttribute(ATTR_PIN_OVER);
      this.pinZone.remove();
      return;
    }
    if (this.pinZone.isConnected) return;
    const threadsGroup = this.root.querySelector(THREADS_GROUP);
    threadsGroup?.parentElement?.prepend(this.pinZone);
  }

  /** Подсвечивает зону «Закрепить здесь» и сбрасывает прочие индикаторы цели. */
  showPinZoneOver(): void {
    this.clearTargetIndicators();
    if (this.pinZone.isConnected) this.pinZone.setAttribute(ATTR_PIN_OVER, "");
  }

  /** Показывает синюю линию вставки между корневыми закреплёнными чатами без сдвига списка. */
  showInsertLine(box: InsertLineBox): void {
    this.clearTargetIndicators();
    const left = Math.round(box.left + 8);
    const width = Math.round(Math.max(24, box.width - 16));
    const top = Math.round(box.y - 1);
    this.insertLine.style.left = `${left}px`;
    this.insertLine.style.width = `${width}px`;
    this.insertLine.style.top = `${top}px`;
    if (!this.insertLine.isConnected) this.root.append(this.insertLine);
  }

  /** Подсвечивает целевую строку для осознанного вложения, прячет ярлык и выводит плашку «Вложить в …». */
  showNestValid(row: Element, targetTitle: string): void {
    this.clearTargetIndicators();
    this.chip.hidden = true;
    row.setAttribute(ATTR_NEST_TARGET, "valid");
    this.nestRow = row;
    this.showBadge(row.getBoundingClientRect(), `Вложить в «${shortTitle(targetTitle)}»`, "valid");
  }

  /** Показывает нейтральный запрет вложения и прячет ярлык, чтобы плашки не перекрывали друг друга. */
  showNestRejected(row: Element | null, reason: NestRejectReason, fallbackRect?: DOMRect): void {
    this.clearTargetIndicators();
    this.chip.hidden = true;
    const state: NestVisualState = reason === "already-child" ? "unchanged" : "blocked";
    if (row) {
      row.setAttribute(ATTR_NEST_TARGET, state);
      this.nestRow = row;
    }
    const rect = row ? row.getBoundingClientRect() : fallbackRect;
    if (rect) this.showBadge(rect, rejectLabel(reason), state);
  }

  /** Рисует цельную фиксированную рамку поверх целевого раздела или «Чатов», не обрезаемую фоном bb. */
  showSectionOver(container: Element): void {
    this.clearTargetIndicators();
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const bounds = this.horizontalBounds();
    const scroller = this.root.querySelector<HTMLElement>(SCROLLER_SELECTOR);
    const scrollerRect = scroller?.getBoundingClientRect();
    const left = Math.max(rect.left, bounds.left + SECTION_PAD_X_PX);
    const right = Math.min(rect.right, bounds.right - SECTION_PAD_X_PX);
    const top = scrollerRect && scrollerRect.height > 0 ? Math.max(rect.top, scrollerRect.top + SECTION_PAD_Y_PX) : rect.top;
    const bottom =
      scrollerRect && scrollerRect.height > 0 ? Math.min(rect.bottom, scrollerRect.bottom - SECTION_PAD_Y_PX) : rect.bottom;
    if (right - left <= 4 || bottom - top <= 4) return;
    this.sectionBox.style.left = `${Math.round(left)}px`;
    this.sectionBox.style.top = `${Math.round(top)}px`;
    this.sectionBox.style.width = `${Math.round(right - left)}px`;
    this.sectionBox.style.height = `${Math.round(bottom - top)}px`;
    if (!this.sectionBox.isConnected) this.root.append(this.sectionBox);
  }

  /** Отображает индикатор цели, соответствующий текущему DOM-попаданию и плану мутаций. */
  renderPlan(
    hit: SidebarHit,
    plan: DragPlan,
    lineBox: InsertLineBox | null,
    byId: ReadonlyMap<string, SidebarThreadInfo>,
  ): void {
    if (hit.kind === "pin-zone" && plan.kind === "pin-at") {
      this.showPinZoneOver();
      return;
    }
    if ((plan.kind === "reorder-pinned" || plan.kind === "pin-at") && lineBox) {
      this.showInsertLine(lineBox);
      return;
    }
    if (plan.kind === "nest" && hit.kind === "row") {
      const title = byId.get(hit.threadId)?.displayTitle ?? hit.threadId;
      this.showNestValid(hit.row, title);
      return;
    }
    if (plan.kind === "rejected") {
      if (hit.kind === "row") {
        const el = plan.targetThreadId !== null ? hit.row : hit.sectionContainer;
        this.showNestRejected(el, plan.reason, hit.rect);
        return;
      }
      if (hit.kind === "section") {
        this.showNestRejected(hit.container, plan.reason);
        return;
      }
    }
    if (plan.kind === "move") {
      const container = hit.kind === "section" ? hit.container : hit.kind === "row" ? hit.sectionContainer : null;
      if (container) {
        this.showSectionOver(container);
        return;
      }
    }
    this.clearTargetIndicators();
  }

  /** Снимает подсветки целей, сохраняя ярлык и режим активного перетаскивания. */
  clearTargetIndicators(): void {
    this.chip.hidden = false;
    this.pinZone.removeAttribute(ATTR_PIN_OVER);
    this.insertLine.remove();
    this.nestBadge.remove();
    this.sectionBox.remove();
    this.nestRow?.removeAttribute(ATTR_NEST_TARGET);
    this.nestRow = null;
  }

  /** Полностью снимает все индикаторы, ярлык, зону и служебные атрибуты. */
  clearAll(): void {
    this.clearTargetIndicators();
    this.pinZone.remove();
    this.chip.remove();
    this.root.removeAttribute(ATTR_DRAGGING);
    for (const row of this.sourceRows) row.removeAttribute(ATTR_SOURCE);
    this.sourceRows = [];
  }

  private horizontalBounds(): { left: number; right: number } {
    const scroller = this.root.querySelector<HTMLElement>(SCROLLER_SELECTOR);
    const scrollerRect = scroller?.getBoundingClientRect();
    if (scrollerRect && scrollerRect.width > 0) return { left: scrollerRect.left, right: scrollerRect.right };
    const sidebar = this.root.querySelector<HTMLElement>(SIDEBAR_SELECTOR);
    const sidebarRect = sidebar?.getBoundingClientRect();
    if (sidebarRect && sidebarRect.width > 0) return { left: sidebarRect.left, right: sidebarRect.right };
    return { left: 0, right: window.innerWidth || 320 };
  }

  private showBadge(rect: DOMRect, text: string, state: NestVisualState): void {
    const bounds = this.horizontalBounds();
    const maxWidth = Math.max(120, Math.floor(bounds.right - bounds.left - BOUNDS_PAD_PX * 2));
    this.nestBadge.textContent = text;
    this.nestBadge.setAttribute("data-vid-nest-state", state);
    this.nestBadge.style.maxWidth = `${maxWidth}px`;
    if (!this.nestBadge.isConnected) this.root.append(this.nestBadge);
    const measured = this.nestBadge.getBoundingClientRect().width;
    const width = measured > 0 ? Math.min(maxWidth, measured) : maxWidth;
    const minLeft = bounds.left + BOUNDS_PAD_PX;
    const maxLeft = Math.max(minLeft, bounds.right - BOUNDS_PAD_PX - width);
    const desiredLeft = Math.max(minLeft, rect.left + BOUNDS_PAD_PX);
    this.nestBadge.style.left = `${Math.round(Math.min(maxLeft, desiredLeft))}px`;
    const top = rect.top >= 36 ? Math.max(8, rect.top - 30) : rect.bottom + 6;
    this.nestBadge.style.top = `${Math.round(top)}px`;
  }
}

/** Плавно прокручивает контейнер списка чатов у верхнего и нижнего края во время переноса. */
export class SidebarAutoScroller {
  private rafId: number | null = null;
  private lastFrameAt = 0;
  private y = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly onScrolled: () => void,
  ) {}

  /** Запускает или останавливает прокрутку по текущей вертикальной координате пальца или курсора. */
  update(y: number): void {
    this.y = y;
    if (scrollVelocityAt(this.root, y) === 0) {
      this.stop();
      return;
    }
    if (this.rafId !== null) return;
    this.lastFrameAt = performance.now();
    const step = (now: number): void => {
      const velocity = scrollVelocityAt(this.root, this.y);
      const scroller = this.root.querySelector<HTMLElement>(SCROLLER_SELECTOR);
      if (velocity === 0 || !scroller) {
        this.rafId = null;
        return;
      }
      const dt = Math.min(48, Math.max(8, now - this.lastFrameAt));
      this.lastFrameAt = now;
      const before = scroller.scrollTop;
      scroller.scrollTop += velocity * (dt / 16);
      if (scroller.scrollTop !== before) this.onScrolled();
      this.rafId = window.requestAnimationFrame(step);
    };
    this.rafId = window.requestAnimationFrame(step);
  }

  /** Останавливает цикл requestAnimationFrame. */
  stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }
}
