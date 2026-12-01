import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon, ZapIcon } from "@grasp-os/ui/lib/icons";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactElement, ReactNode } from "react";

import { formatList } from "../../format.ts";
import { wordsOf } from "./sample-lab.ts";
import type { StepDetail } from "./sample-lab.ts";
import { kindOf } from "./step-kinds.ts";

// The step kinds' own looks on the canvas (concept/workflow-canvas only),
// so a reader tells an agent from an action, a decision from a step, and
// where the workflow starts and ends, before reading a word. Three looks
// to compare (`?k=`), every one of Damsko's tokens and parts:
//
// 1. Shapes: the start and the end are pills on the line; a condition is
//    a pill on the line with its ways' count; an agent is a card on the
//    brand's ink, what it may use beside its name; an approval shows who
//    decides as a face. Actions stay the quiet card.
// 2. Soft: the start is a soft card on the muted ground, the end a pill;
//    a condition a quiet card, its tile tinted; an agent a card with the
//    gradient tile on a faint wash of mint; an approval shows who.
// 3. Cards: every step the same card, as the canvas drew them before.

/** Which look the step kinds take. */
export type KindsLook = 1 | 2 | 3;

const styles = stylex.create({
  // Every shape stands in its card's slot, as wide as it, centred in it.
  slot: { display: "flex", justifyContent: "center", width: "100%" },
  // A pill on the line: the start, the end, a condition.
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    maxWidth: "100%",
    boxSizing: "border-box",
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
    color: colors.foreground,
    font: "inherit",
    textAlign: "start",
    borderWidth: 0,
  },
  pressable: { cursor: "pointer" },
  // A pill's count stays on one line beside its words.
  meta: { flexShrink: 0, whiteSpace: "nowrap" },
  pillSelected: { backgroundColor: colors.muted },
  // The agent's card: on the brand's ink in either theme, its inks the
  // dark theme's (light-dark() tokens follow its colour scheme).
  agent: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    width: "100%",
    boxSizing: "border-box",
    padding: space["3"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.brandInk,
    colorScheme: "dark",
    color: colors.foreground,
    font: "inherit",
    textAlign: "start",
    borderWidth: 0,
    cursor: "pointer",
  },
  agentSelected: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.ring}`,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
  },
  apps: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    marginInlineStart: "auto",
  },
  // A soft agent: a faint wash of the accent under the card.
  wash: { width: "100%", display: "flex", borderRadius: radius.xl },
  washOn: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 14%, transparent)`,
  },
});

/** What every step shape is given. */
export interface ShapeProps {
  task: DiagramTask;
  detail: StepDetail | undefined;
  selected: boolean;
  onSelect: (task: DiagramTask) => void;
  /** The card a step falls back to (flow-lab.tsx's RichCard), and the one actions keep. */
  card: ReactElement;
  /** How it went in a run looked at: a mark beside it. */
  ran: { word: string; variant: BadgeVariant } | null | undefined;
  look: KindsLook;
}

/** A run's state beside a pill or in an agent's head: a dot named by its word. */
const RanDot = ({
  ran,
}: {
  ran: { word: string; variant: BadgeVariant } | null | undefined;
}) =>
  ran === undefined || ran === null ? null : (
    <span title={ran.word}>
      <Badge dot variant={ran.variant} />
    </span>
  );

/** A condition as a pill on the line: its question and how many ways it goes. */
const DecisionPill = ({ task, selected, onSelect, ran }: ShapeProps) => {
  const { t, i18n } = useLingui();
  const kind = kindOf(task);
  const ways = task.scopes.length;
  return (
    <span {...stylex.props(styles.slot)}>
      <button
        data-node={task.id}
        onClick={() => {
          onSelect(task);
        }}
        type="button"
        {...stylex.props(
          styles.pill,
          styles.pressable,
          selected && styles.pillSelected
        )}
      >
        <Icon icon={kind.icon} />
        <Text size="sm" weight="medium">
          {task.label ?? i18n._(kind.word)}
        </Text>
        <span {...stylex.props(styles.meta)}>
          <Text color="muted" size="sm">
            {t`${ways} ways`}
          </Text>
        </span>
        <RanDot ran={ran} />
      </button>
    </span>
  );
};

