import { describe, expect, it } from "vite-plus/test";

import { transcriptOf } from "./model-requests.ts";

/** What both requests below say, in order, and who wrote it. */
const transcript = [
  ["source", "You are the agent."],
  ["source", "Who owns the lease?"],
  ["model", "Let me look."],
  ["model", "return env.search('lease');"],
  ["tool", "Owner: Marta Ruiz"],
];

/** Each part of `body`: who wrote it, and its last line, below its block's type. */
const partsOf = (body: unknown) =>
  transcriptOf(body).map(({ by, text }) => [by, text.split("\n").at(-1)]);

const code = { code: "return env.search('lease');" };
const returned = JSON.stringify({ returned: "Owner: Marta Ruiz" });

describe("a request's transcript", () => {
  it("reads chat completions by who wrote what, the model's code decoded and what it returned unwrapped", () => {
    expect(
      partsOf({
        messages: [
          { role: "system", content: "You are the agent." },
          { role: "user", content: "Who owns the lease?" },
          {
            role: "assistant",
            content: "Let me look.",
            tool_calls: [{ function: { arguments: JSON.stringify(code) } }],
          },
          { role: "tool", tool_call_id: "a", content: returned },
        ],
      })
    ).toStrictEqual(transcript);
  });

  it("reads Anthropic's messages the same", () => {
    expect(
      partsOf({
        system: "You are the agent.",
        messages: [
          { role: "user", content: "Who owns the lease?" },
          {
            role: "assistant",
            content: [
              { type: "text", text: "Let me look." },
              { type: "tool_use", input: code },
            ],
          },
          {
            role: "user",
            content: [{ type: "tool_result", content: returned }],
          },
        ],
      })
    ).toStrictEqual(transcript);
  });
});
