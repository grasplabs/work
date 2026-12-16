import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  sealChatSecret,
  redeemChatSecret,
  purgeExpiredChatSecrets,
  resealChatSecrets,
} from "../src/chat-secrets.ts";
import { someone } from "./connect.ts";

// A database copy, a guessed or replayed reference, a different destination,
// and a race with expiry or rotation must never disclose a credential.
const canary = "sk-canary-SECRET-9999";
const seal = async (userId = someone().userId) => {
  const binding = {
    userId,
    chatId: crypto.randomUUID(),
    callId: "call_1",
    target: "example",
  };
  const saved = await sealChatSecret(env, {
    ...binding,
    staff: false,
    fields: [
      { name: "key", secret: true, label: "Key" },
      { name: "account", secret: false, label: "Account" },
    ],
    values: { key: canary, account: "person" },
  });
  return { ...binding, ...saved };
};
describe("chat credentials", () => {
  it("binds ciphertext to its request, rotates it, and admits exactly one concurrent redemption", async () => {
    const saved = await seal();
    expect(saved.masks).toStrictEqual({ key: "…9999", account: "person" });
    const stored = await env.DB.prepare("SELECT * FROM chat_secrets").all();
    expect(
      JSON.stringify([
        stored,
        await env.DB.prepare("SELECT * FROM audit_outbox").all(),
      ])
    ).not.toContain(canary);
    await Promise.all(
      ["userId", "chatId", "callId", "target"].map(async (key) => {
        await expect(
          redeemChatSecret(env, { ...saved, [key]: "other" })
        ).rejects.toThrow(/credentials/u);
      })
    );
    const rotated = {
      ...env,
      TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
      TOKEN_ENCRYPTION_KEY: btoa("a-new-token-key-of-exactly-32-b!"),
    };
    await resealChatSecrets(rotated);
    const current = { ...rotated, TOKEN_ENCRYPTION_KEY_PREVIOUS: "" };
    const results = await Promise.allSettled([
      redeemChatSecret(current, saved),
      redeemChatSecret(current, saved),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toStrictEqual([
      { status: "fulfilled", value: { key: canary, account: "person" } },
    ]);
    await expect(
      env.DB.prepare("SELECT sealed, status FROM chat_secrets WHERE id = ?")
        .bind(saved.secretRef)
        .first()
    ).resolves.toStrictEqual({ sealed: "", status: "redeemed" });
    await expect(redeemChatSecret(current, saved)).rejects.toThrow(
      /credentials/u
    );
  });

  it("erases only the owner's receipts and refuses late seals and redemptions", async () => {
    const saved = await seal();
    const other = await seal();
    const owner = { ownerUserId: saved.userId };
    await exports.default.beginErasure(owner);
    await expect(redeemChatSecret(env, saved)).rejects.toThrow(/credentials/u);
    await exports.default.erasePersonal(owner);
    await expect(seal(saved.userId)).rejects.toThrow(/credentials/u);
    await expect(
      env.DB.prepare("SELECT id FROM chat_secrets WHERE user_id = ?")
        .bind(saved.userId)
        .first()
    ).resolves.toBeNull();
    await expect(redeemChatSecret(env, other)).resolves.toMatchObject({
      key: canary,
    });
  });

  it("authenticates the destination even if its database column changes", async () => {
    const saved = await seal();
    const target = "other";
    await env.DB.prepare("UPDATE chat_secrets SET target = ? WHERE id = ?")
      .bind(target, saved.secretRef)
      .run();
    await expect(redeemChatSecret(env, { ...saved, target })).rejects.toThrow(
      /credentials/u
    );
    await expect(
      env.DB.prepare("SELECT sealed, status FROM chat_secrets WHERE id = ?")
        .bind(saved.secretRef)
        .first()
    ).resolves.toStrictEqual({ sealed: "", status: "redeemed" });
  });

  it.each([
    { key: "clë" },
    { key: "two words" },
    { account: "a".repeat(1025), password: "p" },
  ])(
    "rejects malformed credentials before reserving a call",
    async (values) => {
      const callId = crypto.randomUUID();
      await expect(
        sealChatSecret(env, {
          userId: someone().userId,
          staff: false,
          chatId: crypto.randomUUID(),
          callId,
          target: "example",
          fields: Object.keys(values).map((name) => ({
            name,
            label: name,
            secret: name !== "account",
          })),
          values,
        })
      ).rejects.toThrow(/credentials/u);
      await expect(
        env.DB.prepare("SELECT id FROM chat_secrets WHERE call_id = ?")
          .bind(callId)
          .first()
      ).resolves.toBeNull();
    }
  );

  it("refuses expired credentials before cleanup and purges them", async () => {
    const saved = await seal();
    await env.DB.prepare("UPDATE chat_secrets SET expires_at = 0 WHERE id = ?")
      .bind(saved.secretRef)
      .run();
    await expect(redeemChatSecret(env, saved)).rejects.toThrow(/credentials/u);
    await purgeExpiredChatSecrets(env);
    await expect(
      env.DB.prepare("SELECT id FROM chat_secrets WHERE id = ?")
        .bind(saved.secretRef)
        .first()
    ).resolves.toBeNull();
  });
});
