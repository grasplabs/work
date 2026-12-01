import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useEdgesOf } from "./flow-graph.tsx";
import { chooseLayout, FlowLab } from "./flow-lab.tsx";
import { sampleContent } from "./sample-content.ts";
import type { LabSample } from "./sample-lab.ts";

// The card lab's canvas (card-lab.tsx, `#context`): the canvas's own
// drawing, FlowLab, with the first steps of a sample, so the card is seen
// as it stands on the canvas, its line attached: the thin curve, its
// open sockets.

const styles = stylex.create({
  // The canvas's ground: its dots, the room the drawing keeps.
  ground: {
    overflowX: "auto",
    padding: space["4"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.background,
    backgroundImage: `radial-gradient(${colors.border} 1px, transparent 1px)`,
    backgroundSize: "16px 16px",
  },
});

/** What the lab does with the drawing's check: nothing; one function, so the drawing measures once. */
const ignore = (): void => {
  // The lab counts no collisions.
};

/** The first steps of `sample` on the canvas. */
export const CardContext = ({ sample }: { sample: LabSample }) => {
  const edgesOf = useEdgesOf();
  const tasks: DiagramTask[] = sample.tasks.slice(0, 2);
  const edges = edgesOf(tasks);
  const [lengths, setLengths] = useState<ReadonlyMap<string, number>>(
    new Map()
  );
  const { placement } = chooseLayout(tasks, [], edges, "down", "rich", lengths);
  return (
    <div {...stylex.props(styles.ground)}>
      <FlowLab
        details={sample.details}
        edges={edges}
        factsOf={(task) => ({
          settings: sample.settings[task.id],
          agent: sample.agents?.[task.id],
          rule: sample.rules?.[task.id],
          ways: [],
          content: sampleContent[sample.id]?.[task.id],
        })}
        moved={{}}
        onCheck={ignore}
        onLengths={(next) => {
          const same =
            next.size === lengths.size &&
            [...next].every(([key, value]) => lengths.get(key) === value);
          if (!same) {
            setLengths(next);
          }
        }}
        onMove={() => {
          // The lab's cards stay where they stand.
        }}
        onSelect={() => {
          // The lab's cards open nothing.
        }}
        phases={[]}
        placement={placement}
        scale={1}
        selected={null}
        startContent={sampleContent[sample.id]?.start}
        starts={sample.starts}
        startsIn={sample.startsIn}
        tasks={tasks}
      />
    </div>
  );
};
