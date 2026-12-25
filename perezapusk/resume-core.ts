// Общая кроссплатформенная обвязка автопродолжения оборванных чатов для основного и внешнего входов плагина.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { type ChatPort, InterruptedChats } from "./interrupted-chats";
import { NetworkReadiness, type NetworkWaiter, sleep } from "./network-ready";

export const FIRST_CHECK_MS = 20_000;
export const SECOND_CHECK_MS = 90_000;
export const SECOND_CHECK_DELAY_MS = SECOND_CHECK_MS - FIRST_CHECK_MS;
export const FRESH_SERVER_S = 120;
export const CLOCK_MARGIN_MS = 5_000;

export interface ResumeRuntimeOptions {
  network?: NetworkWaiter;
  firstCheckMs?: number;
  secondCheckDelayMs?: number;
  freshServerS?: number;
  uptimeS?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface AutoResumeRuntime {
  readonly serverStartedAt: number;
  readonly firstCheckMs: number;
  bindShutdown(signal: AbortSignal): void;
  runChecksAfterStart(signal: AbortSignal): Promise<void>;
}

const PRIEMNAYA_PLUGIN_ID = "priemnaya";

interface ThreadGuardFields {
  parentThreadId?: string | null;
  archivedAt?: number | null;
  deletedAt?: number | null;
  visibility?: string | null;
  originPluginId?: string | null;
}

function readOriginPluginId(thread: unknown): string | null {
  if (typeof thread !== "object" || thread === null) return null;
  const value = Reflect.get(thread, "originPluginId");
  return typeof value === "string" ? value : null;
}

function isOpenVisibleRootThread(thread: ThreadGuardFields): boolean {
  return (
    thread.parentThreadId === null &&
    thread.archivedAt == null &&
    thread.deletedAt == null &&
    thread.visibility === "visible" &&
    readOriginPluginId(thread) !== PRIEMNAYA_PLUGIN_ID
  );
}

const THREAD_PAGE_LIMIT = 500;

/** Постранично читает все открытые чаты bb без среза по limit. */
export async function listAllOpenThreads(
  bb: BbPluginApi,
  options: { includeHidden?: boolean } = {},
) {
  const all = [];
  let offset = 0;
  while (true) {
    const page = await bb.sdk.threads.list({
      archived: false,
      ...(options.includeHidden ? { includeHidden: true } : {}),
      limit: THREAD_PAGE_LIMIT,
      offset,
    });
    all.push(...page);
    if (page.length < THREAD_PAGE_LIMIT) break;
    offset += page.length;
  }
  return all;
}

/** Адаптер bb SDK к порту поиска и продолжения открытых неархивных чатов. */
export function createChatPort(bb: BbPluginApi): ChatPort {
  return {
    async threads() {
      const threads = await listAllOpenThreads(bb);
      return threads
        .filter((thread) => thread.archivedAt == null && thread.deletedAt == null && (thread.visibility ?? "visible") === "visible")
        .map((thread) => ({
          id: thread.id,
          parentThreadId: thread.parentThreadId ?? null,
          status: thread.status,
          originPluginId: readOriginPluginId(thread),
        }));
    },
    async lastEvent(threadId, types) {
      const [event] = await bb.sdk.threads.events.list({ threadId, order: "desc", limit: "1", types });
      if (!event) return null;
      const data = event.data as { reason?: unknown; item?: { taskStatus?: unknown } } | null;
      return {
        type: event.type,
        sequence: event.seq,
        createdAt: event.createdAt,
        reason: typeof data?.reason === "string" ? data.reason : null,
        taskStopped: data?.item?.taskStatus === "stopped",
      };
    },
    async inputAccepted(threadId) {
      const [event] = await bb.sdk.threads.events.list({ threadId, order: "desc", limit: "1", types: ["client/turn/requested", "turn/input/accepted"] });
      return event?.type === "turn/input/accepted";
    },
    async sendText(threadId, text) {
      await bb.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
    },
    async retryTurn(threadId, reason) {
      await bb.sdk.threads.retry({ threadId, reason });
    },
  };
}

/** Регистрирует обработку thread.failed и возвращает запуск двух проверок с ожиданием готовности DNS. */
export function setupAutoResume(bb: BbPluginApi, options: ResumeRuntimeOptions = {}): AutoResumeRuntime {
  const now = options.now ?? Date.now;
  const pause = options.sleep ?? sleep;
  const uptimeS = options.uptimeS ?? process.uptime();
  const firstCheckMs = options.firstCheckMs ?? FIRST_CHECK_MS;
  const secondCheckDelayMs = options.secondCheckDelayMs ?? SECOND_CHECK_DELAY_MS;
  const freshServerS = options.freshServerS ?? FRESH_SERVER_S;
  const serverStartedAt = now() - uptimeS * 1000 - CLOCK_MARGIN_MS;

  const network =
    options.network ??
    new NetworkReadiness({
      info: (message) => bb.log.info(message),
      warn: (message) => bb.log.warn(message),
      now,
      sleep: pause,
    });

  const chats = new InterruptedChats(
    createChatPort(bb),
    bb.storage.kv,
    (threadId, error) => bb.log.warn(`Чат ${threadId} не продолжен: ${error}`),
    now,
  );

  const shutdown = new AbortController();
  const bindShutdown = (signal: AbortSignal) => {
    if (signal.aborted) {
      shutdown.abort();
      return;
    }
    signal.addEventListener("abort", () => shutdown.abort(), { once: true });
  };

  bb.events.on("thread.failed", async ({ thread }) => {
    if (!isOpenVisibleRootThread(thread)) return;
    if (!(await network.waitReady(shutdown.signal)) || shutdown.signal.aborted) return;
    let fresh;
    try {
      fresh = await bb.sdk.threads.get({ threadId: thread.id, signal: shutdown.signal });
    } catch (error) {
      if (!shutdown.signal.aborted) bb.log.warn(`Не удалось перепроверить чат ${thread.id}: ${error}`);
      return;
    }
    if (shutdown.signal.aborted || !isOpenVisibleRootThread(fresh) || fresh.status !== "error") return;
    await chats
      .resume({ id: fresh.id, parentThreadId: fresh.parentThreadId, originPluginId: readOriginPluginId(fresh) })
      .catch((error) => bb.log.warn(`Чат ${fresh.id} не продолжен: ${error}`));
  });

  const checkChats = async (signal: AbortSignal) => {
    if (signal.aborted) return;
    if (!(await network.waitReady(signal)) || signal.aborted) return;
    await chats.resumeAll().catch((error) => bb.log.warn(`Проверка оборванных чатов не прошла: ${error}`));
    // Перезагрузка самого плагина фоновую работу не убивает, ждущие чаты смотрим только после запуска сервера.
    if (uptimeS < freshServerS && !signal.aborted) {
      await chats.resumeWaiting(serverStartedAt).catch((error) => bb.log.warn(`Проверка ждущих чатов не прошла: ${error}`));
    }
  };

  const runChecksAfterStart = async (signal: AbortSignal) => {
    await checkChats(signal);
    if (signal.aborted) return;
    // Вторая контрольная проверка отсчитывается после завершения первой (после окна ожидания DNS).
    await pause(secondCheckDelayMs, signal);
    if (signal.aborted) return;
    await checkChats(signal);
  };

  return { serverStartedAt, firstCheckMs, bindShutdown, runChecksAfterStart };
}
