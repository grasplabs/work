import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps } from "react";

import { ActionPicker } from "./action-picker.tsx";
import { useHovered } from "./canvas-hover.ts";
import type { HoverStore } from "./canvas-hover.ts";
import type {
  CanvasLayout,
  InsertAt,
  PlacedAdd,
  PlacedBranch,
  PlacedGap,
  PlacedGroup,
  PlacedInsert,
} from "./canvas-layout.ts";
import { place, styles } from "./canvas.styles.ts";
import type { Adding, Drawn } from "./drawn.ts";
import { useWayWords } from "./kind-words.ts";

// What adds a step to the canvas, each opening the picker of what to add
// (action-picker.tsx): the row at a block's foot, and the `+` on a line, a
// gap or a way with no steps; and the row that adds a path.

/** What a builder adds at `at`, picked from the list its button (`children`) opens. */
export const AddAt = ({
  at,
  editing,
  side,
  children,
}: {
  at: InsertAt;
  editing: Adding;
  side?: ComponentProps<typeof ActionPicker>["side"];
  children: ComponentProps<typeof ActionPicker>["children"];
}) => (
  <ActionPicker
    catalog={editing.catalog}
    lackOf={editing.lackOf}
    locked={editing.locked}
    members={editing.members}
    onAsk={
      editing.askFor === undefined
        ? undefined
        : () => {
            editing.askFor?.(at);
          }
    }
    onPick={(choice) => {
      editing.onInsert(at, choice);
    }}
    side={side}
  >
    {children}
  </ActionPicker>
);

/** A row that adds a step after its block's last, while the canvas edits. */
export const AddStep = ({
  add,
  after,
  editing,
}: {
  add: PlacedAdd;
  after: string;
  editing: Adding;
}) => {
  const { t } = useLingui();
  return (
    <span
      {...stylex.props(
        styles.placed,
        styles.control,
        place.at(add.x, add.y),
        place.size(add.width, add.height)
      )}
    >
      <AddAt at={add.at} editing={editing}>
        {() => (
          <Button
            aria-label={t`Add a step after ${after}`}
            disabled={editing.locked}
            size="sm"
            style={styles.fill}
            variant="ghost"
          >
            <Icon icon={PlusIcon} />
            {t`Add step`}
          </Button>
        )}
      </AddAt>
    </span>
  );
};

/** The row that adds a path to a step that goes by a rule. */
export const AddPath = ({
  box,
  name,
  editing,
}: {
  box: PlacedGroup;
  name: string;
  editing: Adding;
}) => {
  const { t } = useLingui();
  return editing.onAddPath === undefined ? null : (
    <span
      {...stylex.props(
        styles.placed,
        styles.control,
        styles.addPath,
        place.at(box.x, box.y),
        place.size(box.width, box.height)
      )}
    >
      <Button
        aria-label={t`Add a path to ${name}`}
        disabled={editing.locked}
        onClick={() => {
          editing.onAddPath?.(box.step);
        }}
        size="xs"
        variant="outline"
      >
        <Icon icon={PlusIcon} />
        {t`Add path`}
      </Button>
    </span>
  );
};

/** A way with no steps: the `+` on its port that gives it its first. */
const AddToWay = ({
  branch,
  way,
  at,
  editing,
  passedBy,
}: {
  branch: PlacedBranch;
  way: string;
  at: InsertAt;
  editing: Adding;
  /** Whether a test's run is proven not to have gone this way. */
  passedBy: boolean;
}) => {
  const { t } = useLingui();
  return (
    <AddAt at={at} editing={editing} side="right">
      {() => (
        <button
          aria-label={t`Add a step to ${way}`}
          disabled={editing.locked}
          type="button"
          {...stylex.props(
            styles.placed,
            styles.add,
            passedBy && styles.addPassedBy,
            styles.centred,
            place.at(branch.port.x, branch.port.y)
          )}
        >
          <Icon icon={PlusIcon} />
        </button>
      )}
    </AddAt>
  );
};

