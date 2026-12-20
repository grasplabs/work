import { recallConversationAs } from "../src/brain/index.ts";

type Search = Parameters<typeof recallConversationAs>;

/** Script the model while keeping both searches and their access checks real. */
export const conversationSearch = async (
  env: Search[0],
  personId: string,
  {
    resolved = null,
    onFallback,
    ...request
  }: Pick<Search[2], "personal" | "question" | "budget" | "onFallback"> & {
    resolved?: string | null;
  }
) => {
  const result = await recallConversationAs(env, personId, {
    ...request,
    history: resolved === null ? [] : [{ role: "user", content: resolved }],
    model: async () =>
      await Promise.resolve({ action: "search", query: resolved }),
    beforeSearch: async (query, followUp): Promise<undefined> => {
      if (query !== request.question || (followUp ?? null) !== resolved) {
        throw new Error("Unexpected recall plan");
      }
      await Promise.resolve();
    },
    onFallback:
      onFallback ??
      (() => {
        throw new Error("Unexpected fallback to the literal search");
      }),
  });
  if (result.action !== "search") {
    throw new Error("Expected a search");
  }
  return result;
};
