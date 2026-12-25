import type { Card as DraftCard, Preview } from "@grasp-os/shared/teammates";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  BrainIcon,
  Icon,
  PaperclipIcon,
  SearchIcon,
  StickyNoteIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { BookOpen02Icon } from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatDate } from "../format.ts";
import { look } from "./look-styles.ts";

// What a draft rests on, each a small pill by its name, a press away from
// the very words it was read from.

const styles = stylex.create({
  list: { gap: space["2"], flexDirection: "row", flexWrap: "wrap" },
  one: { maxWidth: "100%", minWidth: 0 },
  source: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    maxWidth: "100%",
    minHeight: size.controlXs,
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.border },
      ":is([aria-expanded=true])": colors.border,
    },
    borderRadius: radius.full,
    backgroundColor: `color-mix(in oklab, ${colors.mint} 28%, transparent)`,
    transitionProperty: "border-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Given with it, and not what it was written from.
  unused: { backgroundColor: "transparent", borderColor: colors.border },
  excerpt: {
    display: "block",
    maxHeight: "14rem",
    overflowY: "auto",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
});

const icons = {
  passage: BookOpen02Icon,
  memory: BrainIcon,
  reference: PaperclipIcon,
  found: SearchIcon,
  skill: ZapIcon,
  fact: StickyNoteIcon,
} as const satisfies Record<Preview["kind"], unknown>;

export const Sources = ({ sources }: Pick<DraftCard, "sources">) => {
  const { t } = useLingui();
  const kinds = {
    passage: t`Company document`,
    memory: t`The Brain`,
    reference: t`Attached file`,
    found: t`Looked up in your apps`,
  };
  const sourceOf = (item: Preview) => {
    const { name } = item;
    if (item.kind === "skill") {
      return t`Skill: ${name}`;
    }
    if (item.kind === "fact") {
      const date = formatDate(item.at);
      return t`Kept about them, ${date}`;
    }
    return name ?? kinds[item.kind];
  };
  // Of what it found by itself, only what it used; of what it was given, all, and which it left.
  const shown = sources
    .filter(({ cited, kind }) => cited || kind === "reference")
    .toSorted((a, b) => Number(b.cited) - Number(a.cited));
  return shown.length === 0 ? null : (
    <ul
      aria-label={t`What it rests on`}
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(look.list, styles.list)}
    >
      {shown.map((item) => {
        const { index, kind, excerpt, cited } = item;
        const source = sourceOf(item);
        const says = cited ? source : t`${source}, not used`;
        return (
          <li key={index} {...stylex.props(styles.one)}>
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  {...stylex.props(
                    look.press,
                    look.tiny,
                    styles.source,
                    !cited && styles.unused,
                    focusRing
                  )}
                >
                  <span {...stylex.props(look.quietIcon)}>
                    <Icon icon={icons[kind]} />
                  </span>
                  <span {...stylex.props(look.line)}>{says}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent>
                <PopoverHeader>
                  <PopoverTitle>{says}</PopoverTitle>
                  <PopoverDescription>
                    <span {...stylex.props(styles.excerpt)}>
                      {excerpt === "" ? t`Nothing was found.` : excerpt}
                    </span>
                  </PopoverDescription>
                </PopoverHeader>
              </PopoverContent>
            </Popover>
          </li>
        );
      })}
    </ul>
  );
};
