import { expect, test } from "@playwright/test";

const fixture = "/tests/browser/characters.html";

test("desktop renders both supplied 3D skins, fixed identity order and actual activity", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture);
  const left = page.locator(".chat-companion-a");
  const right = page.locator(".chat-companion-b");
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  await expect(left.locator(".companion-name")).toHaveText("Asura");
  await expect(right.locator(".companion-name")).toHaveText("Partner");
  await expect(left.locator(".skin-part")).toHaveCount(6);
  await expect(right.locator(".skin-face")).toHaveCount(72);
  await expect(left.locator(".companion-bubble")).toHaveText(
    "I saved a little spot for us.",
  );
  await expect(right.locator(".companion-bubble")).toHaveText(
    "Perfect! தமிழில் வணக்கம் ✨",
  );
  const chat = await page.locator(".chat-shell").boundingBox();
  const a = await left.boundingBox();
  const b = await right.boundingBox();
  expect(
    chat && a && b && a.x + a.width < chat.x && b.x > chat.x + chat.width,
  ).toBeTruthy();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Synthetic draft");
  await expect(left.locator(".companion-bubble")).toHaveText("Typing…");
  await expect(right.locator(".companion-bubble")).toHaveText(
    "Perfect! தமிழில் வணக்கம் ✨",
  );
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(left.locator(".companion-bubble")).toHaveText("Synthetic draft");
  await expect(
    page.locator(".chat-feed").getByText("Synthetic draft"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Lock conversation" }).click();
  await expect(page.locator(".chat-companion")).toHaveCount(0);
  await expect(page.getByText("Conversation locked")).toBeVisible();
});

