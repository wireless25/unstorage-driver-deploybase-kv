import type { Store } from "@deploybase/kv";
import { createClient } from "@deploybase/kv";
import { createMemoryClient } from "@deploybase/kv/memory";
import { createStorage } from "unstorage";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import deploybaseKVDriver, {
  DRIVER_DEPENDENCIES,
  type DeployBaseKVLib,
  type DeployBaseKVOptions,
} from "../src/index.ts";
import { createTestStorage } from "./helpers.ts";

const encoder = new TextEncoder();

interface CountingClient {
  client: Store;
  requests: () => number;
}

interface CallCounters {
  calls: number;
  peak: number;
}

interface Meter {
  counters: CallCounters;
  enter: () => Promise<void>;
  leave: () => void;
}

interface TrackedClient {
  client: Store;
  counters: CallCounters;
}

const testEnvironment = () => ({
  DEPLOYBASE_KV_URL: "http://kv.test",
  DEPLOYBASE_KV_TOKEN: "test",
});

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function createCountingClient(): CountingClient {
  let count = 0;
  const client = createClient({
    env: testEnvironment,
    fetch: async () => {
      count += 1;
      return new Response(null, { status: 500 });
    },
  });
  return { client, requests: () => count };
}

function createMeter(): Meter {
  const counters: CallCounters = { calls: 0, peak: 0 };
  let inFlight = 0;
  return {
    counters,
    enter: async () => {
      counters.calls += 1;
      inFlight += 1;
      counters.peak = Math.max(counters.peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
    },
    leave: () => {
      inFlight -= 1;
    },
  };
}

async function metered<T>(meter: Meter, call: () => Promise<T>): Promise<T> {
  await meter.enter();
  try {
    return await call();
  } finally {
    meter.leave();
  }
}

function trackClient(method: "set" | "getWithMetadata" | "delete"): TrackedClient {
  const memory = createMemoryClient();
  const meter = createMeter();
  const tracked: Store = { ...memory };
  if (method === "set") {
    tracked.set = (key, value, options) => metered(meter, () => memory.set(key, value, options));
  } else if (method === "getWithMetadata") {
    tracked.getWithMetadata = (key, options) =>
      metered(meter, () => memory.getWithMetadata(key, options));
  } else {
    tracked.delete = (key, options) => metered(meter, () => memory.delete(key, options));
  }
  return { client: tracked, counters: meter.counters };
}

function batchOf(count: number, first: number = 0): { key: string; value: string }[] {
  return Array.from({ length: count }, (_value, index) => ({
    key: `k:${String(first + index).padStart(3, "0")}`,
    value: `v${index}`,
  }));
}

describe("values on the wire", () => {
  it("stores a string as UTF-8 bytes", async () => {
    const { storage, client } = createTestStorage();
    await storage.setItem("greeting", "Grüße aus Zürich");
    const bytes = await client.get("greeting", { type: "arrayBuffer" });
    expect(bytes && new Uint8Array(bytes)).toEqual(encoder.encode("Grüße aus Zürich"));
    expect(await client.get("greeting", { type: "text" })).toBe("Grüße aus Zürich");
  });

  it("keeps a byte-order mark at the start of a value", async () => {
    const { storage, client } = createTestStorage();
    await storage.setItem("bom", "\uFEFFhello");
    expect(await storage.getItem("bom")).toBe("\uFEFFhello");
    const bytes = await client.get("bom", { type: "arrayBuffer" });
    expect(bytes && new Uint8Array(bytes)).toEqual(
      new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("hello")]),
    );
  });

  it("leaves a JSON document readable as an object through the client", async () => {
    const { storage, client } = createTestStorage();
    await storage.setItem("doc", { json: "works" });
    expect(await client.get("doc")).toEqual({ json: "works" });
  });

  it("reads what another client wrote", async () => {
    const { storage, client } = createTestStorage();
    await client.set("text", encoder.encode("written elsewhere"));
    await client.set("json", { written: "elsewhere" });
    expect(await storage.getItem("text")).toBe("written elsewhere");
    expect(await storage.getItem("json")).toEqual({ written: "elsewhere" });
  });

  it("keeps an empty string", async () => {
    const { storage, client } = createTestStorage();
    await storage.setItem("empty", "");
    expect(await storage.getItem("empty")).toBe("");
    expect(await storage.hasItem("empty")).toBe(true);
    expect(await client.get("empty", { type: "arrayBuffer" })).toEqual(new ArrayBuffer(0));
  });

  it("gives the service's own error for a value over 1 MB", async () => {
    const { storage } = createTestStorage();
    await expect(storage.setItem("big", "x".repeat(1024 * 1024 + 1))).rejects.toMatchObject({
      code: "KV_VALUE_TOO_LARGE",
    });
  });
});

