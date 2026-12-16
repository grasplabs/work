import { actorOf } from "@grasp-os/shared/audit";
import {
  connectionErrors,
  sealChatSecretSchema,
} from "@grasp-os/shared/connect";
import type {
  SealedChatSecret,
  ChatCredential,
} from "@grasp-os/shared/connect";
import { and, eq, gt, like, lte, not, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { recordEvents } from "./audit.ts";
import { chatSecrets } from "./db/schema.ts";
import { erasureBegan } from "./erased-people.ts";
import { vaultFor, resealBatchSize } from "./vault.ts";

type Binding = ChatCredential & { userId: string; target: string };
const aad = ({ secretRef, userId, chatId, callId, target }: Binding) =>
  `chat-secret\n${secretRef}\n${userId}\n${chatId}\n${callId}\n${target}`;
const invalid = () => connectionErrors.create("connection.secret_invalid");

// A seal can commit just before its reply or the next Core write is lost.
// Recover only its receipt, for the same owner, chat, call and destination.
const receiptBinding = z.strictObject({
  userId: sealChatSecretSchema.shape.userId,
  chatId: sealChatSecretSchema.shape.chatId,
  callId: sealChatSecretSchema.shape.callId,
  target: sealChatSecretSchema.shape.target,
});
export const sealedChatSecret = async (
  env: Env,
  binding: unknown
): Promise<SealedChatSecret | undefined> => {
  const { userId, chatId, callId, target } = receiptBinding.parse(binding);
  const [row] = await drizzle(env.DB)
    .select({
      secretRef: chatSecrets.id,
      masks: chatSecrets.mask,
      expiresAt: chatSecrets.expiresAt,
    })
    .from(chatSecrets)
    .where(
      and(
        eq(chatSecrets.userId, userId),
        not(erasureBegan(userId)),
        eq(chatSecrets.chatId, chatId),
        eq(chatSecrets.callId, callId),
        eq(chatSecrets.target, target),
        eq(chatSecrets.status, "sealed"),
        gt(chatSecrets.expiresAt, new Date())
      )
    );
  return (
    row && {
      secretRef: row.secretRef,
      masks: z.record(z.string(), z.string()).parse(JSON.parse(row.masks)),
      expiresAt: row.expiresAt.getTime(),
    }
  );
};

export const sealChatSecret = async (
  env: Env,
  request: unknown
): Promise<SealedChatSecret> => {
  try {
    const parsed = sealChatSecretSchema.safeParse(request);
    const vault = await vaultFor(env);
    if (!vault || !parsed.success) {
      throw invalid();
    }
    const { userId, chatId, callId, target, fields, values } = parsed.data;
    const secretRef = crypto.randomUUID();
    const binding = { userId, chatId, callId, target, secretRef };
    const sealed = await vault.seal(JSON.stringify(values), aad(binding));
    const masks: Record<string, string> = {};
    for (const { name, secret } of fields) {
      const value = values[name];
      if (value === undefined) {
        throw invalid();
      }
      const chars = value.match(/./gsu) ?? [];
      masks[name] = secret
        ? `…${chars.length >= 12 ? chars.slice(-4).join("") : ""}`
        : value;
    }
    const createdAt = new Date();
    const expiresAt = createdAt.getTime() + 15 * 60 * 1000;
    await recordEvents(
      env,
      [
        {
          actor: actorOf(parsed.data),
          action: "connection.secret.sealed",
          detail: { count: fields.length },
        },
      ],
      [
        // An expired receipt must not block a retry until the next purge.
        drizzle(env.DB)
          .delete(chatSecrets)
          .where(
            and(
              eq(chatSecrets.userId, userId),
              eq(chatSecrets.chatId, chatId),
              eq(chatSecrets.callId, callId),
              lte(chatSecrets.expiresAt, createdAt)
            )
          ),
        drizzle(env.DB)
          .insert(chatSecrets)
          .values({
            id: secretRef,
            // As for OAuth flows, a late write fails the NOT NULL check
            // and rolls back its audit event once erasure has begun.
            userId: sql`(SELECT ${userId} WHERE NOT ${erasureBegan(userId)})`,
            chatId,
            callId,
            target,
            sealed,
            mask: JSON.stringify(masks),
            status: "sealed",
            createdAt,
            expiresAt: new Date(expiresAt),
          }),
      ]
    );
    return { secretRef, masks, expiresAt };
  } catch {
    // Neither validation errors nor D1 exceptions with bound parameters leave Connect.
    throw invalid();
  }
};

// Internal to Connect. Only the winning UPDATE gets ciphertext to open.
export const redeemChatSecret = async (
  env: Env,
  binding: Binding
): Promise<Record<string, string>> => {
  try {
    const vault = await vaultFor(env);
    if (!vault) {
      throw invalid();
    }
    const [row] = await drizzle(env.DB)
      .update(chatSecrets)
      .set({ status: "redeemed" })
      .where(
        and(
          eq(chatSecrets.id, binding.secretRef),
          eq(chatSecrets.userId, binding.userId),
          not(erasureBegan(binding.userId)),
          eq(chatSecrets.chatId, binding.chatId),
          eq(chatSecrets.callId, binding.callId),
          eq(chatSecrets.target, binding.target),
          eq(chatSecrets.status, "sealed"),
          gt(chatSecrets.expiresAt, new Date())
        )
      )
      .returning({ sealed: chatSecrets.sealed });
    if (!row) {
      throw invalid();
    }
    try {
      const opened = await vault.open(row.sealed, aad(binding));
      return sealChatSecretSchema.shape.values.parse(JSON.parse(opened));
    } finally {
      // Keep the unique call reservation until expiry, without its ciphertext.
      await drizzle(env.DB)
        .update(chatSecrets)
        .set({ sealed: "" })
        .where(
          and(
            eq(chatSecrets.id, binding.secretRef),
            eq(chatSecrets.status, "redeemed")
          )
        );
    }
  } catch {
    throw invalid();
  }
};

export const purgeExpiredChatSecrets = async (env: Env): Promise<void> => {
  await drizzle(env.DB)
    .delete(chatSecrets)
    .where(lte(chatSecrets.expiresAt, new Date()));
};
export const resealChatSecrets = async (env: Env): Promise<void> => {
  const vault = await vaultFor(env);
  if (vault?.sealedWithPrevious === undefined) {
    return;
  }
  const db = drizzle(env.DB);
  const rows = await db
    .select({
      id: chatSecrets.id,
      userId: chatSecrets.userId,
      chatId: chatSecrets.chatId,
      callId: chatSecrets.callId,
      target: chatSecrets.target,
      sealed: chatSecrets.sealed,
    })
    .from(chatSecrets)
    .where(
      and(
        eq(chatSecrets.status, "sealed"),
        like(chatSecrets.sealed, vault.sealedWithPrevious)
      )
    )
    .limit(resealBatchSize);
  await Promise.all(
    rows.map(async (row) => {
      const context = aad({ ...row, secretRef: row.id });
      const sealed = await vault.seal(
        await vault.open(row.sealed, context),
        context
      );
      await db
        .update(chatSecrets)
        .set({ sealed })
        .where(
          and(
            eq(chatSecrets.id, row.id),
            eq(chatSecrets.status, "sealed"),
            eq(chatSecrets.sealed, row.sealed)
          )
        );
    })
  );
};
