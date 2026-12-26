import { Button } from "@grasp-os/ui/components/button";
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
import { useId } from "react";
import type { ComponentProps, ReactNode } from "react";

import { formatList } from "../format.ts";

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
  // for, on one line, and flush with the field's own edge.
  action: {
    [iconVars.size]: size.iconSm,
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    alignSelf: "flex-start",
    flexShrink: 0,
    gap: space["1"],
    margin: 0,
    padding: 0,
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
  quiet: { display: "inline-flex", color: colors.mutedForeground },
});

/**
 * A field of several controls, as a group of its name: each control says
 * its own with an `aria-label`. Damsko's `Field` is for one control, and
 * gives every one in it the field's name in place of its own.
 */
export const FieldParts = ({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <fieldset
      aria-describedby={description === undefined ? undefined : id}
      aria-label={label}
      {...stylex.props(styles.parts)}
    >
      <Text as="div" size="sm" weight="medium">
        {label}
      </Text>
      {children}
      {description === undefined ? null : (
        <Text color="muted" id={id} size="sm">
          {description}
        </Text>
      )}
    </fieldset>
  );
};

/**
 * What adds to a field: one more under what is there (someone, a rule, a
 * detail), or data among its words. The same quiet words everywhere in a
 * panel. A menu or a list may open from it.
 */
export const AddButton = ({
  children,
  icon = PlusIcon,
  inline = false,
  ...rest
}: Omit<ComponentProps<"button">, "type" | "className" | "style"> & {
  children: string;
  icon?: IconData;
  /** It stands on a line with others, in the middle of it, not on one of its own. */
  inline?: boolean;
}) => (
  <button
    type="button"
    {...rest}
    {...stylex.props(
      styles.action,
      inline && styles.inline,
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
