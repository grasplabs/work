import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon, PlusIcon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { focusRingInset, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import { hueStyles } from "./character-hues.ts";
import { look } from "./look-styles.ts";
import { lineOf, Primary } from "./parts.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import type { Cadence, Teammate, TeammatesPage } from "./teammates.ts";

// The list at the start of `/agents-look`: the person's teammates as a
// messenger lists people, each with what it says of itself now and a dot
// where it waits for a yes; over it the search, a new one, and the way to
// the directory and the company.

const styles = stylex.create({
  rail: {
    boxSizing: "border-box",
    minHeight: 0,
    height: "100%",
    gap: space["3"],
    paddingBlockStart: space["3"],
  },
  head: { paddingInline: space["3"], gap: space["2"] },
  // The two halves of the switch share the rail's width.
  ways: { width: "100%" },
  way: { flexGrow: 1, flexBasis: 0 },
  scroll: {
    position: "relative",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    scrollbarWidth: "none",
    gap: space["4"],
    paddingInline: space["2"],
    paddingBlockEnd: space["4"],
  },
  group: { gap: space["1"] },
  groupName: { paddingInline: space["2"] },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    padding: space["2"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  chosen: { backgroundColor: colors.accentActive },
  words: { gap: "0.125rem" },
  time: { flexShrink: 0, marginInlineStart: "auto" },
  none: { marginInline: space["2"] },
});

const ways = ["teammates", "directory", "company"] as const;
export type Way = (typeof ways)[number];

const groups: readonly { cadence: Cadence; name: string }[] = [
  { cadence: "active", name: "Active" },
  { cadence: "daily", name: "Daily" },
  { cadence: "weekly", name: "Weekly" },
];

const Row = ({
  teammate,
  selected,
  onChoose,
}: {
  teammate: Teammate;
  selected: boolean;
  onChoose: () => void;
}) => {
  const { name, look: drawn, mood, primary, thread, waiting } = teammate;
  const last = thread.at(-1);
  const now = useMinute();
  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        onClick={onChoose}
        type="button"
        {...stylex.props(
          look.press,
          look.lights,
          styles.row,
          selected && styles.chosen,
          focusRingInset
        )}
      >
        <TeammateAvatar look={drawn} mood={mood} />
        <span {...stylex.props(look.stack, look.grow, styles.words)}>
          <span {...stylex.props(look.row)}>
            <span {...stylex.props(look.line, look.small, look.medium)}>
              {name}
            </span>
            {primary ? <Primary /> : null}
            {last === undefined ? null : (
              <time
                dateTime={last.at}
                {...stylex.props(look.tiny, look.muted, styles.time)}
              >
                {mailTime(last.at, now)}
              </time>
            )}
          </span>
          <span {...stylex.props(look.row)}>
            <span
              {...stylex.props(look.line, look.grow, look.tiny, look.muted)}
            >
              {lineOf(teammate)}
            </span>
            {waiting > 0 && mood !== "paused" ? (
              <span
                aria-hidden="true"
                {...stylex.props(hueStyles[drawn.hue], look.dot)}
              />
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
};

const Group = ({
  name,
  teammates,
  selected,
  onChoose,
}: {
  name: string;
  teammates: readonly Teammate[];
  selected: string | undefined;
  onChoose: (id: string) => void;
}) =>
  teammates.length === 0 ? null : (
    <section aria-label={name} {...stylex.props(look.stack, styles.group)}>
      <span {...stylex.props(look.tiny, look.muted, styles.groupName)}>
        {name}
      </span>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(look.list)}
      >
        {teammates.map((teammate) => (
          <Row
            key={teammate.id}
            onChoose={() => {
              onChoose(teammate.id);
            }}
            selected={teammate.id === selected}
            teammate={teammate}
          />
        ))}
      </ul>
    </section>
  );

export const Rail = ({
  page: { you, teammates },
  selected,
  way,
  onChoose,
  onWay,
  onNew,
}: {
  page: TeammatesPage;
  /** The teammate whose thread is open. */
  selected: string | undefined;
  way: Way;
  onChoose: (id: string) => void;
  onWay: (way: Way) => void;
  onNew: () => void;
}) => {
  const [sought, setSought] = useState("");
  const words = sought.trim().toLowerCase();
  const found = teammates.filter(
    ({ name, owns }) =>
      words === "" || `${name} ${owns}`.toLowerCase().includes(words)
  );
  const own = found.filter(({ owner }) => owner === you);
  // A colleague's teammate stands in the list while its thread is open, or where it was looked for.
  const others = found.filter(
    ({ id, owner }) => owner !== you && (id === selected || words !== "")
  );
  return (
    <nav aria-label="Teammates" {...stylex.props(look.stack, styles.rail)}>
      <h1 {...stylex.props(visuallyHidden)}>Teammates</h1>
      <div {...stylex.props(look.stack, styles.head)}>
        <div {...stylex.props(look.row)}>
          <InputGroup size="sm">
            <InputGroupAddon>
              <Icon icon={SearchIcon} />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search your teammates"
              onValueChange={setSought}
              placeholder="Search"
              type="search"
              value={sought}
            />
          </InputGroup>
          <Button
            aria-label="New teammate"
            onClick={onNew}
            size="icon-sm"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
          </Button>
        </div>
        <ToggleGroup
          aria-label="What to see"
          onValueChange={([next]) => {
            const to = ways.find((each) => each === next);
            if (to !== undefined) {
              onWay(to);
            }
          }}
          size="sm"
          style={styles.ways}
          value={[way]}
        >
          <ToggleGroupItem style={styles.way} value="teammates">
            Chats
          </ToggleGroupItem>
          <ToggleGroupItem style={styles.way} value="directory">
            Directory
          </ToggleGroupItem>
          <ToggleGroupItem style={styles.way} value="company">
            Company
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div {...stylex.props(look.stack, styles.scroll)}>
        {groups.map(({ cadence, name }) => (
          <Group
            key={cadence}
            name={name}
            onChoose={onChoose}
            selected={selected}
            teammates={own.filter((each) => each.cadence === cadence)}
          />
        ))}
        <Group
          name="From colleagues"
          onChoose={onChoose}
          selected={selected}
          teammates={others}
        />
        {found.length === 0 ? (
          <Text color="muted" size="sm" style={styles.none}>
            {`No teammate called “${sought.trim()}”.`}
          </Text>
        ) : null}
      </div>
    </nav>
  );
};
