import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  E2E_APP,
  browserCreateKey,
  browserEnrollPin,
  browserRecover,
  browserSend,
  browserSignIn,
  browserToken,
  browserUnlock,
  encryptedMessage,
  enrollApi,
  rpc,
  seedLocalStack,
  sessionId,
  signInApi,
  sql,
} from "./local-stack";

const dimensions = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];

async function audit(page: Page, info: TestInfo, state: string) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--surface")
        .trim(),
    ),
  );
  await page.screenshot({
    path: info.outputPath(`${state}.png`),
    animations: "disabled",
  });
  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - innerWidth,
    feed: Array.from(
      document.querySelectorAll(
        ".chat-feed,.settings-content,.voice-composer,.message-bubble",
      ),
    )
      .map((el) => ({
        element: el.className,
        overflow: el.scrollWidth - el.clientWidth,
      }))
      .filter((el) => el.overflow > 1),
  }));
  expect
    .soft(overflow, `${state}: horizontal overflow`)
    .toEqual({ document: 0, feed: [] });
  const contrasts = await page.evaluate(() => {
    const values = getComputedStyle(document.documentElement);
    const luminance = (token: string) => {
      const hex = values.getPropertyValue(token).trim().slice(1);
      const rgb = [0, 2, 4].map(
        (index) => parseInt(hex.slice(index, index + 2), 16) / 255,
      );
      const [r, g, b] = rgb.map((value) =>
        value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const pairs = [
      ["--control-border", "--canvas", 3],
      ["--control-border", "--surface", 3],
      ["--focus", "--canvas", 3],
      ["--focus", "--surface", 3],
      ["--focus", "--own-bubble", 3],
      ["--own-text", "--own-bubble", 4.5],
      ["--text", "--other-bubble", 4.5],
      ["--fill-secondary", "--other-bubble", 4.5],
      ["--fill-secondary", "--input-fill", 4.5],
      ["--secondary", "--canvas", 4.5],
      ["--secondary", "--surface", 4.5],
      ["--accent-text", "--accent-muted", 4.5],
      ["--control-border", "--input-fill", 3],
      ["--accent-contrast", "--accent", 4.5],
    ] as const;
    return pairs
      .map(([foreground, background, minimum]) => {
        const levels = [luminance(foreground), luminance(background)].sort(
          (a, b) => a - b,
        );
        return {
          foreground,
          background,
          ratio: (levels[1] + 0.05) / (levels[0] + 0.05),
          minimum,
        };
      })
      .filter(({ ratio, minimum }) => ratio < minimum);
  });
  expect.soft(contrasts, `${state}: token contrast`).toEqual([]);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect
    .soft(
      results.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        targets: nodes.map((node) => node.target),
      })),
      `${state}: axe`,
    )
    .toEqual([]);
}

