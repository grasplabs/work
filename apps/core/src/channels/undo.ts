import { actorOf } from "@grasp-os/shared/audit";
import { errorFields, log } from "@grasp-os/shared/log";
import { z } from "zod";

import { forgetFor } from "../brain/memory-actions.ts";
import type { MemoryCaller } from "../brain/memory-actions.ts";
import { appLocale } from "./answer.ts";
import { pressedKey, pressedTtlMs, sayThere } from "./card-press.ts";
import type { CardPress } from "./card-press.ts";
import { lineCard } from "./cards.tsx";
import { say } from "./words.ts";

// What the agent remembers in a person's direct message on a chat app
// (GRA-1920, threat model on the issue): as in their own chat in Grasp
// (chat/assistant/remember.ts), each memory a turn saved is shown to them where
// the turn answered, as a notice with Undo (cards.tsx `rememberedCard`), and
// Undo retires it through the same `forgetFor` as Grasp's own notice does.
//
// What could go wrong, and what stops each:
// - A memory kept that the person never sees. Its notice is part of what
//   the conversation posts (conversation.ts `partsOf`), kept until
//   it is posted, through a restart too. One the platform refuses is
//   retired at once, and so is one whose conversation was erased or
//   forgotten first (chat/assistant/unseen-memories.ts). What is left, in use
//   with no notice (it is still on their Memories page in Grasp): one saved as
//   its conversation's object stopped, before the call's result was kept (pi
//   ends that call as interrupted, and doesn't run it again); one whose
//   retiring failed twice; and one of a person no longer a member, which
//   can't be retired as them (`forgetAs` refuses), whose store their
//   erasure clears.
// - An Undo by someone else, or forged. A press comes through the door as
//   a message does, signed by the platform, from a verified member
//   (webhook.ts), who is the only one it acts for: `forgetFor` retires only
//   the presser's own memory, and another's answers `nothing`, exactly as
//   one that doesn't exist. Only a press in a direct message is taken.
// - Undo pressed twice, or the platform sending it again. The door takes
//   each activity once, and a card is pressed once (`pressedKey`, as a
//   card of held writes is): a second press says so and does nothing. The
//   memory is retired before the card is marked pressed, so an Undo that
//   failed or was cut short leaves the card to be pressed again.
// - What the model wrote on the card: made inert (cards.tsx).

const memorySchema = z.uuid();

/** Posts `said` where `event` was pressed, logging a refusal. */
const postInstead = async (
  event: CardPress["event"],
  said: ReturnType<typeof lineCard>
): Promise<void> => {
  try {
    await event.adapter.postMessage(event.threadId, said);
  } catch (error) {
    log.warn("channel.undo_outcome_failed", errorFields(error));
  }
};

/** The person pressing, through `platform`: their own act. */
const presserOf = (userId: string, platform: string): MemoryCaller => ({
  person: userId,
  actor: actorOf({ userId, staff: false }, platform),
});

/**
 * A press on Undo on a memory's notice, by the member the door let in
 * (`userId`), in a direct message (`direct`): retires that memory of
 * theirs, once per card, and says on the card what it did. Anything else
 * does nothing. An Undo that failed leaves the card to be pressed again.
 */
export const pressUndo = async (
  env: Env,
  { platform, userId, event, state }: CardPress,
  direct: boolean
): Promise<void> => {
  const memory = memorySchema.safeParse(event.value);
  if (!(direct && memory.success)) {
    return;
  }
  const locale = appLocale(event.raw);
  const key = pressedKey(platform, event);
  if ((await state.get(key)) !== null) {
    await sayThere(event, "alreadyAnswered", locale);
    return;
  }
  // The memory first, the card marked pressed after: a crash between them
  // leaves the card to press again, which retires nothing more, as a
  // forget is idempotent (`forget:<id>`), and never a card that can't be
  // pressed while its memory is still in use.
  let outcome: Awaited<ReturnType<typeof forgetFor>>;
  try {
    outcome = await forgetFor(env, presserOf(userId, platform), memory.data);
  } catch (error) {
    log.warn("channel.undo_failed", { platform, ...errorFields(error) });
    await sayThere(event, "undoFailed", locale);
    return;
  }
  // Two presses at once may both have retired it: one card, one answer.
  if (!(await state.setIfNotExists(key, true, pressedTtlMs))) {
    await sayThere(event, "alreadyAnswered", locale);
    return;
  }
  // What it did, on the card; where the platform refuses to update it, in
  // a message of its own in the same conversation, so the person learns it
  // either way. Stephen's own words, nothing a model wrote. If that is
  // refused too, the memory is retired all the same, and their Memories
  // page in Grasp says so.
  const said = lineCard(
    say(outcome === "done" ? "undone" : "nothingToUndo", locale)
  );
  try {
    await event.adapter.editMessage(event.threadId, event.messageId, said);
  } catch (error) {
    log.warn("channel.card_edit_failed", errorFields(error));
    await postInstead(event, said);
  }
};
