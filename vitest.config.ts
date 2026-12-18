import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "examples/*/test/**/*.test.ts"],
    clearMocks: true,
    restoreMocks: true,
  },
});
