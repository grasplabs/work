import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon, XIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing, tapTargetAfter } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";

import { formatList } from "../format.ts";
import { InfoTip, WithInfo } from "../frame/info-tip.tsx";
import type { InfoNote } from "../frame/info-tip.tsx";
import { useMediaQuery } from "../hooks/use-media-query.ts";
import { fieldVars, headRowMarker } from "./field-parts.stylex.ts";

/**
 * The ink of what is done with fields at their heads' ends (Insert data,
 * Leave empty), set on what holds them: `quiet` among several, a step
 * quieter at rest where a pointer can reach for them, so the names lead,
 * and as ever on a touch screen, where nothing is hovered first; `reached`
 * on one field, full again while it is reached for, under a pointer or
 * holding focus.
 */
export const toolInk = stylex.create({
  quiet: {
    [fieldVars.toolInk]: {
      default: null,
      [media.hover]: colors.subtleForeground,
    },
  },
  reached: {
    [fieldVars.toolInk]: {
      default: null,
      ":hover": { default: null, [media.hover]: colors.foreground },
      ":focus-within": colors.foreground,
    },
  },
});

const styles = stylex.create({
  parts: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  // Words that do something, beside or under a field: quiet until reached
  // for, on one line, and flush with the field's own edge. Its box reaches
  // a space-1 past its words on each side, which its margin gives back, so
  // its keyboard ring stands as clear of the words as a button's of its
  // edge.
  action: {
    [iconVars.size]: size.iconSm,
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    alignSelf: "flex-start",
    flexShrink: 0,
    gap: space["1"],
    marginBlock: 0,
    marginInline: `calc(-1 * ${space["1"]})`,
    paddingBlock: 0,
    paddingInline: space["1"],
    borderWidth: 0,
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    backgroundColor: "transparent",
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: null,
        [media.hover]: {
          default: colors.foreground,
          ":disabled": colors.subtleForeground,
        },
      },
      ":is([aria-expanded=true])": colors.foreground,
      ":disabled": colors.subtleForeground,
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    whiteSpace: "nowrap",
    cursor: { default: "pointer", ":disabled": "not-allowed" },
  },
  inline: { alignSelf: "center" },
  // What takes away, not adds: as quiet until reached for, then the ink of
  // what it costs.
  destructive: {
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: null,
        [media.hover]: {
          default: colors.destructive,
          ":disabled": colors.subtleForeground,
        },
      },
      ":focus-visible": colors.destructive,
      ":disabled": colors.subtleForeground,
    },
  },
  // Beside a field's name, a size under it: there for whoever reaches for
  // it, never louder than the name it serves.
  compact: {
    [iconVars.size]: font.textXs,
    color: {
      default: fieldVars.toolInk,
      ":hover": {
        default: null,
        [media.hover]: {
          default: colors.foreground,
          ":disabled": colors.subtleForeground,
        },
      },
      ":is([aria-expanded=true])": colors.foreground,
      ":disabled": colors.subtleForeground,
    },
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  quiet: { display: "inline-flex", color: colors.mutedForeground },
  // A field's name and its info mark, the mark as quiet as a note.
  head: { [ghostVars.ink]: colors.mutedForeground, minWidth: 0 },
  // No taller than the line of words it stands in.
  mark: {
    display: "inline-flex",
    alignItems: "center",
    height: font.textSmLine,
  },
  // A field's name at its start and what is done with it at its end, on
  // the one line of its name: every field of a panel shares both edges.
  // Where a long name (German, French) leaves its tools no room, they wrap
  // under it rather than crush it.
  // Its own line is the name's, so a name set in a control of its own (a
  // name renamed where it stands) is no taller than one that is only read.
  headRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // What more there is to know of a field, said in the panel on a touch
  // screen: under its name, the panel's width, after the tools on the
  // name's line where it stands in one (`HeadRow`).
  note: {
    order: {
      default: null,
      [stylex.when.ancestor(":is(*)", headRowMarker)]: 1,
    },
    width: "100%",
  },
  // Its tools on the name's line, centred on it, a larger button standing
  // over the line's edges rather than pushing the field down.
  // At the line's end even where it has no name (a list's one item).
  tools: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    marginInlineStart: "auto",
    gap: space["2"],
    height: font.textSmLine,
  },
  // Its name over its fields, nearer them (12px) than they are to each
  // other (16px), and farther than a field's name is from its control (8px).
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  // Its cross flush with the right edge of the fields and words over it
  // (Leave empty, Done): the icon button's fill reaches past them, its
  // glyph does not, and its target stays a finger's.
  // Never narrowed: alone in a column sized to it, a button's own
  // `maxWidth` would take the margin from its width, and its round fill
  // with it.
  remove: {
    maxWidth: "none",
    marginInlineEnd: `calc((${size.iconSm} - ${size.controlXs}) / 2)`,
  },
});

/** A finger's pointer: a touch screen's, which has no hover. */
const COARSE = "(pointer: coarse)";

/**
 * What more there is to know of a field (`info`), behind its info mark.
 * Where a pointer can hover, the mark says it over its line (`InfoTip`). On
 * a touch screen a press on the mark shows it in the panel instead, as a
 * quiet note under the field's name (`shown`, which the field sets there),
 * so it never covers the panel's title, the field, or the panel's edge.
 */
export const useInfoNote = (
  info: ReactNode
): { note: InfoNote | undefined; shown: ReactNode } => {
  const coarse = useMediaQuery(COARSE);
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!coarse || info === undefined || info === null || info === "") {
    return { note: undefined, shown: null };
  }
  return {
    note: {
      id,
      open,
      onToggle: () => {
        setOpen(!open);
      },
    },
    shown: (
      <div hidden={!open} id={id} {...stylex.props(styles.note)}>
        <Text color="muted" size="sm">
          {info}
        </Text>
      </div>
    ),
  };
};

