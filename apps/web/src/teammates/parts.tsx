import { AvatarFallback, Avatar } from "@grasp-os/ui/components/avatar";
import { Text } from "@grasp-os/ui/components/text";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { look } from "./look-styles.ts";

// The small parts the pages about teammates are made of.

const styles = stylex.create({
  failed: { margin: 0, color: colors.destructive },
});

/** Why something asked for was refused, under what asked for it. */
export const Failed = ({ why }: { why: string | undefined }) =>
  why === undefined ? null : (
    <p role="alert" {...stylex.props(look.small, styles.failed)}>
      {why}
    </p>
  );

/** A person's face, small. */
export const Face = ({ name }: { name: string }) => (
  <Avatar decorative name={name} size="sm">
    <AvatarFallback />
  </Avatar>
);

/** What a price list has to look like for its prices to be found, beside where one is added. */
export const PriceColumns = () => (
  <Text as="p" color="muted" size="sm">
    <Trans>
      Each line of a price list has a product, its currency and its price, in
      that order. Such as: Oak desk, EUR, 450.00. In Excel, save it as CSV
      UTF-8.
    </Trans>
  </Text>
);

/** Says that what was looked through is the first part of a longer list. */
export const NotAll = ({ count }: { count: number }) => (
  <Text as="p" color="muted" size="sm">
    <Trans>Searched the first {count}. Show more to look further.</Trans>
  </Text>
);
