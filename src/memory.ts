import { createMemoryClient } from "@deploybase/kv/memory";
import { createDriver, type DeployBaseKVDriver, type DeployBaseKVOptions } from "./driver.ts";

export type { DeployBaseKVDriver, DeployBaseKVOptions } from "./driver.ts";

export default function deploybaseKVMemoryDriver(
  options: DeployBaseKVOptions = {},
): DeployBaseKVDriver {
  const client = createMemoryClient();
  return createDriver(options, async () => ({ kv: client }));
}
