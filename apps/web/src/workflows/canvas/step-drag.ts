import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";

import type { Drawn, PathPlace } from "./drawn.ts";

// Moving a step within its list, or a path within its choice: by dragging it
// there, and by a path's menu (step-menus.tsx).

export const parentList = (step: DiagramTask) =>
  step.pointer.slice(0, step.pointer.lastIndexOf("/"));
/** Where a step stands in its list. */
export const placeIn = (step: DiagramTask) =>
  Number(step.pointer.slice(step.pointer.lastIndexOf("/") + 1));
const dragType = "application/x-grasp-workflow-step";
/** What carries `id` to another place among its own, and lets one of those be dropped on it: `takes` says which. */
export const dragOn = (
  { hover }: Drawn,
  id: string,
  takes: (carried: string) => boolean,
  onDrop: ((carried: string) => void) | undefined
) => {
  const onDragEnd = () => {
    hover.set(null);
  };
  if (onDrop === undefined) {
    // One already carried is still let go of.
    return { onDragEnd };
  }
  /** What is carried, where it may go beside this one. */
  const carried = (): string | undefined => {
    const from = hover.get()?.carried;
    return from !== undefined && from !== id && takes(from) ? from : undefined;
  };
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent<HTMLButtonElement>) => {
      event.dataTransfer.setData(dragType, id);
      event.dataTransfer.effectAllowed = "move";
      hover.set({ carried: id });
    },
    onDragOver: (event: React.DragEvent<HTMLButtonElement>) => {
      const from = carried();
      if (from !== undefined) {
        event.preventDefault();
        hover.set({ carried: from, over: id });
      }
    },
    onDragLeave: (event: React.DragEvent<HTMLButtonElement>) => {
      // Off the card, not on to its own words: it is still carried.
      const { relatedTarget } = event;
      const within =
        relatedTarget instanceof Node &&
        event.currentTarget.contains(relatedTarget);
      const now = hover.get();
      if (!within && now?.over === id) {
        hover.set({ carried: now.carried });
      }
    },
    onDragEnd,
    onDrop: (event: React.DragEvent<HTMLButtonElement>) => {
      const from = carried();
      hover.set(null);
      if (from !== undefined) {
        event.preventDefault();
        onDrop(from);
      }
    },
  };
};

/** What carries a step's card to another place in its list, and lets one be dropped on it. */
export const dragStep = (drawn: Drawn, task: DiagramTask) => {
  const { cards, editing } = drawn;
  if (editing === undefined) {
    return {};
  }
  const { onMove: move } = editing;
  const taskOf = (id: string) => cards.get(id)?.task;
  return dragOn(
    drawn,
    task.id,
    (id) => {
      const from = taskOf(id);
      return from !== undefined && parentList(from) === parentList(task);
    },
    move === undefined
      ? undefined
      : (id) => {
          const from = taskOf(id);
          if (from !== undefined) {
            move(from, task);
          }
        }
  );
};

/** What moves a path from `from` in its choice's order to another place; none while it can't. */
export const pathMove = (
  { editing }: Drawn,
  from: PathPlace | undefined
): ((to: number) => void) | undefined => {
  const move = editing?.onMovePath;
  return move === undefined || from === undefined || from.count < 2
    ? undefined
    : (to) => {
        move(from.holder, from.index, to);
      };
};
