import { describe, expect, it } from "vite-plus/test";

import { stepResultOf } from "./step-result.ts";

// What a person reads of what a step gave back, from what core gave the
// model. These start from the ways it could go wrong: a tool's own JSON
// taken for a run's result (a file holding {} read as a run, or one
// holding a status and an error read as a failure), or the same
// connection named twice.

describe("what a step gave back", () => {
  it("reads a run's result into where it read from and, when it didn't complete, how it ended and why", () => {
    expect(
      stepResultOf(
        JSON.stringify({
          readFrom: [
            "connection conn-1 (messages.list)",
            "connection conn-1 (its account's name)",
            "connection conn-2",
          ],
          logs: ["one", "two"],
          returned: [1, 2],
          cut: true,
        }),
        "code"
      )
    ).toStrictEqual({
      kind: "run",
      readFrom: ["conn-1", "conn-2"],
      ended: undefined,
    });
    expect(
      stepResultOf(
        JSON.stringify({ status: "crashed", error: "The ledger API is down" }),
        "code"
      )
    ).toStrictEqual({
      kind: "run",
      readFrom: [],
      ended: { status: "crashed", error: "The ledger API is down" },
    });
  });

  it("reads a run that returned, logged and read nothing as nothing to show, and an object that only looks like one as text", () => {
    expect({
      nothing: stepResultOf("{}", "code"),
      status: stepResultOf('{"status":"done"}', "code"),
      logs: stepResultOf('{"logs":"x"}', "code"),
    }).toStrictEqual({
      nothing: { kind: "run", readFrom: [], ended: undefined },
      status: { kind: "text" },
      logs: { kind: "text" },
    });
  });

  it("keeps a tool's words as words even when they look like a run's, as a file holding {} or logs does, and reads what a tool read from or why it failed", () => {
    expect({
      empty: stepResultOf("{}", "tool").kind,
      logs: stepResultOf('{"logs":["hello"]}', "tool").kind,
      lines: stepResultOf("1: export default", "tool").kind,
      json: stepResultOf('{"changed":["a.ts"]}', "tool").kind,
      returned: stepResultOf(
        '{"readFrom":["connection conn-1"],"returned":"Hi"}',
        "tool"
      ),
      failed: stepResultOf('{"status":"threw","error":"Refused"}', "tool"),
    }).toStrictEqual({
      empty: "text",
      logs: "text",
      lines: "text",
      json: "text",
      returned: { kind: "run", readFrom: ["conn-1"], ended: undefined },
      failed: {
        kind: "run",
        readFrom: [],
        ended: { status: "threw", error: "Refused" },
      },
    });
  });
});
