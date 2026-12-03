import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  AvatarGroup,
} from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { font, size } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { photoOf } from "./lab/photos.ts";

// A pill in the Inbox: Damsko's Badge (its status shape, 22px high), with
// the geometry of Haz's pills (inbox-preview/pills-ref/principles.md)
// placed around it, on the parts it holds, by layout margins only:
//
// - A lead (an app's mark, an icon or a face) is concentric with the
//   pill's round end: the same room above, below and before it,
//   (height - lead) / 2, pulled in from the Badge's own padding.
// - The gap after it is that same room (lead and words share the
//   Badge's one words box, so the gap is the words' own margin).
// - Words that touch a round end get back what the curve takes from
//   them, r × (1 - π/4), so their room reads as the padding.
//
// Damsko's Badge should own this (the request is in principles.md); until
// it does, this is the one place the Inbox draws a pill.

/** The Badge's padding, the same at both sizes. */
const PADDING = size.badgePadding;
/** The 12px mark (Badge's icon, a BrandIcon xs without its tile). */
const MARK = size.badgeIcon;
/** A face at Avatar's 2xs. */
const FACE = size.avatar2xs;

/**
 * The geometry at one height: a pill's height and the words' line (the
 * default shape's text-xs line; the small shape's line is its height).
 */
const geometry = (HEIGHT: string, LINE: string) => ({
  // What the round end takes from words beside it: r × (1 − π/4).
  edge: `calc(${HEIGHT} / 2 * (1 - pi / 4))`,
  mark: {
    inline: `calc((${HEIGHT} - ${MARK}) / 2 - ${PADDING})`,
    block: `calc((${LINE} - ${MARK}) / 2)`,
    gap: `calc((${HEIGHT} - ${MARK}) / 2)`,
  },
  face: {
    inline: `calc((${HEIGHT} - ${FACE}) / 2 - ${PADDING})`,
    block: `calc((${LINE} - ${FACE}) / 2)`,
    gap: `calc((${HEIGHT} - ${FACE}) / 2)`,
  },
});
const G = geometry(size.badgeHeight, font.textXsLine);
const S = geometry(size.badgeHeightSm, size.badgeHeightSm);

const styles = stylex.create({
  // The lead's box: in the words' line, centred on it.
  // Set on the line's top and lowered to its middle, so it is centred to
  // the pixel (a middle alignment lands a pixel low).
  lead: {
    display: "inline-flex",
    verticalAlign: "top",
  },
  // A mark or icon, concentric with the start's round end.
  mark: {
    marginInlineStart: G.mark.inline,
    marginBlockStart: G.mark.block,
  },
  face: {
    marginInlineStart: G.face.inline,
    marginBlockStart: G.face.block,
  },
  markSm: {
    marginInlineStart: S.mark.inline,
    marginBlockStart: S.mark.block,
  },
  faceSm: {
    marginInlineStart: S.face.inline,
    marginBlockStart: S.face.block,
  },
  // The words: the end's room given back, and after a lead the gap made
  // the lead's own room. The lead and the words stand in the Badge's one
  // words box, so the gap is the words' own margin.
  // Words at the body's weight, as the video's pills; a value one step up.
  words: { marginInlineEnd: G.edge, fontWeight: font.weightNormal },
  alone: { marginInlineStart: G.edge },
  afterMark: { marginInlineStart: G.mark.gap },
  afterFace: { marginInlineStart: G.face.gap },
  wordsSm: { marginInlineEnd: S.edge, fontWeight: font.weightNormal },
  value: { fontWeight: font.weightMedium },
  aloneSm: { marginInlineStart: S.edge },
  afterMarkSm: { marginInlineStart: S.mark.gap },
  afterFaceSm: { marginInlineStart: S.face.gap },
  // After a dot, the Badge's own gap: the dot is its own lead.
  afterDot: { marginInlineStart: "0px" },
});

/** What leads a pill: an app's mark, an icon, a person's face, or nothing. */
export type PillLead =
  | { logo: IconData; name: string }
  | { icon: IconData }
  | { person: string }
  | { people: readonly string[] }
  | undefined;

/** Damsko's status tones: a tinted ground, its hue in front; `default` the neutral one. */
export type PillTone = Exclude<BadgeVariant, "secondary" | "outline">;

/** A pill: a tone, what leads it, and its words. */
export const Pill = ({
  tone = "default",
  size: shape = "default",
  dot = false,
  lead,
  value,
  style,
  children,
}: {
  tone?: PillTone;
  /** `sm` for a pill inside a line of words or a row (18px), else 22px. */
  size?: "default" | "sm";
  /** How serious, as the Badge's dot before the words; no other lead with it. */
  dot?: boolean;
  /** Layout only: where it sits. */
  style?: LayoutStyle;
  lead?: PillLead;
  /** A figure after the words, stronger: "Deal **€36K**", the words its key. */
  value?: ReactNode;
  children: ReactNode;
}) => {
  const sm = shape === "sm";
  const markAt = sm ? styles.markSm : styles.mark;
  const faceAt = sm ? styles.faceSm : styles.face;
  const afterMark = sm ? styles.afterMarkSm : styles.afterMark;
  const afterFace = sm ? styles.afterFaceSm : styles.afterFace;
  let mark: ReactNode = null;
  let after = sm ? styles.aloneSm : styles.alone;
  if (dot) {
    after = styles.afterDot;
  }
  if (lead !== undefined && "logo" in lead) {
    mark = (
      <span {...stylex.props(styles.lead, markAt)}>
        <BrandIcon
          decorative
          logo={lead.logo}
          name={lead.name}
          size="xs"
          tile={false}
        />
      </span>
    );
    after = afterMark;
  } else if (lead !== undefined && "icon" in lead) {
    mark = (
      <span {...stylex.props(styles.lead, markAt)}>
        <Icon icon={lead.icon} />
      </span>
    );
    after = afterMark;
  } else if (lead !== undefined && "people" in lead) {
    mark = (
      <span aria-hidden="true" {...stylex.props(styles.lead, faceAt)}>
        <AvatarGroup
          items={lead.people.map((name) => ({ name, src: photoOf(name) }))}
          max={3}
          size="2xs"
        />
      </span>
    );
    after = afterFace;
  } else if (lead !== undefined) {
    mark = (
      <span {...stylex.props(styles.lead, faceAt)}>
        <Avatar decorative name={lead.person} size="2xs">
          <AvatarImage src={photoOf(lead.person)} />
          <AvatarFallback />
        </Avatar>
      </span>
    );
    after = afterFace;
  }
  return (
    <Badge dot={dot} size={shape} style={style} variant={tone}>
      {mark}
      <span {...stylex.props(sm ? styles.wordsSm : styles.words, after)}>
        {children}
        {value === undefined ? null : (
          <>
            {" "}
            <strong {...stylex.props(styles.value)}>{value}</strong>
          </>
        )}
      </span>
    </Badge>
  );
};
