import { soulYesSchema, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { SoulMade } from "@grasp-os/shared/teammates";

// The Souls made of what a chat proposed (chat/assistant/propose-soul.ts), each kept
// in the chat's own object by the message whose card its person said yes on
// (session.ts `makeSoul`): that card shows it from then on, in every
// tab and after a restart.

type Kv = DurableObjectStorage["kv"];

const prefix = "soul:";

const madeSchema = soulYesSchema
  .omit({ messageId: true })
  .extend({ teammateId: teammateIdSchema });

/** The Soul made of what message `messageId` proposed; `undefined` while none is. */
export const soulMadeOf = (kv: Kv, messageId: number): SoulMade | undefined => {
  const kept = kv.get(`${prefix}${messageId}`);
  return kept === undefined ? undefined : madeSchema.parse(kept);
};

/** Every Soul made in the chat, by the message that proposed it. */
export const soulsMadeIn = (kv: Kv): Map<number, SoulMade> =>
  new Map(
    [...kv.list({ prefix })].map(([key, kept]) => [
      Number(key.slice(prefix.length)),
      madeSchema.parse(kept),
    ])
  );

export const keepSoulMade = (
  kv: Kv,
  messageId: number,
  made: SoulMade
): void => {
  kv.put(`${prefix}${messageId}`, made);
};
