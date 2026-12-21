// Верхняя строка навигации боковой панели: оставляет встроенную левую колонку и выносит кнопку поиска по чатам рядом с «Новым чатом».
import {
  experimental_SidebarNavigationIcon as SidebarNavigationIcon,
  experimental_useSidebarNavigation,
  experimental_useSidebarNavigationSplit,
  type ExperimentalSidebarHeaderProps,
  type ExperimentalSidebarNavigationProps,
  type ExperimentalSidebarNavigationShortcut,
} from "@get-bb/plugin-sdk/app";

const NEW_THREAD_ID = "__bb__/new-thread";
const SEARCH_THREADS_ID = "__bb__/search-threads";
const SEARCH_DESKTOP_MIN_SIZE = 28;
const HEADER_GAP = 4;
const MIN_LABEL_BUTTON_WIDTH = 64;

function formatAriaLabel(label: string, shortcut: ExperimentalSidebarNavigationShortcut | null): string {
  return shortcut ? `${label} (${shortcut.label})` : label;
}

function shouldHideNewThreadLabel(width: number, controlSize: number, hasSearch: boolean): boolean {
  if (width <= 0) return false;
  const searchReserve = hasSearch ? Math.max(controlSize, SEARCH_DESKTOP_MIN_SIZE) + HEADER_GAP : 0;
  return width < searchReserve + MIN_LABEL_BUTTON_WIDTH;
}

// срез: делегируем отрисовку левой колонки встроенной навигации через experimental_Original, пока bb передаёт его в провайдер навигации, переделать когда bb удалит проп experimental_Original из experimental_sidebarNavigation
export function SidebarRailWithSearch({ experimental_Original: Original }: ExperimentalSidebarNavigationProps) {
  return Original ? <Original /> : null;
}

export function SidebarSearchHeader({ width, controlSize }: ExperimentalSidebarHeaderProps) {
  const { items, actions, isShortcutModifierHeld } = experimental_useSidebarNavigation();
  const newThreadSplit = experimental_useSidebarNavigationSplit(NEW_THREAD_ID);

  const newThread = items.find((item) => item.id === NEW_THREAD_ID);
  const searchItem = items.find((item) => item.id === SEARCH_THREADS_ID);
  if (!newThread && !searchItem) return null;

  const hideLabel = shouldHideNewThreadLabel(width, controlSize, searchItem !== undefined);
  const newThreadShortcut = !hideLabel && isShortcutModifierHeld ? (newThread?.shortcut ?? null) : null;

  return (
    <div data-vid-nav-header="">
      {newThread ? (
        <button
          type="button"
          data-vid-nav-btn="new-thread"
          data-vid-nav-compact={hideLabel ? "true" : undefined}
          disabled={newThread.isDisabled}
          aria-busy={newThread.isLoading || undefined}
          aria-keyshortcuts={newThread.shortcut?.ariaKeyShortcuts}
          aria-label={newThread.shortcut ? formatAriaLabel(newThread.label, newThread.shortcut) : hideLabel ? newThread.label : undefined}
          title={hideLabel ? newThread.label : undefined}
          {...(newThread.isDisabled ? {} : newThreadSplit.splitProps)}
          onClick={(event) => actions.activate(newThread.id, { target: event.metaKey || event.ctrlKey ? "split" : "current" })}
        >
          <SidebarNavigationIcon icon={newThread.icon} />
          {hideLabel ? null : <span data-vid-nav-label="">{newThread.label}</span>}
          {newThreadShortcut ? (
            <kbd data-vid-nav-kbd="" aria-hidden="true">
              {newThreadShortcut.label}
            </kbd>
          ) : null}
        </button>
      ) : null}
      {searchItem ? (
        <button
          type="button"
          data-vid-nav-btn="search"
          disabled={searchItem.isDisabled}
          aria-busy={searchItem.isLoading || undefined}
          aria-keyshortcuts={searchItem.shortcut?.ariaKeyShortcuts}
          aria-label={formatAriaLabel(searchItem.label, searchItem.shortcut)}
          title={searchItem.label}
          onClick={() => actions.activate(searchItem.id, { target: "current" })}
        >
          <SidebarNavigationIcon icon={searchItem.icon} />
        </button>
      ) : null}
    </div>
  );
}
