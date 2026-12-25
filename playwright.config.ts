import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const previewUrl = process.env.PLAYWRIGHT_BASE_URL;
const baseURL = previewUrl || "http://127.0.0.1:4173";
if (!["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname)) {
  throw new Error("Browser fixtures must run on a local preview.");
}

const hasE2eStack = existsSync("/tmp/message-grid-e2e-stack/status.json");

export default defineConfig({
  testDir: "./tests/browser",
  // The isolated two-member room is reused by full-app suites sequentially.
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL,
    launchOptions: process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : {},
  },
  webServer: [
    ...(previewUrl
      ? []
      : [
          {
            command:
              "npm exec -- vite --mode e2e --host 127.0.0.1 --port 4173 --strictPort",
            url: "http://127.0.0.1:4173/tests/browser/crypto.html",
            reuseExistingServer: false,
          },
        ]),
    ...(hasE2eStack
      ? [
          {
            command: "node scripts/dev/serve-e2e-app.mjs",
            url: "http://127.0.0.1:4180",
            reuseExistingServer: false,
            timeout: 120_000,
          },
        ]
      : []),
  ],
});
