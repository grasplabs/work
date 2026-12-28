import { Badge } from "@grasp-os/ui/components/badge";
import { MessageAfter } from "@grasp-os/ui/components/message";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatList } from "../../format.ts";
import { ConnectionMark } from "../connection-mark.tsx";

// Core reports what the whole chat read, so the sources stand under its
// last answer. A connection the page cannot name stays anonymous.

/** A source the chat read, as the page names it. */
export interface SourceName {
  name: string;
  /** Its provider's ID, which picks the product's own mark for it. */
  provider: string;
  /** Where core serves its catalog entry's logo (`CatalogEntry.logo`), if it has one. */
  logo: string | null;
}

const styles = stylex.create({
  chips: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  listItem: {
    minWidth: 0,
  },
  // A logo is a picture, which Badge has no place for: in its words.
  marked: {
    display: "inline-flex",
    alignItems: "center",
    verticalAlign: "middle",
    gap: space["1"],
  },
});

/** The same names for the chips and the step details, with unnamed connections counted last. */
const sourcesOf = (
  ids: readonly string[],
  names: ReadonlyMap<string, SourceName>
) => {
  const known = ids.flatMap((id) => {
    const source = names.get(id);
    return source === undefined ? [] : [{ id, source }];
  });
  return { known, unknown: ids.length - known.length };
};

export const useSourceList = (
  ids: readonly string[],
  names: ReadonlyMap<string, SourceName>
): string => {
  const { t } = useLingui();
  const { known, unknown } = sourcesOf(ids, names);
  const list = known.map(({ source }) => source.name);
  if (unknown > 0) {
    list.push(
      t({
        message: plural(unknown, {
          one: "a connection",
          other: "# connections",
        }),
        comment:
          "Connections the page cannot name, last in “Read from {sources}”.",
      })
    );
  }
  return formatList(list);
};

const SourceChip = ({
  source,
  name,
}: {
  source?: SourceName;
  name: string;
}) => (
  <li {...stylex.props(styles.listItem)}>
    <Badge size="sm" variant="outline">
      <span {...stylex.props(styles.marked)}>
        <ConnectionMark source={source} />
        {name}
      </span>
    </Badge>
  </li>
);

export const ChatSources = ({
  sources,
  names,
}: {
  sources: readonly string[];
  names: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const { known, unknown } = sourcesOf(sources, names);
  return sources.length === 0 ? null : (
    <MessageAfter>
      <ul
        aria-label={t`Sources`}
        data-slot="chat-sources"
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(styles.chips)}
      >
        {known.map(({ id, source }) => (
          <SourceChip key={id} source={source} name={source.name} />
        ))}
        {unknown === 0 ? null : (
          <SourceChip
            name={t({
              message: plural(unknown, {
                one: "a connection",
                other: "# connections",
              }),
              context:
                "a standalone chip listing an unnamed source under an answer",
            })}
          />
        )}
      </ul>
    </MessageAfter>
  );
};
