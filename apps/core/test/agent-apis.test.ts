import { renderToolSignature } from "@earendil-works/pi-codemode/declarations";
import { describe, expect, it } from "vite-plus/test";

import { agentApis } from "../src/chat/assistant/apis.ts";

// What the chat's model reads of each capability its scripts call: pi's
// code mode renders a TypeScript declaration from its schemas. One whose
// input is too large to render reads to the model as `unknown`, and the
// model then guesses at what it takes.

describe("the APIs a chat's code calls", () => {
  it("declare what each capability takes as a type, never as unknown", () => {
    expect(
      agentApis.flatMap(({ name, capabilities }) =>
        capabilities
          .filter((each) =>
            renderToolSignature({
              name: each.name,
              inputSchema: each.parameters,
              outputSchema: each.returns,
            }).includes(`${each.name}(args: unknown)`)
          )
          .map((each) => `${name}: ${each.name}`)
      )
    ).toStrictEqual([]);
  });
});
