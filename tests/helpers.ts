import type { Store } from "@deploybase/kv";
import { createMemoryClient } from "@deploybase/kv/memory";
import { createStorage, type Storage } from "unstorage";
import deploybaseKVDriver, { type DeployBaseKVOptions } from "../src/index.ts";

export interface TestClock {
  now: () => number;
  advance: (seconds: number) => void;
}

export interface TestStorage {
  storage: Storage;
  client: Store;
  clock: TestClock;
  driver: ReturnType<typeof deploybaseKVDriver>;
}

export function createClock(): TestClock {
  let now = 1_700_000_000_000;
  return {
    now: () => now,
    advance: (seconds) => {
      now += seconds * 1000;
    },
  };
}

export function createTestStorage(options: DeployBaseKVOptions = {}): TestStorage {
  const clock = createClock();
  const client = createMemoryClient({ now: clock.now });
  const driver = deploybaseKVDriver({ ...options, lib: { kv: client } });
  return { storage: createStorage({ driver }), client, clock, driver };
}
