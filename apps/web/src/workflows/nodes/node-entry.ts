import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import type { ReactNode } from "react";

// The node studio (concept/workflow-nodes only): each kind of workflow step
// with its card on the canvas and its setup panel, side by side, in more
// than one direction to choose from. Nothing here reaches core.

/** One way a node could look: its card and its setup panel. */
export interface NodeDirection {
  id: string;
  /** A word or two ("Property list"). */
  name: MessageDescriptor;
  /** One sentence on what this direction tries. */
  idea: MessageDescriptor;
  /** The card as the canvas draws it. */
  card: () => ReactNode;
  /** The setup panel, as a press on the card opens it. */
  panel: (props: { onClose: () => void }) => ReactNode;
}

/** A kind of step, with the directions drawn for it. */
export interface NodeEntry {
  id: string;
  icon: IconData;
  name: MessageDescriptor;
  /** Whether the SDK has it today, or Nick still builds it. */
  sdk: "today" | "new";
  directions: readonly NodeDirection[];
}
