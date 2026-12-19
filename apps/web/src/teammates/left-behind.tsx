import { Text } from "@grasp-os/ui/components/text";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";

import { readWithin } from "../core-connection.ts";
import { formatList } from "../format.ts";
import { useCore } from "../use-core.ts";
import { useReadAgain } from "./sync.ts";

/** In the dialog that removes a person: the teammates they look after, which stop until someone else does. */
export const LeftBehind = ({ userId }: { userId: string }) => {
  const core = useCore();
  const [names, setNames] = useState<readonly string[]>([]);
  const [unread, setUnread] = useState(false);
  useReadAgain(
    async () => {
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
        setNames(items.map(({ name }) => name));
        setUnread(false);
      } catch {
        setUnread(true);
      }
    },
    undefined,
    userId
  );
  const all = formatList(names);
  if (unread) {
    return (
      <Text as="p" size="sm">
        <Trans>
          Their teammates couldn’t be read. Any they look after pause until you
          choose a new owner.
        </Trans>
      </Text>
    );
  }
  return names.length === 0 ? null : (
    <Text as="p" size="sm">
      <Trans>
        They look after {all}. Without them that work pauses until you choose a
        new owner in Teammates.
      </Trans>
    </Text>
  );
};
