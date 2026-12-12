import { describe, expect, it } from "vite-plus/test";

import { actionWords, detailWords } from "./audit-words.ts";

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

  it("say a release removed the HTTP connections, apart from someone disconnecting one", () => {
    expect({
      removed: said("connection.http_removed"),
      disconnected: said("connection.disconnect"),
    }).toStrictEqual({
      removed:
        "Removed the HTTP connections, which Grasp no longer has, with a release",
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
});
