import type { InboxItem } from "../inbox/items.ts";

// How many workflows need the person, beside the sidebar's Workflows
// (frame/app-sidebar.tsx): each workflow once, however many of its
// runs ask.
// What needs them today is a decision of a run waiting for their answer;
// a change waiting for its test and approval, and a workflow in testing,
// join it with the workflow lifecycle (GRA-512). Counted from what the
// sidebar's Inbox view read of what waits (inbox/sidebar-inbox.tsx), so
// the count and the Inbox never disagree and it costs no read of its own.

/**
 * How many workflows need the person among what waits on them, `items`;
 * `undefined` while core hasn't said.
 */
export const workflowsWaitingIn = (
  items?: readonly InboxItem[]
): number | undefined =>
  items === undefined
    ? undefined
    : new Set(
        items.flatMap(({ source }) =>
          source.type === "decision"
            ? [source.decision.workflowResource.id]
            : []
        )
      ).size;
