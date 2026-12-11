# unstorage-driver-deploybase-kv

An [unstorage](https://unstorage.unjs.io) driver for [deploybase KV](https://docs.deploybase.eu/guides/key-value-store/), the key-value store of [deploybase](https://deploybase.eu) functions.

On deploybase, Nitro storage is in memory: each server instance has its own, and it is gone when the server scales down. This driver keeps it in deploybase KV instead, so that what `useStorage()` stores survives the instance and is shared by all of them.

The package is made by a deploybase customer. It is not made by deploybase.

- Works with unstorage 1.17 or later, which covers what Nitro 2 and Nuxt 4 use, and with unstorage 2.0.
- Node 22 or later, ESM only.
- Uses [`@deploybase/kv`](https://codeberg.org/deploybase/deploybase-adapters), which it installs with it. It needs no address or token: the platform gives both to a deployed function.

## Install

```sh
npm install unstorage-driver-deploybase-kv
```

`unstorage` is a peer dependency. Nitro and Nuxt bring it along.

TypeScript has to resolve modules with `bundler`, `node16` or `nodenext`. The old `node10` resolution finds neither the types nor the code, and CommonJS code has to load the package with a dynamic `import()`.

## Use it with Nitro

```ts
export default defineNitroConfig({
  storage: {
    data: { driver: "unstorage-driver-deploybase-kv" },
    cache: { driver: "unstorage-driver-deploybase-kv", store: "cache" },
  },
});
```

deploybase's Nitro preset mounts `data` and `cache` on memory. A mount that you configure yourself takes its place. `cache` is where `defineCachedFunction`, `defineCachedEventHandler` and the `swr` and `cache` route rules keep what they cache.

## Use it with Nuxt

```ts
export default defineNuxtConfig({
  nitro: {
    storage: {
      data: { driver: "unstorage-driver-deploybase-kv" },
    },
  },
});
```

## Use it with unstorage

```ts
import { createStorage } from "unstorage";
import deploybaseKVDriver from "unstorage-driver-deploybase-kv";

const storage = createStorage({
  driver: deploybaseKVDriver({ store: "sessions", base: "app" }),
});
```

## Options

| Option   | Default          | What it does                                                                             |
| -------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `store`  | `"default"`      | The named store every key goes to. A name is 1 to 64 characters of `a-z`, `0-9` and `-`. |
| `base`   | none             | A prefix put in front of every key. Keys are listed and cleared without it.              |
| `lib`    | `@deploybase/kv` | The client module in place of `@deploybase/kv`, itself or as a function that returns it. |
| `minTTL` | `60`             | The shortest `ttl` sent to deploybase KV, in seconds. The service takes 60 at the least. |

Nitro passes a mount's configuration to the driver, so `store`, `base` and `minTTL` can be written there. `lib` is a module or a function, which a configuration file cannot hold.

## What it does

- **Values.** unstorage hands the driver a string, and the driver stores it as UTF-8 bytes. A JSON document therefore reads back as an object through `kv.get()` too. A value that is plain text throws `KV_NOT_JSON` for code that calls `kv.get()` on it: that code uses `{ type: "text" }`.
- **Expiry.** A `ttl` is in seconds, as in unstorage. A positive one under `minTTL` is raised to it, because the service has no shorter one. A key written without a `ttl`, or with one that is not a positive number, never expires.
- **Keys.** A key is 1 to 256 bytes of UTF-8, without control characters and without unpaired surrogates. The driver rejects any other key before it sends a request. It does the same with a base for listing that would not be a valid key.
- **Listing.** `getKeys(base)` follows the service's cursor until the service says it is done, and returns keys under `base:`. The order is whatever the service returns. The service can list a key that has just expired for up to 5 minutes more, and reading that key gives `null`.
- **`clear(base)`.** It lists the keys under `base:` and deletes them, 8 at a time, so that live requests keep room. Plan for 200 requests per second per team, with at most 16 in progress.
- **`getMeta(key)`.** It gives the key's version as `etag`, and `expires` when the key has a `ttl`. The version changes only when the stored bytes change.
- **`await getInstance()`.** It gives the store, for what unstorage 1.x cannot express: a write only if the key is new (`onlyIfNew`) or still at a version (`onlyIfVersion`).
- **Batches.** `setItems` and `getItems` take the shape they have in unstorage's Redis drivers. The service has no request for several keys, so a batch is one request per key, sent 8 at a time as `clear` deletes. An item's own `ttl` applies, and otherwise the batch's.
- **Not implemented.** `watch`. A raw value goes through unstorage's own fallback, as a base64 string.

## On your machine, and in tests

deploybase KV exists only inside a deployed function. Anywhere else, `@deploybase/kv` throws `KV_NOT_AVAILABLE`. The entry point `unstorage-driver-deploybase-kv/memory` is the same driver on the in-memory client that `@deploybase/kv` ships for this case.

```ts
const onMyMachine = process.env.DEPLOYBASE_KV_IN_MEMORY === "1";

export default defineNitroConfig({
  storage: {
    data: {
      driver: onMyMachine
        ? "unstorage-driver-deploybase-kv/memory"
        : "unstorage-driver-deploybase-kv",
    },
  },
});
```

Choose it on purpose, with a variable that is set only where you mean it. Never fall back to memory because `DEPLOYBASE_KV_URL` is missing: in a deployed function that would lose every write without an error.

## Errors

An error from the service is the client's own `KVError`, with its `code`, `status` and `requestId`. An invalid key, store or option throws an `Error` whose message starts with `[unstorage] [deploybase-kv]`.

## Develop

The toolchain is [Vite+](https://viteplus.dev). Node 22.18 or later.

```sh
pnpm install
pnpm check   # format, lint, type-check
pnpm test    # Vitest, against the in-memory client: no network, no credentials
pnpm build   # tsdown, with declarations, and the package checks of attw and publint
```

The tests also have to pass with `unstorage@2.0.0-beta.0` in place of 1.x. CI runs both.

## Releasing

Push a tag that names the version in `package.json`, such as `v0.1.3`. [.github/workflows/release.yml](./.github/workflows/release.yml) then runs the gate, publishes to npm through a trusted publisher, with provenance and without any npm token, and creates the GitHub release. A version that is on npm already is not published again. When npm's transparency log fails, the run tries once more. A tag that was pushed before a fix to the workflow can be released by hand: run the workflow from `main` and give the tag as its input.

## License

[MIT](./LICENSE)
