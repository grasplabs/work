import { Text } from "@grasp-os/ui/components/text";
import { Plural } from "@lingui/react/macro";

/**
 * How many more of a kind of what waits there are than core sent
 * (`ChatWaits.more`), as one plain line under those shown; nothing for
 * none.
 */
export const WaitingMore = ({ more }: { more: number }) =>
  more > 0 ? (
    <Text as="p" color="muted" size="xs">
      <Plural one="and # more" other="and # more" value={more} />
    </Text>
  ) : null;
