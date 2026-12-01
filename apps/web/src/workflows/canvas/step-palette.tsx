import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { addGroups } from "./flow-graph.tsx";
import { stepKinds } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";

// The steps to add, beside the canvas at its start (concept/workflow-canvas
// only): every kind in the groups a person thinks in, each with how many
// it holds; a press adds one after the open step, or at the end. The
// canvas narrows for it rather than lying under it, and it folds away to
// its button in the canvas's foot, so it never stands beside the app's own
// sidebar as a second one for long. Grasp's chat stays the main way to
// build; this is for the step someone knows they want.

const styles = stylex.create({
  palette: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: space["4"],
    boxSizing: "border-box",
    width: "15rem",
    padding: space["4"],
    overflowY: "auto",
    backgroundColor: colors.card,
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  group: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
  },
});

/** The steps to add, by group, each a press away. */
export const StepPalette = ({
  onAdd,
  onClose,
}: {
  onAdd: (kind: StepKindName) => void;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  return (
    <aside aria-label={t`Steps`} {...stylex.props(styles.palette)}>
      <span {...stylex.props(styles.head)}>
        <Text weight="medium">{t`Steps`}</Text>
        <Button
          aria-label={t`Close steps`}
          onClick={onClose}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </span>
      {addGroups.map((group) => {
        const count = group.kinds.length;
        const name = i18n._(group.label);
        return (
          <section
            aria-label={name}
            key={group.kinds.join(",")}
            {...stylex.props(styles.group)}
          >
            <Text color="muted" size="sm">
              {t`${name} · ${count}`}
            </Text>
            {group.kinds.map((kind) => (
              <Button
                key={kind}
                onClick={() => {
                  onAdd(kind);
                }}
                size="sm"
                variant="ghost"
              >
                <Icon icon={stepKinds[kind].icon} />
                {i18n._(stepKinds[kind].word)}
              </Button>
            ))}
          </section>
        );
      })}
    </aside>
  );
};