describe("expiry", () => {
  it("raises a ttl under 60 seconds to 60", async () => {
    const { storage, clock } = createTestStorage();
    await storage.setItem("k", "v", { ttl: 5 });
    clock.advance(59);
    expect(await storage.getItem("k")).toBe("v");
    clock.advance(2);
    expect(await storage.getItem("k")).toBeNull();
    expect(await storage.hasItem("k")).toBe(false);
  });

  it("keeps a ttl of 60 seconds or more", async () => {
    const { storage, clock } = createTestStorage();
    await storage.setItem("k", "v", { ttl: 300 });
    clock.advance(299);
    expect(await storage.getItem("k")).toBe("v");
    clock.advance(2);
    expect(await storage.getItem("k")).toBeNull();
  });

  it("rounds a fractional ttl up", async () => {
    const { storage, clock } = createTestStorage();
    await storage.setItem("k", "v", { ttl: 90.2 });
    clock.advance(90);
    expect(await storage.getItem("k")).toBe("v");
    clock.advance(2);
    expect(await storage.getItem("k")).toBeNull();
  });

  it("honours a higher minTTL", async () => {
    const { storage, clock } = createTestStorage({ minTTL: 120 });
    await storage.setItem("k", "v", { ttl: 60 });
    clock.advance(119);
    expect(await storage.getItem("k")).toBe("v");
    clock.advance(2);
    expect(await storage.getItem("k")).toBeNull();
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, "60", null, undefined])(
    "lets a key never expire when the ttl is %s",
    async (ttl) => {
      const { storage, clock } = createTestStorage();
      await storage.setItem("k", "v", { ttl });
      clock.advance(10 * 365 * 24 * 3600);
      expect(await storage.getItem("k")).toBe("v");
    },
  );
});

