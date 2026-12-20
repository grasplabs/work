import { createBrainClient } from "@grasp-os/brain";
import type {
  RecallConversation,
  RecallModel,
  RecallPlan,
} from "@grasp-os/brain";

const client = createBrainClient(() => {
  throw new Error("An isolated decision cannot read evidence");
});

/** Stop at the same boundary where a chat would open a search run. */
export const decide = async (
  request: Pick<RecallConversation, "question" | "history">,
  model: RecallModel
): Promise<RecallPlan> => {
  const planned = new Error("Search planned");
  let plan: RecallPlan | undefined;
  try {
    return await client.recall({
      ...request,
      model,
      budget: { tokens: 1000 },
      reader: { person: null, groups: [] },
      beforeSearch: (query, resolved) => {
        plan = {
          action: "search",
          query,
          ...(resolved !== undefined && { resolved }),
        };
        throw planned;
      },
    });
  } catch (error) {
    if (error === planned && plan) {
      return plan;
    }
    throw error;
  }
};
