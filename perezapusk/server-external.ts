// Кроссплатформенная точка входа внешнего бандла: только автопродолжение оборванных чатов без системных служб и кнопок перезагрузки.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { sleep, waitForAbort } from "./network-ready";
import { type ResumeRuntimeOptions, setupAutoResume } from "./resume-core";

export default async function perezapuskExternalPlugin(bb: BbPluginApi, options: ResumeRuntimeOptions = {}) {
  const pause = options.sleep ?? sleep;
  const resume = setupAutoResume(bb, options);

  bb.background.service("startup-resume", {
    async start(signal) {
      resume.bindShutdown(signal);
      // Демону нужно время подключиться и отметить обрывы после запуска.
      await pause(resume.firstCheckMs, signal);
      if (signal.aborted) return;
      await resume.runChecksAfterStart(signal);
      await waitForAbort(signal);
    },
  });
}
