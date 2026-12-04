import { Badge } from "@grasp-os/ui/components/badge";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon } from "@grasp-os/ui/lib/icons";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { actionNode } from "./action-node.tsx";
import { agentNode } from "./agent-node.tsx";
import { appEventNode } from "./app-event-node.tsx";
import { approvalNode } from "./approval-node.tsx";
import { conditionNode } from "./condition-node.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { repeatNode } from "./repeat-node.tsx";
import { rerunNode } from "./rerun-node.tsx";
import { runNode } from "./run-node.tsx";
import { setDataNode } from "./set-data-node.tsx";
import { stopNode } from "./stop-node.tsx";
import { tryNode } from "./try-node.tsx";
import { waitForEventNode, waitNode } from "./wait-node.tsx";

// The node studio (concept/workflow-nodes only): a list of step kinds on
// the left; for the one chosen, its directions to switch between, its card
// on a piece of canvas, and its setup panel beside it, as a press on the
// card opens it on the real canvas.

/** Every node drawn so far, in the Steps sidebar's order. */
export const nodes: readonly NodeEntry[] = [
  agentNode,
  conditionNode,
  actionNode,
  approvalNode,
  repeatNode,
  waitNode,
  waitForEventNode,
  tryNode,
  setDataNode,
  appEventNode,
  stopNode,
  rerunNode,
  runNode,
];

const styles = stylex.create({
  page: {
    display: "grid",
    // The list as wide as a menu; Damsko has no token for a list rail.
    gridTemplateColumns: `${size.menuWidth} minmax(0, 1fr)`,
    height: "100%",
    minHeight: 0,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    padding: space["4"],
    overflowY: "auto",
    borderInlineEnd: `${size.hairline} solid ${colors.border}`,
  },
  main: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minHeight: 0,
    padding: space["4"],
  },
  bar: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["3"],
  },
  // The canvas and the panel beside it, the page's height.
  stage: {
    display: "grid",
    gridTemplateColumns: `minmax(0, 1fr) ${size.sidePanelWidth}`,
    gap: space["4"],
    flexGrow: 1,
    minHeight: 0,
  },
  canvas: {
    display: "grid",
    placeItems: "center",
    padding: space["10"],
    overflow: "auto",
    // The same corner as the panel beside it and the cards on it.
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
  },
  // The card at the width the canvas gives it.
  slot: { width: "22rem", maxWidth: "100%" },
  panel: { minHeight: 0, display: "flex", flexDirection: "column" },
});

export const NodeStudio = ({
  node: nodeId,
  direction: directionId,
  onChoose,
}: {
  node: string | undefined;
  direction: string | undefined;
  onChoose: (next: { node?: string; v?: string }) => void;
}) => {
  const { t, i18n } = useLingui();
  const node = nodes.find((each) => each.id === nodeId) ?? nodes[0];
  if (node === undefined) {
    return null;
  }
  const direction =
    node.directions.find((each) => each.id === directionId) ??
    node.directions[0];
  return (
    <div {...stylex.props(styles.page)}>
      <nav aria-label={t`Steps`} {...stylex.props(styles.list)}>
        <Heading level={1} size="xs">{t`Steps`}</Heading>
        <ItemGroup aria-label={t`Steps`}>
          {nodes.map((each) => (
            <Item
              active={each.id === node.id}
              key={each.id}
              onClick={() => {
                onChoose({ node: each.id });
              }}
              size="xs"
            >
              <ItemMedia>
                <Icon icon={each.icon} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{i18n._(each.name)}</ItemTitle>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </nav>
      <main {...stylex.props(styles.main)}>
        <div {...stylex.props(styles.bar)}>
          <ToggleGroup
            aria-label={t`Direction`}
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                onChoose({ node: node.id, v: value });
              }
            }}
            size="sm"
            value={direction === undefined ? [] : [direction.id]}
          >
            {node.directions.map((each, index) => (
              <ToggleGroupItem key={each.id} value={each.id}>
                {`${String.fromCodePoint(65 + index)} · ${i18n._(each.name)}`}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {node.sdk === "new" ? (
            <Badge size="sm" variant="outline">{t`Not in the SDK yet`}</Badge>
          ) : null}
          {direction === undefined ? null : (
            <Text color="muted" size="sm">
              {i18n._(direction.idea)}
            </Text>
          )}
        </div>
        {direction === undefined ? null : (
          <div {...stylex.props(styles.stage)}>
            <div {...stylex.props(styles.canvas)}>
              <div {...stylex.props(styles.slot)}>{direction.card()}</div>
            </div>
            <div
              {...stylex.props(styles.panel)}
              key={`${node.id}-${direction.id}`}
            >
              {direction.panel({
                onClose: () => {
                  // The studio's panel stays open: there is no canvas to go back to.
                },
              })}
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