/** An agent on the brand's ink: its name, what it may use, and that it is an agent. */
const AgentInk = ({ task, detail, selected, onSelect, ran }: ShapeProps) => {
  const { t, i18n } = useLingui();
  const kind = kindOf(task);
  const uses = detail?.uses ?? [];
  const apps = formatList(uses);
  return (
    <button
      data-node={task.id}
      onClick={() => {
        onSelect(task);
      }}
      type="button"
      {...stylex.props(styles.agent, selected && styles.agentSelected)}
    >
      <span {...stylex.props(styles.head)}>
        <Icon icon={kind.icon} />
        <Text size="sm" weight="medium">
          {i18n._(kind.word)}
        </Text>
        <RanDot ran={ran} />
        <span {...stylex.props(styles.apps)}>
          {uses.map((app) => (
            <BrandIcon decorative key={app} name={app} size="xs" />
          ))}
        </span>
      </span>
      <Text weight="medium">{task.label ?? i18n._(kind.word)}</Text>
      {uses.length === 0 ? null : (
        <Text color="muted" size="sm">
          {t`Can use ${apps}`}
        </Text>
      )}
    </button>
  );
};

/** An agent softly: the card, on a faint wash of the accent, its tile the gradient one. */
const AgentWash = ({ task, detail, selected, onSelect, ran }: ShapeProps) => {
  const { t, i18n } = useLingui();
  const kind = kindOf(task);
  const uses = detail?.uses ?? [];
  const apps = formatList(uses);
  return (
    <span data-node={task.id} {...stylex.props(styles.wash, styles.washOn)}>
      <Item
        active={selected}
        onClick={() => {
          onSelect(task);
        }}
        size="sm"
        variant="outline"
      >
        <ItemMedia align="center">
          <IconTile icon={kind.icon} size="sm" variant="gradient" />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{task.label ?? i18n._(kind.word)}</ItemTitle>
          <ItemDescription>
            {uses.length === 0 ? i18n._(kind.word) : t`Agent, can use ${apps}`}
          </ItemDescription>
        </ItemContent>
        <RanDot ran={ran} />
      </Item>
    </span>
  );
};

/** An approval: who decides, as a face, then the question. */
const ApprovalCard = ({
  task,
  detail,
  selected,
  onSelect,
  ran,
}: ShapeProps) => {
  const { t, i18n } = useLingui();
  const kind = kindOf(task);
  const who = detail?.who === undefined ? undefined : wordsOf(detail.who);
  return (
    <span data-node={task.id} {...stylex.props(styles.wash)}>
      <Item
        active={selected}
        onClick={() => {
          onSelect(task);
        }}
        size="sm"
        variant="outline"
      >
        <ItemMedia align="center">
          <Avatar decorative name={who ?? i18n._(kind.word)} size="sm">
            <AvatarFallback />
          </Avatar>
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{task.label ?? i18n._(kind.word)}</ItemTitle>
          <ItemDescription>
            {who === undefined ? i18n._(kind.word) : t`Decided by ${who}`}
          </ItemDescription>
        </ItemContent>
        <RanDot ran={ran} />
      </Item>
    </span>
  );
};

/** A step in the look chosen: its own shape where its kind has one, else the card. */
export const StepShape = (props: ShapeProps) => {
  const { task, look, card } = props;
  if (look === 3) {
    return card;
  }
  if (task.kind === "agent") {
    return look === 1 ? <AgentInk {...props} /> : <AgentWash {...props} />;
  }
  if (task.kind === "decide") {
    return <ApprovalCard {...props} />;
  }
  if (task.kind === "if" && look === 1) {
    return <DecisionPill {...props} />;
  }
  return card;
};

/** Where the workflow starts or ends, in the look chosen: a pill, a soft card, or the card. */
export const EndShape = ({
  node,
  title,
  kind,
  look,
  card,
}: {
  node: "start" | "end";
  title: ReactNode;
  kind: string;
  look: KindsLook;
  card: ReactElement;
}) => {
  const pill = node === "end" ? look !== 3 : look === 1;
  if (pill) {
    return (
      <span {...stylex.props(styles.slot)}>
        <span data-node={node} {...stylex.props(styles.pill)}>
          <Icon icon={node === "start" ? ZapIcon : CheckIcon} />
          <Text size="sm" weight="medium">
            {title}
          </Text>
        </span>
      </span>
    );
  }
  if (node === "start" && look === 2) {
    return (
      <span data-node={node} {...stylex.props(styles.wash)}>
        <Item size="sm" variant="muted">
          <ItemMedia variant="icon">
            <Icon icon={ZapIcon} />
          </ItemMedia>
          <ItemContent>
            <ItemDescription>{kind}</ItemDescription>
            <ItemTitle>{title}</ItemTitle>
          </ItemContent>
        </Item>
      </span>
    );
  }
  return card;
};
