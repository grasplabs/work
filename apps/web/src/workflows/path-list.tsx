import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { choiceOf, ruleKey } from "./canvas/canvas-layout.ts";
import { pathName, stepName } from "./canvas/step-words.ts";

// The paths of a branch, as its own panel lists them.

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space["2"] },
  // How a choice goes by its paths, in even lines: no last word alone on one.
  order: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textWrap: "balance",
  },
  // A choice's paths in their order, each opening its own panel.
  paths: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    overflow: "hidden",
  },
  pathRow: {
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  path: {
    [iconVars.size]: size.iconSm,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    minHeight: size.controlLg,
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    cursor: "pointer",
  },
  pathWords: { display: "flex", flexDirection: "column", minWidth: 0 },
  pathName: { fontWeight: font.weightMedium, overflowWrap: "anywhere" },
  pathMark: { display: "inline-flex", color: colors.mutedForeground },
  // Otherwise opens nothing of its own: it reads as a row, not a control.
  still: { cursor: "default", backgroundColor: "transparent" },
});

/** How a choice goes by its paths. */
const pathOrder = msg`Paths are checked from top to bottom. A run takes the first one that matches, or Otherwise if none does.`;

/** That no run takes a path, as its row says too (`covered`), and what decides that. */
export const Covered = ({ covered }: { covered: string | undefined }) => {
  const { i18n } = useLingui();
  return covered === undefined ? null : (
    <Alert variant="warning">
      <AlertTitle>{covered}</AlertTitle>
      <AlertDescription>{i18n._(pathOrder)}</AlertDescription>
    </Alert>
  );
};

/**
 * A branch's paths in the order they are checked, each by its name with
 * what takes it, then Otherwise and when: each path opens its own panel (`onOpen`),
 * where its rule is set.
 */
export const ChoicePaths = ({
  task,
  summaries,
  onOpen,
}: {
  task: DiagramTask;
  summaries: ReadonlyMap<string, string> | undefined;
  onOpen: ((open: string) => void) | undefined;
}) => {
  const { t, i18n } = useLingui();
  const rules = choiceOf(task);
  const rows = [
    ...rules.map((each) => ({
      opens: ruleKey(each, task.id),
      name: pathName(each) ?? stepName(each),
      says: summaries?.get(each.id) ?? "",
    })),
    {
      opens: undefined,
      name: t`Otherwise`,
      // What takes it, as each path above says what takes that.
      says: t`When no path above matches`,
    },
  ];
  return (
    <div {...stylex.props(styles.section)}>
      <p {...stylex.props(styles.order)}>
        <Text as="span" color="muted" size="sm">
          {i18n._(pathOrder)}
        </Text>
      </p>
      <ol aria-label={t`Paths`} {...stylex.props(styles.paths)}>
        {rows.map(({ opens, name, says }) => {
          const words = (
            <span {...stylex.props(styles.pathWords)}>
              <span {...stylex.props(styles.pathName)}>{name}</span>
              {says === "" ? null : (
                <Text as="span" color="muted" size="sm" truncate>
                  {says}
                </Text>
              )}
            </span>
          );
          return (
            <li key={opens ?? ""} {...stylex.props(styles.pathRow)}>
              {opens === undefined || onOpen === undefined ? (
                <div {...stylex.props(styles.path, styles.still)}>{words}</div>
              ) : (
                <button
                  onClick={() => {
                    onOpen(opens);
                  }}
                  type="button"
                  {...stylex.props(styles.path, focusRing)}
                >
                  {words}
                  <span {...stylex.props(styles.pathMark)}>
                    <Icon icon={ChevronRightIcon} />
                  </span>
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
};