test("the other account uses the right skin and the empty room displays no fake speech", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture}?viewer=B&empty`);
  await expect(page.locator(".chat-companion-a .companion-name")).toHaveText(
    "Asura",
  );
  await expect(page.locator(".chat-companion-b .companion-name")).toHaveText(
    "Partner",
  );
  await expect(page.locator(".companion-bubble")).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Typing test");
  await expect(page.locator(".chat-companion-b .companion-bubble")).toHaveText(
    "Typing…",
  );
  await expect(page.locator(".chat-companion-a .companion-bubble")).toHaveCount(
    0,
  );
  await page.getByRole("textbox", { name: "Message", exact: true }).blur();
  await expect(page.locator(".companion-bubble")).toHaveCount(0);
});

test("phone keeps the chat layout and does not mount 3D characters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture);
  await expect(page.locator(".chat-companion")).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".chat-companion")).toHaveCount(2);
});

test("speech expires and an idle draft does not keep claiming the user is typing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.goto(fixture);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Unsent draft");
  await expect(page.locator(".companion-bubble-typing")).toHaveText("Typing…");
  await page.clock.fastForward(3100);
  await expect(page.locator(".companion-bubble-typing")).toHaveCount(0);
  await page.clock.fastForward(121_000);
  await expect(page.locator(".companion-bubble")).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveValue("Unsent draft");
});

test("cursor tracking turns both heads and bodies without moving the chat or triggering extra frames", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture);
  const chat = page.locator(".chat-shell");
  const left = page.locator(".chat-companion-a");
  const right = page.locator(".chat-companion-b");
  await expect(left).toBeVisible();
  const originalBounds = await chat.boundingBox();
  const leftBounds = await left.boundingBox();
  const rightBounds = await right.boundingBox();
  expect(
    originalBounds &&
      leftBounds &&
      rightBounds &&
      originalBounds.x - (leftBounds.x + leftBounds.width) >= 24 &&
      rightBounds.x - (originalBounds.x + originalBounds.width) >= 24,
  ).toBeTruthy();
  expect(leftBounds && leftBounds.y + leftBounds.height > 800).toBeTruthy();
  const readTransform = () =>
    page
      .locator(".skin-model, .skin-head")
      .evaluateAll((nodes) =>
        nodes.map((node) => (node as HTMLElement).style.transform),
      );
  await page.mouse.move(30, 80);
  await expect
    .poll(async () =>
      (await readTransform()).every((transform) => transform.length > 0),
    )
    .toBe(true);
  const leftPose = await readTransform();
  expect(
    leftPose.every((transform) => /rotateY\(-/.test(transform)),
  ).toBeTruthy();
  await page.mouse.move(1400, 840);
  await expect
    .poll(async () =>
      (await readTransform()).every((transform) =>
        /rotateY\([1-9]/.test(transform),
      ),
    )
    .toBe(true);
  expect(await chat.boundingBox()).toEqual(originalBounds);
  const changes = await page.evaluate(async () => {
    const elements = [...document.querySelectorAll(".skin-model, .skin-head")];
    let mutations = 0;
    const observer = new MutationObserver((records) => {
      mutations += records.length;
    });
    for (const element of elements)
      observer.observe(element, {
        attributes: true,
        attributeFilter: ["style"],
      });
    for (let index = 0; index < 200; index++) {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerType: "mouse",
          clientX: 100 + index,
          clientY: 180,
        }),
      );
    }
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    observer.disconnect();
    return mutations;
  });
  expect(changes).toBeGreaterThan(0);
  expect(changes).toBeLessThanOrEqual(4);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Cursor tracking stays responsive");
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveValue("Cursor tracking stays responsive");
  await page.evaluate(() =>
    document.documentElement.dispatchEvent(new PointerEvent("pointerleave")),
  );
  await expect
    .poll(async () =>
      (await readTransform()).every((transform) => transform === ""),
    )
    .toBe(true);
});

test("reduced motion disables cursor tracking", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(fixture);
  await expect(page.locator(".chat-companion-a")).toBeVisible();
  await page.mouse.move(1360, 830);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  expect(
    await page
      .locator(".skin-model, .skin-head")
      .evaluateAll((nodes) =>
        nodes.every((node) => (node as HTMLElement).style.transform === ""),
      ),
  ).toBe(true);
});

for (const palette of [
  {
    theme: "light",
    page: "rgb(250, 247, 242)",
    surface: "rgb(255, 255, 255)",
    others: "rgb(239, 234, 226)",
    text: "rgb(38, 34, 30)",
    own: "rgb(194, 81, 47)",
    ownText: "rgb(255, 255, 255)",
    accent: "rgb(194, 81, 47)",
    accentText: "rgb(255, 255, 255)",
  },
  {
    theme: "dark",
    page: "rgb(29, 28, 37)",
    surface: "rgb(36, 35, 45)",
    others: "rgb(44, 43, 54)",
    text: "rgb(214, 211, 220)",
    own: "rgb(73, 62, 87)",
    ownText: "rgb(221, 215, 228)",
    accent: "rgb(179, 162, 202)",
    accentText: "rgb(38, 33, 47)",
  },
  {
    theme: "asura",
    page: "rgb(33, 27, 32)",
    surface: "rgb(42, 34, 41)",
    others: "rgb(50, 40, 49)",
    text: "rgb(222, 212, 221)",
    own: "rgb(83, 59, 80)",
    ownText: "rgb(229, 216, 226)",
    accent: "rgb(206, 159, 199)",
    accentText: "rgb(48, 33, 46)",
  },
  {
    theme: "azure",
    page: "rgb(25, 35, 47)",
    surface: "rgb(32, 45, 59)",
    others: "rgb(41, 55, 69)",
    text: "rgb(212, 223, 230)",
    own: "rgb(52, 78, 97)",
    ownText: "rgb(220, 232, 237)",
    accent: "rgb(150, 195, 207)",
    accentText: "rgb(34, 51, 60)",
  },
]) {
  test(`${palette.theme} palette applies to messages, composer and both voice players`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${fixture}?theme=${palette.theme}&voices`);
    await expect(page.locator(".chat-shell")).toHaveCSS(
      "background-color",
      palette.page,
    );
    for (const selector of [".chat-header", ".chat-composer"]) {
      await expect(page.locator(selector)).toHaveCSS(
        "background-color",
        palette.surface,
      );
    }
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await expect(composer).toHaveCSS("background-color", palette.others);
    await composer.fill("Synthetic draft");
    for (const selector of [".mic-button", ".send-button"]) {
      await expect(page.locator(selector)).toHaveCSS(
        "background-color",
        palette.accent,
      );
      await expect(page.locator(selector)).toHaveCSS(
        "color",
        palette.accentText,
      );
    }
    for (const [side, fill, text] of [
      [".mine", palette.own, palette.ownText],
      [".theirs", palette.others, palette.text],
    ]) {
      const bubble = page.locator(`${side} .audio-bubble`);
      await expect(bubble).toHaveCSS("background-color", fill);
      await expect(bubble).toHaveCSS("color", text);
      await expect(bubble.locator(".voice-play-button")).toHaveCSS(
        "background-color",
        text,
      );
      await expect(bubble.locator(".voice-play-button")).toHaveCSS(
        "color",
        fill,
      );
      await expect(bubble.getByRole("slider")).toHaveCSS("accent-color", text);
    }
    await expect(page.locator(".companion-bubble-typing")).toHaveCSS(
      "color",
      palette.accent,
    );
    await page.screenshot({
      path: info.outputPath("palette.png"),
      animations: "disabled",
    });
  });
}
