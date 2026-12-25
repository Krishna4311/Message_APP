import { expect, test, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { importRecoveryCode } from "../../src/lib/crypto/envelope";
import { decodePayload, decodeRecording } from "../../src/lib/crypto/payload";
import { type MessageRow } from "../../src/lib/supabase/contracts";
import {
  E2E_API,
  ROOM_ID,
  browserCreateKey,
  browserRecover,
  browserSend,
  browserSignIn,
  browserToken,
  browserUnlock,
  encryptedMessage,
  enrollApi,
  rpc,
  seedLocalStack,
  signInApi,
  sql,
  type Identity,
  verifiedStack,
} from "./local-stack";
import { createClient } from "@supabase/supabase-js";

test.describe.configure({ mode: "default" });
let users: Record<"A" | "B" | "C", Identity>;
let recovery: string;

test.beforeAll(async () => {
  users = await seedLocalStack();
  for (const user of [users.A, users.B]) {
    const { token } = await signInApi(user);
    await enrollApi(user, token);
  }
});

async function chat(
  browser: Browser,
  user: Identity,
  options: Parameters<Browser["newContext"]>[0] = {},
  prepare?: (page: Page) => Promise<void>,
) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ...options,
  });
  const page = await context.newPage();
  await prepare?.(page);
  await browserSignIn(page, user);
  await browserUnlock(page, user);
  if (!recovery) recovery = await browserCreateKey(page);
  else await browserRecover(page, recovery);
  await expect(page.locator(".connection-label")).toHaveText("Connected");
  return { context, page, token: await browserToken(page) };
}
const rows = (page: Page) => page.locator(".chat-feed .message-row");
const row = (page: Page, text: string) =>
  rows(page).filter({ has: page.getByText(text, { exact: true }) });
const ids = (page: Page) =>
  rows(page).evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-message-id")),
  );
const canonical = () =>
  JSON.parse(
    sql("select coalesce(json_agg(id order by seq),'[]') from public.messages"),
  ) as string[];
async function queueRows(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("message-grid-outbox");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const values = await new Promise<{ id: string; failed?: boolean }[]>(
      (resolve, reject) => {
        const req = db.transaction("messages").objectStore("messages").getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      },
    );
    db.close();
    return values;
  });
}
async function sendApi(token: string, user: Identity, text: string) {
  const args = await encryptedMessage(user, recovery, { type: "text", text });
  const result = await rpc("send_message", token, args);
  expect(result.ok).toBe(true);
  return (await result.json()) as MessageRow;
}

test("SYNC-01/05 four independent devices, parallel sends, canonical ordering and receipts", async ({
  browser,
}) => {
  const clients = [await chat(browser, users.A)];
  try {
    clients.push(
      ...(await Promise.all([
        chat(browser, users.A, {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
        }),
        chat(browser, users.B, { timezoneId: "Asia/Kolkata" }),
        chat(browser, users.B, {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          timezoneId: "America/Los_Angeles",
        }),
      ])),
    );
    expect(new Set(clients.map((c) => c.token)).size).toBe(4);
    const markers = clients.map((_, i) => `Device ${i} concurrent தமிழ் 🌿`);
    await clients[1].page.clock.setSystemTime(new Date(Date.now() + 180_000));
    await Promise.all(clients.map((c, i) => browserSend(c.page, markers[i])));
    await expect.poll(() => canonical().length).toBe(4);
    const expected = canonical();
    for (const [i, c] of clients.entries()) {
      await expect.poll(() => ids(c.page)).toEqual(expected);
      for (const [j, marker] of markers.entries()) {
        await expect(row(c.page, marker)).toHaveCount(1);
        await expect(row(c.page, marker)).toHaveClass(
          i < 2 === j < 2 ? /\bmine\b/ : /\btheirs\b/,
        );
      }
      expect(
        await c.page
          .locator(".message-row time")
          .evaluateAll((nodes) =>
            nodes.every(
              (n) =>
                new Date(n.getAttribute("datetime")!).getUTCFullYear() ===
                new Date().getUTCFullYear(),
            ),
          ),
      ).toBe(true);
    }
    const b = clients[2];
    await b.page.bringToFront();
    await b.page.locator(".chat-feed").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    // The focused browser has actually displayed all four rows.
    await expect
      .poll(() =>
        sql(
          `select received_seq||':'||read_seq from public.receipts where user_id='${users.B.id}'`,
        ),
      )
      .toBe("4:4");
    // Receipt updates arriving out of order must never regress either cursor.
    await Promise.all([
      rpc("ack_received", b.token, { p_seq: 1 }),
      rpc("mark_read", b.token, { p_seq: 2 }),
    ]);
    expect(
      sql(
        `select received_seq||':'||read_seq from public.receipts where user_id='${users.B.id}'`,
      ),
    ).toBe("4:4");
    for (const marker of markers.slice(0, 2))
      await expect(
        row(clients[0].page, marker).locator(".status-read"),
      ).toBeVisible();
  } finally {
    await Promise.all(clients.map((c) => c.context.close()));
  }
});

