// Подключает стили вида чата, шапку боковой панели с поиском по чатам, сворачивание команд, раздел архива, заголовки дат, перетаскивание и вложение чатов, архив свайпом, прикрепление файлов, постоянный заголовок вкладки, значок своего промта, значок провайдера OpenRouter и умолчания поля ответа и убирает их при выключении плагина.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { ActivityCollapser } from "./activity-collapser";
import { ArchiveSection } from "./archive-section";
import { ChatDateHeadings } from "./chat-date-headings";
import { FileAttach } from "./file-attach";
import { ComposerDefaultsOverlay } from "./composer-defaults";
import { OpenRouterIcon } from "./openrouter-icon";
import { PromtButton } from "./promt-button";
import { SidebarRailWithSearch, SidebarSearchHeader } from "./sidebar-navigation";
import { SwipeToArchive } from "./swipe-archive";
import { TabTitle } from "./tab-title";
import { ThreadDrag } from "./thread-drag";
import "./app.css";

export default definePluginApp((app) => {
  app.slots.experimental_sidebarNavigation({
    id: "rail-s-poiskom",
    title: "Полоса с поиском",
    description: "Новый чат и поиск по чатам в верхней строке",
    placement: "rail",
    component: SidebarRailWithSearch,
    headerComponent: SidebarSearchHeader,
  });
  app.slots.experimental_appOverlay({ id: "arhiv-chatov", component: ArchiveSection });
  app.slots.experimental_appOverlay({ id: "umolchaniya-polya", component: ComposerDefaultsOverlay });
  app.slots.experimental_appOverlay({ id: "daty-chatov", component: ChatDateHeadings });
  app.slots.experimental_appOverlay({ id: "peretaskivanie-chatov", component: ThreadDrag });
  app.slots.experimental_appOverlay({ id: "arhiv-svajpom", component: SwipeToArchive });
  app.slots.experimental_providerIcon({
    providerKind: "agent",
    providerId: "acp-openrouter",
    icon: OpenRouterIcon,
  });
  app.composer.customize({
    id: "moj-promt",
    actions: [{ id: "znachok-promta", component: PromtButton }],
  });
  app.contentScripts.register({
    id: "svorachivanie-komand",
    mount() {
      const collapser = new ActivityCollapser(document.body);
      collapser.start();
      return () => collapser.stop();
    },
  });
  app.contentScripts.register({
    id: "prikreplenie-faylov",
    mount() {
      const attach = new FileAttach(document);
      attach.start();
      return () => attach.stop();
    },
  });
  app.contentScripts.register({
    id: "zagolovok-vkladki",
    mount() {
      const tabTitle = new TabTitle(document);
      tabTitle.start();
      return () => tabTitle.stop();
    },
  });
});
