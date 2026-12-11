import type { Driver, StorageMeta, TransactionOptions } from "unstorage";
import type { Store } from "@deploybase/kv";

const DRIVER_NAME = "deploybase-kv";
const DEFAULT_STORE = "default";
const SERVICE_MIN_TTL = 60;
const MAX_KEY_BYTES = 256;
const MAX_KEYS_PER_PAGE = 1000;
const MAX_REQUESTS_IN_FLIGHT = 8;
const STORE_NAME_PATTERN = /^[a-z0-9-]{1,64}$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The part of `@deploybase/kv` the driver uses. */
export interface DeployBaseKVClientModule {
  kv: Store;
}

/** `@deploybase/kv` itself, or a function that returns it. */
export type DeployBaseKVLib =
  | DeployBaseKVClientModule
  | (() => DeployBaseKVClientModule | Promise<DeployBaseKVClientModule>);

export interface DeployBaseKVOptions {
  /** The named store every key goes to. `"default"` by default. */
  store?: string;
  /** A prefix put in front of every key. */
  base?: string;
  /** The client module in place of `@deploybase/kv`. */
  lib?: DeployBaseKVLib;
  /** The shortest `ttl` sent to deploybase KV, in seconds. The service takes 60 at the least. `60` by default. */
  minTTL?: number;
}

export interface DeployBaseKVDriverDependency {
  name: string;
  version: string;
}

export type DeployBaseKVDriverDependencies = Record<string, DeployBaseKVDriverDependency>;

export const DRIVER_DEPENDENCIES: DeployBaseKVDriverDependencies = {
  lib: { name: "@deploybase/kv", version: "^0.2.0" },
};

export type DeployBaseKVDriver = Driver<DeployBaseKVOptions, Promise<Store>>;

interface EntryInfo {
  version: string;
  expiresAt: Date | null;
}

export function createError(message: string, options?: ErrorOptions): Error {
  const error = new Error(`[unstorage] [${DRIVER_NAME}] ${message}`, options);
  Error.captureStackTrace(error, createError);
  return error;
}

function invalidKeyReason(key: string): string | undefined {
  if (key.length === 0) {
    return "it is empty";
  }
  if (encoder.encode(key).byteLength > MAX_KEY_BYTES) {
    return `it is over ${MAX_KEY_BYTES} bytes of UTF-8`;
  }
  for (const character of key) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return "it contains a control character";
    }
    if (character.length === 1 && code >= 0xd800 && code <= 0xdfff) {
      return "it contains an unpaired surrogate";
    }
  }
  return undefined;
}

function assertValidKey(key: string): void {
  const reason = invalidKeyReason(key);
  if (reason) {
    throw createError(`Invalid key ${JSON.stringify(key)}: ${reason}.`);
  }
}

function normalizeTtl(ttl: unknown, minTTL: number): number | undefined {
  if (typeof ttl !== "number" || !Number.isFinite(ttl) || ttl <= 0) {
    return undefined;
  }
  return Math.max(Math.ceil(ttl), minTTL);
}

function trimColons(value: string | undefined): string {
  return (value ?? "").replace(/^:+|:+$/g, "");
}

