import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { GraspClient } from "../src/app/client/client-core.ts";
import type { FunctionReference } from "../src/app/functions/function-references.ts";
import { GraspProvider } from "../src/app/react/provider.ts";
import { useStream } from "../src/app/react/stream.ts";

// What `useStream` takes for the same action from one render to the next,
// in a real browser: its name, as every hook knows a reference.

/** A reference to the streaming action `name`, made anew on each call. */
const referenceTo = (
  name: string
): FunctionReference<"action", "public", { topic: string }, null, null> => ({
  name,
});

describe(useStream, () => {
  it("keeps following its run when the page renders again with the action's reference made anew, and starts afresh with another action's", async () => {
    const client = new GraspClient({
      call: async () => await Promise.reject(new Error("No calls here")),
      watch: async () => await Promise.reject(new Error("No follows here")),
      // A run that is still going, for as long as the test looks.
      stream: async () => await Promise.withResolvers<never>().promise,
      cancelStream: async () => await Promise.resolve(null),
    });
    const shown: { status: string; run: () => void } = {
      status: "",
      run: () => {
        throw new Error("Not rendered yet.");
      },
    };
    const Writer = ({ name }: { name: string }) => {
      const draft = useStream(referenceTo(name));
      shown.status = draft.status;
      shown.run = () => {
        // Never settles, or is let go of as the page switches action.
        draft.run({ topic: "Pricing" }).catch(() => null);
      };
      return createElement("output", null, `${name}: ${draft.status}`);
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    const render = async (name: string, times: string): Promise<void> => {
      root.render(
        createElement(
          GraspProvider,
          { client },
          createElement(Writer, { name }),
          times
        )
      );
      await vi.waitFor(() => {
        expect(container.textContent).toMatch(
          new RegExp(`^${name}.*${times}$`, "u")
        );
      });
    };
    try {
      await render("writer.draft", "once");
      shown.run();
      await vi.waitFor(() => {
        expect(shown.status).toBe("running");
      });
      await render("writer.draft", "twice");
      const again = shown.status;
      await render("writer.summary", "thrice");

      expect({ again, other: shown.status }).toStrictEqual({
        again: "running",
        other: "idle",
      });
    } finally {
      root.unmount();
    }
  });
});