describe("keys", () => {
  it.each([
    ["over 256 bytes", "a".repeat(257)],
    ["over 256 bytes in UTF-8, under in characters", "€".repeat(100)],
    ["a control character", "a\u0000b"],
    ["the delete character", "a\u007fb"],
    ["a C1 control character", "a\u0085b"],
    ["an unpaired surrogate", "a\ud800b"],
  ])("rejects a key with %s before any request", async (reason, key) => {
    const { client, requests } = createCountingClient();
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    await expect(storage.setItem(key, "v"), reason).rejects.toThrow("[unstorage] [deploybase-kv]");
    await expect(storage.getItem(key), reason).rejects.toThrow("[unstorage] [deploybase-kv]");
    await expect(storage.removeItem(key), reason).rejects.toThrow("[unstorage] [deploybase-kv]");
    await expect(storage.hasItem(key), reason).rejects.toThrow("[unstorage] [deploybase-kv]");
    expect(requests(), reason).toBe(0);
  });

  it.each([
    ["256 bytes of ASCII", "a".repeat(256)],
    ["256 bytes of emoji", "😀".repeat(64)],
    ["spaces and characters a key is made of", "ein Key mit Leerzeichen & Sonderzeichen!"],
  ])("accepts a key of %s", async (_reason, key) => {
    const { storage } = createTestStorage();
    await storage.setItem(key, "v");
    expect(await storage.getItem(key)).toBe("v");
    expect(await storage.getKeys()).toEqual([key]);
  });

  it("rejects an empty key used directly on the driver", async () => {
    const { driver } = createTestStorage();
    await expect(driver.getItem("", {})).rejects.toThrow('Invalid key "": it is empty.');
  });

  it("rejects a base for listing that is not a valid key, before any request", async () => {
    const { client, requests } = createCountingClient();
    const driver = deploybaseKVDriver({ lib: { kv: client } });
    const storage = createStorage({ driver });
    const clear = driver.clear?.bind(driver);
    if (clear === undefined) {
      throw new Error("the driver does not implement clear");
    }
    await expect(storage.getKeys("a".repeat(300))).rejects.toThrow("[unstorage] [deploybase-kv]");
    await expect(storage.getKeys("a\u0000b")).rejects.toThrow("[unstorage] [deploybase-kv]");
    await expect(clear("a".repeat(300), {})).rejects.toThrow("[unstorage] [deploybase-kv]");
    expect(requests()).toBe(0);
  });

  it("rejects a base that is not a valid key", () => {
    expect(() => deploybaseKVDriver({ base: "a".repeat(257) })).toThrow(
      "[unstorage] [deploybase-kv]",
    );
    expect(() => deploybaseKVDriver({ base: "a\u0000b" })).toThrow("[unstorage] [deploybase-kv]");
    expect(() => deploybaseKVDriver({ base: "::" })).not.toThrow();
  });
});

describe("listing", () => {
  it("lists the keys under a base, without its siblings", async () => {
    const { storage, driver } = createTestStorage();
    await storage.setItem("foo", "1");
    await storage.setItem("foo:bar", "2");
    await storage.setItem("foobar", "3");
    await storage.setItem("foo:bar:baz", "4");
    expect((await storage.getKeys("foo")).sort()).toEqual(["foo:bar", "foo:bar:baz"]);
    expect((await driver.getKeys("foo", {})).sort()).toEqual(["foo:bar", "foo:bar:baz"]);
    expect((await driver.getKeys("foo:", {})).sort()).toEqual(["foo:bar", "foo:bar:baz"]);
    const all = ["foo", "foo:bar", "foo:bar:baz", "foobar"];
    expect((await driver.getKeys("", {})).sort()).toEqual(all);
    expect((await storage.getKeys()).sort()).toEqual(all);
  });

  it("clears the keys under a base and leaves its siblings", async () => {
    const { storage, driver } = createTestStorage();
    const clear = driver.clear?.bind(driver);
    if (clear === undefined) {
      throw new Error("the driver does not implement clear");
    }
    await storage.setItem("foo", "1");
    await storage.setItem("foo:bar", "2");
    await storage.setItem("foobar", "3");
    await clear("foo", {});
    expect((await storage.getKeys()).sort()).toEqual(["foo", "foobar"]);
    await storage.setItem("foo:bar", "2");
    await clear("foo:", {});
    expect((await storage.getKeys()).sort()).toEqual(["foo", "foobar"]);
    await clear("", {});
    expect(await storage.getKeys()).toEqual([]);
  });

  it("clears a mount, as the storage asks for it without a base", async () => {
    const client = createMemoryClient();
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    storage.mount("s1", deploybaseKVDriver({ base: "s1", lib: { kv: client } }));
    await storage.setItem("s1:a", "1");
    await storage.setItem("s1:b", "2");
    await storage.setItem("s2:a", "three");
    await storage.clear("s1");
    expect(await storage.getItem("s1:a")).toBeNull();
    expect(await storage.getItem("s2:a")).toBe("three");
  });

  it("follows the cursor past a thousand keys", async () => {
    const { storage } = createTestStorage();
    const keys = Array.from(
      { length: 1200 },
      (_value, index) => `k:${String(index).padStart(4, "0")}`,
    );
    await storage.setItems(keys.map((key) => ({ key, value: "v" })));
    const listed = await storage.getKeys();
    expect(listed).toHaveLength(1200);
    expect(new Set(listed)).toEqual(new Set(keys));
  });

  it("stops when the service repeats a cursor", async () => {
    const memory = createMemoryClient();
    let calls = 0;
    const looping: Store = {
      ...memory,
      list: async (options) => {
        calls += 1;
        const page = await memory.list(options);
        return { ...page, cursor: page.cursor ?? "again", done: false };
      },
    };
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: looping } }) });
    await storage.setItem("k", "v");
    expect(await storage.getKeys()).toEqual(["k"]);
    expect(calls).toBe(2);
  });

  it("stops when the service says it is done", async () => {
    const memory = createMemoryClient();
    let calls = 0;
    const chatty: Store = {
      ...memory,
      list: async () => {
        calls += 1;
        return {
          keys: [{ key: "k", version: "v", size: 1, modifiedAt: new Date(0) }],
          cursor: "more",
          done: true,
        };
      },
    };
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: chatty } }) });
    expect(await storage.getKeys()).toEqual(["k"]);
    expect(calls).toBe(1);
  });
});

