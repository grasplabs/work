import { useCore } from "../../use-core.ts";
import type { DocumentAi } from "./editor-handle.ts";

/**
 * Writing help for a document on the person's session
 * (`session.documentAi`): a rewrite of a passage and a check of the
 * writing. Each is made once more on a new connection when its own
 * dropped, as core keeps nothing of either.
 */
export const useDocumentAi = (): DocumentAi => {
  const core = useCore();
  return {
    rewrite: async (input) =>
      await core.withSession(
        async (session) => await session.documentAi.rewrite(input),
        undefined,
        { repeatable: true }
      ),
    check: async (input) =>
      await core.withSession(
        async (session) => await session.documentAi.check(input),
        undefined,
        { repeatable: true }
      ),
  };
};