test("SYNC-02 commit then lost response, repeated wake, restart and one push job per recipient", async ({
  browser,
}) => {
  const a = await chat(browser, users.A);
  let duplicated = 0;
  const b = await chat(browser, users.B, {}, async (page) => {
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((frame) => {
        socket.send(frame);
        if (
          String(frame).includes('"postgres_changes"') &&
          String(frame).includes('"messages"')
        ) {
          socket.send(frame);
          duplicated++;
        }
      });
    });
  });
  const another = await chat(browser, users.B);
  try {
    for (const c of [b, another]) {
      expect(
        (
          await rpc("register_push", c.token, {
            p_endpoint: `https://fcm.googleapis.com/fcm/send/synthetic-${randomUUID()}`,
            p_p256dh: "A".repeat(87),
            p_auth: "A".repeat(22),
          })
        ).ok,
      ).toBe(true);
    }
    const marker = "Committed then response lost";
    let sent: Record<string, string> | undefined;
    let committed: MessageRow | undefined;
    const target = "**/rest/v1/rpc/send_message";
    await a.page.route(target, async (route) => {
      sent = route.request().postDataJSON();
      const response = await route.fetch();
      committed = await response.json();
      await route.abort("timedout");
    });
    // Prevent the reconciliation read from recovering the row before the restart.
    await a.page.route("**/rest/v1/rpc/sync_after", (route) =>
      route.abort("failed"),
    );
    await browserSend(a.page, marker);
    await expect.poll(() => Boolean(committed?.id)).toBe(true);
    await expect.poll(() => queueRows(a.page)).toHaveLength(1);
    const message = committed!;
    expect((await queueRows(a.page))[0].id).toBe(message.id);
    await a.page.reload();
    await a.page.unroute(target);
    await a.page.unroute("**/rest/v1/rpc/sync_after");
    await browserUnlock(a.page, users.A);
    await expect(row(a.page, marker)).toHaveCount(1);
    await expect.poll(() => queueRows(a.page)).toHaveLength(0);
    for (let i = 0; i < 3; i++) {
      const response = await rpc("send_message", a.token, sent!);
      expect(response.ok).toBe(true);
      expect(await response.json()).toEqual(message);
    }
    for (const c of [a, b, another])
      await expect(row(c.page, marker)).toHaveCount(1);
    await expect.poll(() => duplicated).toBeGreaterThan(0);
    expect(
      sql(`select count(*) from public.messages where id='${message.id}'`),
    ).toBe("1");
    expect(
      sql(
        `select count(*) from private.push_outbox where message_id='${message.id}'`,
      ),
    ).toBe("2");
    for (const c of [b, another]) await rpc("unsubscribe_push", c.token);
  } finally {
    await Promise.all([a, b, another].map((c) => c.context.close()));
  }
});

