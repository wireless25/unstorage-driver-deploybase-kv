<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

# unstorage-driver-deploybase-kv

An unstorage driver for deploybase KV. It gives `useStorage()` in Nitro and in Nuxt a store that lasts: on deploybase, Nitro storage is memory, per instance, and gone on scale-down. The package is made by a deploybase customer, not by deploybase.

## Conventions

- TypeScript, strict. No `any` in this package. Narrow what unstorage types as `any`, as `normalizeTtl` does with `ttl`.
- Explicit return types on exported functions. Interfaces for object shapes.
- A public option or an exported type carries a one-line JSDoc, because an editor shows it to a user. No other comments.
- Agent and owner communicate in English.
- The driver has no runtime dependency on `unstorage` and imports types only. That lets one package serve unstorage 1.x, which Nitro 2 and Nuxt 4 pin, and 2.0.
- A value is read as bytes and decoded by the package's own decoder. The client's text decoding drops a byte-order mark at the start of a value.
- The service allows 16 requests in progress per team. Every request per key goes through `withLimit`, 8 at a time: a batch as well as `clear`.
- `getItems` and `setItems` take the shape they have in unstorage's Redis drivers. The Cloudflare drivers have no batch methods at all.
- Tests run against `createMemoryClient()` from `@deploybase/kv/memory`. No network, no credentials. A test that needs the service's behaviour takes what the client offers: a clock through `now`, or a `fetch` of its own.
- A test has to fail without the code it checks. After a fix, undo the fix once and see its test turn red. The tests reach every line and branch of `src/`.
- Nothing falls back to the in-memory client by itself. The memory variant is its own entry point, chosen by name.
- A commit runs `vp check --fix` on the staged files, through the pre-commit hook.

## Quality gate

`pnpm check`, `pnpm test` and `pnpm build` pass. They also pass with `unstorage@2.0.0-beta.0` in place of 1.x: `pnpm exec vp add -D unstorage@2.0.0-beta.0`, then the three again. CI runs both, and that change is never committed.

## Releasing

- A push of a tag `v<version>`, with that version in `package.json`, runs `.github/workflows/release.yml`. It runs the gate, publishes with `vp pm publish --provenance` through npm's trusted publishing, and creates the GitHub release. There is no npm token, and none is needed.
- The release job runs on Node 24, where CI runs on 22. pnpm's publish hands the tarball to the npm that sits next to the running node, and trusted publishing needs npm 11.5.1 or later. Node 22 ships npm 10.9.9, which asks for a login instead: that failed the first release from a tag, on 2026-12-11. A step refuses an older npm by name.
- A tag that was pushed before a fix to the workflow is released by running the workflow by hand from `main`, with the tag as its input.
- On npm, the trusted publisher of this package has to allow publishing directly. npm gives a trusted publisher created after 2026-09-03 staging only, and a publish from CI then fails with `OIDC permission denied for this action`: that happened on 2026-12-11. A connection cannot be edited. On npmjs.com it has to be deleted and created again, with publishing allowed.
- npm's transparency log records the provenance, and it belongs to neither this repository nor npm's registry. When it fails, the publish step tries once more after a minute. That happened on 2026-12-11: the first run for `v0.1.2` got a 500 from the log, and the rerun published. The step knows the failure by npm's error code, `TLOG_CREATE_ENTRY_ERROR`, so a refused publish is not tried again. After the publish, the registry's overview of the package can stay cached for a few minutes: an install by name gets the old `latest` until then, while the version's own record is there at once.
- The actions in both workflows are pinned to a commit, with the version in a comment. Keep it so when updating one.
- The npm CLI does not run in this directory at all, not even `npm view`: the scaffold declares pnpm as the package manager, and npm enforces that. Use `vp pm`, or pnpm. On a tarball built here, the npm CLI works from another directory.

## The owner does these

- Releases: the tag, and on npm the one-time setup of the trusted publisher.
- The smoke test against real KV, which runs only from a deployed preview.
- Offering the package to deploybase, once it is nice. It is not offered to unjs/unstorage: that repository takes no automated pull requests.
