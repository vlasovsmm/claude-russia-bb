// Единый контроллер перетаскивания чатов на телефоне и компьютере: широкие зоны вставки 35/35, пауза 600 мс в центре 30% для вложения, автопрокрутка и сосуществование со split-drag bb.
import { experimental_useSidebarThreads as useSidebarThreads, useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import {
  collectDraggedThreadIds,
  findThreadRows,
  hitTestSidebar,
  pressedChatThreadId,
  resolveTargetFromHit,
} from "./thread-drag-hit";
import {
  buildDropPlan,
  executeDropPlan,
  filterPinnedRoots,
  NEST_HOLD_MS,
  NEST_STILL_PX,
  type DragPlan,
  type DragSdk,
  type SidebarThreadInfo,
} from "./thread-drag-plan";
import { SidebarAutoScroller, ThreadDragView } from "./thread-drag-view";

const SWALLOW_CLICK_MS = 400;

interface ActiveDrag {
  readonly draggedIds: readonly string[];
  readonly isTouch: boolean;
  readonly touchTarget: EventTarget | null;
  readonly pointerId: number | null;
  x: number;
  y: number;
  plan: DragPlan;
  holdRowId: string | null;
  holdOriginX: number;
  holdOriginY: number;
  holdTimer: number | null;
  nestArmedRowId: string | null;
  bbCancelTimer: number | null;
  bbCancelFrame: number | null;
}

/** Перехватывает перетаскивание чата после старта bb и ведёт жест своими индикаторами и SDK. */
export class ThreadDragController {
  readonly view: ThreadDragView;

  private readonly scroller: SidebarAutoScroller;
  private observer: MutationObserver | null = null;
  private byId = new Map<string, SidebarThreadInfo>();
  private pinnedRootIds: string[] = [];
  private pinnedRootSet = new Set<string>();
  private pressedId: string | null = null;
  private inputMode: "touch" | "mouse" = "mouse";
  private touchTarget: EventTarget | null = null;
  private pointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private active: ActiveDrag | null = null;
  private cancellingBb = false;
  private swallowClick = false;
  private swallowTimer: number | null = null;
  private lastTouchEvent: Event | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly runPlan: (plan: DragPlan) => void,
  ) {
    this.view = new ThreadDragView(root);
    this.scroller = new SidebarAutoScroller(root, () => {
      if (this.active) this.updateAt(this.active.x, this.active.y, true);
    });
  }

  /** Подписывается на жесты и наблюдает атрибут data-sidebar-dragging. */
  start(): void {
    this.observer = new MutationObserver(() => this.onDraggingMutation());
    this.observer.observe(this.root, { attributes: true, attributeFilter: ["data-sidebar-dragging"] });
    this.bindListeners(true);
  }

  /** Снимает все слушатели, таймеры и временные индикаторы. */
  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.bindListeners(false);
    this.cancelDrag(false);
    this.clearSwallowClick();
    this.pressedId = null;
    this.touchTarget = null;
  }

  /** Обновляет живой снимок чатов из SDK для расчёта корневых закреплённых, циклов и разделов. */
  setThreads(threads: readonly SidebarThreadInfo[]): void {
    this.byId = new Map(threads.map((thread) => [thread.id, thread]));
    const roots = filterPinnedRoots(threads);
    this.pinnedRootIds = roots.map((thread) => thread.id);
    this.pinnedRootSet = new Set(this.pinnedRootIds);
    if (this.active) {
      this.syncPinZone(this.active.draggedIds);
      this.updateAt(this.active.x, this.active.y);
    }
  }

  private bindListeners(add: boolean): void {
    const method = add ? "addEventListener" : "removeEventListener";
    const entries: Array<[EventTarget, string, EventListener, AddEventListenerOptions | boolean]> = [
      [window, "touchstart", this.onTouchStart as EventListener, { capture: true, passive: true }],
      [window, "touchmove", this.onTouchMove as EventListener, { capture: true, passive: false }],
      [window, "touchend", this.onTouchEnd as EventListener, { capture: true }],
      [window, "touchcancel", this.onTouchCancel as EventListener, { capture: true }],
      [window, "pointerdown", this.onPointerDown, true],
      [window, "pointermove", this.onPointerMove, true],
      [window, "pointerup", this.onPointerUp, true],
      [window, "pointercancel", this.onPointerCancel, true],
      [window, "dragstart", this.onNativeDragStart, true],
      [window, "contextmenu", this.onContextMenu, true],
      [window, "click", this.onClick, true],
      [window, "blur", this.onWindowBlur, false],
      [document, "keydown", this.onKeyDown as EventListener, true],
    ];
    for (const [target, type, handler, opts] of entries) target[method](type, handler, opts);
  }

  private readonly onTouchStart = (event: TouchEvent): void => {
    if (this.active) return;
    if (event.touches.length !== 1) {
      this.pressedId = null;
      this.touchTarget = null;
      return;
    }
    const touch = event.touches[0];
    this.inputMode = "touch";
    this.touchTarget = event.target;
    this.pointerId = null;
    this.lastX = touch.clientX;
    this.lastY = touch.clientY;
    this.pressedId = pressedChatThreadId(event.target);
  };

  private readonly onPointerDown = (event: Event): void => {
    if (this.active) return;
    const pointer = event as PointerEvent;
    const pid = typeof pointer.pointerId === "number" ? pointer.pointerId : null;
    if (pointer.pointerType === "touch") {
      this.inputMode = "touch";
      this.pointerId = pid;
      this.lastX = pointer.clientX;
      this.lastY = pointer.clientY;
      if (!this.pressedId) this.pressedId = pressedChatThreadId(event.target);
      return;
    }
    if (pointer.button !== 0) {
      this.pressedId = null;
      return;
    }
    this.inputMode = "mouse";
    this.touchTarget = null;
    this.pointerId = pid;
    this.lastX = pointer.clientX;
    this.lastY = pointer.clientY;
    this.pressedId = pressedChatThreadId(event.target);
  };

  private readonly onTouchMove = (event: TouchEvent): void => {
    if (event === this.lastTouchEvent) return;
    this.lastTouchEvent = event;
    const touch = event.touches[0];
    if (!this.active) {
      if (touch) {
        this.lastX = touch.clientX;
        this.lastY = touch.clientY;
      }
      return;
    }
    if (!this.active.isTouch) return;
    if (event.cancelable) event.preventDefault();
    if (!touch || event.touches.length !== 1) {
      this.cancelDrag(true);
      return;
    }
    this.handleMove(touch.clientX, touch.clientY);
  };

  private readonly onTouchEnd = (event: TouchEvent): void => this.onTouchFinish(event, true);
  private readonly onTouchCancel = (event: TouchEvent): void => this.onTouchFinish(event, false);

  private onTouchFinish(event: TouchEvent, commit: boolean): void {
    if (event === this.lastTouchEvent) return;
    this.lastTouchEvent = event;
    if (!this.active) {
      this.pressedId = null;
      this.touchTarget = null;
      return;
    }
    if (this.active.isTouch) commit ? this.finishDrag() : this.cancelDrag(true);
  }

  private readonly onPointerMove = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (!this.active) {
      if (pointer.pointerType !== "touch" || this.inputMode === "touch") {
        this.lastX = pointer.clientX;
        this.lastY = pointer.clientY;
      }
      return;
    }
    if (this.matchesPointer(pointer)) this.handleMove(pointer.clientX, pointer.clientY);
  };

  private readonly onPointerUp = (event: Event): void => this.onPointerFinish(event as PointerEvent, true);
  private readonly onPointerCancel = (event: Event): void => this.onPointerFinish(event as PointerEvent, false);

  private onPointerFinish(pointer: PointerEvent, commit: boolean): void {
    if (!this.active) {
      if (pointer.pointerType !== "touch") this.pressedId = null;
      return;
    }
    if (this.matchesPointer(pointer)) commit ? this.finishDrag() : this.cancelDrag(this.active.isTouch);
  }

  private matchesPointer(pointer: PointerEvent): boolean {
    if (!this.active) return false;
    if (this.active.isTouch) return pointer.pointerType === "touch" && this.active.touchTarget === null;
    if (pointer.pointerType === "touch") return false;
    return this.active.pointerId === null || pointer.pointerId === this.active.pointerId;
  }

  private readonly onNativeDragStart = (event: Event): void => { if (this.active) event.preventDefault(); };
  private readonly onContextMenu = (event: Event): void => { if (this.active) event.preventDefault(); };

  private readonly onClick = (event: Event): void => {
    if (!this.swallowClick) return;
    this.clearSwallowClick();
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  private readonly onWindowBlur = (): void => {
    if (this.active) this.cancelDrag(false);
    this.pressedId = null;
    this.touchTarget = null;
    this.pointerId = null;
    this.inputMode = "mouse";
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.active || this.cancellingBb) return;
    if (event.code === "Escape" || event.key === "Escape") {
      event.preventDefault();
      this.cancelDrag(false);
    }
  };

  private onDraggingMutation(): void {
    if (this.active || this.root.dataset.sidebarDragging !== "true") return;
    if (!this.pressedId) return;
    const draggedIds = collectDraggedThreadIds(this.root, this.pressedId, this.byId);
    if (draggedIds.length === 0) return;
    const isTouch = this.inputMode === "touch";
    const initialHit = hitTestSidebar({
      root: this.root,
      x: this.lastX,
      y: this.lastY,
      isTouch,
      pinZone: this.view.pinZone,
      byId: this.byId,
      pinnedRootIds: this.pinnedRootSet,
    });
    if (initialHit.kind === "outside-right") return;
    this.beginDrag(draggedIds, isTouch);
  }

  private beginDrag(draggedIds: readonly string[], isTouch: boolean): void {
    const touchTarget = isTouch ? this.touchTarget : null;
    const drag: ActiveDrag = {
      draggedIds,
      isTouch,
      touchTarget,
      pointerId: this.pointerId,
      x: this.lastX,
      y: this.lastY,
      plan: { kind: "noop" },
      holdRowId: null,
      holdOriginX: 0,
      holdOriginY: 0,
      holdTimer: null,
      nestArmedRowId: null,
      bbCancelTimer: null,
      bbCancelFrame: null,
    };
    this.active = drag;
    // Дублируем подписку на исходном touchTarget: если строка уедет из DOM при автопрокрутке, поток касаний не оборвётся.
    if (touchTarget && touchTarget !== window) {
      touchTarget.addEventListener("touchmove", this.onTouchMove as EventListener, { passive: false });
      touchTarget.addEventListener("touchend", this.onTouchEnd as EventListener);
      touchTarget.addEventListener("touchcancel", this.onTouchCancel as EventListener);
    }
    if (isTouch) this.dispatchBbCancel(document, new KeyboardEvent("keydown", { code: "Escape", key: "Unidentified" }));
    else this.scheduleMouseCancelBb(drag);
    const titles = draggedIds.map((id) => this.byId.get(id)?.displayTitle ?? id);
    this.view.start(titles, findThreadRows(this.root, draggedIds), this.lastX, this.lastY, isTouch);
    this.syncPinZone(draggedIds);
    this.updateAt(this.lastX, this.lastY);
    this.scroller.update(this.lastY);
  }

  /** На мыши MouseSensor не использует flushSync: ждём макротаску + кадр после React-коммита DndContext, чтобы onDragCancel сработал. */
  private scheduleMouseCancelBb(drag: ActiveDrag): void {
    drag.bbCancelTimer = window.setTimeout(() => {
      if (this.active !== drag) return;
      drag.bbCancelTimer = null;
      drag.bbCancelFrame = window.requestAnimationFrame(() => {
        if (this.active !== drag) return;
        drag.bbCancelFrame = null;
        if (this.root.dataset.sidebarDragging === "true") this.dispatchBbCancel(window, new Event("visibilitychange"));
      });
    }, 0);
  }

  /** Шлёт синтетическое событие отмены сенсора bb (на таче без закрытия шторки, на мыши без сброса split-drag TN). */
  private dispatchBbCancel(target: EventTarget, event: Event): void {
    this.cancellingBb = true;
    try { target.dispatchEvent(event); } finally { this.cancellingBb = false; }
  }

  private clearBbCancel(drag: ActiveDrag): void {
    if (drag.bbCancelTimer !== null) { window.clearTimeout(drag.bbCancelTimer); drag.bbCancelTimer = null; }
    if (drag.bbCancelFrame !== null) { window.cancelAnimationFrame(drag.bbCancelFrame); drag.bbCancelFrame = null; }
  }

  private syncPinZone(draggedIds: readonly string[]): void {
    const hasUnpinned = draggedIds.some((id) => !this.pinnedRootSet.has(id));
    this.view.setPinZoneVisible(this.pinnedRootIds.length === 0 && hasUnpinned);
  }

  private handleMove(x: number, y: number): void {
    if (!this.active) return;
    this.active.x = x;
    this.active.y = y;
    this.view.moveChip(x, y, this.active.isTouch);
    this.updateAt(x, y);
    this.scroller.update(y);
  }

  private updateAt(x: number, y: number, fromAutoScroll = false): void {
    const drag = this.active;
    if (!drag) return;
    const hit = hitTestSidebar({
      root: this.root,
      x,
      y,
      isTouch: drag.isTouch,
      pinZone: this.view.pinZone,
      byId: this.byId,
      pinnedRootIds: this.pinnedRootSet,
    });
    if (hit.kind === "outside-right") {
      this.cancelDrag(false);
      return;
    }
    if (fromAutoScroll || hit.kind !== "row" || hit.band !== "center") this.resetNestHold(drag);
    else this.advanceNestHold(drag, hit.threadId, x, y);

    const { target, lineBox } = resolveTargetFromHit(hit, y, drag.nestArmedRowId);
    const plan = buildDropPlan({
      draggedIds: drag.draggedIds,
      byId: this.byId,
      pinnedRootIds: this.pinnedRootIds,
      target,
    });
    drag.plan = plan;
    this.view.renderPlan(hit, plan, lineBox, this.byId);
  }

  private advanceNestHold(drag: ActiveDrag, rowId: string, x: number, y: number): void {
    if (drag.nestArmedRowId === rowId) return;
    if (drag.holdRowId === rowId && Math.hypot(x - drag.holdOriginX, y - drag.holdOriginY) <= NEST_STILL_PX) return;
    this.clearHoldTimer(drag);
    drag.holdRowId = rowId;
    drag.holdOriginX = x;
    drag.holdOriginY = y;
    drag.nestArmedRowId = null;
    drag.holdTimer = window.setTimeout(() => {
      if (this.active !== drag) return;
      drag.holdTimer = null;
      drag.nestArmedRowId = rowId;
      this.updateAt(drag.x, drag.y);
    }, NEST_HOLD_MS);
  }

  private resetNestHold(drag: ActiveDrag): void {
    this.clearHoldTimer(drag);
    drag.holdRowId = null;
    drag.nestArmedRowId = null;
  }

  private clearHoldTimer(drag: ActiveDrag): void {
    if (drag.holdTimer !== null) {
      window.clearTimeout(drag.holdTimer);
      drag.holdTimer = null;
    }
  }

  private finishDrag(): void {
    const drag = this.active;
    if (!drag) return;
    if (!drag.isTouch && (drag.bbCancelTimer !== null || drag.bbCancelFrame !== null)) {
      this.clearBbCancel(drag);
      if (this.root.dataset.sidebarDragging === "true") this.dispatchBbCancel(window, new Event("visibilitychange"));
    }
    const plan = drag.plan;
    this.cancelDrag(true);
    if (plan.kind !== "noop" && plan.kind !== "rejected") this.runPlan(plan);
  }

  private cancelDrag(swallowNextClick: boolean): void {
    const drag = this.active;
    if (!drag) return;
    this.active = null;
    this.pressedId = null;
    this.touchTarget = null;
    this.clearHoldTimer(drag);
    this.clearBbCancel(drag);
    this.scroller.stop();
    if (drag.touchTarget && drag.touchTarget !== window) {
      drag.touchTarget.removeEventListener("touchmove", this.onTouchMove as EventListener);
      drag.touchTarget.removeEventListener("touchend", this.onTouchEnd as EventListener);
      drag.touchTarget.removeEventListener("touchcancel", this.onTouchCancel as EventListener);
    }
    this.view.clearAll();
    if (swallowNextClick) this.armSwallowClick();
  }

  private armSwallowClick(): void {
    this.clearSwallowClick();
    this.swallowClick = true;
    this.swallowTimer = window.setTimeout(() => this.clearSwallowClick(), SWALLOW_CLICK_MS);
  }

  private clearSwallowClick(): void {
    this.swallowClick = false;
    if (this.swallowTimer !== null) {
      window.clearTimeout(this.swallowTimer);
      this.swallowTimer = null;
    }
  }
}

/** Подключает контроллер перетаскивания чатов к живому списку и SDK bb. */
export function ThreadDrag() {
  const { threads } = useSidebarThreads();
  const sdk = useSdk();
  const [controller] = useState(
    () =>
      new ThreadDragController(document.body, (plan) => {
        void executeDropPlan(plan, sdk as DragSdk).catch((error: unknown) => {
          console.error("Перенос чата не выполнился", plan.kind, error);
        });
      }),
  );
  useEffect(() => {
    controller.start();
    return () => controller.stop();
  }, [controller]);
  useEffect(() => controller.setThreads(threads), [controller, threads]);
  return null;
}
