import type { HomeItemSource } from "@grasp-os/shared/waiting";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { brands, isBrand } from "../connections/brands.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { GraspMark } from "../frame/grasp-mark.ts";

// Where an item on Home comes from: the connection it is about, by its
// catalog entry's mark (the logo core serves, else the product's own mark
// for a connector Grasp knows by its exact id, else the first letter),
// whatever the vendor, or Grasp's own mark for what Grasp itself asks.
// On a tile in the list (`HomeSourceBadge`), beside the row's title; bare
// beside a card's title (`HomeSourceMark`), in the control that names it
// (home-card-head.tsx). The mark itself is decorative.

const styles = stylex.create({
  // A served logo, bare: at the mark's own size beside words.
  logo: { width: size.iconSm, height: size.iconSm, objectFit: "contain" },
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
 * The item's source mark alone, without a tile, beside a card's title
 * (16px). A source with no mark at all shows its first letter on the
 * smallest tile.
 */
export const HomeSourceMark = ({
  source,
}: {
  source: HomeItemSource | undefined;
}) => {
  const [missing, setMissing] = useState<string>();
  if (source === undefined) {
    return (
      <BrandIcon
        decorative
        logo={GraspMark}
        name="Grasp"
        size="sm"
        tile={false}
      />
    );
  }
  const { id, name, logo } = source;
  if (logo !== null && logo !== missing) {
    return (
      <img
        alt=""
        aria-hidden="true"
        decoding="async"
        loading="lazy"
        onError={() => {
          setMissing(logo);
        }}
        src={logo}
        {...stylex.props(styles.logo)}
      />
    );
  }
  return (
    <BrandIcon
      decorative
      logo={logo === null && isBrand(id) ? brands[id].logo : undefined}
      name={name}
      size="xs"
      tile={false}
    />
  );
};
