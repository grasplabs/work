import type { HomeItemSource } from "@grasp-os/shared/waiting";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { colors, font, size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { brands, isBrand } from "../connections/brands.ts";
import { logoGround } from "../connections/logo-ground.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { logoOf } from "../connections/saved-logos.ts";
import { GraspMark } from "../frame/grasp-mark.ts";

// Where an item on Home comes from: the connection it is about, by its
// catalog entry's mark (the product's own for a connector Grasp knows by its
// exact id, else its logo, else the first letter), whatever the
// vendor, or Grasp's own mark for what Grasp itself asks. On a tile in the
// list (`HomeSourceBadge`), beside the row's title; bare beside a card's
// title (`HomeSourceMark`), in the control that names it
// (home-card-head.tsx). The mark itself is decorative.

const styles = stylex.create({
  // A served logo, bare: at the mark's own size beside words.
  logo: { width: size.iconSm, height: size.iconSm, objectFit: "contain" },
  // No mark at all: its first letter, bare, in the same 16px square.
  letter: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    fontSize: font.textXs,
    fontWeight: font.weightMedium,
    lineHeight: 1,
    color: colors.mutedForeground,
    userSelect: "none",
  },
});

/** A name's first letter, as a person reads it: a whole character, never half of one. */
const firstLetter = (name: string): string => {
  const [first] = new Intl.Segmenter().segment(name.trim());
  return (first?.segment ?? "").toLocaleUpperCase();
};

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
 * The item's source mark alone, without a tile, beside a card's title or
 * an app's name (16px), whatever it is drawn from: the product's
 * own mark, its logo, or, with neither, its first letter.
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
  const { id, name } = source;
  const logo = logoOf(id, source.logo);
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
        {...stylex.props(styles.logo, logoGround.bare)}
      />
    );
  }
  if (isBrand(id)) {
    return (
      <BrandIcon
        decorative
        logo={brands[id].logo}
        name={name}
        size="sm"
        tile={false}
      />
    );
  }
  return (
    <span aria-hidden="true" {...stylex.props(styles.letter)}>
      {firstLetter(name)}
    </span>
  );
};
