import { errorCodeOf } from "@grasp-os/shared/errors";
import type { Key, Mailbox } from "@grasp-os/shared/teammates";
import { useState } from "react";

import { readWithin } from "../core/core-connection.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { useCore } from "../core/use-core.ts";
import { useReadAgain } from "./sync.ts";

/**
 * Why there is none to send from: core couldn't say just now, the person has
 * none, or their company hasn't turned sending on.
 */
export type Without = "failed" | "none" | "off";

const readFrom = async (
  core: CoreConnection,
  key: Pick<Key, "generation" | "teammateId">
): Promise<readonly Mailbox[] | Without> => {
  try {
    const mailboxes = await readWithin(
      core,
      async (session) => await session.teammates.mailboxes(key)
    );
    return mailboxes.length === 0 ? "none" : mailboxes;
  } catch (error) {
    return errorCodeOf(error) === "home.sending_off" ? "off" : "failed";
  }
};

/**
 * The person's own mailboxes a reply can go out from, while it can be sent
 * (`wanted`), and the one it goes from: the first that was read, until they
 * choose.
 */
export const useMailboxes = (
  { teammateId, generation }: Pick<Key, "generation" | "teammateId">,
  wanted: boolean
) => {
  const core = useCore();
  const [mailboxes, setMailboxes] = useState<readonly Mailbox[] | Without>();
  // The first one read stays the one, as it is what the page says from then on.
  const [chosen, setChosen] = useState<string>();
  useReadAgain(
    async (signal) => {
      if (!wanted) {
        return;
      }
      const read = await readFrom(core, { teammateId, generation });
      if (!signal.aborted) {
        // One read that fails takes away none of what was read before it.
        setMailboxes((was) =>
          read === "failed" && was !== undefined ? was : read
        );
        if (typeof read !== "string") {
          setChosen((was) => was ?? read[0]?.connectionId);
        }
      }
    },
    { onReturn: wanted },
    wanted ? `${teammateId} ${generation}` : undefined
  );
  const without = typeof mailboxes === "string" ? mailboxes : undefined;
  const all = typeof mailboxes === "string" ? [] : (mailboxes ?? []);
  return {
    without,
    mailboxes: all,
    /** None where it is gone: another never takes its place unseen. */
    mailbox: wanted
      ? all.find(({ connectionId }) => connectionId === chosen)
      : undefined,
    choose: setChosen,
  };
};
