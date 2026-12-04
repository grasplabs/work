import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
} from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { font, size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// A pill on a workflow card (concept/workflow-canvas only): the Inbox's
// pill (inbox/pill.tsx on the Inbox's branch), taken as it is, so the two
// boards keep one geometry until Damsko's Badge owns it (the Damsko
// request in the card lab's notes). Damsko's Badge (its status shape,
// 22px high), with the geometry of Haz's pills placed around it, on the
// parts it holds, by layout margins only:
//
// - A lead (an app's mark, an icon or a face) is concentric with the
//   pill's round end: the same room above, below and before it,
//   (height - lead) / 2, pulled in from the Badge's own padding.
// - The gap after it is that same room (lead and words share the
//   Badge's one words box, so the gap is the words' own margin).
// - Words that touch a round end get back what the curve takes from
//   them, r × (1 - π/4), so their room reads as the padding.
//
// Damsko's Badge should own this; until it does, this is the one place a
// workflow card draws a pill.

/** A pill's height and padding, the Badge's status shape. */
const HEIGHT = size.badgeHeight;
const PADDING = size.badgePadding;
/** The 12px mark (Badge's icon, a BrandIcon xs without its tile). */
const MARK = size.badgeIcon;
/** The words' line: the status shape's text-xs line. */
const LINE = font.textXsLine;
/** A face at Avatar's 2xs. */
const FACE = size.avatar2xs;

/** What the round end takes from words beside it: r × (1 − π/4). */
const EDGE = `calc(${HEIGHT} / 2 * (1 - pi / 4))`;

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
    marginInlineStart: `calc((${HEIGHT} - ${MARK}) / 2 - ${PADDING})`,
    marginBlockStart: `calc((${LINE} - ${MARK}) / 2)`,
  },
  face: {
    marginInlineStart: `calc((${HEIGHT} - ${FACE}) / 2 - ${PADDING})`,
    marginBlockStart: `calc((${LINE} - ${FACE}) / 2)`,
  },
  // The words: the end's room given back, and after a lead the gap made
  // the lead's own room.
  words: { marginInlineEnd: EDGE },
  alone: { marginInlineStart: EDGE },
  // The lead and the words stand in the Badge's one words box, so the
  // gap is the words' own margin: the lead's room.
  afterMark: { marginInlineStart: `calc((${HEIGHT} - ${MARK}) / 2)` },
  afterFace: { marginInlineStart: `calc((${HEIGHT} - ${FACE}) / 2)` },
  // A face in a neutral pill: before its words, the room after it its own.
  ownFace: {
    marginInlineEnd: `calc((${size.badgeLabelHeightSm} - ${FACE}) / 2)`,
    marginBlockStart: `calc((${LINE} - ${FACE}) / 2)`,
  },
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

/** The words and the value after them, stronger: "Deal **€36K**". */
const Words = ({
  value,
  children,
}: {
  value: ReactNode;
  children: ReactNode;
}) => (
  <>
    {children}
    {value === undefined ? null : (
      <>
        {" "}
        <strong>{value}</strong>
      </>
    )}
  </>
);

/**
 * A neutral pill: Damsko's label Badge (`secondary`, its small shape), a
 * flat translucent tint that shows on a white card and on a grey panel
 * alike, with no edge. An app's mark or an icon leads it in the Badge's
 * own icon place; a face stands before the words.
 */
const Neutral = ({
  lead,
  value,
  loading,
  children,
}: {
  lead: PillLead;
  value: ReactNode;
  loading: boolean | undefined;
  children: ReactNode;
}) => {
  let icon: IconData | undefined;
  let face: ReactNode = null;
  if (lead !== undefined && "logo" in lead) {
    icon = lead.logo;
  } else if (lead !== undefined && "icon" in lead) {
    ({ icon } = lead);
  } else if (lead !== undefined && "person" in lead) {
    face = (
      <span {...stylex.props(styles.lead, styles.ownFace)}>
        <Avatar decorative name={lead.person} size="2xs">
          <AvatarFallback />
        </Avatar>
      </span>
    );
  }
  return (
    <Badge icon={icon} loading={loading} size="sm" variant="secondary">
      {face}
      <Words value={value}>{children}</Words>
    </Badge>
  );
};

/** A pill: a tone, what leads it, and its words. */
export const Pill = ({
  tone = "default",
  lead,
  value,
  loading,
  children,
}: {
  /** `default` the neutral tint; a status tone its own. */
  tone?: PillTone;
  lead?: PillLead;
  /** A figure after the words, stronger: "Deal **€36K**", the words its key. */
  value?: ReactNode;
  /** Working: the Badge's turning mark where its lead would stand. */
  loading?: boolean;
  children: ReactNode;
}) => {
  if (tone === "default") {
    return (
      <Neutral lead={lead} loading={loading} value={value}>
        {children}
      </Neutral>
    );
  }
  let mark: ReactNode = null;
  let after = styles.alone;
  if (lead !== undefined && "logo" in lead) {
    mark = (
      <span {...stylex.props(styles.lead, styles.mark)}>
        <BrandIcon
          decorative
          logo={lead.logo}
          name={lead.name}
          size="xs"
          tile={false}
        />
      </span>
    );
    after = styles.afterMark;
  } else if (lead !== undefined && "icon" in lead) {
    mark = (
      <span {...stylex.props(styles.lead, styles.mark)}>
        <Icon icon={lead.icon} />
      </span>
    );
    after = styles.afterMark;
  } else if (lead !== undefined && "people" in lead) {
    mark = (
      <span aria-hidden="true" {...stylex.props(styles.lead, styles.face)}>
        <AvatarGroup
          items={lead.people.map((name) => ({ name }))}
          max={3}
          size="2xs"
        />
      </span>
    );
    after = styles.afterFace;
  } else if (lead !== undefined) {
    mark = (
      <span {...stylex.props(styles.lead, styles.face)}>
        <Avatar decorative name={lead.person} size="2xs">
          <AvatarFallback />
        </Avatar>
      </span>
    );
    after = styles.afterFace;
  }
  return (
    <Badge loading={loading} variant={tone}>
      {loading === true ? null : mark}
      <span {...stylex.props(styles.words, after)}>
        <Words value={value}>{children}</Words>
      </span>
    </Badge>
  );
};
