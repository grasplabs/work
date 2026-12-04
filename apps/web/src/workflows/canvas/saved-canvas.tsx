import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";

import { BuildCanvas } from "./build-canvas.tsx";
import { boardOfDocument } from "./document-board.ts";

/**
 * A saved workflow on the build canvas: its draft drawn as a board, drawn
 * again whenever a new draft comes in. Edits on the board stay on this page
 * for now; the draft changes through the chat and the code view.
 */
export const SavedCanvas = ({
  source,
  revision,
  trigger,
}: {
  /** The draft's document, as text. */
  source: string;
  revision: number;
  trigger: TriggerKind | undefined;
}) => {
  const { board, steps } = boardOfDocument(source, trigger);
  // A new draft is a new board: the canvas starts again from it.
  return (
    <BuildCanvas
      initial={board}
      key={`${String(revision)}:${trigger ?? ""}`}
      source={source}
      steps={steps}
    />
  );
};
