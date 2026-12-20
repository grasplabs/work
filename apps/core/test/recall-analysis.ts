import { createBrainClient } from "@grasp-os/brain";
import type { RecallConversation } from "@grasp-os/brain";

import { recallModel } from "../src/turn-recall.ts";

// Evaluate the production model in isolation, including answers that
// arrive after a chat would have stopped waiting.
const client = createBrainClient(() => {
  throw new Error("An isolated decision cannot read evidence");
});

export const analyse = async (
  context: Parameters<typeof recallModel>[0],
  request: Pick<RecallConversation, "question" | "history">
) =>
  await client.recall({
    ...request,
    model: recallModel(context),
    decisionOnly: true,
  });
