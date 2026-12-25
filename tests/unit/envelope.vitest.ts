import { describe, expect, it } from "vitest";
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
} from "../../src/lib/crypto/envelope";

const context: Context = {
  messageId: "11111111-1111-4111-8111-111111111111",
  senderId: "22222222-2222-4222-8222-222222222222",
  kind: "text",
  purpose: "text",
};
const recovery = "MG1.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8.Yw3NKQ";
const sample = "Hello, உலகம் 🌿\nNext line";
const vector: Envelope = {
  version: 1,
  keyVersion: 1,
  iv: "AAECAwQFBgcICQoL",
  ciphertext:
    "XfrUshURUPKO6dzYvrnmrpIvDbpNGnOc0Z5jys0a3f9kcK2ey_4DpXGYFemsSUoTtSnZkqY",
};

describe("envelope crypto v1 (Node 22 & 24 compatible)", () => {
  it("decrypts independent Python vector in Web Crypto", async () => {
    const keys = await importRecoveryCode(recovery);
    expect(await decryptText(keys, context, vector)).toBe(sample);
    for (const key of Object.values(keys)) expect(key.extractable).toBe(false);
  });

  it("recovers Unicode messages across devices and verifies key check", async () => {
    const code = await generateRecoveryCode();
    const keys = await importRecoveryCode(code);
    const second = await importRecoveryCode(code);
    const check = await createKeyCheck(keys);
    expect(await verifyKeyCheck(second, check)).toBe(true);
    expect(
      await verifyKeyCheck(
        await importRecoveryCode(await generateRecoveryCode()),
        check,
      ),
    ).toBe(false);
    expect(
      await decryptText(second, context, await encryptText(keys, context, sample)),
    ).toBe(sample);
  });

  it("rejects wrong recovery code, changed ciphertext, sender, ID, IV or version", async () => {
    const keys = await importRecoveryCode(recovery);
    await expect(
      importRecoveryCode(recovery.slice(0, -1) + "A"),
    ).rejects.toThrow();
    await expect(importRecoveryCode("MG1.invalid.invalid")).rejects.toThrow();
    await expect(
      decryptText(
        await importRecoveryCode(await generateRecoveryCode()),
        context,
        vector,
      ),
    ).rejects.toThrow();
    const corrupt = decodeBytes(vector.ciphertext);
    corrupt[0] ^= 1;
    await expect(
      decryptText(keys, context, { ...vector, ciphertext: encodeBytes(corrupt) }),
    ).rejects.toThrow();
    await expect(
      decryptText(keys, { ...context, senderId: crypto.randomUUID() }, vector),
    ).rejects.toThrow();
    await expect(
      decryptText(keys, { ...context, messageId: crypto.randomUUID() }, vector),
    ).rejects.toThrow();
    await expect(
      decryptText(keys, context, {
        ...vector,
        iv: encodeBytes(new Uint8Array(12)),
      }),
    ).rejects.toThrow();
    await expect(
      decryptText(keys, { ...context, kind: "audio" }, vector),
    ).rejects.toThrow();
    const invalid = { ...vector, version: 2 } as unknown as Envelope;
    await expect(decryptText(keys, context, invalid)).rejects.toThrow();
  });

  it("isolates audio keys and generates unique IVs", async () => {
    const keys = await importRecoveryCode(recovery);
    const voiceContext: Context = { ...context, kind: "audio", purpose: "audio" };
    const data = new Uint8Array([0, 255, 12, 200, 42]);
    const encrypted = await encryptBytes(keys, voiceContext, data);
    expect(await decryptBytes(keys, voiceContext, encrypted)).toEqual(data);
    await expect(
      decryptBytes(keys, { ...voiceContext, purpose: "text" }, encrypted),
    ).rejects.toThrow();
    const messages = await Promise.all(
      Array.from({ length: 64 }, () => encryptText(keys, context, sample)),
    );
    expect(new Set(messages.map((m) => m.iv)).size).toBe(messages.length);
  });

  it("rejects noncanonical base64url bytes", () => {
    expect(() => decodeBytes("AB")).toThrow();
    expect(() => decodeBytes("AQ==")).toThrow();
    expect(() => decodeBytes("A")).toThrow();
    const bytes = crypto.getRandomValues(new Uint8Array(16_000));
    expect(decodeBytes(encodeBytes(bytes))).toEqual(bytes);
  });
});