describe("options", () => {
  it("puts the base in front of every key", async () => {
    const client = createMemoryClient();
    const scoped = createStorage({
      driver: deploybaseKVDriver({ base: "app", lib: { kv: client } }),
    });
    const plain = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    await scoped.setItem("users:1", "Ada");
    await plain.setItem("other", "x");
    expect(await scoped.getItem("users:1")).toBe("Ada");
    expect(await scoped.getKeys()).toEqual(["users:1"]);
    expect((await plain.getKeys()).sort()).toEqual(["app:users:1", "other"]);
    await scoped.clear();
    expect(await plain.getKeys()).toEqual(["other"]);
  });

  it("treats a base with outer colons like one without", async () => {
    const client = createMemoryClient();
    const padded = createStorage({
      driver: deploybaseKVDriver({ base: ":app:", lib: { kv: client } }),
    });
    await padded.setItem("k", "v");
    expect(await client.get("app:k", { type: "text" })).toBe("v");
  });

  it("keeps a named store apart from the default one", async () => {
    const client = createMemoryClient();
    const sessions = createStorage({
      driver: deploybaseKVDriver({ store: "sessions", lib: { kv: client } }),
    });
    const standard = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    await sessions.setItem("token", 1);
    expect(await standard.getItem("token")).toBeNull();
    expect(await sessions.getItem("token")).toBe(1);
    await standard.setItem("token", 2);
    expect(await sessions.getItem("token")).toBe(1);
  });

  it.each(["Sessions", "", "a".repeat(65), "my_store", "a:b"])(
    "rejects the store name %j at creation",
    (store) => {
      expect(() => deploybaseKVDriver({ store })).toThrow("[unstorage] [deploybase-kv]");
    },
  );

  it.each([59, 60.5, 0, -1, Number.NaN])("rejects minTTL %j at creation", (minTTL) => {
    expect(() => deploybaseKVDriver({ minTTL })).toThrow("[unstorage] [deploybase-kv]");
  });

  it.each([60, 120, 3600])("accepts minTTL %j", (minTTL) => {
    expect(() => deploybaseKVDriver({ minTTL })).not.toThrow();
  });

  it("takes the client module itself or as the result of a function", async () => {
    const module: DeployBaseKVLib = { kv: createMemoryClient() };
    const libs: DeployBaseKVLib[] = [module, () => module, async () => module];
    for (const [index, lib] of libs.entries()) {
      const storage = createStorage({ driver: deploybaseKVDriver({ lib }) });
      await storage.setItem("k", `v${index}`);
      expect(await storage.getItem("k")).toBe(`v${index}`);
    }
  });

  it("tries again when loading the client module fails", async () => {
    let attempts = 0;
    const lib = (): { kv: Store } => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("not yet");
      }
      return { kv: createMemoryClient() };
    };
    const storage = createStorage({ driver: deploybaseKVDriver({ lib }) });
    await expect(storage.getItem("k")).rejects.toThrow("not yet");
    await storage.setItem("k", "v");
    expect(await storage.getItem("k")).toBe("v");
    expect(attempts).toBe(2);
  });

  it("names itself and keeps its options", () => {
    const options: DeployBaseKVOptions = { store: "sessions", base: "app" };
    const driver = deploybaseKVDriver({ ...options, lib: { kv: createMemoryClient() } });
    expect(driver.name).toBe("deploybase-kv");
    expect(driver.options).toMatchObject(options);
    expect(DRIVER_DEPENDENCIES).toEqual({ lib: { name: "@deploybase/kv", version: "^0.2.0" } });
  });
});