/**
 * A field's name, with what more there is to know of it behind a quiet
 * info mark after it (`info`): what a field is for is there for whoever
 * asks, so a panel reads as its names and controls. What a person must act
 * on (a problem, what is still needed) never goes there: it stays in view.
 * `children` stands for the name where it is a control's own label.
 */
export const FieldHead = ({
  label,
  info,
  children,
}: {
  label: string;
  info?: ReactNode;
  children?: ReactElement;
}) => {
  const { t } = useLingui();
  const about = useInfoNote(info);
  const name = children ?? (
    <Text as="span" color="default" size="sm" weight="medium">
      {label}
    </Text>
  );
  return info === undefined || info === "" ? (
    name
  ) : (
    <>
      <div {...stylex.props(styles.head)}>
        <WithInfo
          align="start"
          compact
          info={info}
          label={t`More about ${label}`}
          note={about.note}
          side="top"
        >
          {name}
        </WithInfo>
      </div>
      {about.shown}
    </>
  );
};

/**
 * An info mark on its own, as quiet as `FieldHead`'s, where what it is
 * about has no name of its own to stand beside (a formula). Where a pointer
 * can hover, what it says opens over its line, from the mark's start:
 * never over the field under it nor the tools at the line's end (Insert
 * data). On a touch screen it shows `about`'s note (`useInfoNote`), which
 * its holder sets under the line.
 */
export const InfoMark = ({
  label,
  about,
  children,
}: {
  label: string;
  about: InfoNote | undefined;
  children: ReactNode;
}) => (
  <span {...stylex.props(styles.head, styles.mark)}>
    <InfoTip align="start" compact label={label} note={about} side="top">
      {children}
    </InfoTip>
  </span>
);

/** A field's head: its name (`head`), and what is done with it at the end of that line (`tools`). */
export const HeadRow = ({
  head,
  tools,
}: {
  head: ReactNode;
  tools?: ReactNode;
}) => (
  <div {...stylex.props(styles.headRow, headRowMarker)}>
    {head}
    {tools === undefined || tools === null ? null : (
      <span {...stylex.props(styles.tools)}>{tools}</span>
    )}
  </div>
);

/**
 * The name over a group of fields, each with a name of its own (what a
 * step gives back, what it prepares): smaller and quieter than theirs, so
 * the two never read as one level.
 */
const SectionHead = ({ label }: { label: string }) => (
  <Text as="div" color="muted" size="xs" weight="medium">
    {label}
  </Text>
);

/** A group of fields under their `SectionHead`, which stands nearer them than they stand to each other; what is done with them all (`tools`) at that line's end. */
export const Section = ({
  label,
  tools,
  children,
}: {
  label: string;
  tools?: ReactNode;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.section)}>
    <HeadRow head={<SectionHead label={label} />} tools={tools} />
    {children}
  </div>
);

/**
 * A field of several controls, as a group of its name: each control says
 * its own with an `aria-label`. Damsko's `Field` is for one control, and
 * gives every one in it the field's name in place of its own. What more
 * there is to know of it is behind the info mark beside its name, and what
 * is done with it (`tools`: Insert data) at that line's end.
 */
export const FieldParts = ({
  label,
  description,
  tools,
  children,
}: {
  label: string;
  description?: string;
  tools?: ReactNode;
  children: ReactNode;
}) => (
  <fieldset aria-label={label} {...stylex.props(toolInk.reached, styles.parts)}>
    <HeadRow
      head={<FieldHead info={description} label={label} />}
      tools={tools}
    />
    {children}
  </fieldset>
);

/**
 * What adds to a field: one more under what is there (someone, a rule, a
 * detail), or data among its words; or, `compact` in a field's head, what
 * changes it there (Insert data, Leave empty). The same quiet words
 * everywhere in a panel. A menu or a list may open from it.
 */
export const AddButton = ({
  children,
  icon = PlusIcon,
  inline = false,
  compact = false,
  destructive = false,
  ...rest
}: Omit<ComponentProps<"button">, "type" | "className" | "style"> & {
  children: string;
  icon?: IconData;
  /** It stands on a line with others, in the middle of it, not on one of its own. */
  inline?: boolean;
  /** It stands in a field's head, beside its name: a size under it. */
  compact?: boolean;
  /** It takes away (Return nothing): reached for, it turns the ink of what it costs. */
  destructive?: boolean;
}) => (
  <button
    type="button"
    {...rest}
    {...stylex.props(
      styles.action,
      inline && styles.inline,
      compact && styles.compact,
      destructive && styles.destructive,
      tapTargetAfter,
      focusRing
    )}
  >
    <Icon icon={icon} />
    {children}
  </button>
);

/** Takes one out (`label` says which), quietly, at the end of its row. */
export const RemoveButton = ({
  label,
  locked,
  onRemove,
}: {
  label: string;
  locked: boolean;
  onRemove: () => void;
}) => (
  <Button
    aria-label={label}
    disabled={locked}
    onClick={onRemove}
    size="icon-xs"
    style={styles.remove}
    type="button"
    variant="ghost"
  >
    <span {...stylex.props(styles.quiet)}>
      <Icon icon={XIcon} />
    </span>
  </Button>
);

/** What a step can't do without and isn't given yet, by name; nothing where it has it all. */
export const Missing = ({ labels }: { labels: readonly string[] }) => {
  const { t } = useLingui();
  const names = formatList([...labels]);
  return labels.length === 0 ? null : (
    <Text color="muted" size="sm">
      {t`Still needed before it can run: ${names}.`}
    </Text>
  );
};
