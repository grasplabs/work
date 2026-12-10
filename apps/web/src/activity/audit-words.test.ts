import { describe, expect, it } from "vite-plus/test";

import { actionWords, detailWords } from "./audit-words.ts";

/** What `action` reads as, in English. */
const said = (action: string): string | undefined =>
  actionWords(action)?.message;

// As the trail reads an entry: its detail's words, else its action's.
const reads = (action: string, detail: Record<string, string | number>) =>
  detailWords({ action, detail }) ?? said(action);

describe("an audit entry's words", () => {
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

  it("say what was done to a connector and handed to the Brain in words, never by the action's code", () => {
    expect({
      added: said("connector.added"),
      toolsChanged: said("connector.tools.changed"),
      blocked: said("connector.tool.blocked"),
      unblocked: said("connector.tool.unblocked"),
      handedOver: said("brain.source.handed_over"),
      confirmRefused: said("connection.action.confirm_refused"),
      ownCreated: said("client_connector.created"),
      ownDeleted: said("client_connector.deleted"),
      // An action core adds later reads as its family.
      later: said("connector.something_new"),
      ownLater: said("client_connector.something_new"),
    }).toStrictEqual({
      added: "Added a connector",
      toolsChanged:
        "Read a connector's tools from its server, and kept what changed",
      blocked: "Blocked a connector's tool for the whole company",
      unblocked: "Unblocked a connector's tool",
      handedOver: "Handed something over to the Brain",
      confirmRefused: "Was refused confirming a held action",
      ownCreated: "Added a connector of the company's own",
      ownDeleted: "Removed a connector of the company's own",
      later: "Changed a connector",
      ownLater: "Changed a connector of the company's own",
    });
  });

  it("say a connect was refused or failed, apart from one that connected, as its outcome records it", () => {
    const connect = "connection.connect";
    expect({
      connected: reads(connect, { provider: "notes", outcome: "ok" }),
      refused: reads(connect, {
        provider: "notes",
        outcome: "refused",
        reason: "connection.provider_refused",
      }),
      failed: reads(connect, {
        provider: "notes",
        outcome: "failed",
        reason: "connection.key_rejected",
      }),
      connectorRefused: reads("connector.added", {
        outcome: "refused",
        reason: "role.forbidden",
      }),
    }).toStrictEqual({
      connected: "Connected an account",
      refused: "Tried to connect an account, and was refused",
      failed: "Tried to connect an account, but it failed",
      connectorRefused: "Tried to add a connector, and was refused",
    });
  });

  it("say what was tried, never that it was done, when a change to a connection or a connector was refused or failed", () => {
    const refused = { outcome: "refused", reason: "role.forbidden" };
    expect({
      approvedDone: reads("connector.version.approved", { outcome: "ok" }),
      proposed: reads("connector.version.proposed", refused),
      approved: reads("connector.version.approved", refused),
      withdrawn: reads("connector.version.withdrawn", refused),
      blocked: reads("connector.tool.blocked", refused),
      unblocked: reads("connector.tool.unblocked", refused),
      places: reads("connection.sync_places", {
        outcome: "refused",
        reason: "sync.picks_changed",
      }),
      toolsRefused: reads("connection.tools", refused),
      toolsFailed: reads("connection.tools", {
        outcome: "failed",
        reason: "connection.tools_restore_failed",
      }),
      chosen: reads("connection.tool.chosen", refused),
      chosenDone: reads("connection.tool.chosen", { tools: 2, outcome: "ok" }),
      disconnect: reads("connection.disconnect", refused),
    }).toStrictEqual({
      approvedDone: "Approved a version of a connector, which is now in use",
      proposed:
        "Tried to propose a new version of a connector, and was refused",
      approved: "Tried to approve a version of a connector, and was refused",
      withdrawn: "Tried to withdraw a version of a connector, and was refused",
      blocked: "Tried to block a connector's tool, and was refused",
      unblocked: "Tried to unblock a connector's tool, and was refused",
      places:
        "Tried to read or choose which places of a shared connection the Brain copies, and was refused",
      toolsRefused:
        "Tried to change which tools a connected app allows, and was refused",
      toolsFailed:
        "Tried to change which tools a connected app allows, but it failed",
      chosen:
        "Tried to choose what a connection's tools may do, and was refused",
      chosenDone: "Chose what a connection's tools may do",
      disconnect: "Tried to disconnect an account, and was refused",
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
