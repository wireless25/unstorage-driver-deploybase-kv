import { createStorage } from "unstorage";
import { expect, it, vi } from "vite-plus/test";
import deploybaseKVDriver from "../src/index.ts";

vi.mock("@deploybase/kv", () => {
  throw new Error("not installed");
});

it("names the cause when the client module cannot be loaded", async () => {
  const storage = createStorage({ driver: deploybaseKVDriver() });
  await expect(storage.getItem("k")).rejects.toThrow(
    "[unstorage] [deploybase-kv] Cannot import `@deploybase/kv`",
  );
});
