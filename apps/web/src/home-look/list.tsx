import { Badge } from "@grasp-os/ui/components/badge";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { listStyles } from "../home/home-list-styles.ts";
import { items } from "./fixtures.ts";
import type { LookItem } from "./fixtures.ts";
import type { Look } from "./look-state.ts";
import { LeftMark, readyWords, TeammateOrb } from "./parts.tsx";

// Home's list beside the card, one line a row: the same for directions 1,
// 2 and 4, so what is compared there is the card. The desk (3) has a list
// of its own.

const styles = stylex.create({
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  // The Orb in its canvas's own air: its ball as wide as a row's tile.
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
  who: { color: colors.foreground },
});

const LookTile = ({ look, item }: { look: Look; item: LookItem }) =>
  item.kind === "mail" ? (
    <ProviderMark id="gmail" logo={null} name="Gmail" />
  ) : (
    <span {...stylex.props(styles.orb)}>
      <TeammateOrb look={look} teammate={item} />
    </span>
  );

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
  const left = look.left(item);
  const who = item.kind === "mail" ? item.from : `${item.name} · ${item.role}`;
  const what = item.kind === "mail" ? item.subject : readyWords(look, item);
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
            {left ? (
              <span {...stylex.props(listStyles.tick)}>
                <LeftMark item={item} look={look} />
              </span>
            ) : (
              <LookTile item={item} look={look} />
            )}
          </ItemMedia>
          <ItemContent style={styles.grow}>
            <ItemTitle>
              <span
                {...stylex.props(
                  listStyles.rowTitle,
                  selected && listStyles.rowChosen,
                  left && listStyles.struck
                )}
              >
                <span {...stylex.props(!left && styles.who)}>{who}</span>
                {"\u2002"}
                {left && item.kind === "teammate" ? item.about : what}
              </span>
            </ItemTitle>
          </ItemContent>
          {item.kind === "mail" && item.due !== undefined && !left ? (
            <Badge size="sm" variant="warning">
              {item.due}
            </Badge>
          ) : null}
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
