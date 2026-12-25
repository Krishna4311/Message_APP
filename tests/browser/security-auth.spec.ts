import { expect, test, type Browser } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  decodeBytes,
  encryptText,
  importRecoveryCode,
} from "../../src/lib/crypto/envelope";
import { contextFor, encodeRecording } from "../../src/lib/crypto/payload";
import {
  E2E_API,
  E2E_APP,
  E2E_DIRECTORY,
  ROOM_ID,
  browserCreateKey,
  browserEnrollPin,
  browserRecover,
  browserSend,
  browserSignIn,
  browserToken,
  browserUnlock,
  encryptedMessage,
  generateRecoveryCode,
  localClient,
  request,
  rpc,
  seedLocalStack,
  sessionId,
  signInApi,
  sql,
  unlockApi,
  verifiedStack,
  type Identity,
} from "./local-stack";

test.describe.configure({ mode: "serial" });
let users: Record<"A" | "B" | "C", Identity>;
let recovery: string;
let voicePath: string;
const secret = "SEC synthetic message தமிழ் 🌿";
const draft = "SEC synthetic encrypted draft";

test.beforeAll(async () => {
  users = await seedLocalStack();
});

async function chat(browser: Browser, user: Identity) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  const transport = { joins: 0, leaves: 0 };
  page.on("websocket", (ws) =>
    ws.on("framesent", (frame) => {
      if (String(frame.payload).includes("phx_join")) transport.joins++;
      if (String(frame.payload).includes("phx_leave")) transport.leaves++;
    }),
  );
  await browserSignIn(page, user);
  await browserUnlock(page, user);
  await browserRecover(page, recovery);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible();
  return { context, page, token: await browserToken(page), transport };
}

async function assertDenied(token?: string) {
  for (const table of [
    "messages",
    "room",
    "receipts",
    "room_key_checks",
    "audio_assets",
  ]) {
    const result = await request(
      `/rest/v1/${table}?select=*`,
      token,
      undefined,
      "GET",
    );
    expect(
      !result.ok || (await result.json()).length === 0,
      `denied table ${table}`,
    ).toBe(true);
  }
  for (const [name, args] of [
    ["page_messages", {}],
    ["sync_after", { p_after_seq: 0 }],
    ["get_receipts", {}],
    ["get_room_key_check", {}],
    ["reserve_audio", { p_id: randomUUID(), p_size: 32 }],
    [
      "send_message",
      {
        p_id: randomUUID(),
        p_ciphertext: "A".repeat(32),
        p_iv: "A".repeat(16),
        p_encryption_version: 1,
        p_key_version: 1,
      },
    ],
    ["ack_received", { p_seq: 1 }],
    ["voice_quota", {}],
  ] as const) {
    expect((await rpc(name, token, args)).ok, `denied RPC ${name}`).toBe(false);
  }
  expect(
    (
      await request(
        `/storage/v1/object/authenticated/voice/${voicePath}`,
        token,
        undefined,
        "GET",
      )
    ).ok,
  ).toBe(false);
  expect(
    (
      await request(`/storage/v1/object/sign/voice/${voicePath}`, token, {
        expiresIn: 60,
      })
    ).ok,
  ).toBe(false);
  expect(
    (
      await request(
        `/storage/v1/object/voice/${ROOM_ID}/${randomUUID()}`,
        token,
        "synthetic",
      )
    ).ok,
  ).toBe(false);
}

async function listen(token?: string) {
  const client = localClient();
  if (token) await client.realtime.setAuth(token);
  const seen: string[] = [];
  const channel = client.channel(`security-${randomUUID()}`).on(
    "postgres_changes",
    {
      event: "INSERT",
      schema: "public",
      table: "messages",
    },
    (event) => {
      if (Object.keys(event.new).length > 0)
        seen.push(String(event.new.id ?? "unexpected record"));
      if (Object.keys(event.old).length > 0) seen.push("unexpected old record");
    },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Realtime subscription timed out")),
      15_000,
    );
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED" || status === "CHANNEL_ERROR") {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  return {
    seen,
    close: async () => {
      await client.removeAllChannels();
    },
  };
}

