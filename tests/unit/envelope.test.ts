import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createKeyCheck,
  decodeBytes,
  decryptBytes,
  decryptText,
  encodeBytes,
  encryptBytes,
  encryptText,
  generateRecoveryCode,
  importRecoveryCode,
  verifyKeyCheck,
  type Context,
  type Envelope,
} from "../../src/lib/crypto/envelope.ts";

const context: Context = {
  messageId: "11111111-1111-4111-8111-111111111111",
  senderId: "22222222-2222-4222-8222-222222222222",
  kind: "text",
  purpose: "text",
};
const recovery = "MG1.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8.Yw3NKQ";
const sample = "Hello, உலகம் 🌿\nNext line";
// Produced independently using Python cryptography HKDF and AESGCM.
const vector: Envelope = {
  version: 1,
  keyVersion: 1,
  iv: "AAECAwQFBgcICQoL",
  ciphertext:
    "XfrUshURUPKO6dzYvrnmrpIvDbpNGnOc0Z5jys0a3f9kcK2ey_4DpXGYFemsSUoTtSnZkqY",
};

test("independent Python encryption vector decrypts in Web Crypto", async () => {
  const keys = await importRecoveryCode(recovery);
  assert.equal(await decryptText(keys, context, vector), sample);
  for (const key of Object.values(keys)) assert.equal(key.extractable, false);
});

test("separate device enrollment recovers Unicode messages and verifies key check", async () => {
  const code = await generateRecoveryCode();
  const keys = await importRecoveryCode(code);
  const second = await importRecoveryCode(code);
  const check = await createKeyCheck(keys);
  assert.equal(await verifyKeyCheck(second, check), true);
  assert.equal(
    await verifyKeyCheck(
      await importRecoveryCode(await generateRecoveryCode()),
      check,
    ),
    false,
  );
  assert.equal(
    await decryptText(
      second,
      context,
      await encryptText(keys, context, sample),
    ),
    sample,
  );
});

test("wrong recovery code, changed ciphertext, sender, ID, IV or format fail closed", async () => {
  const keys = await importRecoveryCode(recovery);
  await assert.rejects(importRecoveryCode(recovery.slice(0, -1) + "A"));
  await assert.rejects(importRecoveryCode("MG1.invalid.invalid"));
  await assert.rejects(
    decryptText(
      await importRecoveryCode(await generateRecoveryCode()),
      context,
      vector,
    ),
  );
  const corrupt = decodeBytes(vector.ciphertext);
  corrupt[0] ^= 1;
  await assert.rejects(
    decryptText(keys, context, { ...vector, ciphertext: encodeBytes(corrupt) }),
  );
  await assert.rejects(
    decryptText(keys, { ...context, senderId: crypto.randomUUID() }, vector),
  );
  await assert.rejects(
    decryptText(keys, { ...context, messageId: crypto.randomUUID() }, vector),
  );
  await assert.rejects(
    decryptText(keys, context, {
      ...vector,
      iv: encodeBytes(new Uint8Array(12)),
    }),
  );
  await assert.rejects(
    decryptText(keys, { ...context, kind: "audio" }, vector),
  );
  const invalid = { ...vector, version: 2 } as unknown as Envelope;
  await assert.rejects(decryptText(keys, context, invalid));
});

test("audio encryption is isolated from message metadata and IVs vary", async () => {
  const keys = await importRecoveryCode(recovery);
  const voiceContext: Context = { ...context, kind: "audio", purpose: "audio" };
  const data = new Uint8Array([0, 255, 12, 200, 42]);
  const encrypted = await encryptBytes(keys, voiceContext, data);
  assert.deepEqual(await decryptBytes(keys, voiceContext, encrypted), data);
  await assert.rejects(
    decryptBytes(keys, { ...voiceContext, purpose: "text" }, encrypted),
  );
  const messages = await Promise.all(
    Array.from({ length: 128 }, () => encryptText(keys, context, sample)),
  );
  assert.equal(
    new Set(messages.map((message) => message.iv)).size,
    messages.length,
  );
});

test("base64url rejects noncanonical and malformed bytes", () => {
  assert.throws(() => decodeBytes("AB"));
  assert.throws(() => decodeBytes("AQ=="));
  assert.throws(() => decodeBytes("A"));
  const bytes = crypto.getRandomValues(new Uint8Array(32_000));
  assert.deepEqual(decodeBytes(encodeBytes(bytes)), bytes);
});
