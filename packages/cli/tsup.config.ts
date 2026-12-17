import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/bin.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  dts: false,
  clean: true,
  noExternal: ["@chargeproof/core"],
  external: ["@clack/prompts", "better-sqlite3", "dotenv", "pg", "stripe", "zod"],
});
