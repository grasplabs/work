import { Button } from "@grasp-os/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, tapTargetAfter } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps, ReactNode } from "react";

// More about a part of a page behind an info mark beside its title or a
// setting's label: what it shows, who can see it, why. An icon-only ghost
// Button named by `aria-label`, its words in a Tooltip that opens on hover,
// focus and a press (`toggleable`), so a tap on a phone shows them too, as
// Damsko's Tooltip docs compose an info mark. A dense panel's field, on a
// touch screen, says it in the panel instead (`note`): a tooltip opened by a
// finger covers what is under it until the next tap, and in a narrow panel
// that is the field it is about. The mark stands after the
// title, never inside it: a heading's or a label's name is all the words in
// it, so a mark inside would join the card's heading ("Owner More about the
// owner") or the control's name ("Made for More about this section"). The
// Apps, workflows, settings, agents and Connectors pages share this one.

const styles = stylex.create({
  // The title and its mark on one line, centred on each other; where the
  // title takes the line's width (a card beside the docked chat), the mark
  // goes under it, as #2503's, and the title keeps its words whole.
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space[1],
    rowGap: space[2],
    minWidth: 0,
  },
  // Beside a card's title, a space-2 from it, as #2503's section header
  // sets its title row; beside a label, a space-1, as its setting row.
  ofTitle: { columnGap: space[2] },
  // Beside a label the mark keeps to the label's line, and a long label
  // wraps its words before it, as #2503's setting row keeps them.
  ofLabel: { flexWrap: "nowrap" },
  // A box no taller than the title's line: the button may be taller, the
  // row never is.
  mark: {
    display: "inline-flex",
    alignItems: "center",
    height: font.textSmLine,
  },
  // Beside a field's name in a dense panel: the mark as large as the
  // name's words and its fill no taller than their line, its target a
  // finger's all the same.
  compact: {
    [iconVars.size]: font.textSm,
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: font.textSmLine,
    height: font.textSmLine,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
      ":is([data-open])": colors.accent,
    },
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
      ":focus-visible": colors.foreground,
      ":is([data-open])": colors.foreground,
    },
    cursor: "pointer",
  },
});

type Placement = Pick<ComponentProps<typeof TooltipContent>, "side" | "align">;

/** A mark that shows its words in the page, under its line, rather than over it: the note's `id`, whether it shows, and what shows or hides it. */
export interface InfoNote {
  id: string;
  open: boolean;
  onToggle: () => void;
}

/**
 * The info mark: `children` said on hover, focus and a press; `label` names
 * it for a screen reader. `side` and `align` place what it says where it
 * covers nothing that matters (over a field's name, from its start, clear
 * of the field under it); `compact` is the mark of a dense panel's field.
 * With a `note`, the mark (a compact one) only shows and hides that note,
 * which its holder sets in the page under its line, and says nothing itself.
 */
export const InfoTip = ({
  label,
  side,
  align,
  compact = false,
  note,
  children,
}: Placement & {
  label?: string;
  compact?: boolean;
  note?: InfoNote | undefined;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const name = label ?? t`More about this section`;
  if (note !== undefined) {
    return (
      <button
        aria-controls={note.id}
        aria-expanded={note.open}
        aria-label={name}
        data-open={note.open ? "" : undefined}
        onClick={() => {
          note.onToggle();
        }}
        type="button"
        {...stylex.props(styles.compact, tapTargetAfter, focusRing)}
      >
        <Icon icon={InfoIcon} />
      </button>
    );
  }
  return (
    <Tooltip toggleable>
      <TooltipTrigger asChild>
        {compact ? (
          <button
            aria-label={name}
            type="button"
            {...stylex.props(styles.compact, tapTargetAfter, focusRing)}
          >
            <Icon icon={InfoIcon} />
          </button>
        ) : (
          <Button aria-label={name} size="icon-xs" variant="ghost">
            <Icon icon={InfoIcon} />
          </Button>
        )}
      </TooltipTrigger>
      <TooltipContent align={align} side={side}>
        {children}
      </TooltipContent>
    </Tooltip>
  );
};

/**
 * A title or a label (`children`: a CardTitle, a FieldLabel) with its info
 * mark after it (`info`, `label` as `InfoTip`'s), outside it, so the
 * heading or the control it names keeps its own words.
 */
export const WithInfo = ({
  children,
  info,
  label,
  of = "label",
  ...mark
}: Placement & {
  children: ReactNode;
  info: ReactNode;
  label?: string;
  /** What it stands beside: a label's (a field's, a setting's), or a card's title. */
  of?: "label" | "title";
  /** The mark of a dense panel's field (`InfoTip`'s). */
  compact?: boolean;
  /** Where the mark shows a note in the page (`InfoTip`'s). */
  note?: InfoNote | undefined;
}) => (
  <div
    {...stylex.props(
      styles.row,
      of === "title" ? styles.ofTitle : styles.ofLabel
    )}
  >
    {children}
    <span {...stylex.props(styles.mark)}>
      <InfoTip {...mark} {...(label === undefined ? {} : { label })}>
        {info}
      </InfoTip>
    </span>
  </div>
);