async function marker(token: string, user: Identity) {
  const args = await encryptedMessage(user, recovery, {
    type: "text",
    text: "Synthetic realtime marker",
  });
  expect((await rpc("send_message", token, args)).status).toBe(200);
  return args.p_id;
}

async function unlockedApi(user: Identity) {
  const session = await signInApi(user);
  expect(
    (await unlockApi(session.token, { action: "unlock", pin: user.pin }))
      .status,
  ).toBe(200);
  return session;
}

test("SEC-01 anonymous denial, full browser PIN and recovery enrollment", async ({
  browser,
  page,
}) => {
  await page.goto(`${E2E_APP}/chat`);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveCount(0);
  await browserSignIn(page, users.A);
  await browserEnrollPin(page, users.A);
  recovery = await browserCreateKey(page);
  await browserSend(page, secret);
  const token = await browserToken(page);
  await expect
    .poll(() => sql("select count(*) from public.messages"))
    .toBe("1");
  const b = await browser.newContext();
  try {
    const other = await b.newPage();
    await browserSignIn(other, users.B);
    await browserEnrollPin(other, users.B);
    await browserRecover(other, recovery);
    await expect(other.locator(".chat-feed").getByText(secret)).toBeVisible();
    const id = randomUUID();
    const source = new Blob(["synthetic voice body"], { type: "audio/webm" });
    const recorded = await encodeRecording(
      await importRecoveryCode(recovery),
      id,
      users.A.id,
      { blob: source, durationMs: 1000, mimeType: "audio/webm" },
    );
    const reserve = await rpc("reserve_audio", token, {
      p_id: recorded.payload.assetId,
      p_size: recorded.blob.size,
    });
    expect(reserve.status).toBe(200);
    voicePath = (await reserve.json()).object_path;
    const upload = await fetch(
      `${E2E_API}/storage/v1/object/voice/${voicePath}`,
      {
        method: "POST",
        headers: {
          apikey: readLocalAnon(),
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/octet-stream",
        },
        body: recorded.blob,
      },
    );
    expect(upload.status).toBe(200);
    expect(
      (
        await rpc("send_audio", token, {
          p_id: id,
          p_audio_id: recorded.payload.assetId,
          p_iv: recorded.envelope.iv,
          p_ciphertext: recorded.envelope.ciphertext,
          p_encryption_version: 1,
          p_key_version: 1,
        })
      ).status,
    ).toBe(200);
    const audio = await request(
      `/storage/v1/object/authenticated/voice/${voicePath}`,
      token,
      undefined,
      "GET",
    );
    expect(audio.ok).toBe(true);
    expect(
      Buffer.from(await audio.arrayBuffer()).equals(
        Buffer.from(await recorded.blob.arrayBuffer()),
      ),
    ).toBe(true);
    expect(
      Buffer.from(await recorded.blob.arrayBuffer()).includes(
        Buffer.from("synthetic voice body"),
      ),
    ).toBe(false);
    await assertDenied();
    const anon = await listen();
    const allowed = await listen(token);
    try {
      const id = await marker(token, users.A);
      await expect
        .poll(() => allowed.seen.includes(id), { timeout: 15_000 })
        .toBe(true);
      expect(anon.seen).toEqual([]);
    } finally {
      await anon.close();
      await allowed.close();
    }
    const signup = await request("/auth/v1/signup", undefined, {
      email: "public@example.invalid",
      password: "synthetic-password-no-signup",
    });
    expect(signup.ok).toBe(false);
  } finally {
    await b.close();
  }
});

function readLocalAnon() {
  // The status is read only after the verified seed fixture.
  return verifiedStack().anon;
}