async function openSettings(page: Page) {
  const mobile = page.getByLabel("More options");
  if (await mobile.isVisible()) await mobile.click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

async function syntheticMicrophone(page: Page) {
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
      const destination = audio.createMediaStreamDestination();
      oscillator.connect(destination);
      oscillator.start();
      await audio.resume();
      const track = destination.stream.getAudioTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        oscillator.stop();
        void audio.close();
      };
      return destination.stream;
    };
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const viewport of dimensions) {
    test(`UX-01–04 ${colorScheme} ${viewport.width}x${viewport.height}`, async ({
      browser,
    }, info) => {
      test.setTimeout(180_000);
      const users = await seedLocalStack();
      const b = await signInApi(users.B);
      await enrollApi(users.B, b.token);
      const context = await browser.newContext({
        viewport,
        colorScheme,
        hasTouch: viewport.width < 600,
        isMobile: viewport.width < 600,
      });
      const page = await context.newPage();
      try {
        await page.goto(E2E_APP);
        await expect(
          page.getByRole("heading", { name: "Sign in" }),
        ).toBeVisible();
        await audit(page, info, "01-sign-in");
        await page.keyboard.press("Tab");
        await expect(page.getByLabel("Email address")).toBeFocused();
        await expect(page.getByLabel("Email address")).toHaveCSS(
          "outline-style",
          "solid",
        );
        await browserSignIn(page, users.A);
        await expect(
          page.getByRole("heading", { name: "Create your PIN" }),
        ).toBeVisible();
        await browserEnrollPin(page, users.A);
        const recovery = await browserCreateKey(page);
        await expect(page.getByText("Start the conversation")).toBeVisible();
        await expect(page.locator(".connection-label")).toHaveText("Connected");
        await audit(page, info, "02-empty");
        for (const [user, token, text] of [
          [users.B, b.token, "வணக்கம்! 🌿 எப்படி இருக்கிறீர்கள்?"],
          [
            users.A,
            await browserToken(page),
            "Unicode: café · 日本語 · 👩🏽‍💻\nA second line.",
          ],
          [
            users.B,
            b.token,
            `https://example.invalid/${"verylongpath".repeat(18)}`,
          ],
          [users.B, b.token, "A short reply after the long URL."],
        ] as const) {
          const response = await rpc(
            "send_message",
            token,
            await encryptedMessage(user, recovery, { type: "text", text }),
          );
          expect(response.ok).toBe(true);
        }
        await expect(
          page
            .getByText("A short reply after the long URL.", { exact: true })
            .first(),
        ).toBeVisible({ timeout: 20_000 });
        await expect(page.locator(".chat-feed .message-row")).toHaveCount(4);
        await expect(page.locator(".day-divider")).toHaveCount(1);
        await page.locator(".chat-feed").evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        const companion = page.locator(".skin-scene");
        await expect(companion).toHaveCount(viewport.width === 1440 ? 2 : 0);
        if (viewport.width === 1440) {
          await page.mouse.move(40, 100);
          await expect
            .poll(() =>
              companion
                .first()
                .locator(".skin-model")
                .evaluate((el) => (el as HTMLElement).style.transform),
            )
            .not.toBe("");
          await audit(page, info, "03-cursor-left");
          await page.mouse.move(1400, 850);
          await audit(page, info, "04-cursor-right");
        }
        await audit(page, info, "05-populated");
        await page.locator(".chat-feed").evaluate((el) => {
          el.scrollTop = 0;
        });
        await audit(page, info, "05-populated-older");
        const search = page.getByRole("button", {
          name: "Search messages",
          exact: true,
        });
        await search.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("searchbox")).toBeFocused();
        await page.getByRole("searchbox").fill("Unicode");
        await expect(page.locator(".search-match")).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(search).toBeFocused();
        await syntheticMicrophone(page);
        await page
          .getByRole("button", { name: "Record voice message" })
          .click();
        await expect(
          page.getByRole("button", { name: "Stop recording" }),
        ).toBeEnabled();
        await expect(page.locator(".recording-timer")).toHaveText("0:01");
        await audit(page, info, "06-recording");
        await page.getByRole("button", { name: "Stop recording" }).click();
        await expect(page.getByText("Review recording")).toBeVisible();
        await audit(page, info, "07-preview");
        await page.getByRole("button", { name: "Cancel recording" }).click();
        await page.route("**/rest/v1/rpc/send_message", (route) =>
          route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({
              code: "22023",
              message: "synthetic invalid",
            }),
          }),
        );
        await browserSend(page, "Please retry this synthetic message.");
        await expect(page.locator(".status-failed")).toBeVisible();
        await audit(page, info, "08-failed-send");
        await page.unroute("**/rest/v1/rpc/send_message");
        await page
          .locator(".failed-actions")
          .getByRole("button", { name: "Retry" })
          .click();
        await expect(page.locator(".status-failed")).toHaveCount(0);
        await expect(page.locator(".message-row").last()).toContainText("Sent");
        await context.setOffline(true);
        await expect
          .poll(() => page.evaluate(() => navigator.onLine))
          .toBe(false);
        await expect(
          page.getByText(
            "Offline. New messages can be queued until connection returns.",
          ),
        ).toBeVisible();
        await audit(page, info, "09-offline");
        await expect(page.locator(".connection-label")).toHaveText("Offline");
        await context.setOffline(false);
        await expect(page.locator(".connection-label")).toHaveText("Connected");
        await openSettings(page);
        await expect(
          page.getByRole("button", { name: "Close settings" }),
        ).toBeFocused();
        await expect(
          page.getByText("This browser", { exact: false }).first(),
        ).toBeVisible();
        await audit(page, info, "10-settings");
        await page.keyboard.press("Tab");
        await expect(
          page.getByRole("button", { name: "Lock now" }),
        ).toBeFocused();
        await page
          .getByRole("heading", { name: "Storage & backup" })
          .scrollIntoViewIfNeeded();
        await audit(page, info, "10-settings-storage");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).not.toBeVisible();
        const opener =
          viewport.width < 600
            ? page.getByLabel("More options")
            : page.getByRole("button", { name: "Settings", exact: true });
        await expect.soft(opener, "settings focus restoration").toBeFocused();
        await openSettings(page);
        if (viewport.width === 1440) {
          await page.setViewportSize({ width: 720, height: 450 });
          const cdp = await context.newCDPSession(page);
          await cdp.send("Emulation.setDeviceMetricsOverride", {
            width: 720,
            height: 450,
            deviceScaleFactor: 2,
            mobile: false,
          });
          expect(
            await page.evaluate(() => ({
              width: innerWidth,
              dpr: devicePixelRatio,
            })),
          ).toEqual({ width: 720, dpr: 2 });
          await audit(page, info, "11-zoom-200-settings-layout");
          await page.keyboard.press("Escape");
          await expect(companion).toHaveCount(0);
          await audit(page, info, "12-zoom-200-chat-layout");
          expect(await page.evaluate(() => innerWidth)).toBe(720);
          await cdp.send("Emulation.clearDeviceMetricsOverride");
          await cdp.detach();
          await page.setViewportSize(viewport);
          await openSettings(page);
        }
        await page.getByRole("button", { name: "Lock now" }).click();
        await expect(
          page.getByRole("heading", { name: "Unlock", exact: true }),
        ).toBeVisible();
        await expect(companion).toHaveCount(0);
        await audit(page, info, "13-locked-unlock");
        await browserUnlock(page, users.A);
        await expect(page.locator(".chat-feed .message-row")).toHaveCount(5);
        if (viewport.width < 600) {
          const composer = page.getByRole("textbox", {
            name: "Message",
            exact: true,
          });
          await composer.focus();
          await page.setViewportSize({
            width: viewport.width,
            height: Math.round(viewport.height * 0.6),
          });
          await composer.fill("Keyboard open\nSecond line");
          await audit(page, info, "14-keyboard-viewport");
          await expect(
            page.getByRole("button", { name: "Send message" }),
          ).toBeInViewport();
          await page.setViewportSize(viewport);
          await composer.fill("");
        }
      } finally {
        await context.close();
      }
    });
  }
}