/** The `+` of each of `ways` of `task` with no steps. */
export const AddToWays = ({
  task,
  ways,
  drawn: { editing, path },
}: {
  task: DiagramTask;
  ways: readonly PlacedBranch[];
  drawn: Drawn;
}) => {
  const wayOf = useWayWords();
  return editing === undefined
    ? null
    : ways.map((branch) =>
        branch.add === null ? null : (
          <AddToWay
            at={branch.add}
            branch={branch}
            editing={editing}
            key={branch.id}
            passedBy={path?.passedBy.ways.has(branch.id) === true}
            way={wayOf(task, branch.scope)}
          />
        )
      );
};

/** A line's `+`: shown while its line is pointed at, or it has focus. */
const Insert = ({
  insert,
  label,
  editing,
  hover,
}: {
  insert: PlacedInsert;
  label: string;
  editing: Adding;
  hover: HoverStore;
}) => {
  const pointed = useHovered(
    hover,
    (now) => now?.line !== undefined && insert.lines.includes(now.line)
  );
  const [line] = insert.lines;
  return (
    <AddAt at={insert.at} editing={editing}>
      {(open) => (
        <button
          aria-label={label}
          disabled={editing.locked}
          onPointerEnter={() => {
            hover.set({ line });
          }}
          onPointerLeave={() => {
            hover.leave({ line });
          }}
          type="button"
          {...stylex.props(
            styles.placed,
            styles.add,
            styles.centred,
            styles.onPoint,
            (pointed || open) && styles.shown,
            place.at(insert.x, insert.y)
          )}
        >
          <Icon icon={PlusIcon} />
        </button>
      )}
    </AddAt>
  );
};

/** Where a workflow with no steps yet gets its first. */
const AddFirst = ({
  insert,
  label,
  editing,
}: {
  insert: PlacedInsert;
  label: string;
  editing: Adding;
}) => (
  <span
    {...stylex.props(
      styles.placed,
      styles.control,
      styles.centred,
      styles.first,
      place.at(insert.x, insert.y)
    )}
  >
    <AddAt at={insert.at} editing={editing}>
      {() => (
        <Button disabled={editing.locked}>
          <Icon icon={PlusIcon} />
          {label}
        </Button>
      )}
    </AddAt>
  </span>
);

/** The gap between two cards: a line and a `+`, shown while pointed at or focused. */
const Gap = ({
  gap,
  label,
  editing,
}: {
  gap: PlacedGap;
  label: string;
  editing: Adding;
}) => (
  <AddAt at={gap.at} editing={editing} side="right">
    {(open) => (
      <button
        aria-label={label}
        disabled={editing.locked}
        type="button"
        {...stylex.props(
          styles.placed,
          styles.gap,
          open && styles.shown,
          place.at(gap.x, gap.y),
          place.size(gap.width, gap.height)
        )}
      >
        <span aria-hidden="true" {...stylex.props(styles.gapLine)} />
        <span aria-hidden="true" {...stylex.props(styles.add)}>
          <Icon icon={PlusIcon} />
        </span>
      </button>
    )}
  </AddAt>
);

/** Every place on the lines and between the cards where a step can go. */
export const Adders = ({
  layout,
  blank,
  adding,
  hover,
  wordsOf,
}: {
  layout: CanvasLayout;
  /** With no steps yet: the one place, said in words. */
  blank: boolean;
  adding: Adding;
  hover: HoverStore;
  wordsOf: (at: InsertAt) => string;
}) => (
  <>
    {layout.inserts.map((insert) =>
      blank ? (
        <AddFirst
          editing={adding}
          insert={insert}
          key={insert.id}
          label={wordsOf(insert.at)}
        />
      ) : (
        <Insert
          editing={adding}
          hover={hover}
          insert={insert}
          key={insert.id}
          label={wordsOf(insert.at)}
        />
      )
    )}
    {layout.gaps.map((gap) => (
      <Gap editing={adding} gap={gap} key={gap.id} label={wordsOf(gap.at)} />
    ))}
  </>
);
