// Prepare two synthetic preview identities in a freshly reset disposable local stack.
// Credentials are written to an owner-only ignored file, never printed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";

const stack = "/tmp/message-grid-local-stack";
const container = "supabase_db_message-grid-local";
const status = JSON.parse(readFileSync(`${stack}/status.json`, "utf8"));
const base = new URL(status.API_URL);
assert.ok(
  base.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(base.hostname) &&
    base.port === "54321",
);
const workdir = execFileSync(
  "docker",
  [
    "inspect",
    "--format",
    '{{index .Config.Labels "com.supabase.cli.workdir"}}',
    container,
  ],
  { encoding: "utf8" },
).trim();
assert.equal(workdir, stack);
function sql(query) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-X",
      "-qAt",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input: query, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}
const secrets = Object.fromEntries(
  readFileSync(`${stack}/supabase/functions/.env`, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i), line.slice(i + 1)];
    }),
);
const publicKey = status.PUBLISHABLE_KEY || status.ANON_KEY;
assert.ok(
  publicKey.startsWith("sb_publishable_") || publicKey.split(".").length === 3,
);
const existingEnv = existsSync(".env.local")
  ? readFileSync(".env.local", "utf8")
  : null;
const environment = `VITE_SUPABASE_URL=${base.origin}\nVITE_SUPABASE_PUBLISHABLE_KEY=${publicKey}\nVITE_VAPID_PUBLIC_KEY=${secrets.VAPID_PUBLIC_KEY}\n`;
assert.ok(
  existingEnv === null || existingEnv === environment,
  "Existing .env.local differs. Preserve it and configure a separate local preview environment.",
);
assert.equal(
  sql("select count(*) from private.members;"),
  "0",
  "Use a fresh disposable database. Existing memberships are preserved.",
);
assert.equal(
  sql("select count(*) from auth.users;"),
  "0",
  "Use a fresh disposable Auth database.",
);
mkdirSync(".private", { mode: 0o700, recursive: true });
assert.ok(
  !existsSync(".private/local-preview-accounts.txt"),
  "Existing preview credentials are preserved. Move that file if preparing a new blank preview.",
);
const accounts = [
  {
    slot: "A",
    name: "Avery",
    email: "preview-a@example.invalid",
    password: randomBytes(24).toString("base64url"),
  },
  {
    slot: "B",
    name: "Jordan",
    email: "preview-b@example.invalid",
    password: randomBytes(24).toString("base64url"),
  },
];
const serviceKey = status.SERVICE_ROLE_KEY;
try {
  writeFileSync(
    ".private/local-preview-accounts.txt",
    accounts
      .map(
        (account) =>
          `${account.name}\nEmail: ${account.email}\nPassword: ${account.password}`,
      )
      .join("\n\n") +
      "\n\nLocal disposable preview only. Enroll a PIN and save the recovery code the first time you sign in.\n",
    { mode: 0o600, flag: "wx" },
  );
  const members = [];
  for (const account of accounts) {
    const response = await fetch(new URL("/auth/v1/admin/users", base), {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: account.email,
        password: account.password,
        email_confirm: true,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(
      response.status,
      200,
      `Local account creation failed for slot ${account.slot} (HTTP ${response.status})`,
    );
    const record = await response.json();
    assert.match(record.id, /^[0-9a-f-]{36}$/i);
    members.push(`('${record.id}', '${account.slot}', '${account.name}')`);
  }
  sql(
    `insert into private.members (user_id, slot, display_name) values ${members.join(",")};`,
  );
  if (existingEnv === null)
    writeFileSync(".env.local", environment, { mode: 0o600, flag: "wx" });
  console.log(
    "Two synthetic preview accounts prepared. Open .private/local-preview-accounts.txt for local sign-in.",
  );
} catch {
  console.error(
    "Preview preparation stopped. Check the private local stack state before retrying.",
  );
  process.exitCode = 1;
}