async function withLimit<T>(
  items: T[],
  limit: number,
  task: (item: T, index: number) => Promise<unknown>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      await task(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
}

export function createDriver(
  options: DeployBaseKVOptions,
  loadModule: () => Promise<DeployBaseKVClientModule>,
): DeployBaseKVDriver {
  const storeName = options.store ?? DEFAULT_STORE;
  if (!STORE_NAME_PATTERN.test(storeName)) {
    throw createError(
      `Invalid store ${JSON.stringify(options.store)}. A store name is 1 to 64 characters of a-z, 0-9 and -.`,
    );
  }
  const base = trimColons(options.base);
  if (base) {
    assertValidKey(base);
  }
  const minTTL = options.minTTL ?? SERVICE_MIN_TTL;
  if (!Number.isInteger(minTTL) || minTTL < SERVICE_MIN_TTL) {
    throw createError(
      `Invalid minTTL ${JSON.stringify(options.minTTL)}: whole seconds, ${SERVICE_MIN_TTL} at the least.`,
    );
  }
  const prefix = base ? `${base}:` : "";

  let pending: Promise<Store> | undefined;
  const getStore = (): Promise<Store> => {
    pending ??= loadModule()
      .then((loaded) => (storeName === DEFAULT_STORE ? loaded.kv : loaded.kv.store(storeName)))
      .catch((cause: unknown) => {
        pending = undefined;
        throw cause;
      });
    return pending;
  };

  const keyOf = (key: string): string => {
    const fullKey = prefix + key;
    assertValidKey(fullKey);
    return fullKey;
  };

  const listPrefixOf = (base: string | undefined): string => {
    const trimmed = trimColons(base);
    if (!trimmed) {
      return prefix;
    }
    const listPrefix = `${prefix}${trimmed}:`;
    assertValidKey(listPrefix);
    return listPrefix;
  };

  const listKeys = async (listPrefix: string): Promise<string[]> => {
    const store = await getStore();
    const keys = new Set<string>();
    const seen = new Set<string>();
    let cursor: string | undefined = "";
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      const page = await store.list({
        prefix: listPrefix,
        limit: MAX_KEYS_PER_PAGE,
        cursor,
      });
      for (const listed of page.keys) {
        keys.add(listed.key);
      }
      cursor = page.done ? undefined : page.cursor;
    }
    return [...keys];
  };

  const probe = async (key: string): Promise<EntryInfo | null> => {
    const store = await getStore();
    const entry = await store.getWithMetadata(key, { type: "stream" });
    if (entry === null) {
      return null;
    }
    if (entry.value) {
      await entry.value.cancel().catch(() => undefined);
    }
    return entry;
  };

  const readItem = async (store: Store, key: string): Promise<string | null> => {
    const entry = await store.getWithMetadata(key, { type: "arrayBuffer" });
    return entry === null ? null : decoder.decode(entry.value);
  };

  const writeItem = async (
    store: Store,
    key: string,
    value: string,
    opts: TransactionOptions | undefined,
  ): Promise<void> => {
    await store.set(keyOf(key), encoder.encode(value), { ttl: normalizeTtl(opts?.ttl, minTTL) });
  };

  return {
    name: DRIVER_NAME,
    options,
    getInstance: getStore,
    async hasItem(key) {
      return (await probe(keyOf(key))) !== null;
    },
    async getItem(key) {
      const store = await getStore();
      return readItem(store, keyOf(key));
    },
    async getItems(items) {
      if (items.length === 0) {
        return [];
      }
      const store = await getStore();
      const values = Array.from<string | null>({ length: items.length });
      await withLimit(items, MAX_REQUESTS_IN_FLIGHT, async (item, index) => {
        values[index] = await readItem(store, keyOf(item.key));
      });
      return items.map((item, index) => ({ key: item.key, value: values[index] }));
    },
    async setItem(key, value, opts) {
      const store = await getStore();
      await writeItem(store, key, value, opts);
    },
    async setItems(items, commonOptions) {
      if (items.length === 0) {
        return;
      }
      const store = await getStore();
      await withLimit(items, MAX_REQUESTS_IN_FLIGHT, async (item) => {
        const ttl = item.options?.ttl ?? commonOptions?.ttl;
        await store.set(keyOf(item.key), encoder.encode(item.value), {
          ttl: normalizeTtl(ttl, minTTL),
        });
      });
    },
    async removeItem(key) {
      const store = await getStore();
      await store.delete(keyOf(key));
    },
    async getMeta(key) {
      const entry = await probe(keyOf(key));
      if (entry === null) {
        return null;
      }
      const meta: StorageMeta = { etag: entry.version };
      if (entry.expiresAt !== null) {
        meta.expires = entry.expiresAt;
      }
      return meta;
    },
    async getKeys(base) {
      const keys = await listKeys(listPrefixOf(base));
      return keys.map((key) => key.slice(prefix.length));
    },
    async clear(base) {
      const keys = await listKeys(listPrefixOf(base));
      const store = await getStore();
      await withLimit(keys, MAX_REQUESTS_IN_FLIGHT, (key) => store.delete(key));
    },
  };
}
