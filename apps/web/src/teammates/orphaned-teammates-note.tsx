import { Trans } from "@lingui/react/macro";
import { useState } from "react";

import { readWithin } from "../core/core-connection.ts";
import { useCore } from "../core/use-core.ts";
import { formatList } from "../format.ts";
import { useReadAgain } from "./sync.ts";

/** A sentence in the dialog that removes a person: the teammates they look after, which stop until someone else does. */
export const LeftBehind = ({ userId }: { userId: string }) => {
  const core = useCore();
  const [names, setNames] = useState<readonly string[]>([]);
  const [unread, setUnread] = useState(false);
  useReadAgain(
    async (signal) => {
      try {
        const { items } = await readWithin(
          core,
          async (session) =>
            await session.teammates.list({
              view: "directory",
              ownerId: userId,
              limit: 100,
            })
        );
        if (!signal.aborted) {
          setNames(items.map(({ name }) => name));
          setUnread(false);
        }
      } catch {
        if (!signal.aborted) {
          setUnread(true);
        }
      }
    },
    {},
    userId
  );
  const all = formatList(names);
  if (unread) {
    return (
      <Trans>
        Their Souls couldn’t be read. Any they look after pause until you choose
        a new owner.
      </Trans>
    );
  }
  return names.length === 0 ? null : (
    <Trans>
      They look after {all}. Without them that work pauses until you choose a
      new owner in Souls.
    </Trans>
  );
};