test("UX-01/02/04 returning device, loading, quota and expired grant", async ({
  browser,
}, info) => {
  test.setTimeout(120_000);
  const users = await seedLocalStack();
  sql(
    `update private.members set display_name='Synthetic long display name வணக்கம் and Unicode 🌿' where slot='A'`,
  );
  const a = await signInApi(users.A);
  await enrollApi(users.A, a.token);
  const b = await signInApi(users.B);
  await enrollApi(users.B, b.token);
  const first = await browser.newPage();
  await browserSignIn(first, users.A);
  await browserUnlock(first, users.A);
  const recovery = await browserCreateKey(first);
  await first.close();
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await browserSignIn(page, users.B);
  await browserUnlock(page, users.B);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/rest/v1/rpc/page_messages*", async (route) => {
    await gate;
    await route.continue();
  });
  await browserRecover(page, recovery);
  await expect(page.getByText("Loading conversation")).toHaveCount(1);
  await audit(page, info, "slow-loading");
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible();
  release();
  await page.unrouteAll({ behavior: "wait" });
  await expect(page.getByText("Start the conversation")).toBeVisible();
  await audit(page, info, "375-empty");
  await page.setViewportSize({ width: 1024, height: 768 });
  await audit(page, info, "1024-empty");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".skin-scene")).toHaveCount(2);
  await page.mouse.move(40, 80);
  expect(
    await page
      .locator(".skin-model, .skin-head")
      .evaluateAll((nodes) =>
        nodes.every((node) => (node as HTMLElement).style.transform === ""),
      ),
  ).toBe(true);
  await audit(page, info, "reduced-motion-long-name");
  const token = await browserToken(page);
  expect(
    (await rpc("reserve_audio", token, { p_id: randomUUID(), p_size: 64 })).ok,
  ).toBe(true);
  sql(
    "update private.voice_budget set budget_bytes=ceil(private.voice_usage()*100.0/75) where singleton",
  );
  await openSettings(page);
  await expect(
    page.getByText("Storage is filling up", { exact: false }),
  ).toBeVisible();
  await page
    .getByText("Storage is filling up", { exact: false })
    .scrollIntoViewIfNeeded();
  await audit(page, info, "quota-warning");
  await page.getByRole("button", { name: "Close settings" }).click();
  sql(
    `update private.unlock_grants set unlocked_at=now()-interval '2 hours',last_activity_at=now()-interval '1 hour',expires_at=now()-interval '31 minutes',absolute_expiry=now()+interval '1 hour' where session_id='${sessionId(token)}'`,
  );
  await expect(
    page.getByRole("heading", { name: "Unlock", exact: true }),
  ).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole("alert")).toContainText(
    "Your unlock session ended",
  );
  await audit(page, info, "expired-grant");
  await browserUnlock(page, users.B);
  await expect(page.getByText("Start the conversation")).toBeVisible();
  await openSettings(page);
  await page.getByRole("radio", { name: "Mono" }).check();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Unlock", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await audit(page, info, "stored-dark-theme-on-reload");
  await context.close();
});