test("SYNC-03 reconnect catches more than 100 missed rows across multiple delta pages", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const a = await chat(browser, users.A);
  const b = await chat(browser, users.B);
  try {
    await a.context.setOffline(true);
    await expect(a.page.locator(".connection-label")).toHaveText("Offline");
    const prior = await ids(a.page);
    for (let i = 0; i < 105; i += 15)
      await Promise.all(
        Array.from({ length: 15 }, (_, j) =>
          sendApi(b.token, users.B, `Offline catch-up ${i + j}`),
        ),
      );
    expect(await ids(a.page)).toEqual(prior);
    await a.context.setOffline(false);
    await expect
      .poll(() => ids(a.page), { timeout: 25_000 })
      .toEqual(canonical());
    for (let i = 0; i < 105; i++)
      await expect(row(a.page, `Offline catch-up ${i}`)).toHaveCount(1);
    await expect(a.page.locator(".connection-label")).toHaveText("Connected");
  } finally {
    await Promise.all([a, b].map((c) => c.context.close()));
  }
});

test("SYNC-06 encrypted offline outbox, reload and lock, permanent failure and explicit retry", async ({
  browser,
}) => {
  const a = await chat(browser, users.A);
  try {
    await a.context.setOffline(true);
    const marker = "Durable encrypted offline payload";
    await browserSend(a.page, marker);
    await expect(row(a.page, marker).locator(".status-queued")).toBeVisible();
    const queued = await queueRows(a.page);
    expect(queued).toHaveLength(1);
    expect(JSON.stringify(queued).includes(marker)).toBe(false);
    await a.page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill("Durable encrypted draft");
    await a.page.getByRole("button", { name: "Lock conversation" }).click();
    await expect(a.page.locator(".chat-feed")).toHaveCount(0);
    await a.page.reload();
    await expect(a.page.getByRole("alert")).toContainText("connect to unlock");
    await expect(a.page.locator(".chat-feed")).toHaveCount(0);
    expect(await queueRows(a.page)).toEqual(queued);
    await a.context.setOffline(false);
    let permanentFailure = false;
    let attempts = 0;
    await a.page.route("**/rest/v1/rpc/send_message", (route) => {
      if (!permanentFailure) return route.abort("timedout");
      attempts++;
      return route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ code: "22023", message: "synthetic invalid" }),
      });
    });
    await browserUnlock(a.page, users.A);
    await expect(row(a.page, marker).locator(".status-queued")).toBeVisible();
    await expect(
      a.page.getByRole("textbox", { name: "Message", exact: true }),
    ).toHaveValue("Durable encrypted draft");
    expect(canonical().includes(queued[0].id)).toBe(false);
    permanentFailure = true;
    await expect(row(a.page, marker).locator(".status-failed")).toBeVisible({
      timeout: 15000,
    });
    expect(attempts).toBe(1);
    await a.page.unroute("**/rest/v1/rpc/send_message");
    await row(a.page, marker).getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => queueRows(a.page)).toHaveLength(0);
    expect(canonical().filter((id) => id === queued[0].id)).toHaveLength(1);
  } finally {
    await a.context.close();
  }
});

test("AUD-01 denied microphone and unsupported recording retain text composer", async ({
  browser,
}) => {
  const a = await chat(browser, users.A);
  try {
    await a.page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException(
          "Synthetic permission denial",
          "NotAllowedError",
        );
      };
    });
    await a.page.getByRole("button", { name: "Record voice message" }).click();
    await expect(a.page.getByRole("alert")).toContainText(
      "Microphone access is unavailable",
    );
    await browserSend(a.page, "Text after microphone denial");
    await a.page.evaluate(() => {
      Object.defineProperty(window, "MediaRecorder", {
        value: undefined,
        configurable: true,
      });
    });
    await a.page.getByRole("button", { name: "Record voice message" }).click();
    await expect(a.page.getByRole("alert")).toContainText(
      "Voice recording is unavailable",
    );
    await browserSend(a.page, "Text after unsupported microphone");
  } finally {
    await a.context.close();
  }
});