test("SEC-02 third, locked, expired and revoked sessions denied on REST/RPC/Storage and live subscriptions", async ({
  browser,
}) => {
  const a = await unlockedApi(users.A);
  const b = await unlockedApi(users.B);
  const other = await signInApi(users.C);
  const locked = await signInApi(users.A);
  const expired = await unlockedApi(users.A);
  const authExpired = await unlockedApi(users.A);
  const revoked = await unlockedApi(users.A);
  const listeners = await Promise.all(
    [
      a.token,
      other.token,
      locked.token,
      expired.token,
      revoked.token,
      authExpired.token,
    ].map(listen),
  );
  try {
    const before = await marker(a.token, users.A);
    await expect
      .poll(
        () =>
          listeners[0].seen.includes(before) &&
          listeners[3].seen.includes(before) &&
          listeners[4].seen.includes(before) &&
          listeners[5].seen.includes(before),
        { timeout: 15_000 },
      )
      .toBe(true);
    expect(listeners[1].seen).toEqual([]);
    expect(listeners[2].seen).toEqual([]);
    sql(
      `update private.unlock_grants set unlocked_at=now()-interval '2 hours',last_activity_at=now()-interval '1 hour',expires_at=now()-interval '31 minutes',absolute_expiry=now()+interval '1 hour' where session_id='${sessionId(expired.token)}'`,
    );
    expect(
      (
        await rpc("revoke_device", a.token, {
          p_session_id: sessionId(revoked.token),
        })
      ).status,
    ).toBe(200);
    sql(
      `update auth.sessions set not_after=now()-interval '1 minute' where id='${sessionId(authExpired.token)}'`,
    );
    for (const candidate of [other, locked, expired, revoked, authExpired])
      await assertDenied(candidate.token);
    expect(
      (await unlockApi(other.token, { action: "unlock", pin: users.C.pin }))
        .status,
    ).toBe(403);
    expect(
      (await unlockApi(revoked.token, { action: "unlock", pin: users.A.pin }))
        .status,
    ).toBe(403);
    const after = await marker(b.token, users.B);
    await expect
      .poll(() => listeners[0].seen.includes(after), { timeout: 15_000 })
      .toBe(true);
    for (const listener of listeners.slice(1))
      expect(listener.seen.includes(after)).toBe(false);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await browserSignIn(page, users.C);
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Sign in" }),
      ).toBeVisible();
      await expect(page.locator(".chat-feed")).toHaveCount(0);
    } finally {
      await context.close();
    }
  } finally {
    await Promise.all(listeners.map((listener) => listener.close()));
  }
});

test("SEC-03 forged sender/room, direct insert and invalid sequence rejected", async () => {
  const a = await unlockedApi(users.A);
  const args = await encryptedMessage(users.A, recovery, {
    type: "text",
    text: "Synthetic forgery",
  });
  for (const extra of [
    { p_sender_id: users.B.id },
    { p_room_id: randomUUID() },
    { p_seq: 99999 },
  ]) {
    expect((await rpc("send_message", a.token, { ...args, ...extra })).ok).toBe(
      false,
    );
  }
  expect(
    (
      await request("/rest/v1/messages", a.token, {
        id: args.p_id,
        sender_id: users.B.id,
        room_id: randomUUID(),
        seq: 99999,
      })
    ).ok,
  ).toBe(false);
  expect((await rpc("mark_read", a.token, { p_seq: 99999999 })).ok).toBe(false);
  const valid = await rpc("send_message", a.token, args);
  expect(valid.status).toBe(200);
  const row = await valid.json();
  expect(
    row.sender_id === users.A.id && row.room_id === ROOM_ID && row.seq < 99999,
  ).toBe(true);
});

