import { describe, expect, it } from "vite-plus/test";

import { agentApis } from "../src/agent-apis.ts";
import { declarationsOf } from "../src/agent-capabilities.ts";

// What the chat's model reads of each API's capabilities (agent.ts
// `readApi`): TypeScript declarations rendered from their schemas. One
// whose input is too large to render reads to the model as `unknown`,
// and the model then guesses at what it takes.

describe("the APIs a chat's code calls", () => {
  it("declare what each capability takes as a type, never as unknown", () => {
    expect(
      agentApis.flatMap(({ name, summary, capabilities }) =>
        capabilities
          .filter((each) =>
            declarationsOf(summary, [each]).includes(
              `${each.name}(args: unknown)`
            )
          )
          .map((each) => `${name}: ${each.name}`)
      )
    ).toStrictEqual([]);
  });
});