describe("meta", () => {
  it("gives the version as the etag, and the expiry only with a ttl", async () => {
    const { storage, clock } = createTestStorage();
    await storage.setItem("short", "v", { ttl: 5 });
    await storage.setItem("forever", "v");
    const short = await storage.getMeta("short");
    const forever = await storage.getMeta("forever");
    expect(short.etag).toEqual(expect.any(String));
    expect(short.expires).toEqual(new Date(clock.now() + 60_000));
    expect(forever.etag).toEqual(expect.any(String));
    expect(forever.expires).toBeUndefined();
    expect(await storage.getMeta("missing")).toEqual({});
  });

  it("changes the etag with the value and not with a rewrite", async () => {
    const { storage } = createTestStorage();
    await storage.setItem("k", "first");
    const first = (await storage.getMeta("k")).etag;
    await storage.setItem("k", "second");
    const second = (await storage.getMeta("k")).etag;
    await storage.setItem("k", "second");
    expect(first).toEqual(expect.any(String));
    expect(second).not.toBe(first);
    expect((await storage.getMeta("k")).etag).toBe(second);
  });
});

describe("clear", () => {
  async function clearTrackedDeletes(keys: number): Promise<CallCounters> {
    const { client, counters } = trackClient("delete");
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    await storage.setItems(batchOf(keys));
    await storage.clear();
    expect(await storage.getKeys()).toEqual([]);
    return counters;
  }

  it("deletes at most 8 keys at once, each once", async () => {
    expect(await clearTrackedDeletes(30)).toEqual({ calls: 30, peak: 8 });
  });

  it("deletes each key once, also when there are fewer keys than workers", async () => {
    expect(await clearTrackedDeletes(3)).toEqual({ calls: 3, peak: 3 });
    expect(await clearTrackedDeletes(0)).toEqual({ calls: 0, peak: 0 });
  });
});

