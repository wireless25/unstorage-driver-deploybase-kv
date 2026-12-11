import { createStorage } from "unstorage";
import { describe, expect, it } from "vite-plus/test";
import deploybaseKVMemoryDriver, { type DeployBaseKVOptions } from "../src/memory.ts";

function createMemoryStorage(options: DeployBaseKVOptions = {}): ReturnType<typeof createStorage> {
  return createStorage({ driver: deploybaseKVMemoryDriver(options) });
}

describe("the memory entry point", () => {
  it("starts empty and keeps its data for the life of the driver", async () => {
    const storage = createMemoryStorage();
    expect(await storage.getKeys()).toEqual([]);
    await storage.setItem("k", "v");
    expect(await storage.getItem("k")).toBe("v");
    await storage.removeItem("k");
    expect(await storage.getItem("k")).toBeNull();
  });

  it("gives each driver its own data", async () => {
    const first = createMemoryStorage();
    const second = createMemoryStorage();
    await first.setItem("k", "v");
    expect(await second.getItem("k")).toBeNull();
  });

  it("puts the base in front of the key, and the data in the named store", async () => {
    const driver = deploybaseKVMemoryDriver({ base: "app", store: "sessions" });
    const storage = createStorage({ driver });
    await storage.setItem("k", "v");
    expect(await storage.getItem("k")).toBe("v");
    const instance = await driver.getInstance?.();
    if (instance === undefined) {
      throw new Error("the driver gave no store");
    }
    expect((await instance.list()).keys.map((listed) => listed.key)).toEqual(["app:k"]);
    expect((await instance.store("default").list()).keys).toEqual([]);
  });

  it("rejects the options the driver rejects", () => {
    expect(() => createMemoryStorage({ base: "a".repeat(257) })).toThrow(
      "[unstorage] [deploybase-kv]",
    );
    expect(() => createMemoryStorage({ store: "Sessions" })).toThrow("[unstorage] [deploybase-kv]");
  });

  it("needs neither a client module nor the environment", async () => {
    const storage = createMemoryStorage({
      lib: () => {
        throw new Error("must not be called");
      },
    });
    await storage.setItem("k", { a: 1 });
    expect(await storage.getItem("k")).toEqual({ a: 1 });
    expect(await storage.getKeys()).toEqual(["k"]);
  });
});
