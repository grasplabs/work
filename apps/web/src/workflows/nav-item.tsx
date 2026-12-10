import type { WaitingItem } from "@grasp-os/shared/waiting";

// How many workflows need the person, beside the sidebar's Workflows
// (frame/app-sidebar.tsx): each workflow once, however many of its
// runs ask.
// What needs them today is a decision of a run waiting for their answer;
// a change waiting for its test and approval, and a workflow in testing,
// join it with the workflow lifecycle (GRA-512). Counted from the open
// items of the read of what waits the sidebar's Home row counts
// (inbox/sidebar-inbox.tsx), so the two never disagree and it costs no
// read of its own.

/**
 * How many workflows need the person among what waits on them, `items`;
 * `undefined` while core hasn't said.
 */
export const workflowsWaitingIn = (
  items?: readonly WaitingItem[]
): number | undefined =>
  items === undefined
    ? undefined
    : new Set(
        items.flatMap((item) =>
          item.kind === "decision" ? [item.decision.workflowResource.id] : []
        )
      ).size;
