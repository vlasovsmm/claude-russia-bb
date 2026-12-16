// Держит в заголовке вкладки постоянное «bb» на чатах и настройках, сохраняя собственный заголовок на страницах разделов плагинов.
import { wrapHistoryMethod } from "./history-hook";

const TITLE = "bb";
const PLUGIN_PANEL_PATH = /^\/plugins\/[^/]+\/[^/]+/u;

export class TabTitle {
  private observer: MutationObserver | null = null;
  private unwatchPush: (() => void) | null = null;
  private unwatchReplace: (() => void) | null = null;
  private started = false;

  constructor(private readonly page: Document) {}

  /** Запускает удержание заголовка «bb» и отслеживание внутренних переходов между страницами. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.restore();

    const win = this.page.defaultView;
    if (win) {
      win.addEventListener("popstate", this.onRouteChange);
      if (win.history) {
        this.unwatchPush = wrapHistoryMethod(win.history, "pushState", this.onRouteChange);
        this.unwatchReplace = wrapHistoryMethod(win.history, "replaceState", this.onRouteChange);
      }
    }

    const element = this.page.querySelector("title");
    if (!element) return;
    this.observer = new MutationObserver(() => this.restore());
    this.observer.observe(element, { subtree: true, childList: true, characterData: true });
  }

  /** Останавливает наблюдение за заголовком и снимает перехват переходов. */
  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.observer?.disconnect();
    this.observer = null;
    this.page.defaultView?.removeEventListener("popstate", this.onRouteChange);
    this.unwatchPush?.();
    this.unwatchReplace?.();
    this.unwatchPush = null;
    this.unwatchReplace = null;
  }

  private readonly onRouteChange = (): void => {
    this.restore();
  };

  private isPluginPanelRoute(): boolean {
    const pathname = this.page.defaultView?.location?.pathname ?? "";
    return PLUGIN_PANEL_PATH.test(pathname);
  }

  private restore(): void {
    if (this.isPluginPanelRoute()) return;
    if (this.page.title !== TITLE) this.page.title = TITLE;
  }
}
