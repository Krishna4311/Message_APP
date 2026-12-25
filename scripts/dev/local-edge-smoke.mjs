// Run after a disposable local database reset. See docs/operations.md.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const directory = "/tmp/message-grid-local-stack";
const container = "supabase_db_message-grid-local";
const status = JSON.parse(readFileSync(`${directory}/status.json`, "utf8"));
const base = new URL(status.API_URL);
assert.ok(
  ["127.0.0.1", "localhost"].includes(base.hostname) &&
    base.port === "54321" &&
    base.protocol === "http:",
);
const label = execFileSync(
  "docker",
  [
    "inspect",
    "--format",
    '{{index .Config.Labels "com.supabase.cli.workdir"}}',
    container,
  ],
  { encoding: "utf8" },
).trim();
assert.equal(label, directory);
const secrets = Object.fromEntries(
  readFileSync(`${directory}/supabase/functions/.env`, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const separator = line.indexOf("=");
      return [line.slice(0, separator), line.slice(separator + 1)];
    }),
);
const origin = "http://localhost:5173";
const password = randomBytes(24).toString("base64url");
const pin = "637298";
const service = status.SERVICE_ROLE_KEY;
const anon = status.ANON_KEY;
let checks = 0;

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
    {
      input: query,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  ).trim();
}

async function request(
  path,
  { token = anon, key = anon, method = "POST", body, headers = {} } = {},
) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const data = await response.json();
  return { status: response.status, data };
}

function expect(label, response, status, code) {
  // Print only status and the name of a synthetic assertion.
  assert.equal(
    response.status,
    status,
    `${label} (HTTP ${response.status}, expected ${status}, code ${String(
      response.data.error_code ?? response.data.code ?? "none",
    )
      .replace(/[^a-z0-9_]/gi, "")
      .slice(0, 50)})`,
  );
  if (code !== undefined) assert.equal(response.data.code, code, label);
  checks++;
  console.log(`${label}: ${status}`);
  return response.data;
}

function unlock(token, body, requestOrigin = origin) {
  return request("/functions/v1/unlock", {
    token,
    body,
    headers: { Origin: requestOrigin },
  });
}

function rpc(name, token, body = {}) {
  return request(`/rest/v1/rpc/${name}`, { token, body });
}