describe("batches", () => {
  it("writes a batch 8 requests at a time", async () => {
    const { client, counters } = trackClient("set");
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    await storage.setItems(batchOf(30));
    expect(counters).toEqual({ calls: 30, peak: 8 });
    expect(await storage.getItem("k:007")).toBe("v7");
    expect(await storage.getKeys()).toHaveLength(30);
  });

  it("reads a batch 8 requests at a time, in order, with null for what is missing", async () => {
    const { client, counters } = trackClient("getWithMetadata");
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    await storage.setItems(batchOf(30));
    counters.calls = 0;
    counters.peak = 0;
    const keys = [
      "k:029",
      "k:900",
      "k:000",
      "k:901",
      "k:015",
      "k:902",
      "k:003",
      "k:903",
      "k:008",
      "k:904",
    ];
    expect(await storage.getItems(keys)).toEqual([
      { key: "k:029", value: "v29" },
      { key: "k:900", value: null },
      { key: "k:000", value: "v0" },
      { key: "k:901", value: null },
      { key: "k:015", value: "v15" },
      { key: "k:902", value: null },
      { key: "k:003", value: "v3" },
      { key: "k:903", value: null },
      { key: "k:008", value: "v8" },
      { key: "k:904", value: null },
    ]);
    expect(counters).toEqual({ calls: 10, peak: 8 });
  });

  it("takes an item's own ttl, and otherwise the batch's", async () => {
    const { storage, clock } = createTestStorage();
    await storage.setItems(
      [
        { key: "own", value: "v", options: { ttl: 5 } },
        { key: "batch", value: "v" },
      ],
      { ttl: 300 },
    );
    clock.advance(100);
    expect(await storage.getItem("own")).toBeNull();
    expect(await storage.getItem("batch")).toBe("v");
    clock.advance(201);
    expect(await storage.getItem("batch")).toBeNull();
  });

  it("takes the batch's ttl for an item that names none of its own, as the Redis drivers do", async () => {
    const { storage, clock } = createTestStorage();
    await storage.setItems([{ key: "unset", value: "v", options: { ttl: undefined } }], {
      ttl: 300,
    });
    clock.advance(100);
    expect(await storage.getItem("unset")).toBe("v");
    expect((await storage.getMeta("unset")).expires).toEqual(new Date(clock.now() + 200_000));
  });

  it("sends nothing for an empty batch, and does not even load the client", async () => {
    const lib = vi.fn((): { kv: Store } => {
      throw new Error("must not be loaded");
    });
    const driver = deploybaseKVDriver({ lib });
    const setItems = driver.setItems?.bind(driver);
    const getItems = driver.getItems?.bind(driver);
    if (setItems === undefined || getItems === undefined) {
      throw new Error("the driver does not implement batches");
    }
    await setItems([], {});
    expect(await getItems([], {})).toEqual([]);
    expect(lib).not.toHaveBeenCalled();
  });
});

describe("errors from the service", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lets KV_NOT_AVAILABLE through when no client module is given", async () => {
    vi.stubEnv("DEPLOYBASE_KV_URL", "");
    vi.stubEnv("DEPLOYBASE_KV_TOKEN", "");
    const storage = createStorage({ driver: deploybaseKVDriver() });
    await expect(storage.getItem("k")).rejects.toMatchObject({ code: "KV_NOT_AVAILABLE" });
  });
});

describe("access to the client", () => {
  it("gives the store of the configured name", async () => {
    const client = createMemoryClient();
    const driver = deploybaseKVDriver({ store: "sessions", lib: { kv: client } });
    const instance = await driver.getInstance?.();
    if (instance === undefined) {
      throw new Error("the driver gave no store");
    }
    await instance.set("token", "abc");
    expect(await client.store("sessions").get("token")).toBe("abc");
  });

  it("checks that a key exists without keeping its value open", async () => {
    let cancelled = false;
    const client = createClient({
      env: testEnvironment,
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers: { "x-kv-version": "v1" } },
        ),
    });
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    expect(await storage.hasItem("k")).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("still answers hasItem and getMeta when cancelling the value fails", async () => {
    const client = createClient({
      env: testEnvironment,
      fetch: async (input) => {
        if (!requestUrl(input).endsWith("/keys/k")) {
          return new Response(JSON.stringify({ error: "Key not found.", code: "KV_NOT_FOUND" }), {
            status: 404,
          });
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              return Promise.reject(new Error("cancel failed"));
            },
          }),
          { status: 200, headers: { "x-kv-version": "v1" } },
        );
      },
    });
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    expect(await storage.hasItem("k")).toBe(true);
    expect(await storage.getMeta("k")).toEqual({ etag: "v1" });
  });

  it("answers hasItem when the service sends no value at all", async () => {
    const client = createClient({
      env: testEnvironment,
      fetch: async () => new Response(null, { status: 200, headers: { "x-kv-version": "v1" } }),
    });
    const storage = createStorage({ driver: deploybaseKVDriver({ lib: { kv: client } }) });
    expect(await storage.hasItem("k")).toBe(true);
  });
});
