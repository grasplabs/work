/**
 * What changed in a release, compared with another, for a person to read
 * (apps/deployer/src/releases/queries.ts, `ReleaseChanges`): a sentence saying compared
 * with what, then each change as its pull request's title, the newest
 * first, grouped into New, Fixes and Other when every title says which it
 * is, and the first few shown with the rest a click away. On a release's
 * page, and, as a short list of the first few, in the confirmation before
 * a change to Stable (src/admin/change-dialog.tsx).
 */
import type { ReleaseChanges } from "@grasp-os/shared/deployer/releases";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { capitalized } from "./words.ts";

const styles = stylex.create({
  list: { display: "flex", flexDirection: "column", gap: space["2"] },
  // A short list inside a dialog: a line a change, close together.
  lines: { display: "flex", flexDirection: "column", gap: space["1"] },
});

/** How many changes show before "Show N more". */
const shownFirst = 6;

/** A pull request's title as its commit has it: `type(scope)!: words (#123)`. */
const conventional = /^(?<type>[a-z]+)(?:\([^)]*\))?!?:\s+(?<words>.+)$/u;

type Group = "New" | "Fixes" | "Other";

/** The group a conventional title's type puts it in. */
const groupOf = (type: string): Group => {
  if (type === "feat") {
    return "New";
  }
  return type === "fix" ? "Fixes" : "Other";
};

/** What `changes` says first: compared with what, and how far its list goes. */
export const changesSentence = (
  changes: ReleaseChanges,
  comparedWith: string
): string => {
  if (changes.direction === "unknown") {
    return "Can’t tell what this changes: the two releases don’t list each other.";
  }
  if (changes.direction === "removes") {
    return `This takes away what came after ${changes.since ?? "it"}:`;
  }
  if (changes.commits.length === 0) {
    return changes.complete
      ? `Nothing new compared with ${comparedWith}.`
      : "Its changes aren’t listed: it was built before releases listed them.";
  }
  if (changes.since === null) {
    return "What it holds, the newest first:";
  }
  return changes.complete
    ? `Compared with ${comparedWith}:`
    : `Compared with ${comparedWith}, as far as it lists (older changes may be missing):`;
};

/** One change, as a person reads it. */
interface Change {
  key: string;
  title: string;
  group: Group | null;
}

/**
 * `changes`' titles as they're shown: grouped, without the type the group
 * already says, when every one is conventional and more than one group
 * has some; otherwise as written.
 */
const changesOf = (changes: ReleaseChanges): Change[] => {
  const parsed = changes.commits.map(({ commit, subject }) => ({
    commit,
    subject,
    match: conventional.exec(subject)?.groups,
  }));
  const groups = new Set(
    parsed.map(({ match }) =>
      match === undefined ? null : groupOf(match.type ?? "")
    )
  );
  const grouped = !groups.has(null) && groups.size > 1;
  return parsed.map(({ commit, subject, match }) => {
    if (!grouped || match === undefined) {
      return { key: commit, title: subject, group: null };
    }
    const words = match.words ?? subject;
    return {
      key: commit,
      title: capitalized(words),
      group: groupOf(match.type ?? ""),
    };
  });
};

/** `list` as rows, under its group's name when it has one. */
const Rows = ({ list }: { list: readonly Change[] }) => (
  <ItemGroup>
    {list.map(({ key, title }) => (
      <Item key={key} size="xs">
        <ItemContent>
          <ItemTitle>{title}</ItemTitle>
        </ItemContent>
      </Item>
    ))}
  </ItemGroup>
);

/** `list` as lines of text, close together: the short list a dialog shows. */
const Lines = ({ list }: { list: readonly Change[] }) => (
  <div {...stylex.props(styles.lines)}>
    {list.map(({ key, title }) => (
      <Text key={key} size="sm">
        {title}
      </Text>
    ))}
  </div>
);

/** `list` in New, Fixes and Other, when grouped; as it is otherwise. Rows, or lines when `short`. */
const Grouped = ({
  list,
  short = false,
}: {
  list: readonly Change[];
  short?: boolean;
}) => {
  const Each = short ? Lines : Rows;
  if (list.every(({ group }) => group === null)) {
    return <Each list={list} />;
  }
  return (
    <>
      {(["New", "Fixes", "Other"] as const).map((group) => {
        const inGroup = list.filter((change) => change.group === group);
        return inGroup.length === 0 ? null : (
          <div
            key={group}
            {...stylex.props(short ? styles.lines : styles.list)}
          >
            <Text color="muted" size="xs" weight="medium">
              {group}
            </Text>
            <Each list={inGroup} />
          </div>
        );
      })}
    </>
  );
};

/**
 * What changed, compared with `comparedWith` (such as "26.11.39, which
 * Stable runs now"): its sentence, then its changes, the first few shown.
 * With `limit`, a short list: at most that many, as lines, and "and N
 * more" for the rest, which the release's own page shows.
 */
export const ReleaseChangesList = ({
  changes,
  comparedWith,
  limit,
}: {
  changes: ReleaseChanges;
  comparedWith: string;
  limit?: number;
}) => {
  const list = changesOf(changes);
  const first = list.slice(0, limit ?? shownFirst);
  const more = list.slice(limit ?? shownFirst);
  if (limit !== undefined) {
    return (
      <div {...stylex.props(styles.lines)}>
        <Text size="sm">{changesSentence(changes, comparedWith)}</Text>
        {first.length === 0 ? null : <Grouped list={first} short />}
        {more.length === 0 ? null : (
          <Text color="muted" size="sm">{`and ${more.length} more`}</Text>
        )}
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.list)}>
      <Text size="sm">{changesSentence(changes, comparedWith)}</Text>
      {first.length === 0 ? null : <Grouped list={first} />}
      {more.length === 0 ? null : (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button size="xs" variant="ghost">
              {`Show ${more.length} more`}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Grouped list={more} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
};
