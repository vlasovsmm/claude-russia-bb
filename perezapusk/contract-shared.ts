// Общие константы и функции тегов RPC плагина перезапуска без зависимости от zod.

export const STATE_TAG = "perezapusk-state";

export function restartStateTags(): readonly string[] {
  return [STATE_TAG];
}
