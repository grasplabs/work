import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// The node studio (concept/workflow-nodes only): a step's head in one row,
// as the reference video draws it: its mark, its name over one line, its
// state, and close. Damsko's SidePanelHeader stacks a bar over a serif title,
// which leaves room the person found too much; this row is the ask to Damsko.

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  // The state keeps its words on one line, however long the name.
  state: { display: "flex", flexShrink: 0 },
  words: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
});

export const StepHead = ({
  mark,
  name,
  line,
  state,
  onClose,
}: {
  /** The step's mark: its app's or model's logo on a tile. */
  mark: ReactNode;
  name: string;
  /** One line under the name ("Agent · Mistral Small"). */
  line: string;
  /** Its state, as a Badge. */
  state?: ReactNode;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.row)}>
      {mark}
      <div {...stylex.props(styles.words)}>
        <Text as="div" truncate weight="medium">
          {name}
        </Text>
        <Text as="div" color="muted" size="sm" truncate>
          {line}
        </Text>
      </div>
      {state === undefined ? null : (
        <span {...stylex.props(styles.state)}>{state}</span>
      )}
      <Button
        aria-label={t`Close`}
        onClick={onClose}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
};
