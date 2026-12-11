import {
  createDriver,
  createError,
  type DeployBaseKVDriver,
  type DeployBaseKVOptions,
} from "./driver.ts";

export type {
  DeployBaseKVClientModule,
  DeployBaseKVDriver,
  DeployBaseKVDriverDependencies,
  DeployBaseKVDriverDependency,
  DeployBaseKVLib,
  DeployBaseKVOptions,
} from "./driver.ts";
export { DRIVER_DEPENDENCIES } from "./driver.ts";

export default function deploybaseKVDriver(options: DeployBaseKVOptions = {}): DeployBaseKVDriver {
  return createDriver(options, async () => {
    if (options.lib) {
      return typeof options.lib === "function" ? options.lib() : options.lib;
    }
    try {
      return await import("@deploybase/kv");
    } catch (cause) {
      throw createError(
        "Cannot import `@deploybase/kv`. Make sure it is installed, or provide it through the `lib` option.",
        { cause },
      );
    }
  });
}
