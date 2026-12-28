import type { RecallConversation } from "@grasp-os/brain";

import { decide } from "../../../packages/brain/test/recall-decision.ts";
import { recallModel } from "../src/chat/assistant/turn-recall.ts";

// Evaluate the production model in isolation, including answers that
// arrive after a chat would have stopped waiting.
export const analyse = async (
  context: Omit<Parameters<typeof recallModel>[0], "session">,
  request: Pick<RecallConversation, "question" | "history">
) => await decide(request, recallModel({ ...context, session: null }));
