import { z } from "zod";

import { identifierSchema } from "./ids.ts";
import type { ToolClassAudience } from "./tool-classes.ts";

/** Most shared mailboxes one company points Stephen at. */
export const sharedMailboxesMax = 50;

/** A shared mailbox's address, as an admin names it: kept in lower case. */
export const sharedMailboxSchema = z
  .email()
  .max(254)
  .transform((mailbox) => mailbox.toLowerCase());

/**
 * A shared connection's audience (GRA-2322), as an admin chooses it: the
 * one group that may use the connection and read what came from it, in
 * chat, through the Apps that hold it and in the Brain. Nobody, which it is until
 * one chooses, one team, or everyone in the company. The choice an
 * uploaded document has, but never one person: the connection is the
 * company's.
 */
export const connectionAudienceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("nobody") }),
  z.strictObject({ kind: z.literal("team"), teamId: identifierSchema }),
  z.strictObject({ kind: z.literal("everyone") }),
]);

export type ConnectionAudience = z.infer<typeof connectionAudienceSchema>;

/** A shared connection's audience, as an admin last chose it. */
export interface ConnectionAudienceSetting {
  connectionId: string;
  /** Who may use it now: nobody while an erasure is under way. */
  audience: ConnectionAudience;
  /**
   * Whether what the Brain kept of it is being erased: no audience can
   * be chosen until that has ended.
   */
  erasing: boolean;
  /** The admin who last chose its audience: null while it is nobody. */
  changedBy: string | null;
  /** When (ISO 8601): null while it is nobody. */
  changedAt: string | null;
}

/**
 * A shared mailbox Stephen is pointed at, and for whom (`audience`): the
 * chat's agent reaches a mailbox other than its person's own only when
 * pointed at it for them, whatever classes are on.
 */
export interface SharedMailboxSetting {
  mailbox: string;
  audience: ToolClassAudience;
  /** The admin who last changed it. */
  changedBy: string;
  /** ISO 8601. */
  changedAt: string;
}
