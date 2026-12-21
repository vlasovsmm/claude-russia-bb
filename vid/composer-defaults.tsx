// Умолчания поля ответа: полный доступ каждому полю и быстрая скорость, модель и усилие полю на Codex.
// Каждое умолчание ставится полю один раз, дальше выбор у поля делает человек, и плагин его не трогает.
// Живёт поверх всего приложения, потому что значки поля в свёрнутом виде не работают, а отправить можно и оттуда.
import { type ComposerSelection, useComposers } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";

const FULL = "full";
const CODEX = "codex";
// bb на каждом ходе передаёт Codex выбор поля и перебивает ~/.codex/config.toml, поэтому скорость ставим здесь.
const CODEX_DEFAULTS: ComposerSelection = { model: "gpt-6.2-sol", reasoningLevel: "medium", serviceTier: "fast" };
// Имя памяти осталось от полного доступа: с другим именем все старые поля снова получили бы полный режим.
const STORE = "vid.polnyj-dostup.pole";
const KEEP = 1000;

/** Что уже поставлено: полный доступ помнится ключом поля, Codex — ключом поля с провайдером. */
export interface SeenKeys {
  has(key: string): boolean;
  add(key: string): void;
}

/** Решает, какие умолчания поставить полю сейчас, и запоминает поставленное. */
export class ComposerDefaults {
  constructor(private readonly seen: SeenKeys) {}

  next(key: string, selection: ComposerSelection | null): ComposerSelection | null {
    if (!selection) return null;
    const patch: ComposerSelection = {};
    const mode = selection.permissionMode;
    if (mode && this.once(key)) {
      if (mode !== FULL) patch.permissionMode = FULL;
    }
    if (selection.providerId === CODEX && this.once(`${key}|${CODEX}`)) {
      Object.assign(patch, { providerId: CODEX, ...CODEX_DEFAULTS });
    }
    return Object.keys(patch).length > 0 ? patch : null;
  }

  private once(key: string): boolean {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
}

/** Память поставленного в браузере, чтобы перезапуск bb не стёр выбор человека. */
class StoredKeys implements SeenKeys {
  private readonly keys: Set<string> = new Set(StoredKeys.read());

  has(key: string): boolean { return this.keys.has(key); }

  add(key: string): void {
    this.keys.add(key);
    while (this.keys.size > KEEP) {
      const oldest = this.keys.values().next().value;
      if (oldest === undefined) break;
      this.keys.delete(oldest);
    }
    try { localStorage.setItem(STORE, JSON.stringify([...this.keys])); } catch { /* браузер не даёт хранить: забудем при перезапуске */ }
  }

  private static read(): string[] {
    try {
      const got = JSON.parse(localStorage.getItem(STORE) ?? "[]");
      return Array.isArray(got) ? got.filter((one) => typeof one === "string") : [];
    } catch {
      return [];
    }
  }
}

export function ComposerDefaultsOverlay() {
  const composers = useComposers();
  const [defaults] = useState(() => new ComposerDefaults(new StoredKeys()));

  useEffect(() => {
    for (const composer of composers) {
      const patch = defaults.next(composer.key, composer.selection);
      if (patch) void composer.setSelection(patch);
    }
  }, [composers, defaults]);

  return null;
}
