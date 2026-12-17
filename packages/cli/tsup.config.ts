import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/bin.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  dts: false,
  clean: true,
  noExternal: ["@chargeproof/core"],
  external: [
    "@clack/prompts",
    "@paddle/paddle-node-sdk",
    "better-sqlite3",
    "pg",
    "stripe",
    "zod",
  ],
});
