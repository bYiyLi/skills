import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    browserName: "chromium",
    ...(process.env.CODEX_EVAL_TEST_BROWSER === "chrome" ? { channel: "chrome" } : {}),
    headless: true,
  },
});
