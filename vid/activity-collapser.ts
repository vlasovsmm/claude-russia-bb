// Сворачивает то, что bb сам раскрывает в чате на ходу: группу команд, субагента и размышление. Настройки для этого нет.
// Нажимает заголовок группы так же, как человек; открытое человеком не трогает.
const ROW = "[data-timeline-row-id]";
const GROUP_MARK = ":work-summary:";
const CHILD_MARK = ":child:";
const AUTO_OPENED_KINDS = ["delegation:", "op:reasoning:"];
const TOGGLE = "button[aria-expanded]";
const ROW_ID = "data-timeline-row-id";

export class ActivityCollapser {
  private readonly openedByPerson = new Set<string>();
  private readonly pendingRows = new Set<Element>();
  private observer: MutationObserver | null = null;
  private frame: number | null = null;

  constructor(private readonly root: HTMLElement) {}

  start(): void {
    this.root.addEventListener("click", this.onClick, true);
    this.observer = new MutationObserver((records) => this.onMutations(records));
    this.observer.observe(this.root, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-expanded"] });
    this.collapseGroups();
  }

  stop(): void {
    this.root.removeEventListener("click", this.onClick, true);
    this.observer?.disconnect();
    this.observer = null;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.pendingRows.clear();
  }

  /** Запоминает нажатие человека: заголовок группы до нажатия открыт — закрывает, закрыт — открывает. */
  rememberToggle(target: EventTarget | null): void {
    if (!(target instanceof Element)) return;
    const row = target.closest(ROW);
    const id = row?.getAttribute(ROW_ID);
    const toggle = row?.querySelector(TOGGLE);
    if (!id || !this.isAutoOpened(id) || !toggle || target.closest(TOGGLE) !== toggle) return;
    if (toggle.getAttribute("aria-expanded") === "true") this.openedByPerson.delete(id);
    else this.openedByPerson.add(id);
  }

  private readonly onClick = (event: Event): void => {
    if (event.isTrusted) this.rememberToggle(event.target);
  };

  private onMutations(records: readonly MutationRecord[]): void {
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.target instanceof Element) {
          const row = record.target.closest(ROW);
          if (row) this.pendingRows.add(row);
        }
        continue;
      }
      if (record.target instanceof Element) {
        const row = record.target.closest(ROW);
        if (row) this.pendingRows.add(row);
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(ROW)) this.pendingRows.add(node);
        for (const inner of node.querySelectorAll(ROW)) this.pendingRows.add(inner);
      }
    }
    if (this.pendingRows.size === 0 || this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      const rows = [...this.pendingRows];
      this.pendingRows.clear();
      for (const row of rows) {
        if (row.isConnected) this.collapseRow(row);
      }
    });
  }

  private collapseGroups(): void {
    for (const row of this.root.querySelectorAll(ROW)) this.collapseRow(row);
  }

  private collapseRow(row: Element): void {
    const id = row.getAttribute(ROW_ID);
    if (!id || !this.isAutoOpened(id) || this.openedByPerson.has(id)) return;
    const toggle = row.querySelector<HTMLElement>(TOGGLE);
    if (toggle?.getAttribute("aria-expanded") === "true") toggle.click();
  }

  /** Номер строки: чат:вид:… , а внутри субагента чат:delegation:1:child:чат:вид:… — смотрим вид самой строки. */
  private isAutoOpened(id: string): boolean {
    if (id.includes(GROUP_MARK)) return true;
    const start = id.lastIndexOf(CHILD_MARK);
    const tail = start < 0 ? id : id.slice(start + CHILD_MARK.length);
    const own = tail.slice(tail.indexOf(":") + 1);
    return AUTO_OPENED_KINDS.some((kind) => own.startsWith(kind));
  }
}
