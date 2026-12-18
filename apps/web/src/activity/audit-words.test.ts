import { auditEventTypeOf } from "@grasp-os/shared/audit-log";
import { describe, expect, it } from "vite-plus/test";

import {
  actionWordList,
  actionWords,
  detailWords,
  isActionFamily,
} from "./audit-words.ts";

/** What `action` reads as, in English. */
const said = (action: string): string | undefined =>
  actionWords(action)?.message;

// As the trail reads an entry: its detail's words, else its action's.
const reads = (action: string, detail: Record<string, string | number>) =>
  detailWords({ action, detail }) ?? said(action);

describe("an audit entry's words", () => {
  it("distinguish preparing a decision from asking people to review it", () => {
    expect(said("workflow.decision.prepared")).toBe(
      "Prepared a decision for review"
    );
    expect(said("workflow.decision.asked")).toBe("Asked people for a decision");
  });

  it("say what was done to an upload into the Brain, each in its own words", () => {
    const uploadActions = [
      "brain.upload.added",
      "brain.upload.refused",
      "brain.upload.failed",
      "brain.upload.deleted",
      "brain.upload.delete_failed",
      "brain.upload.listed",
    ];
    const words = uploadActions.map((action) => said(action));
    expect({
      erased: said("brain.upload.deleted"),
      allSaid: words.every((each) => each !== undefined),
      distinct: new Set(words.slice(1)).size,
    }).toStrictEqual({
      erased: "Erased an upload from the Brain for good",
      allSaid: true,
      distinct: uploadActions.length - 1,
    });
  });

  it("say code read the Brain's skills, apart from a release installing them", () => {
    expect({
      select: said("brain.skills.select"),
      read: said("brain.skills.read"),
      installed: said("brain.skills.installed"),
    }).toStrictEqual({
      select: "Read skills from the Brain",
      read: "Read skills from the Brain",
      installed: "Installed Grasp's skills with a release",
    });
  });

  it("say a release removed the HTTP or third-party app connections, apart from someone disconnecting one", () => {
    expect({
      removed: said("connection.http_removed"),
      toolkits: said("connection.toolkits_removed"),
      disconnected: said("connection.disconnect"),
    }).toStrictEqual({
      removed:
        "Removed the HTTP connections, which Grasp no longer has, with a release",
      toolkits:
        "Removed the third-party app connections, which Grasp no longer has, with a release",
      disconnected: "Disconnected an account",
    });
  });

  it("say code read entities, each by its own name", () => {
    expect({
      get: said("brain.entities.get"),
      find: said("brain.entities.find"),
    }).toStrictEqual({
      get: "Read entities from the Brain",
      find: "Read entities from the Brain",
    });
  });

  it("say how many events a poll left out, and why connect dropped events, by what each entry records", () => {
    const dropped = "connection.events.dropped";
    const read = "connection.events.read";
    expect({
      readLeftOut: reads(read, { type: "a/b", count: 3, dropped: 1 }),
      readAll: reads(read, { type: "a/b", count: 3 }),
      leftOut: reads(dropped, { reason: "not_declared", count: 100 }),
      disconnected: reads(dropped, { reason: "disconnected", count: 1 }),
      attempts: reads(dropped, { type: "a/b", attempts: 48 }),
      refused: reads(dropped, { type: "a/b", reason: "invalid" }),
    }).toStrictEqual({
      readLeftOut:
        "Read what changed at a connection, and left out 1 event that didn't fit the connection's connector",
      readAll: "Read what changed at a connection",
      leftOut: "Left out 100 events that didn't fit the connection's connector",
      disconnected:
        "Dropped 1 event of a connection disconnected before a workflow took it",
      attempts: "Dropped an event after delivering it kept failing",
      refused: "Dropped an event no workflow could take",
    });
  });

  it("say in words what the trail showed as raw codes or its family's words: a held action, a workflow's settings, a data store", () => {
    expect({
      confirmRefused: said("connection.action.confirm_refused"),
      created: said("workflow.created"),
      held: said("workflow.start.held"),
      reset: said("store.reset"),
      draft: said("draft.saved"),
      appCreated: said("app.created"),
    }).toStrictEqual({
      confirmRefused: "Was refused confirming a held action",
      created: "Created a workflow",
      held: "Held a run's start for someone to confirm",
      reset: "Reset an App's data",
      draft: "Saved a draft",
      appCreated: "Created an App",
    });
  });

  it("tell one event from an action that finds several kinds of event, as core finds every action under it", () => {
    expect({
      // A change and a read under one prefix: `connection.connect` is a
      // change, `connection.call` a read where it had no side effect.
      connection: isActionFamily("connection"),
      // A read or an action, by what the call recorded.
      call: isActionFamily("connection.call"),
      connect: isActionFamily("connection.connect"),
      granted: isActionFamily("permission.granted"),
      // No words of its own: whatever it finds, said as every event under it.
      unknown: isActionFamily("connection.something_new"),
    }).toStrictEqual({
      connection: true,
      call: true,
      connect: false,
      granted: false,
      unknown: true,
    });
  });

  it("say an action core files by its family's words, and leave one core doesn't file as recorded", () => {
    expect({
      archived: said("app.archived"),
      connection: said("connection.something_new"),
      app: said("app.something_new"),
      workflow: said("workflow.something_new"),
      packages: said("dependency.something_new"),
    }).toStrictEqual({
      archived: "Changed an App",
      connection: "Changed a connection",
      app: undefined,
      workflow: undefined,
      packages: undefined,
    });
  });

  it("name no one event the trail can't file under a type, so no event it has words for shows without one", () => {
    // A family finds events of each of its actions' types, and is offered
    // apart from them, under none.
    const untyped = actionWordList
      .map(({ action }) => action)
      .filter(
        (action) =>
          !isActionFamily(action) &&
          auditEventTypeOf({ action, detail: {} }) === null
      );
    expect(untyped).toStrictEqual([]);
  });
});
