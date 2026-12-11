import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  pack: {
    entry: ["src/index.ts", "src/memory.ts"],
    sourcemap: true,
    dts: {
      generator: "tsrs",
    },
    exports: true,
    attw: {
      level: "error",
    },
    publint: {
      level: "error",
    },
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {},
});
