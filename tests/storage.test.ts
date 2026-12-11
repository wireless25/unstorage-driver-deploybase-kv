import { describe, expect, it } from "vite-plus/test";
import { restoreSnapshot } from "unstorage";
import { createTestStorage } from "./helpers.ts";

describe("through unstorage", () => {
  it("starts empty", async () => {
    const { storage } = createTestStorage();
    expect(await storage.hasItem("s1:a")).toBe(false);
    expect(await storage.getItem("s2:a")).toBeNull();
    expect(await storage.getKeys()).toEqual([]);
  });

  it("restores a snapshot", async () => {
    const { storage } = createTestStorage();
    await restoreSnapshot(storage, { initial: "works", "nested:key": { a: 1 } });
    expect(await storage.getItem("initial")).toBe("works");
    expect(await storage.getItem("nested:key")).toEqual({ a: 1 });
    await storage.clear();
    expect(await storage.getKeys()).toEqual([]);
  });

  it("stores a string under a key, whatever comes after a question mark", async () => {
    const { storage } = createTestStorage();
    await storage.setItem("s1:a", "test_data");
    await storage.setItem("s3:a?q=1", "test_data");
    expect(await storage.hasItem("s1:a")).toBe(true);
    expect(await storage.getItem("s1:a")).toBe("test_data");
    expect(await storage.getItem("s3:a?q=2")).toBe("test_data");
    expect(await storage.getItem("s3:a")).toBe("test_data");
  });

  it("gives back objects and primitives as they were given", async () => {
    const { storage } = createTestStorage();
    await storage.setItem("/data/test.json", { json: "works" });
    await storage.setItem("/data/true.json", true);
    await storage.setItem("/data/count.json", 42);
    await storage.setItem("/data/empty.json", "");
    expect(await storage.getItem("/data/test.json")).toEqual({ json: "works" });
    expect(await storage.getItem("/data/true.json")).toBe(true);
    expect(await storage.getItem("/data/count.json")).toBe(42);
    expect(await storage.getItem("/data/empty.json")).toBe("");
  });

  it("stores what toJSON returns", async () => {
    const { storage } = createTestStorage();
    class SerializesToString {
      toJSON(): string {
        return "SERIALIZED";
      }
    }
    class SerializesToObject {
      toJSON(): { serializedObj: string } {
        return { serializedObj: "works" };
      }
    }
    await storage.setItem("/data/serialized1.json", new SerializesToString());
    await storage.setItem("/data/serialized2.json", new SerializesToObject());
    expect(await storage.getItem("/data/serialized1.json")).toBe("SERIALIZED");
    expect(await storage.getItem("/data/serialized2.json")).toEqual({ serializedObj: "works" });
  });

  it("lists the keys under a base, and to a depth", async () => {
    const { storage } = createTestStorage();
    await storage.setItem("depth0_0", "test_data");
    await storage.setItem("depth0:depth1:depth2_0", "test_data");
    await storage.setItem("depth0:depth1:depth2_1", "test_data");
    await storage.setItem("depth0:depth1_0", "test_data");
    await storage.setItem("depth0:depth1_1", "test_data");
    expect((await storage.getKeys()).sort()).toEqual(
      [
        "depth0:depth1:depth2_0",
        "depth0:depth1:depth2_1",
        "depth0:depth1_0",
        "depth0:depth1_1",
        "depth0_0",
      ].sort(),
    );
    expect((await storage.getKeys("depth0")).sort()).toEqual([
      "depth0:depth1:depth2_0",
      "depth0:depth1:depth2_1",
      "depth0:depth1_0",
      "depth0:depth1_1",
    ]);
    expect(await storage.getKeys(undefined, { maxDepth: 0 })).toEqual(["depth0_0"]);
    expect((await storage.getKeys(undefined, { maxDepth: 1 })).sort()).toEqual([
      "depth0:depth1_0",
      "depth0:depth1_1",
      "depth0_0",
    ]);
  });

  it("writes and reads many items at once", async () => {
    const { storage } = createTestStorage();
    await storage.setItems([
      { key: "t:1", value: "test_data_t1" },
      { key: "t:2", value: "test_data_t2" },
      { key: "t:3", value: "test_data_t3" },
    ]);
    expect(await storage.getItems(["t:1", "t:2", "t:3", "t:4"])).toEqual([
      { key: "t:1", value: "test_data_t1" },
      { key: "t:2", value: "test_data_t2" },
      { key: "t:3", value: "test_data_t3" },
      { key: "t:4", value: null },
    ]);
  });

  it("keeps a raw value byte for byte", async () => {
    const { storage } = createTestStorage();
    const value = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    await storage.setItemRaw("/data/raw.bin", value);
    const stored = await storage.getItemRaw("/data/raw.bin");
    expect(Buffer.from(stored as Uint8Array).equals(Buffer.from(value))).toBe(true);
    await storage.setItemRaw("/data/raw.txt", "plain text");
    expect(await storage.getItemRaw("/data/raw.txt")).toBe("plain text");
  });

  it("keeps meta apart from the value", async () => {
    const { storage } = createTestStorage();
    const mtime = new Date("2026-12-10T12:00:00.000Z");
    await storage.setItem("s1:a", "test_data");
    await storage.setMeta("s1:a", { mtime });
    expect(await storage.getMeta("s1:a")).toMatchObject({ mtime, etag: expect.any(String) });
    expect(await storage.getKeys()).toEqual(["s1:a"]);
    await storage.removeMeta("s1:a");
    expect((await storage.getMeta("s1:a")).mtime).toBeUndefined();
  });

  it("removes a key, also one that is not there", async () => {
    const { storage } = createTestStorage();
    await storage.setItem("s1:a", "test_data");
    await storage.removeItem("s1:a");
    expect(await storage.getItem("s1:a")).toBeNull();
    await expect(storage.removeItem("s1:a")).resolves.toBeUndefined();
  });

  it("clears everything", async () => {
    const { storage } = createTestStorage();
    await storage.setItem("s1:a", "test_data");
    await storage.setItem("s1:b", "test_data");
    await storage.setItem("s2:a", "test_data");
    await storage.clear();
    expect(await storage.getKeys()).toEqual([]);
  });
});