test("AUD-02/03 actual recording, cancellation, encrypted Storage, playback, interrupted upload and finalize, quota", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const a = await chat(browser, users.A, { permissions: ["microphone"] });
  const b = await chat(browser, users.B);
  try {
    // Synthetic audio runs through the browser's actual MediaStream and MediaRecorder APIs.
    // A deterministic AudioContext source avoids accessing a physical microphone.
    await a.page.evaluate(() => {
      const tracks: MediaStreamTrack[] = [];
      Object.assign(window, { syntheticTracks: tracks });
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext();
        const oscillator = audio.createOscillator();
        const destination = audio.createMediaStreamDestination();
        oscillator.connect(destination);
        oscillator.start();
        await audio.resume();
        const track = destination.stream.getAudioTracks()[0];
        tracks.push(track);
        const stop = track.stop.bind(track);
        track.stop = () => {
          stop();
          oscillator.stop();
          void audio.close();
        };
        return destination.stream;
      };
    });
    const allStopped = () =>
      a.page.evaluate(() =>
        (
          window as unknown as { syntheticTracks: MediaStreamTrack[] }
        ).syntheticTracks.every((t) => t.readyState === "ended"),
      );
    const before = canonical().length;
    await a.page.getByRole("button", { name: "Record voice message" }).click();
    await expect(
      a.page.getByRole("button", { name: "Stop recording" }),
    ).toBeEnabled();
    await a.page.getByRole("button", { name: "Cancel recording" }).click();
    expect(await allStopped()).toBe(true);
    expect(canonical().length).toBe(before);
    expect(sql("select count(*) from public.audio_assets")).toBe("0");
    await a.page.evaluate(() => {
      const original = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function (timeslice) {
        MediaRecorder.prototype.start = original;
        original.call(this, timeslice);
        setTimeout(
          () =>
            this.dispatchEvent(
              new BlobEvent("dataavailable", {
                data: new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]),
              }),
            ),
          100,
        );
      };
    });
    await a.page.getByRole("button", { name: "Record voice message" }).click();
    await expect(a.page.getByRole("alert")).toContainText(
      "This recording is too large",
    );
    expect(await allStopped()).toBe(true);
    expect(canonical().length).toBe(before);
    expect(sql("select count(*) from public.audio_assets")).toBe("0");
    await a.page.getByRole("button", { name: "Record voice message" }).click();
    await expect(
      a.page.getByRole("button", { name: "Stop recording" }),
    ).toBeEnabled();
    await a.page.waitForTimeout(2300);
    await a.page.getByRole("button", { name: "Stop recording" }).click();
    await expect(a.page.getByText("Review recording")).toBeVisible();
    expect(await allStopped()).toBe(true);
    await a.page.getByRole("button", { name: "Play voice message" }).click();
    await expect(
      a.page.getByRole("button", { name: "Pause voice message" }),
    ).toBeVisible();
    await a.page.getByRole("button", { name: "Pause voice message" }).click();
    const upload = "**/storage/v1/object/voice/**";
    let uploaded = false;
    let finalized = false;
    await a.page.route(upload, async (route) => {
      if (route.request().method() === "POST" && !uploaded) {
        const response = await route.fetch();
        uploaded = response.ok();
        await route.abort("timedout");
      } else await route.continue();
    });
    await a.page.route("**/rest/v1/rpc/send_audio", async (route) => {
      if (!finalized) {
        const response = await route.fetch();
        finalized = response.ok();
        await route.abort("timedout");
      } else await route.continue();
    });
    await a.page.getByRole("button", { name: "Send voice message" }).click();
    await expect.poll(() => uploaded).toBe(true);
    expect(canonical().length).toBe(before);
    await expect.poll(() => finalized, { timeout: 30000 }).toBe(true);
    await expect
      .poll(() => queueRows(a.page), { timeout: 30000 })
      .toHaveLength(0);
    await expect(b.page.locator(".audio-bubble")).toHaveCount(1);
    expect(canonical().length).toBe(before + 1);
    const committed = JSON.parse(
      sql(
        "select private.message_json(m) from public.messages m where kind='audio'",
      ),
    ) as MessageRow;
    const path = `${ROOM_ID}/${committed.audio_id}`;
    const { anon, service } = verifiedStack();
    const anonymous = createClient(E2E_API, anon, {
      auth: { persistSession: false },
    });
    expect(
      (await anonymous.storage.from("voice").download(path)).error,
    ).toBeTruthy();
    const admin = createClient(E2E_API, service, {
      auth: { persistSession: false },
    });
    const bytes = await admin.storage.from("voice").download(path);
    expect(bytes.error).toBeNull();
    const keys = await importRecoveryCode(recovery);
    const payload = await decodePayload(keys, committed);
    expect(payload.type).toBe("audio");
    if (payload.type !== "audio" || !bytes.data)
      throw new Error("Synthetic audio absent");
    const clear = await decodeRecording(
      keys,
      committed.id,
      committed.sender_id,
      payload,
      bytes.data,
    );
    expect(clear.size + 16).toBe(bytes.data.size);
    expect(
      Buffer.from(await clear.arrayBuffer()).equals(
        Buffer.from(await bytes.data.arrayBuffer()),
      ),
    ).toBe(false);
    expect(
      sql("select count(*) from storage.objects where bucket_id='voice'"),
    ).toBe("1");
    await b.page.getByRole("button", { name: "Play voice message" }).click();
    await expect(
      b.page.getByRole("button", { name: "Pause voice message" }),
    ).toBeVisible();
    await b.page.getByRole("button", { name: "Pause voice message" }).click();
    const seek = b.page.getByRole("slider", {
      name: "Voice message playback position",
    });
    await expect(seek).toBeEnabled();
    await seek.focus();
    await seek.press("End");
    await expect
      .poll(() =>
        b.page
          .locator(".audio-bubble audio")
          .evaluate((el: HTMLAudioElement) => el.currentTime),
      )
      .toBeGreaterThan(1);
    for (const size of [0, 2097153])
      expect(
        (
          await rpc("reserve_audio", a.token, {
            p_id: randomUUID(),
            p_size: size,
          })
        ).ok,
      ).toBe(false);
    sql("update private.voice_budget set budget_bytes=2500000 where singleton");
    const pendingId = randomUUID();
    expect(
      (await rpc("reserve_audio", a.token, { p_id: pendingId, p_size: 64 })).ok,
    ).toBe(true);
    expect(
      (await rpc("reserve_audio", a.token, { p_id: randomUUID(), p_size: 64 }))
        .ok,
    ).toBe(false);
    for (const [percentage, state, notice] of [
      [75, "warning", "Storage is filling up"],
      [87, "maintenance", "Voice storage needs maintenance"],
      [92, "blocked", "Voice storage is near its limit"],
    ] as const) {
      sql(
        `update private.voice_budget set budget_bytes=ceil(private.voice_usage()*100.0/${percentage}) where singleton`,
      );
      const response = await rpc("voice_quota", a.token);
      expect(response.ok).toBe(true);
      expect((await response.json()).state).toBe(state);
      await a.page
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      await expect(a.page.getByText(notice, { exact: false })).toBeVisible();
      await a.page.getByRole("button", { name: "Close settings" }).click();
    }
    const absent = await encryptedMessage(users.A, recovery, {
      type: "audio",
      assetId: pendingId,
      iv: "A".repeat(16),
      mime: "audio/webm",
      durationMs: 1000,
      bytes: 48,
    });
    expect(
      (await rpc("send_audio", a.token, { ...absent, p_audio_id: pendingId }))
        .ok,
    ).toBe(false);
    sql(
      `update public.audio_assets set cleanup_after=now()-interval '1 second' where id='${pendingId}'; update public.audio_assets set cleanup_after=now()-interval '1 second' where state='ready';`,
    );
    const cleanup = JSON.parse(sql("select public.claim_audio_cleanup(8)")) as {
      id: string;
      cleanup_token: string;
    }[];
    expect(cleanup.map((r) => r.id)).toEqual([pendingId]);
    expect(
      sql(
        `select public.finish_audio_cleanup('${pendingId}','${cleanup[0].cleanup_token}')`,
      ),
    ).toBe("t");
    expect(
      sql("select count(*) from public.audio_assets where state='ready'"),
    ).toBe("1");
    await browserSend(a.page, "Text with voice quota constrained");
  } finally {
    sql(
      "update private.voice_budget set budget_bytes=1000000000 where singleton",
    );
    await Promise.all([a, b].map((c) => c.context.close()));
  }
});

