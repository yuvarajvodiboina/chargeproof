import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/bin.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  dts: false,
  clean: true,
  removeNodeProtocol: false,
  noExternal: ["@chargeproof/core"],
  external: [
    "node:sqlite",
    "@clack/prompts",
    "@paddle/paddle-node-sdk",
    "better-sqlite3",
    "pg",
    "stripe",
    "zod",
  ],
});
