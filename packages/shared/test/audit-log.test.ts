import { describe, expect, it } from "vite-plus/test";

import { auditEventTypeOf } from "../src/audit-log.ts";

const typeOf = (action: string, detail = {}) =>
  auditEventTypeOf({ action, detail });

describe("audit event types", () => {
  it("go by the closest rule: an action's own before its family's", () => {
    expect({
      own: typeOf("chat.private_read"),
      family: typeOf("chat.created"),
      decision: typeOf("connection.action.confirmed"),
      dropped: typeOf("connection.action.dropped"),
      runStep: typeOf("workflow.step.completed"),
      release: typeOf("brain.skills.installed"),
    }).toStrictEqual({
      own: "permission",
      family: "action",
      decision: "decision",
      dropped: "action",
      runStep: "action",
      release: "platform_update",
    });
  });

  it("file a connector call by whether it changed something", () => {
    expect({
      changed: typeOf("connection.call", { sideEffect: true }),
      read: typeOf("connection.call", { sideEffect: false }),
      unsaid: typeOf("connection.call.provenance"),
    }).toStrictEqual({ changed: "action", read: "read", unsaid: "read" });
  });

  it("file any other action of a connector or a connection as a change to it", () => {
    expect([
      typeOf("connector.something_new"),
      typeOf("connection.something_new"),
    ]).toStrictEqual(["config", "config"]);
  });

  it("are none for an action no rule names, though a rule shares its first letters or its family", () => {
    expect([
      typeOf("chatter"),
      typeOf("audit.something_new"),
      typeOf("app.something_new", { access: "read" }),
      typeOf("app.release.something_new"),
      typeOf("workflow.something_new"),
    ]).toStrictEqual([null, null, null, null, null]);
  });
});
