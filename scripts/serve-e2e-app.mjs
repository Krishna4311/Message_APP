// Serve the real built app and its Cloudflare response headers using only local settings.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { build, preview } from "vite";

const directory = "/tmp/message-grid-e2e-stack";
const api = "http://127.0.0.1:55321";
const status = JSON.parse(readFileSync(`${directory}/status.json`, "utf8"));
assert.ok([api, "http://localhost:55321"].includes(status.API_URL));
assert.equal(
  execFileSync(
    "docker",
    [
      "inspect",
      "--format",
      '{{index .Config.Labels "com.supabase.cli.project"}}|{{index .Config.Labels "com.supabase.cli.workdir"}}',
      "supabase_db_message-grid-e2e",
    ],
    { encoding: "utf8" },
  ).trim(),
  `message-grid-e2e|${directory}`,
);
process.env.VITE_SUPABASE_URL = api;
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = status.ANON_KEY;
const localEdgeEnv = readFileSync(
  `${directory}/supabase/functions/.env`,
  "utf8",
);
const vapid = localEdgeEnv.match(/^VAPID_PUBLIC_KEY=(.+)$/m)?.[1];
assert.match(vapid ?? "", /^[a-zA-Z0-9_-]{87}$/);
process.env.VITE_VAPID_PUBLIC_KEY = vapid;
// The browser test uses a local build. Never read the repository's env files.
const outDir = `${directory}/dist`;
await build({ mode: "e2e", build: { outDir, emptyOutDir: true } });
const headers = Object.fromEntries(
  readFileSync(`${outDir}/_headers`, "utf8")
    .split("\n")
    .filter((line) => /^  (?!Cache-Control:)/.test(line))
    .map((line) => {
      const separator = line.indexOf(":");
      return [line.slice(2, separator), line.slice(separator + 1).trim()];
    }),
);
assert.ok(headers["Content-Security-Policy"]);
await preview({
  mode: "e2e",
  build: { outDir },
  preview: {
    host: "127.0.0.1",
    port: 4180,
    strictPort: true,
    headers,
  },
});
