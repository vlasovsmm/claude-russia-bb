// Подключает к bb продолжение оборванных чатов у всех и перезагрузку без обрывов там, где bb запускает служба launchd (настройка perezagruzka).
import { spawn } from "node:child_process";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { restartContract, STATE_TAG } from "./contract";
import { sleep, waitForAbort } from "./network-ready";
import { RestartHold } from "./restart-hold";
import { listAllOpenThreads, type ResumeRuntimeOptions, setupAutoResume } from "./resume-core";

const SERVICE_LABEL = process.env.BB_PUSK_LABEL ?? "ru.antonvlasov.bb";
const TICK_MS = 5_000;

export interface PerezapuskOptions extends ResumeRuntimeOptions {
  tickMs?: number;
}

/** Перезагрузку умеет только bb, которого держит служба launchd на Маке. У клиентов bb запущен приложением,
    кнопка придержала бы сообщения и ничего не перезапустила, поэтому настройка по умолчанию выключена. */
export const RESTART_SETTING = {
  perezagruzka: {
    type: "boolean",
    label: "Перезагрузка bb и Мака из меню",
    description: "Только для bb, который запускает служба launchd на Маке. Включение действует после перезагрузки плагина.",
    default: false,
  },
} as const;

export default async function perezapuskPlugin(bb: BbPluginApi, options: PerezapuskOptions = {}) {
  const restartOn = (await bb.settings.define(RESTART_SETTING).get()).perezagruzka;
  const pause = options.sleep ?? sleep;
  const tickMs = options.tickMs ?? TICK_MS;
  const resume = setupAutoResume(bb, options);

  const hold = new RestartHold(
    {
      async busyChats() {
        const threads = await listAllOpenThreads(bb, { includeHidden: true });
        return threads.filter(
          (thread) =>
            thread.status === "active" ||
            thread.status === "starting" ||
            (thread.activity?.activeBackgroundAgentCount ?? 0) > 0 ||
            (thread.activity?.activeBackgroundCommandCount ?? 0) > 0,
        ).length;
      },
      restartService() {
        bb.log.info("Перезапускаю службу bb: чаты закончили или вышел срок ожидания.");
        const uid = process.getuid?.();
        const child = spawn("/bin/launchctl", ["kickstart", "-k", `gui/${uid}/${SERVICE_LABEL}`], { detached: true, stdio: "ignore" });
        child.on("error", (error) => bb.log.warn(`launchctl не запустился: ${error}`));
        child.unref();
      },
      releaseMessages: () => bb.experimental_hooks.recheck("message.dispatch"),
      stateChanged: () => bb.rpc.experimental_invalidate([STATE_TAG]),
      warn: (message) => bb.log.warn(message),
    },
    bb.storage.kv,
    options.now,
  );

  if (restartOn) bb.experimental_hooks.on("message.dispatch", (ctx) => hold.decide({ attempt: ctx.attempt, text: ctx.input.text }));

  if (restartOn) bb.rpc.register(restartContract, {
    state: () => hold.state(),
    begin: ({ mode }) => hold.begin(mode),
    cancel: () => hold.cancel(),
  });

  if (restartOn) bb.cli.register({
    name: "perezapusk",
    summary: "Перезагрузка bb и Мака без оборванных чатов",
    commands: [
      { name: "bb", summary: "Дождаться конца работы чатов, не дольше 10 минут, и перезапустить bb", usage: "bb perezapusk bb" },
      { name: "mak", summary: "Дождаться конца работы чатов и сообщить, что Мак можно перезагружать", usage: "bb perezapusk mak" },
      { name: "otmena", summary: "Отменить ожидание", usage: "bb perezapusk otmena" },
      { name: "status", summary: "Показать, что сейчас происходит", usage: "bb perezapusk status" },
    ],
    async run([command]) {
      const print = (state: unknown) => ({ exitCode: 0, stdout: `${JSON.stringify(state)}\n` });
      if (command === "bb") return print(await hold.begin("bb"));
      if (command === "mak") return print(await hold.begin("mac"));
      if (command === "otmena") return print(await hold.cancel());
      if (command === "status") return print(await hold.state());
      return { exitCode: 2, stderr: "Команды: bb, mak, otmena, status\n" };
    },
  });

  bb.background.service("startup-and-hold", {
    async start(signal) {
      resume.bindShutdown(signal);
      // Демону нужно время подключиться и отметить обрывы.
      await pause(resume.firstCheckMs, signal);
      if (signal.aborted) return;
      // Снимаем старую блокировку сразу после старта, не дожидаясь подъёма DNS.
      if (restartOn) await hold.endPreviousRun(resume.serverStartedAt).catch((error) => bb.log.warn(`Ожидание не снято: ${error}`));

      const checks = resume.runChecksAfterStart(signal);
      if (!restartOn) {
        await checks;
        await waitForAbort(signal);
        return;
      }
      const holdLoop = (async () => {
        while (!signal.aborted) {
          await hold.tick().catch((error) => bb.log.warn(`Проверка перезагрузки не прошла: ${error}`));
          await pause(tickMs, signal);
        }
      })();
      await Promise.all([checks, holdLoop]);
    },
  });
}