async function createIdentity(slot) {
  const email = `local-${slot.toLowerCase()}-${randomBytes(4).toString("hex")}@example.invalid`;
  const created = expect(
    `Create synthetic ${slot}`,
    await request("/auth/v1/admin/users", {
      token: service,
      key: service,
      body: { email, password, email_confirm: true },
    }),
    200,
  );
  assert.match(
    created.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
  const session = expect(
    `Sign in synthetic ${slot}`,
    await request("/auth/v1/token?grant_type=password", {
      body: { email, password },
    }),
    200,
  );
  assert.equal(session.user.id, created.id);
  return { id: created.id, token: session.access_token };
}

try {
  assert.equal(
    sql("select count(*) from private.members;"),
    "0",
    "Reset the disposable DB before smoke",
  );
  const registration = await request("/auth/v1/signup", {
    body: { email: "public-signup@example.invalid", password },
  });
  assert.ok(
    [400, 403, 422].includes(registration.status),
    `Public signup denial returned ${registration.status}`,
  );
  assert.equal(registration.data.error_code, "signup_disabled");
  checks++;
  console.log("Public signup disabled: passed");
  const a = await createIdentity("A");
  const b = await createIdentity("B");
  const c = await createIdentity("C");
  sql(
    `insert into private.members (user_id, slot, display_name) values ('${a.id}', 'A', 'Synthetic A'), ('${b.id}', 'B', 'Synthetic B');`,
  );
  expect(
    "Anonymous unlock denied",
    await unlock(anon, { action: "unlock", pin }),
    401,
    "unauthorized",
  );
  expect(
    "Unapproved origin denied",
    await unlock(
      a.token,
      { action: "unlock", pin },
      "https://denied.example.invalid",
    ),
    403,
    "origin_denied",
  );
  expect(
    "Non-member unlock denied",
    await unlock(c.token, { action: "unlock", pin }),
    403,
    "forbidden",
  );
  expect(
    "PIN enrollment required",
    await unlock(a.token, { action: "unlock", pin }),
    409,
    "pin_not_enrolled",
  );
  expect(
    "Incorrect password denied",
    await unlock(a.token, {
      action: "enroll",
      pin,
      password: "synthetic-wrong-password",
    }),
    403,
    "password_incorrect",
  );
  for (const [label, user] of [
    ["A", a],
    ["B", b],
  ]) {
    expect(
      `Enroll ${label}`,
      await unlock(user.token, { action: "enroll", pin, password }),
      200,
      "unlocked",
    );
    const profile = expect(
      `Read unlocked profile ${label}`,
      await rpc("get_profile", user.token),
      200,
    );
    assert.equal(profile.unlocked, true);
    expect(`Lock ${label}`, await rpc("lock_session", user.token), 200);
    assert.equal(
      expect(
        `Read locked profile ${label}`,
        await rpc("get_profile", user.token),
        200,
      ).unlocked,
      false,
    );
    expect(
      `Wrong PIN ${label}`,
      await unlock(user.token, { action: "unlock", pin: "000001" }),
      403,
      "wrong_pin",
    );
    expect(
      `Unlock ${label}`,
      await unlock(user.token, { action: "unlock", pin }),
      200,
      "unlocked",
    );
  }
  const asset = randomUUID();
  const reservation = expect(
    "Reserve synthetic voice object",
    await rpc("reserve_audio", a.token, { p_id: asset, p_size: 32 }),
    200,
  );
  const upload = await fetch(
    new URL(`/storage/v1/object/voice/${reservation.object_path}`, base),
    {
      method: "POST",
      headers: {
        apikey: anon,
        Authorization: `Bearer ${a.token}`,
        "Content-Type": "application/octet-stream",
      },
      body: randomBytes(32),
      signal: AbortSignal.timeout(30_000),
    },
  );
  assert.ok(upload.ok, `Synthetic upload returned ${upload.status}`);
  await upload.body?.cancel();
  checks++;
  console.log("Upload synthetic voice object: passed");
  expect(
    "Cancel synthetic voice reservation",
    await rpc("cancel_audio", a.token, { p_id: asset }),
    200,
  );
  sql(
    `update public.audio_assets set cleanup_after = now() - interval '1 minute' where id = '${asset}';`,
  );
  const worker = (token) => request("/functions/v1/push-dispatch", { token });
  expect(
    "User cannot invoke private dispatcher",
    await worker(a.token),
    403,
    "forbidden",
  );
  expect(
    "Wrong scheduler secret denied",
    await worker("synthetic-invalid-secret"),
    403,
    "forbidden",
  );
  const result = expect(
    "Dispatch claims local cleanup work",
    await worker(secrets.PUSH_DISPATCH_SECRET),
    200,
  );
  assert.equal(result.cleaned, 1);
  assert.equal(result.incomplete, 0);
  assert.equal(
    sql(`select state from public.audio_assets where id = '${asset}';`),
    "cancelled",
  );
  assert.equal(
    sql(
      `select count(*) from storage.objects where bucket_id = 'voice' and name = '${reservation.object_path}';`,
    ),
    "0",
  );
  const second = expect(
    "Repeat dispatch is idempotent",
    await worker(secrets.PUSH_DISPATCH_SECRET),
    200,
  );
  assert.equal(second.cleaned, 0);
  assert.equal(second.incomplete, 0);
  console.log(`Local Edge smoke: ${checks} checks passed`);
} catch (error) {
  // Avoid dumping response objects, local tokens, SQL fixtures or secrets.
  console.error(
    "Local Edge smoke failed:",
    error instanceof assert.AssertionError
      ? error.message.split("\n")[0]
      : error.name,
  );
  process.exitCode = 1;
}
