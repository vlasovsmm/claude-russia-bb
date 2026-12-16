// Безопасно оборачивает history.pushState и history.replaceState, сохраняя цепочку обёрток других плагинов при выключении.
const PREV_HISTORY_FN = Symbol.for("bb.plugin.historyHook.prev");

export type HistoryMethod = "pushState" | "replaceState";

interface WrappedHistoryFn {
  (...args: Parameters<History["pushState"]>): void;
  [PREV_HISTORY_FN]?: WrappedHistoryFn;
}

/** Подписывается на вызов history.pushState или history.replaceState и возвращает функцию безопасного снятия обёртки. */
export function wrapHistoryMethod(history: History, method: HistoryMethod, onChange: () => void): () => void {
  const protoFn = Object.getPrototypeOf(history)?.[method] as WrappedHistoryFn | undefined;
  const prev = history[method] as WrappedHistoryFn;
  let active = true;

  const wrapped: WrappedHistoryFn = function (this: History, ...args) {
    const next = wrapped[PREV_HISTORY_FN];
    const result = next ? next.apply(this, args) : undefined;
    if (active) onChange();
    return result;
  };
  wrapped[PREV_HISTORY_FN] = prev;
  history[method] = wrapped;

  return () => {
    if (!active) return;
    active = false;
    const prevFn = wrapped[PREV_HISTORY_FN];
    if (history[method] === wrapped) {
      if (prevFn === protoFn) {
        delete (history as unknown as Record<string, unknown>)[method];
      } else if (prevFn) {
        history[method] = prevFn;
      }
      return;
    }
    let cursor = history[method] as WrappedHistoryFn | undefined;
    while (cursor && cursor[PREV_HISTORY_FN]) {
      if (cursor[PREV_HISTORY_FN] === wrapped) {
        cursor[PREV_HISTORY_FN] = prevFn;
        return;
      }
      cursor = cursor[PREV_HISTORY_FN];
    }
  };
}