test("SEC-05 lock, logout, push-open and remote revoke mask DOM and leave channels", async ({
  browser,
}) => {
  const a = await chat(browser, users.A);
  const b = await chat(browser, users.A);
  try {
    const { page } = a;
    await expect(page.locator(".chat-feed").getByText(secret)).toBeVisible();
    await expect.poll(() => a.transport.joins).toBeGreaterThan(0);
    await page.reload();
    await browserUnlock(page, users.A);
    await expect(page.locator(".chat-feed").getByText(secret)).toBeVisible();
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill(draft);
    await page.getByRole("button", { name: "Lock conversation" }).click();
    await expect(
      page.getByRole("heading", { name: "Unlock", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".chat-feed")).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain(secret);
    await expect.poll(() => a.transport.leaves).toBeGreaterThan(0);
    await expect
      .poll(async () => (await rpc("page_messages", a.token)).ok)
      .toBe(false);
    await browserUnlock(page, users.A);
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toHaveValue(draft);
    await page.evaluate(() =>
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent("message", { data: { type: "push-open" } }),
      ),
    );
    await expect(
      page.getByRole("heading", { name: "Unlock", exact: true }),
    ).toBeVisible();
    await browserUnlock(page, users.A);
    await expect(page.locator(".chat-feed").getByText(secret)).toBeVisible();
    const tab = await a.context.newPage();
    await tab.goto(E2E_APP);
    await expect(
      tab.getByRole("heading", { name: "Unlock", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".chat-feed")).toHaveCount(0);
    await browserUnlock(page, users.A);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const leavesBeforeLogout = a.transport.leaves;
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Sign in", exact: true }),
    ).toBeVisible();
    await expect(
      tab.getByRole("heading", { name: "Sign in", exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => (await rpc("page_messages", a.token)).ok)
      .toBe(false);
    await expect
      .poll(
        async () =>
          await page.evaluate(() =>
            Object.keys(localStorage).some((key) =>
              key.endsWith("-auth-token"),
            ),
          ),
      )
      .toBe(false);
    await expect
      .poll(() => a.transport.leaves)
      .toBeGreaterThan(leavesBeforeLogout);
    await expect(b.page.locator(".chat-feed").getByText(secret)).toBeVisible();
    const independent = await unlockedApi(users.A);
    expect(
      (
        await rpc("revoke_device", independent.token, {
          p_session_id: sessionId(b.token),
        })
      ).status,
    ).toBe(200);
    await expect(
      b.page.getByRole("heading", { name: "Unlock", exact: true }),
    ).toBeVisible({ timeout: 16_000 });
    await expect(b.page.locator(".chat-feed")).toHaveCount(0);
    await expect.poll(() => b.transport.leaves).toBeGreaterThan(0);
    await assertDenied(b.token);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("SEC-06 ciphertext-only database, encrypted draft/outbox and public shell cache", async ({
  browser,
}) => {
  const a = await chat(browser, users.A);
  try {
    const { page } = a;
    const emitted: string[] = [];
    page.on("console", (msg) => emitted.push(msg.text()));
    page.on("request", (req) => emitted.push(req.postData() ?? ""));
    const before = Number(sql("select count(*) from public.messages"));
    await browserSend(page, "SEC storage marker");
    await expect
      .poll(() => Number(sql("select count(*) from public.messages")))
      .toBe(before + 1);
    await a.context.setOffline(true);
    const queuedText = "SEC synthetic queued message";
    await browserSend(page, queuedText);
    await expect
      .poll(() =>
        sql(
          "select count(*) from public.messages where encode(ciphertext,'escape') like '%SEC storage marker%'",
        ),
      )
      .toBe("0");
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill(draft);
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open("message-grid-outbox");
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          const values = await new Promise<unknown[]>((resolve, reject) => {
            const req = db.transaction("drafts").objectStore("drafts").getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          db.close();
          return values.length;
        }),
      )
      .toBe(1);
    await page.getByRole("button", { name: "Lock conversation" }).click();
    const result = await page.evaluate(async () => {
      const cacheNames = await caches.keys();
      const entries: { url: string; body: string }[] = [];
      for (const name of cacheNames) {
        const cache = await caches.open(name);
        for (const entry of await cache.keys())
          entries.push({
            url: entry.url,
            body: await (await cache.match(entry))!.text(),
          });
      }
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open("message-grid-outbox");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const rows = await Promise.all(
        ["drafts", "messages"].map(
          (store) =>
            new Promise<unknown[]>((resolve, reject) => {
              const req = db.transaction(store).objectStore(store).getAll();
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            }),
        ),
      );
      db.close();
      return {
        cacheNames,
        entries,
        rows,
        storage: JSON.stringify({ ...localStorage, ...sessionStorage }),
      };
    });
    expect(result.cacheNames.length).toBeGreaterThan(0);
    expect(
      result.entries.every(
        (entry) =>
          new URL(entry.url).origin === E2E_APP &&
          !entry.url.includes("/rest/"),
      ),
    ).toBe(true);
    expect(result.rows[0]).toHaveLength(1);
    expect(result.rows[1]).toHaveLength(1);
    const saved = JSON.stringify(result);
    expect(
      [secret, draft, queuedText, recovery, "SEC storage marker"].every(
        (marker) =>
          !saved.includes(marker) && !emitted.join("").includes(marker),
      ),
    ).toBe(true);
    expect(
      sql(
        "select count(*) from public.messages where encode(ciphertext,'escape') like '%SEC synthetic message%'",
      ),
    ).toBe("0");
    expect(
      sql(
        "select count(*) from information_schema.columns where table_schema='public' and table_name='messages' and column_name in ('text','body','plaintext','content')",
      ),
    ).toBe("0");
    const { service } = verifiedStack();
    const edgeEnv = readFileSync(
      `${E2E_DIRECTORY}/supabase/functions/.env`,
      "utf8",
    );
    const privateValues = edgeEnv
      .split("\n")
      .filter((line) =>
        /^(MESSAGE_GRID_PIN_PEPPER|PUSH_DISPATCH_SECRET|VAPID_PRIVATE_KEY)=/.test(
          line,
        ),
      )
      .map((line) => line.slice(line.indexOf("=") + 1));
    expect(privateValues.length).toBe(3);
    expect(
      [service, ...privateValues].every((value) => !saved.includes(value)),
    ).toBe(true);
    const edgeLog = readFileSync(`${E2E_DIRECTORY}/functions.log`, "utf8");
    expect(
      [secret, draft, queuedText, recovery, "SEC storage marker"].every(
        (value) => !edgeLog.includes(value),
      ),
    ).toBe(true);
    // The actual built service worker ignores any push body and displays generic metadata.
    const handlers = new Map<
      string,
      (event: {
        waitUntil: (work: Promise<unknown>) => void;
        data: unknown;
      }) => void
    >();
    const notifications: unknown[] = [];
    runInNewContext(readFileSync(`${E2E_DIRECTORY}/dist/sw.js`, "utf8"), {
      self: {
        addEventListener: (
          name: string,
          handler: (event: {
            waitUntil: (work: Promise<unknown>) => void;
            data: unknown;
          }) => void,
        ) => handlers.set(name, handler),
        registration: {
          showNotification: async (title: string, options: object) =>
            notifications.push({ title, options }),
        },
      },
    });
    let pushWork: Promise<unknown> | undefined;
    handlers.get("push")!({
      data: { text: () => secret },
      waitUntil: (work) => {
        pushWork = work;
      },
    });
    await pushWork;
    expect(JSON.parse(JSON.stringify(notifications))).toEqual([
      {
        title: "MESSAGE_GRID",
        options: {
          body: "New message",
          icon: "/icon-192.png",
          badge: "/icon-192.png",
          tag: "message-grid",
          renotify: false,
        },
      },
    ]);
    await a.context.setOffline(false);
    await assertDenied();
  } finally {
    await a.context.close();
  }
});

test("SEC-07 literal XSS, active CSP, malformed envelopes and unauthorized origins", async ({
  browser,
}) => {
  const a = await chat(browser, users.A);
  try {
    const xss =
      '<img src=x onerror="window.SEC_XSS=1"> javascript:alert(1) <script>window.SEC_XSS=1</script>';
    const response = await a.page.reload();
    expect(response?.headers()["content-security-policy"]).toContain(
      "script-src 'self'",
    );
    await browserUnlock(a.page, users.A);
    await browserSend(a.page, xss);
    await expect(
      a.page.locator(".chat-feed").getByText(xss, { exact: true }),
    ).toBeVisible();
    expect(
      await a.page
        .locator(
          ".chat-feed img, .chat-feed script, .chat-feed a[href^='javascript:']",
        )
        .count(),
    ).toBe(0);
    const executed = await a.page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.SEC_XSS=1";
      document.body.append(script);
      return "SEC_XSS" in window;
    });
    expect(executed).toBe(false);
    expect(
      (
        await request(
          "/functions/v1/unlock",
          a.token,
          { action: "unlock", pin: users.A.pin },
          "POST",
          "https://denied.example.invalid",
        )
      ).status,
    ).toBe(403);
    const args = await encryptedMessage(users.A, recovery, {
      type: "text",
      text: "Malformed envelope",
    });
    expect(
      (await rpc("send_message", a.token, { ...args, p_iv: "invalid" })).ok,
    ).toBe(false);
    expect(
      (await rpc("send_message", a.token, { ...args, p_encryption_version: 2 }))
        .ok,
    ).toBe(false);
  } finally {
    await a.context.close();
  }
});

test("SEC-08 wrong recovery key and tampered IV, ciphertext, AAD fail safely", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await browserSignIn(page, users.B);
    await browserUnlock(page, users.B);
    await browserRecover(page, await generateRecoveryCode());
    await expect(page.getByRole("alert")).toContainText("does not match");
    await expect(page.locator(".chat-feed")).toHaveCount(0);
    await browserRecover(page, recovery);
    await expect(page.locator(".chat-feed").getByText(secret)).toBeVisible();
    const a = await unlockedApi(users.A);
    const args = await encryptedMessage(users.A, recovery, {
      type: "text",
      text: "tampered secret marker",
    });
    const iv = decodeBytes(args.p_iv);
    iv[0] ^= 1;
    const ciphertextArgs = await encryptedMessage(users.A, recovery, {
      type: "text",
      text: "tampered secret marker",
    });
    const ciphertext = decodeBytes(ciphertextArgs.p_ciphertext);
    ciphertext[0] ^= 1;
    for (const modified of [
      { ...args, p_iv: Buffer.from(iv).toString("base64url") },
      {
        ...ciphertextArgs,
        p_ciphertext: Buffer.from(ciphertext).toString("base64url"),
      },
      { ...args, p_id: randomUUID() },
    ])
      expect((await rpc("send_message", a.token, modified)).status).toBe(200);
    const mismatchedId = randomUUID();
    const wrongMetadata = await encryptText(
      await importRecoveryCode(recovery),
      contextFor(mismatchedId, users.A.id, "text"),
      JSON.stringify({
        type: "audio",
        assetId: randomUUID(),
        iv: "A".repeat(16),
        mime: "audio/webm",
        durationMs: 1000,
        bytes: 16,
      }),
    );
    expect(
      (
        await rpc("send_message", a.token, {
          p_id: mismatchedId,
          p_iv: wrongMetadata.iv,
          p_ciphertext: wrongMetadata.ciphertext,
          p_encryption_version: 1,
          p_key_version: 1,
        })
      ).status,
    ).toBe(200);
    await expect(page.locator(".chat-feed .unreadable")).toHaveCount(4, {
      timeout: 15_000,
    });
    await expect(
      page.locator(".chat-feed").getByText("tampered secret marker"),
    ).toHaveCount(0);
    await page.reload();
    await browserUnlock(page, users.B);
    await expect(page.locator(".chat-feed").getByText(secret)).toBeVisible();
  } finally {
    await context.close();
  }
});

