import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { arrival, CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { layout, surface } from "../home/home-mail-styles.ts";
import { look } from "./look-styles.ts";
import type { Reply, RuleChange, Teammate } from "./teammates.ts";
import type { Act } from "./use-teammates.ts";
import { lessonsOf, ruleLine } from "./writing.ts";

// What a person's own words may teach a teammate, asked once, after the
// reply went out: for this reply alone, which is also what saying nothing
// means, or for every one from now on. Then it shows the very line of the
// playbook that changes, before it does.

const styles = stylex.create({
  ask: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["3"],
    paddingBlock: space["3"],
  },
  diff: {
    borderBlockWidth: size.hairline,
    borderBlockStyle: "solid",
    borderBlockColor: colors.border,
  },
  line: {
    display: "grid",
    gridTemplateColumns: `${space["5"]} minmax(0, 1fr)`,
    paddingBlock: space["2"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  removed: {
    color: colors.mutedForeground,
    backgroundColor: colors.diffViewerRemovedBg,
    textDecorationLine: {
      default: "none",
      [media.forcedColors]: "line-through",
    },
  },
  added: { backgroundColor: colors.successSubtle },
  // As wide as the mark of Home's receipt above it.
  mark: {
    display: "inline-flex",
    flexShrink: 0,
    justifyContent: "center",
    width: size.avatarSm,
  },
  done: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minHeight: size.controlLg,
    paddingBlock: space["2"],
  },
});

/** The lines of the playbook that change, as they stand and as they will. */
const Diff = ({ lessons }: { lessons: readonly RuleChange[] }) => (
  <div {...stylex.props(styles.diff)}>
    {lessons.map(({ before, after }) => (
      <div key={after.id}>
        {before === undefined ? null : (
          <div {...stylex.props(styles.line, styles.removed, layout.edge)}>
            <span aria-hidden="true">−</span>
            <span>
              <span {...stylex.props(visuallyHidden)}>{"Was: "}</span>
              {ruleLine(before)}
            </span>
          </div>
        )}
        <div {...stylex.props(styles.line, styles.added, layout.edge)}>
          <span aria-hidden="true">+</span>
          <span>
            <span {...stylex.props(visuallyHidden)}>{"Becomes: "}</span>
            {ruleLine(after)}
          </span>
        </div>
      </div>
    ))}
  </div>
);

export const Lesson = ({
  reply,
  edited,
  teammate,
  act,
  onPlaybook,
}: {
  /** The reply as the teammate wrote it, and as the person sent it. */
  reply: Reply;
  edited: string;
  teammate: Teammate;
  act: Act;
  onPlaybook: () => void;
}) => {
  const [always, setAlways] = useState(false);
  /** The version it became, once it was taught. */
  const [version, setVersion] = useState<number>();
  const { id, name, playbook } = teammate;
  const lessons = lessonsOf(reply, edited, playbook);
  if (version !== undefined) {
    return (
      <output {...stylex.props(surface.block, surface.raised, arrival.fade)}>
        <div {...stylex.props(styles.done, layout.edge)}>
          <span {...stylex.props(styles.mark)}>
            <CompletionCheckmark />
          </span>
          <div {...stylex.props(layout.grow)}>
            <Text color="default" size="sm">
              {`Playbook updated to version ${version}. ${name} does it your way from now on.`}
            </Text>
          </div>
          <Button onClick={onPlaybook} size="sm" variant="ghost">
            See playbook
          </Button>
        </div>
      </output>
    );
  }
  // Only the room between the words changed: nothing to learn from.
  if (lessons.length === 0) {
    return null;
  }
  const teach = async () => {
    const given = await act(async (port) => {
      await port.learn({
        teammate: id,
        version: playbook.version,
        changes: lessons,
      });
    });
    if (given.went) {
      setVersion(playbook.version + 1);
    }
  };
  return (
    <section
      aria-label="What you changed"
      {...stylex.props(surface.block, surface.raised, arrival.fade)}
    >
      <div {...stylex.props(styles.ask, layout.edge)}>
        <Text color="default" size="sm">
          {lessons.length === 1
            ? "You changed one sentence."
            : `You changed ${lessons.length} sentences.`}
        </Text>
        <ToggleGroup
          aria-label="Where your words apply"
          onValueChange={([choice]) => {
            if (choice !== undefined) {
              setAlways(choice === "always");
            }
          }}
          size="sm"
          value={[always ? "always" : "once"]}
        >
          <ToggleGroupItem value="once">Just this reply</ToggleGroupItem>
          <ToggleGroupItem value="always">
            Always do it this way
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <CollapsibleSection open={always}>
        <Diff lessons={lessons} />
        <div {...stylex.props(layout.foot)}>
          <Button
            onClick={() => {
              void teach();
            }}
            size="sm"
          >
            Update playbook
          </Button>
          <div {...stylex.props(look.words)}>
            <Text color="muted" size="sm">
              {`${playbook.name}, version ${playbook.version + 1}`}
            </Text>
          </div>
        </div>
      </CollapsibleSection>
    </section>
  );
};
