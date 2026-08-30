import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests live beside the package they exercise, so a package's own suite can
    // be run alone and a broken boundary shows up as a failing import.
    include: ["packages/*/tests/**/*.test.ts", "apps/*/tests/**/*.test.ts"],
  },
});
