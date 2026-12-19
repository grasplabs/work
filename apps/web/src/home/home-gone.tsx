import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import type { HomeItem } from "./home-items.ts";
import { layout, surface } from "./home-mail-styles.ts";
import { useAddressChange } from "./use-address-change.ts";

// A link to something that doesn't wait any more: it says so, and never
// opens something else in its place, which a person in a hurry would take
// for what they came for. What they settle themselves leads on as always.

const styles = stylex.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
  },
});

/**
 * Whether what Home's address names is gone, until the person moves on
 * from it: with one of their own acts, or to something else.
 */
export const useGone = ({
  chosen,
  cards,
  grouped,
  show,
  shown,
}: {
  chosen: string | undefined;
  cards: readonly HomeItem[];
  /** The drafts ready to send are shown, as one. */
  grouped: boolean;
  /** Shows the card of an item. */
  show: (id: string) => void;
  /** The item whose card would be shown. */
  shown: string | undefined;
}) => {
  const [moved, setMoved] = useState(false);
  const waits = cards.some(({ id }) => id === chosen);
  const gone = chosen !== undefined && cards.length > 0 && !waits && !moved;
  const [was, setWas] = useState(gone);
  useAddressChange(chosen, () => {
    setMoved(false);
  });
  // Among the other drafts the person may be on any: those stay as they are.
  if (waits && grouped && !moved) {
    setMoved(true);
  }
  if (was !== gone) {
    setWas(gone);
    // It couldn't be read before, and is there now.
    if (waits && !moved) {
      show(chosen ?? "");
    }
  }
  return {
    gone,
    /** The item whose row is lit. */
    lit: gone ? undefined : shown,
    moveOn: () => {
      setMoved(true);
    },
  };
};

/** In the place of the card a link names, when that is gone. */
export const HomeGone = ({
  unread,
  onList,
}: {
  /** Not all of Home could be read, so it may wait still. */
  unread: boolean;
  onList: () => void;
}) => (
  <div {...stylex.props(surface.tray)}>
    <div
      {...stylex.props(surface.block, surface.raised, layout.edge, styles.line)}
    >
      <span {...stylex.props(layout.grow)}>
        <Text as="p" size="sm">
          {unread ? (
            <Trans>This can’t be shown right now.</Trans>
          ) : (
            <Trans>This isn’t waiting for you any more.</Trans>
          )}
        </Text>
      </span>
      <Button onClick={onList} size="sm" variant="outline">
        <Trans>See what waits</Trans>
      </Button>
    </div>
  </div>
);