test("skin themes switch live and survive unlock and reload independently of system appearance", async ({
  browser,
}, info) => {
  test.setTimeout(120_000);
  const users = await seedLocalStack();
  const context = await browser.newContext({
    viewport: { width: 320, height: 568 },
    colorScheme: "dark",
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  try {
    await browserSignIn(page, users.A);
    await browserEnrollPin(page, users.A);
    await browserCreateKey(page);
    await browserSend(page, "Synthetic theme switch message");
    await expect(page.locator(".message-row").last()).toContainText("Sent");
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await composer.fill("Synthetic preserved draft");
    for (const theme of [
      { label: "Asura", value: "asura", canvas: "rgb(33, 27, 32)" },
      { label: "Azure", value: "azure", canvas: "rgb(25, 35, 47)" },
    ] as const) {
      await openSettings(page);
      await expect(page.getByRole("radio")).toHaveCount(5);
      const choice = page.getByRole("radio", { name: theme.label });
      await choice.check();
      await expect(choice).toBeChecked();
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme",
        theme.value,
      );
      await choice.scrollIntoViewIfNeeded();
      await audit(page, info, `${theme.value}-settings-mobile`);
      await page.getByRole("button", { name: "Close settings" }).click();
      await expect(page.locator(".chat-shell")).toHaveCSS(
        "background-color",
        theme.canvas,
      );
      await expect(composer).toHaveValue("Synthetic preserved draft");
      await expect(page.locator(".message-row").last()).toContainText(
        "Synthetic theme switch message",
      );
      await page.emulateMedia({ colorScheme: "light" });
      await expect(page.locator(".chat-shell")).toHaveCSS(
        "background-color",
        theme.canvas,
      );
      await audit(page, info, `${theme.value}-mobile`);
      await page.reload();
      await expect(
        page.getByRole("heading", { name: "Unlock", exact: true }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme",
        theme.value,
      );
      await audit(page, info, `${theme.value}-locked`);
      await browserUnlock(page, users.A);
      await expect(composer).toHaveValue("Synthetic preserved draft");
      await expect(page.locator(".message-row").last()).toContainText(
        "Synthetic theme switch message",
      );
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator(".chat-shell")).toHaveCSS(
        "background-color",
        theme.canvas,
      );
      await audit(page, info, `${theme.value}-desktop`);
      await page.setViewportSize({ width: 320, height: 568 });
    }
  } finally {
    await context.close();
  }
});
