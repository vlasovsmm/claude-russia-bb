// Кроссплатформенная асинхронная проверка готовности сети и DNS перед побудкой чатов после перезапуска.
import { lookup } from "node:dns/promises";

export const DEFAULT_PROBE_HOSTS = ["dns.google", "one.one.one.one"] as const;
export const DEFAULT_MAX_WAIT_MS = 150_000;
export const DEFAULT_RETRY_DELAY_MS = 2_500;
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 3_000;
export const DEFAULT_CACHE_TTL_MS = 30_000;

export interface NetworkWaiter {
  waitReady(signal?: AbortSignal): Promise<boolean>;
}

export interface NetworkReadinessOptions {
  hosts?: readonly string[];
  maxWaitMs?: number;
  retryDelayMs?: number;
  attemptTimeoutMs?: number;
  cacheTtlMs?: number;
  probe?: (host: string) => Promise<unknown>;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  info?: (message: string) => void;
  warn?: (message: string) => void;
}

/** Ждёт указанное время или досрочно завершается при отмене signal без накопления слушателей. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Ждёт отмены signal. */
export function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function raceWithAbort(promise: Promise<boolean>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then((ok) => {
      signal.removeEventListener("abort", onAbort);
      resolve(ok);
    });
  });
}

interface ActivePoll {
  promise: Promise<boolean>;
  controller: AbortController;
  waiters: number;
}

/** Проверяет доступность системного DNS с короткими повторами, общим потолком и кэшем свежего успеха. */
export class NetworkReadiness implements NetworkWaiter {
  private readonly hosts: readonly string[];
  private readonly maxWaitMs: number;
  private readonly retryDelayMs: number;
  private readonly attemptTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly probe: (host: string) => Promise<unknown>;
  private readonly now: () => number;
  private readonly pause: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly info: (message: string) => void;
  private readonly warn: (message: string) => void;

  private lastReadyAt: number | null = null;
  private activePoll: ActivePoll | null = null;

  constructor(options: NetworkReadinessOptions = {}) {
    this.hosts = options.hosts && options.hosts.length > 0 ? options.hosts : DEFAULT_PROBE_HOSTS;
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.probe = options.probe ?? ((host) => lookup(host));
    this.now = options.now ?? Date.now;
    this.pause = options.sleep ?? sleep;
    this.info = options.info ?? (() => undefined);
    this.warn = options.warn ?? (() => undefined);
  }

  /** Ждёт готовности DNS до потолка maxWaitMs. Возвращает false при отмене или исчерпании ожидания. */
  async waitReady(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    if (this.lastReadyAt !== null && this.now() - this.lastReadyAt < this.cacheTtlMs) return true;

    if (this.activePoll === null) {
      const controller = new AbortController();
      const promise = this.pollUntilReady(controller.signal).finally(() => {
        if (this.activePoll?.controller === controller) this.activePoll = null;
      });
      this.activePoll = { promise, controller, waiters: 0 };
    }

    const poll = this.activePoll;
    poll.waiters += 1;
    try {
      if (!signal) return await poll.promise;
      return await raceWithAbort(poll.promise, signal);
    } finally {
      poll.waiters -= 1;
      if (poll.waiters === 0 && this.activePoll === poll) {
        poll.controller.abort();
        this.activePoll = null;
      }
    }
  }

  private async pollUntilReady(pollSignal: AbortSignal): Promise<boolean> {
    const deadline = this.now() + this.maxWaitMs;
    let attempt = 0;
    let loggedWait = false;

    while (!pollSignal.aborted) {
      const remainingMs = deadline - this.now();
      if (attempt > 0 && remainingMs <= 0) break;
      const attemptBudget = this.maxWaitMs > 0 ? Math.min(this.attemptTimeoutMs, Math.max(1, remainingMs)) : this.attemptTimeoutMs;
      const host = this.hosts[attempt % this.hosts.length];

      if (await this.probeOnce(host, attemptBudget, pollSignal)) {
        this.lastReadyAt = this.now();
        return true;
      }
      if (pollSignal.aborted) return false;
      attempt += 1;

      const leftAfterAttempt = deadline - this.now();
      if (leftAfterAttempt <= 0) break;

      if (!loggedWait) {
        loggedWait = true;
        this.info("Сеть ещё не готова, жду подъёма DNS перед продолжением чатов.");
      }
      await this.pause(Math.min(this.retryDelayMs, leftAfterAttempt), pollSignal);
    }

    if (!pollSignal.aborted) {
      const waitedSec = Math.round(this.maxWaitMs / 1000);
      this.warn(`Сеть не поднялась за ${waitedSec} с, пропускаю проверку оборванных чатов.`);
    }
    return false;
  }

  private probeOnce(host: string, timeoutMs: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || timeoutMs <= 0) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(ok);
      };
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => this.probe(host))
        .then(
          () => finish(true),
          () => finish(false),
        );
    });
  }
}
