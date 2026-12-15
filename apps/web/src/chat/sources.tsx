import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Icon, LinkIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing, tapTarget, tileEdge } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";

import { brands, isBrand } from "../connections/brands.ts";

// What the chat's answers drew on, in the last answer's row of actions
// (thread.tsx), as ChatGPT has it: the connections core says the chat read
// from, their marks in a small pile with how many, or the one by its name.
// It opens a menu of their names, as the Connectors page gives them, each
// opening that page. Only what core reports: the page never guesses a
// source, and never shows one's ID. It is the chat's whole provenance,
// which core keeps for the chat, not per answer.

/** A source the chat read, as the page names it. */
export interface SourceName {
  name: string;
  /** Its provider's ID, which picks the product's own mark for it. */
  provider: string;
  /** Where core serves its catalog entry's logo (`CatalogEntry.logo`), if it has one. */
  logo: string | null;
}

/**
 * A source's mark: the product's own for its provider, by that ID exactly
 * (brands.ts, as provider-mark.tsx picks it), else a link's.
 */
const markOf = (source: SourceName | undefined): IconData =>
  source !== undefined && isBrand(source.provider)
    ? brands[source.provider].logo
    : LinkIcon;

/** The pile's marks: a few read well. */
const pileMarks = 3;

const mark = space["5"];

const styles = stylex.create({
  // As small and quiet as the actions beside it.
  sources: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    height: size.controlSm,
    margin: 0,
    paddingBlock: 0,
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["3"],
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
      ":is([data-open])": colors.foreground,
    },
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    whiteSpace: "nowrap",
    cursor: "pointer",
    transitionProperty: "background-color, color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  marks: { display: "inline-flex" },
  mark: {
    [iconVars.size]: space["3"],
    [iconVars.stroke]: size.iconStroke,
    position: "relative",
    display: "inline-grid",
    placeItems: "center",
    width: mark,
    height: mark,
    marginInlineStart: {
      default: `calc(-1 * ${space["1"]} - ${space["1"]} / 2)`,
      ":first-child": 0,
    },
    borderRadius: "50%",
    backgroundColor: colors.card,
    color: colors.bodyForeground,
  },
});

/** The sources' marks, the first few, each a small round over the one before. */
export const SourceMarks = ({
  sources,
  names,
}: {
  sources: readonly string[];
  names: ReadonlyMap<string, SourceName>;
}) => (
  <span aria-hidden="true" {...stylex.props(styles.marks)}>
    {sources.slice(0, pileMarks).map((id) => (
      <span key={id} {...stylex.props(styles.mark, tileEdge)}>
        <Icon icon={markOf(names.get(id))} />
      </span>
    ))}
  </span>
);

export const ChatSources = ({
  sources,
  names,
}: {
  sources: readonly string[];
  names: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const open = () => {
    void navigate({ to: "/connectors", search: {} });
  };
  const count = sources.length;
  const [only, ...others] = sources;
  if (only === undefined) {
    return null;
  }
  const one = others.length === 0 ? names.get(only) : undefined;
  // The only one, by its name: the press is its way to the Connectors page.
  if (one !== undefined) {
    const { name } = one;
    return (
      <button
        aria-label={t({
          message: `Source: ${name}`,
          comment:
            "The one outside system an answer read from, under the answer; {name} is its name, such as Gmail.",
        })}
        onClick={open}
        type="button"
        {...stylex.props(styles.sources, focusRing)}
      >
        <span aria-hidden="true" {...stylex.props(tapTarget)} />
        <SourceMarks names={names} sources={sources} />
        {name}
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" {...stylex.props(styles.sources, focusRing)}>
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          <SourceMarks names={names} sources={sources} />
          {t`${plural(count, { one: "# source", other: "# sources" })}`}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {sources.map((id) => {
          const source = names.get(id);
          // One Grasp can't name (its list was refused, or it is gone
          // since): said so, never by its ID, and nothing to open.
          return source === undefined ? (
            <DropdownMenuItem disabled icon={LinkIcon} key={id}>
              {t`Unknown source`}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem icon={markOf(source)} key={id} onSelect={open}>
              {source.name}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
