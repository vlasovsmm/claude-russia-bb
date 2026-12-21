// Клиентский договор кнопки перезагрузки без zod: проверяет совпадение ключей методов с сервером при компиляции.
import type {
  PluginRpcContract,
  PluginRpcMethodContract,
  StandardSchemaV1,
  StandardSchemaV1InferInput,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";
import type { HoldMode, HoldState, restartContract as serverRestartContract } from "./contract";
import { restartStateTags, STATE_TAG } from "./contract-shared";

export { STATE_TAG };
export type { HoldMode, HoldState };

type Passthrough<S extends StandardSchemaV1> = StandardSchemaV1<
  StandardSchemaV1InferInput<S>,
  StandardSchemaV1InferOutput<S>
>;
type ClientMethod<M extends PluginRpcMethodContract> = PluginRpcMethodContract<
  Passthrough<M["input"]>,
  Passthrough<M["output"]>
>;
type ClientContract<Server extends PluginRpcContract> = {
  readonly [K in keyof Server]: ClientMethod<Server[K]>;
};

const passthrough = {
  "~standard": {
    version: 1 as const,
    vendor: "bb-client",
    validate: (value: unknown) => ({ value }),
  },
};

function method<K extends keyof typeof serverRestartContract>(
  extra?: Pick<ClientMethod<(typeof serverRestartContract)[K]>, "tags" | "keyTags">,
): ClientMethod<(typeof serverRestartContract)[K]> {
  return {
    input: passthrough as Passthrough<(typeof serverRestartContract)[K]["input"]>,
    output: passthrough as Passthrough<(typeof serverRestartContract)[K]["output"]>,
    ...extra,
  };
}

export const restartContract = {
  state: method<"state">({ tags: restartStateTags }),
  begin: method<"begin">(),
  cancel: method<"cancel">(),
} satisfies ClientContract<typeof serverRestartContract>;
