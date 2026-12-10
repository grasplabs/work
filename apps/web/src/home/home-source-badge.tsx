import type { HomeItemSource } from "@grasp-os/shared/waiting";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { GraspMark } from "../frame/grasp-mark.ts";
import { HomeHoverCard } from "./home-hover-card.tsx";

// Where an item on Home comes from: the connection it is about, by its
// catalog entry's mark (ProviderMark: the logo core serves, else the
// first letter), whatever the vendor, or Grasp's own mark for what
// Grasp itself asks. The name says who it is; the mark is decorative.

const styles = stylex.create({
  // The source's name in the card's quiet line: no look of a button.
  name: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.mutedForeground,
    font: "inherit",
    cursor: "default",
  },
});

/** The item's source mark, on a 32px tile. */
export const HomeSourceBadge = ({
  source,
}: {
  source: HomeItemSource | undefined;
}) =>
  source === undefined ? (
    <BrandIcon decorative logo={GraspMark} name="Grasp" size="sm" />
  ) : (
    <ProviderMark id={source.id} logo={source.logo} name={source.name} />
  );

/**
 * The source's name, which opens a hover card with its mark and the
 * account at the provider, where core names one.
 */
export const HomeSourceName = ({
  source,
}: {
  source: HomeItemSource | undefined;
}) => {
  const { t } = useLingui();
  if (source === undefined) {
    return <span>Grasp</span>;
  }
  const account = source.account ?? undefined;
  return (
    <HomeHoverCard
      media={<HomeSourceBadge source={source} />}
      meta={account ?? t`No account named`}
      name={source.name}
      trigger={
        <button type="button" {...stylex.props(styles.name, focusRingText)}>
          {source.name}
        </button>
      }
    />
  );
};
