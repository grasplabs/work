import type { HeldIn, PendingAction } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";

import { personOf } from "../src/connections.ts";

/**
 * The writes connect holds for `person` that were held where `heldIn`
 * says. The Inbox (`inboxHeld`) shows only those held in Grasp, never in a
 * chat app's conversation, whose writes are decided on their card there:
 * what a test of a chat app reads here.
 */
export const heldFor = async (
  person: { api: { whoami: () => Promise<Identity> } },
  heldIn: HeldIn
): Promise<PendingAction[]> =>
  await env.CONNECT.listPendingActions(
    await personOf(env, await person.api.whoami()),
    heldIn
  );

/**
 * The writes held for `person` to decide, as the Inbox shows them
 * (`waiting.list`, its `heldWrite` items), the newest first. Throws when
 * the Inbox couldn't read them, rather than showing none.
 */
export const inboxHeld = async (person: {
  api: { waiting: { list: () => Promise<WaitingFeed> } };
}): Promise<PendingAction[]> => {
  const { items, unread } = await person.api.waiting.list();
  const failed = unread.find(({ part }) => part === "held");
  if (failed !== undefined) {
    throw new Error(`The Inbox couldn't read what is held: ${failed.code}`);
  }
  return items.flatMap((item) =>
    item.kind === "heldWrite" ? [item.action] : []
  );
};
