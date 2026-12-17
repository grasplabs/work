import { Badge } from "@grasp-os/ui/components/badge";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { listStyles } from "../home/home-list-styles.ts";
import { items } from "./fixtures.ts";
import type { Bundle, LookItem, Mail } from "./fixtures.ts";
import {
  draftsOf,
  mailWords,
  outcomeKind,
  progressWords,
  workWords,
} from "./look-state.ts";
import type { Look } from "./look-state.ts";
import { layout } from "./look-styles.ts";
import { OutcomeMark } from "./mail.tsx";
import { TeammateOrb } from "./teammate-card.tsx";

// Home's list beside the card: what it is on one line, and who or how much
// on a quiet one under it.

const styles = stylex.create({
  // A phone has no room for the longest name on one line, so it goes on to
  // a second; inline, its strike runs through both.
  title: {
    display: { default: "block", [media.maxSm]: "inline" },
    whiteSpace: { default: "nowrap", [media.maxSm]: "normal" },
  },
});

const firstNames = (names: readonly string[]): string =>
  new Intl.ListFormat("en-GB").format(
    names.map((name) => name.split(" ")[0] ?? name)
  );

/** What a row says: its name, the line under it, and how much or by when at its end. */
const rowOf = (
  look: Look,
  item: LookItem
): { title: string; under: string; end?: string; pressing?: boolean } => {
  const left = look.left(item);
  switch (item.kind) {
    case "bundle": {
      const { waiting } = draftsOf(look, item);
      return {
        title: item.title,
        under: left
          ? progressWords(look, item)
          : firstNames(waiting.map(({ from }) => from)),
        ...(left ? {} : { end: `${waiting.length} left` }),
      };
    }
    case "mail": {
      return {
        title: item.subject,
        under: left ? mailWords(look, item) : `${item.from} · ${item.company}`,
        ...(left || item.due === undefined
          ? {}
          : { end: item.due, pressing: true }),
      };
    }
    case "teammate": {
      return {
        title: `${item.name} · ${item.role}`,
        under: workWords(look, item),
      };
    }
    default: {
      return item satisfies never;
    }
  }
};

const mailsOf = (item: Bundle | Mail): readonly Mail[] =>
  item.kind === "bundle" ? item.drafts : [item];

/** Whether an item is finished: what was only put off comes back, so it isn't struck through. */
const isFinished = (look: Look, item: LookItem): boolean =>
  look.left(item) &&
  (item.kind === "teammate" || outcomeKind(look, mailsOf(item)) !== "snoozed");

const RowMark = ({ look, item }: { look: Look; item: LookItem }) => {
  if (look.left(item)) {
    return (
      <span {...stylex.props(listStyles.tick)}>
        {item.kind === "teammate" ? (
          <CompletionCheckmark />
        ) : (
          <OutcomeMark look={look} mails={mailsOf(item)} />
        )}
      </span>
    );
  }
  return item.kind === "teammate" ? (
    <span {...stylex.props(layout.orb)}>
      <TeammateOrb look={look} teammate={item} />
    </span>
  ) : (
    <ProviderMark id="gmail" logo={null} name="Gmail" />
  );
};

const LookRow = ({
  look,
  item,
  selected,
  onItem,
}: {
  look: Look;
  item: LookItem;
  selected: boolean;
  onItem: (id: string) => void;
}) => {
  const { title, under, end, pressing = false } = rowOf(look, item);
  return (
    <li>
      <Item active={selected} asChild showChevron={false} size="sm">
        <button
          aria-current={selected ? "true" : undefined}
          onClick={() => {
            onItem(item.id);
          }}
          type="button"
        >
          <ItemMedia>
            <RowMark item={item} look={look} />
          </ItemMedia>
          <ItemContent style={layout.grow}>
            <ItemTitle>
              <span
                {...stylex.props(
                  listStyles.rowTitle,
                  listStyles.rowChosen,
                  styles.title,
                  isFinished(look, item) && listStyles.struck
                )}
              >
                {title}
              </span>
            </ItemTitle>
            <Text
              as="span"
              color="muted"
              size="sm"
              style={layout.inline}
              truncate
            >
              {under}
            </Text>
          </ItemContent>
          {end === undefined ? null : (
            <Badge size="sm" variant={pressing ? "warning" : "default"}>
              {end}
            </Badge>
          )}
        </button>
      </Item>
    </li>
  );
};

export const LookList = ({
  look,
  selected,
  onItem,
}: {
  look: Look;
  selected: string;
  onItem: (id: string) => void;
}) => (
  <ul
    aria-label="What waits on you"
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(listStyles.list, listStyles.listOutset)}
  >
    {items.map((item) => (
      <LookRow
        item={item}
        key={item.id}
        look={look}
        onItem={onItem}
        selected={item.id === selected}
      />
    ))}
  </ul>
);