test("SEC-04 concurrent wrong PIN throttled across sessions, reload and new tab", async ({
  browser,
}) => {
  const a = await unlockedApi(users.A);
  const independent = await unlockedApi(users.B);
  const first = await signInApi(users.A),
    second = await signInApi(users.A);
  const responses = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      unlockApi(i % 2 ? first.token : second.token, {
        action: "unlock",
        pin: "000001",
      }),
    ),
  );
  expect(responses.filter((res) => res.status === 403)).toHaveLength(4);
  expect(responses.filter((res) => res.status === 429)).toHaveLength(8);
  const fresh = await signInApi(users.A);
  expect(
    (await unlockApi(fresh.token, { action: "unlock", pin: users.A.pin }))
      .status,
  ).toBe(429);
  expect((await rpc("page_messages", a.token)).status).toBe(200);
  expect((await rpc("page_messages", independent.token)).status).toBe(200);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await browserSignIn(page, users.A);
    await browserUnlock(page, users.A);
    await expect(page.getByRole("alert")).toContainText("Too many attempts");
    await page.reload();
    await browserUnlock(page, users.A);
    await expect(page.getByRole("alert")).toContainText("Too many attempts");
    const tab = await context.newPage();
    await tab.goto(E2E_APP);
    await browserUnlock(tab, users.A);
    await expect(tab.getByRole("alert")).toContainText("Too many attempts");
  } finally {
    await context.close();
  }
  expect(
    sql(
      `select failed_count from private.pin_attempts where user_id='${users.A.id}' and scope='account'`,
    ),
  ).toBe("5");
});