test("SYNC-04 1,000+ encrypted historical rows, local days, unread marker and stable pagination", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const base = canonical().length;
  const values = await Promise.all(
    Array.from({ length: 1001 }, (_, i) =>
      encryptedMessage(users.B, recovery, {
        type: "text",
        text: `Synthetic historical row ${i}`,
      }),
    ),
  );
  const inserts = values.map(
    (v, i) =>
      `('${v.p_id}','${ROOM_ID}',${base + i + 1},'${users.B.id}','text',private.decode_base64url('${v.p_ciphertext}',65552),private.decode_base64url('${v.p_iv}',12),1,1,'2020-01-01 ${i < 991 ? "18:00:00" : "20:00:00"}+00')`,
  );
  // Same-day UTC times cross local midnight in Kolkata, but not in Los Angeles.
  sql(
    `insert into public.messages(id,room_id,seq,sender_id,kind,ciphertext,iv,encryption_version,key_version,created_at) values ${inserts.join(",")}; update public.room set next_seq=${base + 1002}; update public.receipts set received_seq=${base + 951},read_seq=${base + 951} where user_id='${users.A.id}';`,
  );
  const a = await chat(browser, users.A, { timezoneId: "Asia/Kolkata" });
  const b = await chat(browser, users.B, { timezoneId: "America/Los_Angeles" });
  try {
    await expect(rows(a.page)).toHaveCount(50);
    await expect(a.page.locator(".unread-divider")).toHaveCount(1);
    await expect(
      a.page.locator(".unread-divider + .message-row"),
    ).toHaveAttribute("data-message-id", values[951].p_id);
    await expect(a.page.locator(".day-divider")).toHaveCount(2);
    await expect(b.page.locator(".day-divider")).toHaveCount(1);
    const feed = a.page.locator(".chat-feed");
    const older = a.page.getByRole("button", { name: "Load older messages" });
    await feed.evaluate((el) => {
      el.scrollTop = 0;
    });
    const anchor = rows(a.page).first();
    const anchorId = await anchor.getAttribute("data-message-id");
    const stable = a.page.locator(`[data-message-id="${anchorId}"]`);
    const top = await stable.evaluate((el) => el.getBoundingClientRect().top);
    await Promise.all([
      older.click(),
      browserSend(b.page, "Concurrent arrival during pagination"),
    ]);
    await expect(rows(a.page)).toHaveCount(101);
    await expect
      .poll(async () =>
        Math.abs(
          (await stable.evaluate((el) => el.getBoundingClientRect().top)) - top,
        ),
      )
      .toBeLessThan(5);
    await expect(
      a.page.getByRole("button", { name: /1 new message/ }),
    ).toBeVisible();
    while (await older.count()) {
      const count = await rows(a.page).count();
      await older.click();
      await expect.poll(() => rows(a.page).count()).toBeGreaterThan(count);
    }
    await expect.poll(() => ids(a.page)).toEqual(canonical());
    await expect(row(a.page, "Synthetic historical row 0")).toHaveCount(1);
  } finally {
    await Promise.all([a, b].map((c) => c.context.close()));
  }
});
