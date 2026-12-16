import { MessageAfter } from "@grasp-os/ui/components/message";
import { Icon, LinkIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { tileEdge } from "@grasp-os/ui/lib/styles";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { brands, isBrand } from "../connections/brands.ts";
import { formatList } from "../format.ts";

// What the chat's answers drew on, as one quiet line under the last
// answer's words (thread.tsx): the marks of the connections core says the
// chat read from, then their names, as the Connectors page gives them.
// Only what core reports: the page never guesses a source, and never shows
// one's ID. It is the chat's whole provenance, which core keeps for the
// chat, not per answer.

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
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    overflowWrap: "anywhere",
  },
  words: { minWidth: 0 },
  marks: { display: "inline-flex", flexShrink: 0 },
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

/**
 * The names of the connections `ids` as one list, those the page has no
 * name for (its list was refused, or one is gone since) as how many, last:
 * never by an ID.
 */
export const useSourceList = (
  ids: readonly string[],
  names: ReadonlyMap<string, SourceName>
): string => {
  const { t } = useLingui();
  const known = ids.flatMap((id) => names.get(id)?.name ?? []);
  const unknown = ids.length - known.length;
  return formatList([
    ...known,
    ...(unknown === 0
      ? []
      : [
          t({
            message: plural(unknown, {
              one: "a connection",
              other: "# connections",
            }),
            comment:
              "Connections an answer read from that the page has no name for, as the last item of the list in “From {list}” or “Read from {sources}”.",
          }),
        ]),
  ]);
};

/** What the chat read, under its last answer's words: “From Gmail and Linear”. */
export const ChatSources = ({
  sources,
  names,
}: {
  sources: readonly string[];
  names: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const list = useSourceList(sources, names);
  return sources.length === 0 ? null : (
    <MessageAfter>
      <div data-slot="chat-sources" {...stylex.props(styles.line)}>
        <SourceMarks names={names} sources={sources} />
        <span {...stylex.props(styles.words)}>
          {t({
            message: `From ${list}`,
            comment:
              "Under an answer: the outside systems it read from; {list} is their names, such as “Gmail and Linear”.",
          })}
        </span>
      </div>
    </MessageAfter>
  );
};
