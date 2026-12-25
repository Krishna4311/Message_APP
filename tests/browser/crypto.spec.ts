import { expect, test } from "@playwright/test";
import type * as envelope from "../../src/lib/crypto/envelope";
import type * as keyStore from "../../src/lib/crypto/keyStore";

declare global {
  interface Window {
    cryptoFixture: typeof envelope & typeof keyStore;
  }
}

test("browser Web Crypto, enrollment, independent contexts and nonextractable IndexedDB keys", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();
  const context = {
    messageId: "11111111-1111-4111-8111-111111111111",
    senderId: "22222222-2222-4222-8222-222222222222",
    kind: "text",
    purpose: "text",
  } as const;
  const text = "Synthetic test 🌿\nதமிழ்";
  await Promise.all([
    a.goto("/tests/browser/crypto.html"),
    b.goto("/tests/browser/crypto.html"),
  ]);
  await Promise.all([
    a.waitForFunction(() => Boolean(window.cryptoFixture)),
    b.waitForFunction(() => Boolean(window.cryptoFixture)),
  ]);
  const packet = await a.evaluate(
    async ({ context, text }) => {
      const fixture = window.cryptoFixture;
      const recovery = await fixture.generateRecoveryCode();
      const keys = await fixture.importRecoveryCode(recovery);
      const check = await fixture.createKeyCheck(keys);
      if (!(await fixture.verifyKeyCheck(keys, check)))
        throw new Error("Key check failed");
      await fixture.saveRoomKeys(context.senderId, keys);
      return {
        recovery,
        check,
        envelope: await fixture.encryptText(keys, context, text),
      };
    },
    { context, text },
  );
  const otherText = await b.evaluate(
    async ({ packet, context }) => {
      const fixture = window.cryptoFixture;
      const keys = await fixture.importRecoveryCode(packet.recovery);
      if (!(await fixture.verifyKeyCheck(keys, packet.check)))
        throw new Error("Wrong key");
      return fixture.decryptText(keys, context, packet.envelope);
    },
    { packet, context },
  );
  expect(otherText).toBe(text);
  await a.reload();
  await a.waitForFunction(() => Boolean(window.cryptoFixture));
  const reopened = await a.evaluate(
    async ({ context, packet }) => {
      const fixture = window.cryptoFixture;
      const keys = await fixture.loadRoomKeys(context.senderId);
      if (!keys) throw new Error("Missing persisted key");
      const decrypted = await fixture.decryptText(
        keys,
        context,
        packet.envelope,
      );
      const extractable = Object.values(keys).some((key) => key.extractable);
      await fixture.forgetRoomKeys(context.senderId);
      return {
        decrypted,
        extractable,
        forgotten: (await fixture.loadRoomKeys(context.senderId)) === null,
      };
    },
    { context, packet },
  );
  expect(reopened).toEqual({
    decrypted: text,
    extractable: false,
    forgotten: true,
  });
  await first.close();
  await second.close();
});
