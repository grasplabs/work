import {
  backdropLookOf,
  backdropLookSchema,
  backdropWordOf,
} from "@grasp-os/shared/backdrop";
import type { BackdropLook } from "@grasp-os/shared/backdrop";
import { authErrors } from "@grasp-os/shared/errors";
import { memberErrors } from "@grasp-os/shared/members";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { activeMember } from "./auth/membership-sql.ts";
import { users } from "./db/core/schema.ts";

// What stands behind a person's Chat's start (their look, chosen in
// Settings › Appearance), kept on their user as one word,
// `backdrop:pattern:tone`, so every browser they sign in on shows the
// one they chose last. A choice of how their own page looks, which
// nobody else reads: not audited.

/** `person`'s look as kept; the first until they choose one. */
export const ownBackdrop = async (
  env: Env,
  person: Identity
): Promise<BackdropLook> => {
  const row = await drizzle(env.DB)
    .select({ backdrop: users.backdrop })
    .from(users)
    .where(and(eq(users.id, person.userId), activeMember(env, person.userId)))
    .get();
  if (row === undefined) {
    throw authErrors.create("auth.unauthenticated");
  }
  return backdropLookOf(row.backdrop);
};

/**
 * Keeps `look` as `person`'s own (`backdropLookSchema`):
 * `member.backdrop_invalid` for one Grasp doesn't offer. Who may ask is
 * the caller's to check (`SessionRpc.setBackdrop`: anyone signed in, for
 * themselves); the write holds only while they may still act
 * (`activeMember`), so someone removed or suspended since their session
 * was read changes nothing (`auth.unauthenticated`).
 */
export const setOwnBackdrop = async (
  env: Env,
  person: Identity,
  look: unknown
): Promise<void> => {
  const parsed = backdropLookSchema.safeParse(look);
  if (!parsed.success) {
    throw memberErrors.create("member.backdrop_invalid");
  }
  const kept = await drizzle(env.DB)
    .update(users)
    .set({ backdrop: backdropWordOf(parsed.data) })
    .where(and(eq(users.id, person.userId), activeMember(env, person.userId)))
    .returning({ id: users.id });
  if (kept.length === 0) {
    throw authErrors.create("auth.unauthenticated");
  }
};
