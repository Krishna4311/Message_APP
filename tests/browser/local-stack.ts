import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { expect, type Page } from "@playwright/test";
import {
  importRecoveryCode,
  generateRecoveryCode,
  ROOM_ID,
} from "../../src/lib/crypto/envelope";
import { encodePayload, type Payload } from "../../src/lib/crypto/payload";

export const E2E_DIRECTORY = "/tmp/message-grid-e2e-stack";
export const E2E_API = "http://127.0.0.1:55321";
export const E2E_APP = "http://127.0.0.1:4180";
const container = "supabase_db_message-grid-e2e";

export function verifiedStack() {
  const status = JSON.parse(
    readFileSync(`${E2E_DIRECTORY}/status.json`, "utf8"),
  );
  assert.ok(
    [E2E_API, "http://localhost:55321"].includes(status.API_URL),
    "Unexpected E2E API URL",
  );
  const label = execFileSync(
    "docker",
    [
      "inspect",
      "--format",
      '{{index .Config.Labels "com.supabase.cli.project"}}|{{index .Config.Labels "com.supabase.cli.workdir"}}',
      container,
    ],
    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
  assert.equal(label, `message-grid-e2e|${E2E_DIRECTORY}`);
  return {
    anon: String(status.ANON_KEY),
    service: String(status.SERVICE_ROLE_KEY),
  };
}

export function sql(query: string) {
  verifiedStack();
  try {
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
  } catch {
    throw new Error("Disposable E2E SQL operation failed");
  }
}

export type Identity = {
  id: string;
  email: string;
  password: string;
  pin: string;
};
export function localClient() {
  const { anon } = verifiedStack();
  return createClient(E2E_API, anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export async function seedLocalStack() {
  const { service } = verifiedStack();
  // Reject any unexpected account before clearing only the isolated fixture DB.
  assert.equal(
    sql(
      "select count(*) from auth.users where email is null or email !~ '^e2e-[abc]-[0-9a-f]+@example[.]invalid$'",
    ),
    "0",
  );
  const admin = createClient(E2E_API, service, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const paths = JSON.parse(
    sql(
      "select coalesce(json_agg(name), '[]') from storage.objects where bucket_id = 'voice'",
    ),
  ) as string[];
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await admin.storage
      .from("voice")
      .remove(paths.slice(i, i + 100));
    assert.ok(!error, "Could not clear E2E voice objects");
  }
  sql(`truncate table public.room, auth.users cascade;
  insert into public.room(id) values ('${ROOM_ID}');
  update private.voice_budget set budget_bytes = 1000000000 where singleton;`);
  const identities = {} as Record<"A" | "B" | "C", Identity>;
  for (const slot of ["A", "B", "C"] as const) {
    const email = `e2e-${slot.toLowerCase()}-${randomBytes(6).toString("hex")}@example.invalid`;
    const password = randomBytes(24).toString("base64url");
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    assert.ok(
      !error && data.user,
      "Could not provision synthetic E2E identity",
    );
    identities[slot] = { id: data.user.id, email, password, pin: "637298" };
  }
  sql(
    `insert into private.members(user_id, slot, display_name) values ('${identities.A.id}','A','Synthetic A'), ('${identities.B.id}','B','Synthetic B');`,
  );
  return identities;
}

export async function signInApi(identity: Identity) {
  const client = localClient();
  const { data, error } = await client.auth.signInWithPassword(identity);
  assert.ok(!error && data.session, "Synthetic Auth sign-in failed");
  return { client, session: data.session, token: data.session.access_token };
}

export async function request(
  path: string,
  token?: string,
  body?: unknown,
  method = "POST",
  origin = E2E_APP,
) {
  const { anon } = verifiedStack();
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  const url = new URL(path, E2E_API);
  assert.equal(url.origin, E2E_API);
  return fetch(url, {
    method,
    headers: {
      apikey: anon,
      Authorization: `Bearer ${token ?? anon}`,
      "Content-Type": "application/json",
      Origin: origin,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
}
export const rpc = (name: string, token?: string, body = {}) =>
  request(`/rest/v1/rpc/${name}`, token, body);
export const unlockApi = (token: string, body: unknown) =>
  request("/functions/v1/unlock", token, body);
export async function enrollApi(identity: Identity, token: string) {
  const result = await unlockApi(token, {
    action: "enroll",
    pin: identity.pin,
    password: identity.password,
  });
  assert.equal(result.status, 200, "Synthetic PIN enrollment failed");
}

export async function browserSignIn(page: Page, identity: Identity) {
  await page.goto(E2E_APP);
  await page.getByLabel("Email address").fill(identity.email);
  await page.getByLabel("Password", { exact: true }).fill(identity.password);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
export async function browserEnrollPin(page: Page, identity: Identity) {
  await page.getByRole("heading", { name: "Create your PIN" }).waitFor();
  await page.getByLabel("Confirm account password").fill(identity.password);
  await page.getByLabel("New PIN").fill(identity.pin);
  await page.getByLabel("Confirm PIN").fill(identity.pin);
  await page.getByRole("button", { name: "Save PIN" }).click();
}
export async function browserUnlock(page: Page, identity: Identity) {
  await page.getByRole("heading", { name: "Unlock", exact: true }).waitFor();
  await page.getByLabel("PIN", { exact: true }).fill(identity.pin);
  await page.getByRole("button", { name: "Unlock conversation" }).click();
}
export async function browserCreateKey(page: Page) {
  await page.getByRole("button", { name: "Create recovery code" }).click();
  const code = await page
    .getByLabel("Recovery code", { exact: true })
    .inputValue();
  assert.ok(code.startsWith("MG1."), "Recovery code missing");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible();
  return code;
}
export async function browserRecover(page: Page, code: string) {
  await page.getByLabel("Recovery code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Connect browser" }).click();
}
export async function browserSend(page: Page, text: string) {
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    page.locator(".chat-feed").getByText(text, { exact: true }),
  ).toBeVisible();
}
export async function browserToken(page: Page) {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find(
      (key) => key.startsWith("sb-") && key.endsWith("-auth-token"),
    );
    if (!key) throw new Error("Synthetic browser session missing");
    return JSON.parse(localStorage.getItem(key)!).access_token as string;
  });
}
export function sessionId(token: string) {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString())
    .session_id as string;
}
export async function encryptedMessage(
  identity: Identity,
  recovery: string,
  payload: Payload,
  id = randomUUID(),
) {
  const envelope = await encodePayload(
    await importRecoveryCode(recovery),
    id,
    identity.id,
    payload,
  );
  return {
    p_id: id,
    p_ciphertext: envelope.ciphertext,
    p_iv: envelope.iv,
    p_encryption_version: envelope.version,
    p_key_version: envelope.keyVersion,
  };
}
export { generateRecoveryCode, ROOM_ID };
